import logging
import math
import re
import time
import uuid
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import case, literal, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.knowledge.models import KnowledgeBase, KnowledgeChunk, KnowledgeDocument
from app.modules.models.spi import embed_texts_with_model, rerank_documents_with_model

logger = logging.getLogger(__name__)

_RRF_K = 60
_ASCII_TOKEN_RE = re.compile(r"[a-z0-9_]{2,}")
_CJK_RUN_RE = re.compile(r"[\u4e00-\u9fff]+")
_STOPWORDS = frozenset(
    {
        "the", "and", "for", "that", "this", "with", "from", "have", "what", "when", "where", "which",
        "how", "are", "was", "were", "can", "will", "about", "into", "your", "our", "not", "but", "all",
        "的", "了", "是", "在", "有", "和", "与", "或", "及", "对", "中", "上", "下", "吗", "呢", "啊",
    }
)


def _escape_ilike(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@dataclass
class RetrievalHit:
    chunk_id: str
    kb_id: str
    kb_name: str
    kb_slug: str
    document_id: str
    filename: str
    chunk_index: int
    content: str
    metadata: dict[str, Any]
    score: float
    vector_score: float | None = None
    keyword_score: float | None = None
    rrf_score: float | None = None
    rerank_score: float | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "chunk_id": self.chunk_id,
            "kb_id": self.kb_id,
            "kb_name": self.kb_name,
            "kb_slug": self.kb_slug,
            "document_id": self.document_id,
            "filename": self.filename,
            "chunk_index": self.chunk_index,
            "content": self.content,
            "metadata": self.metadata,
            "score": round(self.score, 6),
            "vector_score": round(self.vector_score, 6) if self.vector_score is not None else None,
            "keyword_score": round(self.keyword_score, 6) if self.keyword_score is not None else None,
            "rrf_score": round(self.rrf_score, 6) if self.rrf_score is not None else None,
            "rerank_score": round(self.rerank_score, 6) if self.rerank_score is not None else None,
        }


@dataclass
class RetrievalResult:
    hits: list[RetrievalHit] = field(default_factory=list)
    stats: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "hits": [h.to_dict() for h in self.hits],
            "stats": self.stats,
        }


def tokenize_bilingual(text_str: str) -> list[str]:
    """Tokenize English/alphanumeric words and CJK bigrams (+ unigrams for short queries)."""
    low = (text_str or "").lower()
    tokens: list[str] = _ASCII_TOKEN_RE.findall(low)
    for run in _CJK_RUN_RE.findall(low):
        if len(run) == 1:
            tokens.append(run)
        else:
            for i in range(len(run) - 1):
                tokens.append(run[i : i + 2])
            if len(run) <= 4:
                tokens.extend(list(run))
    return tokens


def _cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = 0.0
    na = 0.0
    nb = 0.0
    for x, y in zip(a, b, strict=False):
        dot += x * y
        na += x * x
        nb += y * y
    denom = math.sqrt(na) * math.sqrt(nb)
    if denom <= 0.0:
        return 0.0
    return max(0.0, min(1.0, dot / denom))


async def _vector_search_kb(
    db: AsyncSession,
    kb: KnowledgeBase,
    query_vec: list[float],
    limit: int,
) -> list[tuple[uuid.UUID, float]]:
    """Return [(chunk_id, cosine_similarity), ...] using pgvector on PostgreSQL or Python cosine on SQLite."""
    dim = len(query_vec)
    if dim == 0:
        return []

    bind = db.get_bind()
    dialect_name = bind.dialect.name if bind is not None else "sqlite"

    if dialect_name == "postgresql":
        vec_literal = "[" + ",".join(f"{x:.8g}" for x in query_vec) + "]"
        sql = text(
            """
            SELECT id, (1.0 - (embedding <=> CAST(CAST(:qvec AS TEXT) AS vector))) AS sim
            FROM knowledge_chunks
            WHERE kb_id = :kb_id AND embedding IS NOT NULL AND embedding_dim = :dim
            ORDER BY embedding <=> CAST(CAST(:qvec AS TEXT) AS vector) ASC
            LIMIT :lim
            """
        )
        rows = (await db.execute(sql, {"qvec": vec_literal, "kb_id": kb.id, "dim": dim, "lim": limit})).all()
        return [(r[0] if isinstance(r[0], uuid.UUID) else uuid.UUID(str(r[0])), max(0.0, float(r[1]))) for r in rows]

    # SQLite / portable fallback
    rows = (
        await db.execute(
            select(KnowledgeChunk.id, KnowledgeChunk.embedding).where(
                KnowledgeChunk.kb_id == kb.id,
                KnowledgeChunk.embedding.is_not(None),
                KnowledgeChunk.embedding_dim == dim,
            )
        )
    ).all()
    scored: list[tuple[uuid.UUID, float]] = []
    for cid, emb in rows:
        if not emb:
            continue
        sim = _cosine_similarity(query_vec, emb)
        scored.append((cid, sim))
    scored.sort(key=lambda x: x[1], reverse=True)
    return scored[:limit]


async def _keyword_search_kbs(
    db: AsyncSession,
    kb_ids: list[uuid.UUID],
    query: str,
    limit: int,
) -> list[tuple[uuid.UUID, float]]:
    """Bilingual BM25-inspired keyword recall across KBs (works identically on PostgreSQL & SQLite)."""
    if not kb_ids or not query.strip():
        return []

    q_clean = query.strip().lower()
    q_tokens = tokenize_bilingual(q_clean)
    if not q_tokens:
        q_tokens = [q_clean]

    # Deduplicate search terms for SQL pre-filter, deprioritizing stopwords so specific tokens lead
    non_stop = [t for t in q_tokens if t not in _STOPWORDS]
    filter_pool = non_stop if non_stop else q_tokens
    unique_terms = list(dict.fromkeys(sorted(filter_pool, key=len, reverse=True)))[:12]

    conds = [KnowledgeChunk.content.ilike(f"%{_escape_ilike(term)}%", escape="\\") for term in unique_terms]
    match_score_expr = literal(0)
    for cond in conds:
        match_score_expr = match_score_expr + case((cond, 1), else_=0)
    if len(q_clean) >= 2 and q_clean not in unique_terms:
        phrase_cond = KnowledgeChunk.content.ilike(f"%{_escape_ilike(q_clean)}%", escape="\\")
        conds.append(phrase_cond)
        match_score_expr = match_score_expr + case((phrase_cond, 3), else_=0)

    rows = (
        await db.execute(
            select(KnowledgeChunk.id, KnowledgeChunk.content)
            .where(KnowledgeChunk.kb_id.in_(kb_ids), or_(*conds))
            .order_by(match_score_expr.desc())
            .limit(max(limit * 6, 200))
        )
    ).all()

    if not rows:
        return []

    # Compute BM25 over candidate set
    doc_tokens_list: list[tuple[uuid.UUID, str, list[str]]] = []
    df: Counter[str] = Counter()
    total_len = 0
    for cid, content in rows:
        toks = tokenize_bilingual(content)
        doc_tokens_list.append((cid, content.lower(), toks))
        total_len += len(toks)
        for t in set(toks):
            df[t] += 1

    n_docs = len(doc_tokens_list)
    avgdl = max(1.0, total_len / max(1, n_docs))
    k1 = 1.5
    b = 0.75
    q_unique = list(dict.fromkeys(q_tokens))

    scored: list[tuple[uuid.UUID, float]] = []
    for cid, low_content, toks in doc_tokens_list:
        tf = Counter(toks)
        dl = len(toks)
        bm25 = 0.0
        for qt in q_unique:
            f = tf.get(qt, 0)
            if f <= 0:
                continue
            doc_freq = df.get(qt, 0)
            idf = math.log(1.0 + (n_docs - doc_freq + 0.5) / (doc_freq + 0.5))
            bm25 += idf * ((f * (k1 + 1.0)) / (f + k1 * (1.0 - b + b * dl / avgdl)))

        # Exact phrase bonus for multi-char queries
        if len(q_clean) >= 2 and q_clean in low_content:
            bm25 += 1.5

        if bm25 > 0.0:
            scored.append((cid, bm25))

    scored.sort(key=lambda x: x[1], reverse=True)
    return scored[:limit]


async def retrieve_from_knowledge_bases(
    db: AsyncSession,
    *,
    kbs: list[KnowledgeBase],
    tenant_id: uuid.UUID | None,
    query: str,
    top_k: int = 5,
    retrieval_mode: str = "hybrid",
    enable_rerank: bool = True,
    rerank_model_id: uuid.UUID | None = None,
    rerank_tenant_id: uuid.UUID | None = None,
    score_threshold: float = 0.0,
    billing_tenant_id: uuid.UUID | None = None,
    user_id: uuid.UUID | None = None,
    agent_id: uuid.UUID | None = None,
    trace_id: uuid.UUID | None = None,
) -> RetrievalResult:
    """Three-stage RAG retrieval pipeline:
    Stage 1: Hybrid Search (Vector + Keyword fused via RRF, auto-fallback to keyword-only)
    Stage 2: Optional Cross-Encoder Rerank (graceful fallback to RRF on error/timeout)
    Stage 3: Score threshold filtering & Top-K truncation.
    """
    t0 = time.monotonic()
    q = (query or "").strip()
    top_k = max(1, min(50, int(top_k or 5)))
    mode = (retrieval_mode or "hybrid").lower()
    if mode not in ("hybrid", "vector", "keyword"):
        mode = "hybrid"

    if not kbs or not q:
        return RetrievalResult(
            hits=[],
            stats={
                "requested_mode": mode,
                "effective_mode": mode,
                "vector_candidates": 0,
                "keyword_candidates": 0,
                "fused_candidates": 0,
                "rerank_applied": False,
                "rerank_model": None,
                "rerank_fallback": False,
                "rerank_error": None,
                "fallback_reason": "empty_query_or_kb",
                "latency_ms": max(1, int((time.monotonic() - t0) * 1000)),
            },
        )

    candidate_k = min(60, max(top_k * 4, 20))
    kb_map = {kb.id: kb for kb in kbs}
    kb_ids = list(kb_map.keys())

    # ---------------- Stage 1A: Vector Search ----------------
    vec_scores: dict[uuid.UUID, float] = {}
    fallback_reasons: list[str] = []

    if mode in ("hybrid", "vector"):
        # Group KBs by embedding_model_id to avoid redundant embedding API calls
        kbs_by_emb: dict[uuid.UUID, list[KnowledgeBase]] = {}
        kbs_without_emb: list[KnowledgeBase] = []
        for kb in kbs:
            if kb.embedding_model_id:
                kbs_by_emb.setdefault(kb.embedding_model_id, []).append(kb)
            else:
                kbs_without_emb.append(kb)

        if not kbs_by_emb:
            fallback_reasons.append("no_embedding_model")
        else:
            for emb_id, group_kbs in kbs_by_emb.items():
                try:
                    vecs, _ = await embed_texts_with_model(
                        db=db,
                        model_config_id=emb_id,
                        tenant_id=tenant_id,
                        texts=[q],
                        task_type="RETRIEVAL_QUERY",
                        billing_tenant_id=billing_tenant_id or tenant_id,
                        user_id=user_id,
                        agent_id=agent_id,
                        trace_id=trace_id,
                    )
                    if vecs and vecs[0]:
                        for gkb in group_kbs:
                            kb_vec_hits = await _vector_search_kb(db, gkb, vecs[0], candidate_k)
                            for cid, sim in kb_vec_hits:
                                if cid not in vec_scores or sim > vec_scores[cid]:
                                    vec_scores[cid] = sim
                except Exception as exc:
                    logger.warning("Query embedding failed for model %s; falling back to keyword: %s", emb_id, exc)
                    fallback_reasons.append(f"embedding_error:{type(exc).__name__}")

            if not vec_scores and not fallback_reasons:
                fallback_reasons.append("no_vector_chunks")

    vector_ranked = sorted(vec_scores.items(), key=lambda x: x[1], reverse=True)[:candidate_k]

    # ---------------- Stage 1B: Keyword Search ----------------
    # Run keyword branch in hybrid/keyword mode, OR automatically as fallback when vector branch yielded nothing
    run_keyword = mode in ("hybrid", "keyword") or (mode == "vector" and not vector_ranked)
    keyword_ranked: list[tuple[uuid.UUID, float]] = []
    if run_keyword:
        keyword_ranked = await _keyword_search_kbs(db, kb_ids, q, candidate_k)

    # Determine effective mode
    if vector_ranked and keyword_ranked:
        effective_mode = "hybrid"
    elif vector_ranked:
        effective_mode = "vector"
    elif keyword_ranked:
        effective_mode = "keyword"
    else:
        effective_mode = "keyword" if fallback_reasons else mode

    # ---------------- Stage 1C: RRF Fusion ----------------
    vec_rank_map = {cid: idx + 1 for idx, (cid, _) in enumerate(vector_ranked)}
    kw_rank_map = {cid: idx + 1 for idx, (cid, _) in enumerate(keyword_ranked)}
    kw_score_map = dict(keyword_ranked)
    all_candidate_ids = list(dict.fromkeys([cid for cid, _ in vector_ranked] + [cid for cid, _ in keyword_ranked]))

    if not all_candidate_ids:
        return RetrievalResult(
            hits=[],
            stats={
                "requested_mode": mode,
                "effective_mode": effective_mode,
                "vector_candidates": len(vector_ranked),
                "keyword_candidates": len(keyword_ranked),
                "fused_candidates": 0,
                "rerank_applied": False,
                "rerank_model": None,
                "rerank_fallback": False,
                "rerank_error": None,
                "fallback_reason": "; ".join(fallback_reasons) if fallback_reasons else None,
                "latency_ms": max(1, int((time.monotonic() - t0) * 1000)),
            },
        )

    # Load full chunk + document metadata in one query
    chunk_rows = (
        await db.execute(
            select(KnowledgeChunk, KnowledgeDocument.filename)
            .join(KnowledgeDocument, KnowledgeDocument.id == KnowledgeChunk.document_id)
            .where(KnowledgeChunk.id.in_(all_candidate_ids))
        )
    ).all()
    chunk_lookup: dict[uuid.UUID, tuple[KnowledgeChunk, str]] = {row[0].id: (row[0], row[1]) for row in chunk_rows}

    max_rrf = (2.0 / (_RRF_K + 1)) if (vector_ranked and keyword_ranked) else (1.0 / (_RRF_K + 1))
    fused_hits: list[RetrievalHit] = []

    for cid in all_candidate_ids:
        loaded = chunk_lookup.get(cid)
        if not loaded:
            continue
        chunk_obj, filename = loaded
        kb_obj = kb_map[chunk_obj.kb_id]

        v_score = vec_scores.get(cid)
        k_score = kw_score_map.get(cid)

        rrf = 0.0
        if cid in vec_rank_map:
            rrf += 1.0 / (_RRF_K + vec_rank_map[cid])
        if cid in kw_rank_map:
            rrf += 1.0 / (_RRF_K + kw_rank_map[cid])

        if effective_mode == "vector" and v_score is not None:
            stage1_score = v_score
        elif effective_mode == "keyword" and k_score is not None:
            stage1_score = k_score / (k_score + 1.0)
        else:
            stage1_score = min(1.0, rrf / max_rrf) if max_rrf > 0 else 0.0

        fused_hits.append(
            RetrievalHit(
                chunk_id=str(chunk_obj.id),
                kb_id=str(kb_obj.id),
                kb_name=kb_obj.name,
                kb_slug=kb_obj.slug,
                document_id=str(chunk_obj.document_id),
                filename=filename,
                chunk_index=chunk_obj.chunk_index,
                content=chunk_obj.content,
                metadata=dict(chunk_obj.metadata_ or {}),
                score=stage1_score,
                vector_score=v_score,
                keyword_score=k_score,
                rrf_score=rrf,
                rerank_score=None,
            )
        )

    fused_hits.sort(key=lambda h: (h.rrf_score or 0.0, h.score), reverse=True)
    fused_hits = fused_hits[:candidate_k]

    # ---------------- Stage 2: Optional Cross-Encoder Rerank ----------------
    rerank_applied = False
    rerank_fallback = False
    rerank_error: str | None = None
    rerank_model_name: str | None = None

    effective_rerank_id = rerank_model_id
    effective_rerank_tenant_id = rerank_tenant_id if rerank_tenant_id is not None else tenant_id
    if effective_rerank_id is None:
        for kb_item in kbs:
            if kb_item.default_rerank_model_id is not None:
                effective_rerank_id = kb_item.default_rerank_model_id
                effective_rerank_tenant_id = kb_item.tenant_id if kb_item.scope == "tenant" else tenant_id
                break

    if enable_rerank and effective_rerank_id is not None and fused_hits:
        try:
            rerank_rows, rr_meta = await rerank_documents_with_model(
                db=db,
                model_config_id=effective_rerank_id,
                tenant_id=effective_rerank_tenant_id,
                query=q,
                documents=[h.content for h in fused_hits],
                top_n=len(fused_hits),
                timeout_s=15.0,
                billing_tenant_id=billing_tenant_id or tenant_id,
                user_id=user_id,
                agent_id=agent_id,
                trace_id=trace_id,
            )
            rerank_model_name = rr_meta.get("model_id") or rr_meta.get("display_name")
            if rerank_rows:
                rr_map = {int(r["index"]): float(r["score"]) for r in rerank_rows}
                reordered: list[RetrievalHit] = []
                for idx, hit in enumerate(fused_hits):
                    if idx in rr_map:
                        hit.rerank_score = rr_map[idx]
                        hit.score = rr_map[idx]
                        reordered.append(hit)
                if reordered:
                    reordered.sort(key=lambda h: h.rerank_score if h.rerank_score is not None else -1.0, reverse=True)
                    fused_hits = reordered
                    rerank_applied = True
                else:
                    rerank_fallback = True
                    rerank_error = "Rerank returned empty scores"
            else:
                rerank_fallback = True
                rerank_error = "Rerank returned no results"
        except Exception as exc:
            logger.warning("Rerank failed for model %s; gracefully falling back to RRF: %s", effective_rerank_id, exc)
            rerank_fallback = True
            rerank_error = str(exc)[:300]

    # ---------------- Stage 3: Score Threshold & Top-K Truncation ----------------
    threshold = max(0.0, float(score_threshold or 0.0))
    if threshold > 0.0:
        final_hits = [h for h in fused_hits if h.score >= threshold][:top_k]
    else:
        final_hits = fused_hits[:top_k]

    latency_ms = max(1, int((time.monotonic() - t0) * 1000))
    return RetrievalResult(
        hits=final_hits,
        stats={
            "requested_mode": mode,
            "effective_mode": effective_mode,
            "vector_candidates": len(vector_ranked),
            "keyword_candidates": len(keyword_ranked),
            "fused_candidates": len(fused_hits),
            "rerank_applied": rerank_applied,
            "rerank_model": rerank_model_name,
            "rerank_fallback": rerank_fallback,
            "rerank_error": rerank_error,
            "fallback_reason": "; ".join(fallback_reasons) if fallback_reasons else None,
            "score_threshold": threshold,
            "latency_ms": latency_ms,
        },
    )
