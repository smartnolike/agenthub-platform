import logging
import urllib.parse
import uuid
from typing import Any

from fastapi import APIRouter, Depends, File, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db, new_uuid
from app.core.exceptions import AppError
from app.core.storage import get_storage
from app.modules.agents.models import Agent, AgentKnowledgeBinding
from app.modules.billing.service import check_and_enforce_quota
from app.modules.iam.deps import RequestContext, require_role, resolve_scope_and_tenant
from app.modules.knowledge.ingestion import (
    MAX_KB_DOCUMENT_BYTES,
    compute_sha256,
    detect_file_type,
    ingest_document_bytes,
    is_document_outdated,
    refresh_kb_counters,
    schedule_document_ingestion,
    schedule_kb_reindex,
)
from app.modules.knowledge.models import KnowledgeBase, KnowledgeChunk, KnowledgeDocument
from app.modules.knowledge.retrieval import retrieve_from_knowledge_bases
from app.modules.models.models import ModelConfig
from app.modules.runtime.attachments import guess_mime_type, sanitize_attachment_filename

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/knowledge-bases", tags=["Knowledge Base (RAG)"])


class KnowledgeBaseCreate(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    slug: str = Field(min_length=2, max_length=128)
    name: str = Field(min_length=1, max_length=128)
    description: str | None = None
    embedding_model_id: uuid.UUID | None = None
    default_rerank_model_id: uuid.UUID | None = None
    chunk_size: int = Field(default=800, ge=100, le=8000)
    chunk_overlap: int = Field(default=120, ge=0, le=4000)
    default_top_k: int = Field(default=5, ge=1, le=50)
    default_retrieval_mode: str = Field(default="hybrid", pattern="^(hybrid|vector|keyword)$")
    default_score_threshold: float = Field(default=0.0, ge=0.0, le=1.0)


class KnowledgeBaseUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    description: str | None = None
    embedding_model_id: uuid.UUID | None = None
    default_rerank_model_id: uuid.UUID | None = None
    chunk_size: int | None = Field(default=None, ge=100, le=8000)
    chunk_overlap: int | None = Field(default=None, ge=0, le=4000)
    default_top_k: int | None = Field(default=None, ge=1, le=50)
    default_retrieval_mode: str | None = Field(default=None, pattern="^(hybrid|vector|keyword)$")
    default_score_threshold: float | None = Field(default=None, ge=0.0, le=1.0)


class HitTestRequest(BaseModel):
    query: str = Field(min_length=1, max_length=4000)
    top_k: int | None = Field(default=None, ge=1, le=50)
    retrieval_mode: str | None = Field(default=None, pattern="^(hybrid|vector|keyword)$")
    enable_rerank: bool = True
    rerank_model_id: uuid.UUID | None = None
    score_threshold: float | None = Field(default=None, ge=0.0, le=1.0)


async def _get_visible_kb(db: AsyncSession, kb_id: uuid.UUID, ctx: RequestContext) -> KnowledgeBase:
    kb = await db.get(KnowledgeBase, kb_id)
    if not kb or not kb.enabled:
        raise AppError("RESOURCE_NOT_FOUND", "KnowledgeBase not found", 404)
    if kb.scope == "tenant" and kb.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "KnowledgeBase belongs to another tenant", 403)
    return kb


async def _get_writable_kb(db: AsyncSession, kb_id: uuid.UUID, ctx: RequestContext) -> KnowledgeBase:
    kb = await _get_visible_kb(db, kb_id, ctx)
    if kb.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can modify global knowledge bases", 403)
    return kb


async def _validate_model_ref(
    db: AsyncSession,
    model_id: uuid.UUID | None,
    *,
    target_scope: str,
    target_tenant_id: uuid.UUID | None,
    label: str,
) -> ModelConfig | None:
    if model_id is None:
        return None
    m_cfg = await db.get(ModelConfig, model_id)
    if not m_cfg or not m_cfg.enabled:
        raise AppError("RESOURCE_NOT_FOUND", f"{label} not found or disabled", 404)
    if target_scope == "global":
        if m_cfg.scope != "global":
            raise AppError("VALIDATION_ERROR", f"Global KnowledgeBase can only reference global {label}", 422)
    elif m_cfg.scope == "tenant" and m_cfg.tenant_id != target_tenant_id:
        raise AppError("TENANT_FORBIDDEN", f"{label} belongs to another tenant", 403)
    return m_cfg


def _serialize_kb(kb: KnowledgeBase) -> dict[str, Any]:
    return {
        "id": str(kb.id),
        "scope": kb.scope,
        "slug": kb.slug,
        "name": kb.name,
        "description": kb.description,
        "embedding_model_id": str(kb.embedding_model_id) if kb.embedding_model_id else None,
        "default_rerank_model_id": str(kb.default_rerank_model_id) if kb.default_rerank_model_id else None,
        "chunk_size": kb.chunk_size,
        "chunk_overlap": kb.chunk_overlap,
        "default_top_k": kb.default_top_k,
        "default_retrieval_mode": kb.default_retrieval_mode,
        "default_score_threshold": float(kb.default_score_threshold),
        "document_count": kb.document_count,
        "chunk_count": kb.chunk_count,
        "enabled": kb.enabled,
        "created_at": kb.created_at,
        "updated_at": kb.updated_at,
    }


def _serialize_doc(doc: KnowledgeDocument, kb: KnowledgeBase | None = None) -> dict[str, Any]:
    return {
        "id": str(doc.id),
        "kb_id": str(doc.kb_id),
        "filename": doc.filename,
        "file_type": doc.file_type,
        "mime_type": doc.mime_type,
        "size_bytes": doc.size_bytes,
        "content_sha256": doc.content_sha256,
        "status": doc.status,
        "error_message": doc.error_message,
        "chunk_count": doc.chunk_count,
        "char_count": doc.char_count,
        "embedding_model_id": str(doc.embedding_model_id) if doc.embedding_model_id else None,
        "is_outdated": is_document_outdated(kb, doc) if kb is not None else False,
        "metadata": doc.metadata_ or {},
        "created_at": doc.created_at,
        "updated_at": doc.updated_at,
    }


def _escape_ilike(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("")
async def list_knowledge_bases(
    q: str | None = None,
    scope: str | None = None,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(KnowledgeBase).where(
        KnowledgeBase.enabled.is_(True),
        or_(KnowledgeBase.scope == "global", KnowledgeBase.tenant_id == ctx.tenant_id),
    )
    if scope in ("global", "tenant"):
        stmt = stmt.where(KnowledgeBase.scope == scope)
    if q and q.strip():
        like = f"%{_escape_ilike(q.strip())}%"
        stmt = stmt.where(
            or_(
                KnowledgeBase.name.ilike(like, escape="\\"),
                KnowledgeBase.slug.ilike(like, escape="\\"),
                KnowledgeBase.description.ilike(like, escape="\\"),
            )
        )
    stmt = stmt.order_by(KnowledgeBase.updated_at.desc())
    rows = (await db.execute(stmt)).scalars().all()
    return {"items": [_serialize_kb(kb) for kb in rows]}


@router.post("", status_code=201)
async def create_knowledge_base(
    body: KnowledgeBaseCreate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    if body.chunk_overlap >= body.chunk_size:
        raise AppError("VALIDATION_ERROR", "chunk_overlap must be smaller than chunk_size", 422)
    scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)

    # Check slug uniqueness within scope/tenant
    dup_stmt = select(KnowledgeBase).where(
        KnowledgeBase.enabled.is_(True),
        KnowledgeBase.scope == scope,
        KnowledgeBase.slug == body.slug.strip(),
    )
    if scope == "tenant":
        dup_stmt = dup_stmt.where(KnowledgeBase.tenant_id == tenant_id)
    if (await db.execute(dup_stmt)).scalar_one_or_none():
        raise AppError("CONFLICT", f"KnowledgeBase with slug '{body.slug}' already exists in this scope", 409)

    await _validate_model_ref(
        db,
        body.embedding_model_id,
        target_scope=scope,
        target_tenant_id=tenant_id,
        label="Embedding ModelConfig",
    )
    await _validate_model_ref(
        db,
        body.default_rerank_model_id,
        target_scope=scope,
        target_tenant_id=tenant_id,
        label="Rerank ModelConfig",
    )

    kb = KnowledgeBase(
        scope=scope,
        tenant_id=tenant_id,
        slug=body.slug.strip(),
        name=body.name.strip(),
        description=body.description,
        embedding_model_id=body.embedding_model_id,
        default_rerank_model_id=body.default_rerank_model_id,
        chunk_size=body.chunk_size,
        chunk_overlap=body.chunk_overlap,
        default_top_k=body.default_top_k,
        default_retrieval_mode=body.default_retrieval_mode,
        default_score_threshold=body.default_score_threshold,
        created_by=ctx.user_id,
    )
    db.add(kb)
    await db.commit()
    return _serialize_kb(kb)


@router.get("/{kb_id}")
async def get_knowledge_base(
    kb_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_visible_kb(db, kb_id, ctx)
    bound_rows = (
        await db.execute(
            select(Agent.id, Agent.name, Agent.slug, Agent.scope)
            .join(AgentKnowledgeBinding, AgentKnowledgeBinding.agent_id == Agent.id)
            .where(
                AgentKnowledgeBinding.kb_id == kb.id,
                AgentKnowledgeBinding.enabled.is_(True),
                Agent.status != "archived",
                or_(Agent.scope == "global", Agent.tenant_id == ctx.tenant_id),
            )
        )
    ).all()
    docs = (await db.execute(select(KnowledgeDocument).where(KnowledgeDocument.kb_id == kb.id))).scalars().all()
    outdated_count = sum(1 for d in docs if is_document_outdated(kb, d))
    processing_count = sum(1 for d in docs if d.status in ("pending", "processing"))

    data = _serialize_kb(kb)
    data["outdated_document_count"] = outdated_count
    data["processing_document_count"] = processing_count
    data["bound_agents"] = [
        {"id": str(r[0]), "name": r[1], "slug": r[2], "scope": r[3]} for r in bound_rows
    ]
    return data


@router.patch("/{kb_id}")
async def update_knowledge_base(
    kb_id: uuid.UUID,
    body: KnowledgeBaseUpdate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_writable_kb(db, kb_id, ctx)
    updates = body.model_dump(exclude_unset=True)

    eff_size = updates.get("chunk_size", kb.chunk_size)
    eff_overlap = updates.get("chunk_overlap", kb.chunk_overlap)
    if eff_overlap >= eff_size:
        raise AppError("VALIDATION_ERROR", "chunk_overlap must be smaller than chunk_size", 422)

    if "embedding_model_id" in updates:
        await _validate_model_ref(
            db,
            updates["embedding_model_id"],
            target_scope=kb.scope,
            target_tenant_id=kb.tenant_id,
            label="Embedding ModelConfig",
        )
    if "default_rerank_model_id" in updates:
        await _validate_model_ref(
            db,
            updates["default_rerank_model_id"],
            target_scope=kb.scope,
            target_tenant_id=kb.tenant_id,
            label="Rerank ModelConfig",
        )

    for field, val in updates.items():
        setattr(kb, field, val)
    await db.commit()
    return _serialize_kb(kb)


@router.delete("/{kb_id}")
async def delete_knowledge_base(
    kb_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_writable_kb(db, kb_id, ctx)
    kb.enabled = False
    await db.commit()
    return {"status": "deleted"}


@router.get("/{kb_id}/documents")
async def list_documents(
    kb_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_visible_kb(db, kb_id, ctx)
    rows = (
        await db.execute(
            select(KnowledgeDocument)
            .where(KnowledgeDocument.kb_id == kb.id)
            .order_by(KnowledgeDocument.created_at.desc())
        )
    ).scalars().all()
    return {"items": [_serialize_doc(d, kb) for d in rows]}


@router.post("/{kb_id}/documents/upload", status_code=201)
async def upload_document(
    kb_id: uuid.UUID,
    file: UploadFile = File(...),
    async_mode: bool = False,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_writable_kb(db, kb_id, ctx)
    raw = await file.read(MAX_KB_DOCUMENT_BYTES + 1)
    if not raw:
        raise AppError("VALIDATION_ERROR", "Uploaded document is empty", 422)
    if len(raw) > MAX_KB_DOCUMENT_BYTES:
        raise AppError("VALIDATION_ERROR", "Document exceeds 25 MB limit", 413)

    filename = sanitize_attachment_filename(file.filename)
    mime_type = guess_mime_type(filename, file.content_type)
    file_type = detect_file_type(filename, mime_type)
    sha256 = compute_sha256(raw)

    # Deduplicate identical document content within the same KnowledgeBase
    existing_doc = (
        await db.execute(
            select(KnowledgeDocument).where(
                KnowledgeDocument.kb_id == kb.id,
                KnowledgeDocument.content_sha256 == sha256,
                KnowledgeDocument.status != "failed",
            )
        )
    ).scalars().first()
    if existing_doc is not None:
        raise AppError(
            "CONFLICT",
            f"Identical document content already exists in this knowledge base: '{existing_doc.filename}'",
            409,
        )

    effective_tenant_id = kb.tenant_id if kb.scope == "tenant" else ctx.tenant_id
    if kb.embedding_model_id and ctx.tenant_id:
        await check_and_enforce_quota(db, ctx.tenant_id)

    doc_id = new_uuid()
    scope_prefix = str(kb.tenant_id) if kb.tenant_id else "global"
    storage_uri = await get_storage().put_bytes(
        f"kb/{scope_prefix}/{kb.id}/{doc_id}_{filename}",
        raw,
    )
    doc = KnowledgeDocument(
        id=doc_id,
        kb_id=kb.id,
        tenant_id=kb.tenant_id,
        filename=filename,
        file_type=file_type,
        mime_type=mime_type,
        size_bytes=len(raw),
        storage_uri=storage_uri,
        content_sha256=sha256,
        status="pending",
        created_by=ctx.user_id,
    )
    db.add(doc)
    await db.flush()
    await refresh_kb_counters(db, kb)

    if async_mode:
        await db.commit()
        schedule_document_ingestion(
            kb.id,
            doc.id,
            effective_tenant_id=effective_tenant_id,
            billing_tenant_id=ctx.tenant_id,
            user_id=ctx.user_id,
        )
        return _serialize_doc(doc, kb)

    await ingest_document_bytes(
        db,
        kb,
        doc,
        raw,
        effective_tenant_id=effective_tenant_id,
        billing_tenant_id=ctx.tenant_id,
        user_id=ctx.user_id,
    )
    return _serialize_doc(doc, kb)


@router.get("/{kb_id}/documents/{doc_id}/download")
async def download_document(
    kb_id: uuid.UUID,
    doc_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_visible_kb(db, kb_id, ctx)
    doc = await db.get(KnowledgeDocument, doc_id)
    if not doc or doc.kb_id != kb.id:
        raise AppError("RESOURCE_NOT_FOUND", "KnowledgeDocument not found", 404)
    try:
        raw = await get_storage().get_bytes(doc.storage_uri)
    except Exception as exc:
        raise AppError("RESOURCE_NOT_FOUND", f"Original document file missing in storage: {exc}", 404) from exc

    ascii_name = "".join(ch if (32 <= ord(ch) < 127 and ch not in '"\\') else "_" for ch in doc.filename) or "document"
    encoded_name = urllib.parse.quote(doc.filename, safe="")
    return Response(
        content=raw,
        media_type=doc.mime_type or "application/octet-stream",
        headers={
            "Content-Disposition": f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{encoded_name}',
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/{kb_id}/documents/{doc_id}/reindex")
async def reindex_document(
    kb_id: uuid.UUID,
    doc_id: uuid.UUID,
    async_mode: bool = False,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_writable_kb(db, kb_id, ctx)
    doc = await db.get(KnowledgeDocument, doc_id)
    if not doc or doc.kb_id != kb.id:
        raise AppError("RESOURCE_NOT_FOUND", "KnowledgeDocument not found", 404)

    effective_tenant_id = kb.tenant_id if kb.scope == "tenant" else ctx.tenant_id
    if kb.embedding_model_id and ctx.tenant_id:
        await check_and_enforce_quota(db, ctx.tenant_id)

    if async_mode:
        if not await get_storage().exists(doc.storage_uri):
            raise AppError("RESOURCE_NOT_FOUND", "Original document file missing in storage", 404)
        doc.status = "pending"
        doc.error_message = None
        await db.commit()
        schedule_document_ingestion(
            kb.id,
            doc.id,
            effective_tenant_id=effective_tenant_id,
            billing_tenant_id=ctx.tenant_id,
            user_id=ctx.user_id,
        )
        return _serialize_doc(doc, kb)

    try:
        raw = await get_storage().get_bytes(doc.storage_uri)
    except Exception as exc:
        raise AppError("RESOURCE_NOT_FOUND", f"Original document file missing in storage: {exc}", 404) from exc

    await ingest_document_bytes(
        db,
        kb,
        doc,
        raw,
        effective_tenant_id=effective_tenant_id,
        billing_tenant_id=ctx.tenant_id,
        user_id=ctx.user_id,
    )
    return _serialize_doc(doc, kb)


@router.post("/{kb_id}/reindex")
async def reindex_knowledge_base(
    kb_id: uuid.UUID,
    async_mode: bool = False,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_writable_kb(db, kb_id, ctx)
    if kb.embedding_model_id and ctx.tenant_id:
        await check_and_enforce_quota(db, ctx.tenant_id)
    docs = (
        await db.execute(
            select(KnowledgeDocument).where(KnowledgeDocument.kb_id == kb.id).order_by(KnowledgeDocument.created_at.asc())
        )
    ).scalars().all()
    effective_tenant_id = kb.tenant_id if kb.scope == "tenant" else ctx.tenant_id

    if async_mode:
        doc_ids = [d.id for d in docs]
        for d in docs:
            d.status = "pending"
            d.error_message = None
        await db.commit()
        if doc_ids:
            schedule_kb_reindex(
                kb.id,
                doc_ids,
                effective_tenant_id=effective_tenant_id,
                billing_tenant_id=ctx.tenant_id,
                user_id=ctx.user_id,
            )
        return {
            "kb_id": str(kb.id),
            "status": "scheduled",
            "total": len(doc_ids),
            "ready": 0,
            "failed": 0,
            "chunk_count": kb.chunk_count,
        }

    ready = 0
    failed = 0
    storage = get_storage()
    for doc in docs:
        try:
            raw = await storage.get_bytes(doc.storage_uri)
            await ingest_document_bytes(
                db,
                kb,
                doc,
                raw,
                effective_tenant_id=effective_tenant_id,
                billing_tenant_id=ctx.tenant_id,
                user_id=ctx.user_id,
            )
            if doc.status == "ready":
                ready += 1
            else:
                failed += 1
        except Exception as exc:
            doc.status = "failed"
            doc.error_message = str(exc)[:1000]
            await db.commit()
            failed += 1

    return {
        "kb_id": str(kb.id),
        "total": len(docs),
        "ready": ready,
        "failed": failed,
        "chunk_count": kb.chunk_count,
    }


@router.delete("/{kb_id}/documents/{doc_id}")
async def delete_document(
    kb_id: uuid.UUID,
    doc_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_writable_kb(db, kb_id, ctx)
    doc = await db.get(KnowledgeDocument, doc_id)
    if not doc or doc.kb_id != kb.id:
        raise AppError("RESOURCE_NOT_FOUND", "KnowledgeDocument not found", 404)
    storage_uri = doc.storage_uri
    await db.execute(delete(KnowledgeChunk).where(KnowledgeChunk.document_id == doc.id))
    await db.delete(doc)
    await db.flush()
    await refresh_kb_counters(db, kb)
    await db.commit()
    try:
        await get_storage().delete(storage_uri)
    except Exception as exc:
        logger.warning("Failed to delete object storage file '%s' for removed doc %s: %s", storage_uri, doc_id, exc)
    return {"status": "deleted", "document_count": kb.document_count, "chunk_count": kb.chunk_count}


@router.get("/{kb_id}/documents/{doc_id}/chunks")
async def list_document_chunks(
    kb_id: uuid.UUID,
    doc_id: uuid.UUID,
    offset: int = 0,
    limit: int = 50,
    q: str | None = None,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_visible_kb(db, kb_id, ctx)
    doc = await db.get(KnowledgeDocument, doc_id)
    if not doc or doc.kb_id != kb.id:
        raise AppError("RESOURCE_NOT_FOUND", "KnowledgeDocument not found", 404)

    offset = max(0, offset)
    limit = max(1, min(200, limit))
    base_cond = [KnowledgeChunk.kb_id == kb.id, KnowledgeChunk.document_id == doc.id]
    if q and q.strip():
        base_cond.append(KnowledgeChunk.content.ilike(f"%{_escape_ilike(q.strip())}%", escape="\\"))

    total = (await db.execute(select(func.count(KnowledgeChunk.id)).where(*base_cond))).scalar_one()
    rows = (
        await db.execute(
            select(KnowledgeChunk)
            .where(*base_cond)
            .order_by(KnowledgeChunk.chunk_index.asc())
            .offset(offset)
            .limit(limit)
        )
    ).scalars().all()

    return {
        "document": _serialize_doc(doc),
        "total": int(total or 0),
        "offset": offset,
        "limit": limit,
        "items": [
            {
                "id": str(c.id),
                "chunk_index": c.chunk_index,
                "content": c.content,
                "char_count": c.char_count,
                "token_estimate": c.token_estimate,
                "has_embedding": c.embedding is not None,
                "embedding_dim": c.embedding_dim,
                "metadata": c.metadata_ or {},
                "created_at": c.created_at,
            }
            for c in rows
        ],
    }


@router.post("/{kb_id}/hit-test")
async def hit_test_knowledge_base(
    kb_id: uuid.UUID,
    body: HitTestRequest,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    kb = await _get_visible_kb(db, kb_id, ctx)
    effective_kb_tenant = kb.tenant_id if kb.scope == "tenant" else ctx.tenant_id

    if body.enable_rerank and body.rerank_model_id is not None:
        # Explicitly requested rerank model must be valid and accessible to caller
        await _validate_model_ref(
            db,
            body.rerank_model_id,
            target_scope="tenant" if ctx.tenant_id else "global",
            target_tenant_id=ctx.tenant_id,
            label="Rerank ModelConfig",
        )
        rerank_id = body.rerank_model_id
        rerank_tenant_id = ctx.tenant_id
    else:
        # KB default rerank model (if stale/disabled, retrieve_from_knowledge_bases gracefully falls back to RRF)
        rerank_id = kb.default_rerank_model_id
        rerank_tenant_id = effective_kb_tenant

    if ctx.tenant_id and (kb.embedding_model_id or (body.enable_rerank and rerank_id)):
        await check_and_enforce_quota(db, ctx.tenant_id)

    result = await retrieve_from_knowledge_bases(
        db,
        kbs=[kb],
        tenant_id=effective_kb_tenant,
        query=body.query,
        top_k=body.top_k if body.top_k is not None else kb.default_top_k,
        retrieval_mode=body.retrieval_mode or kb.default_retrieval_mode,
        enable_rerank=body.enable_rerank,
        rerank_model_id=rerank_id,
        rerank_tenant_id=rerank_tenant_id,
        score_threshold=(
            body.score_threshold if body.score_threshold is not None else float(kb.default_score_threshold or 0.0)
        ),
        billing_tenant_id=ctx.tenant_id,
        user_id=ctx.user_id,
    )
    return result.to_dict()
