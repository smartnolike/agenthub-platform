import asyncio
import io
import uuid
from typing import Any

import httpx
import pytest
from docx import Document
from openpyxl import Workbook

from app.modules.knowledge.ingestion import chunk_text, detect_file_type, parse_document_bytes
from app.modules.models.spi import OpenAICompatibleAdapter, RerankHttpAdapter, VertexAIAdapter


def _build_minimal_pdf(text: str) -> bytes:
    """Create a valid single-page PDF containing ASCII text extractable by pypdf."""
    escaped = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT /F1 12 Tf 72 720 Td ({escaped}) Tj ET".encode("latin-1")
    objects = [
        b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
        b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
        b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
        f"4 0 obj << /Length {len(stream)} >> stream\n".encode("latin-1") + stream + b"\nendstream endobj\n",
        b"5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
    ]
    buf = io.BytesIO()
    buf.write(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(buf.tell())
        buf.write(obj)
    xref_pos = buf.tell()
    buf.write(f"xref\n0 {len(objects) + 1}\n".encode("latin-1"))
    buf.write(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        buf.write(f"{off:010d} 00000 n \n".encode("latin-1"))
    buf.write(f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("latin-1"))
    return buf.getvalue()


def test_ingestion_parsers_and_chunker():
    # PDF
    pdf_bytes = _build_minimal_pdf("Enterprise Security Policy 2026 Zero Trust")
    pdf_txt, pdf_meta = parse_document_bytes("sec.pdf", "pdf", pdf_bytes)
    assert "Enterprise Security Policy 2026" in pdf_txt
    assert pdf_meta["pages"] == 1

    # DOCX
    doc_buf = io.BytesIO()
    doc = Document()
    doc.add_heading("Leave Policy", level=1)
    doc.add_paragraph("Employees receive 15 days of annual leave.")
    tbl = doc.add_table(rows=2, cols=2)
    tbl.rows[0].cells[0].text = "Type"
    tbl.rows[0].cells[1].text = "Days"
    tbl.rows[1].cells[0].text = "Annual"
    tbl.rows[1].cells[1].text = "15"
    doc.save(doc_buf)
    docx_txt, docx_meta = parse_document_bytes("hr.docx", "docx", doc_buf.getvalue())
    assert "# Leave Policy" in docx_txt
    assert "Annual | 15" in docx_txt
    assert docx_meta["tables"] == 1

    # XLSX
    xl_buf = io.BytesIO()
    wb = Workbook()
    ws = wb.active
    ws.title = "SLA"
    ws.append(["Tier", "Response"])
    ws.append(["P0", "15m"])
    wb.save(xl_buf)
    xl_txt, xl_meta = parse_document_bytes("sla.xlsx", "xlsx", xl_buf.getvalue())
    assert "[Sheet: SLA]" in xl_txt
    assert "P0\t15m" in xl_txt
    assert xl_meta["sheets"] == ["SLA"]

    # Markdown chunking with overlap & section tracking
    long_md = "# Chapter One\n\n" + ("Alpha paragraph with details about Kubernetes clusters. " * 20) + "\n\n## Chapter Two\n\n" + ("Beta paragraph about billing quotas. " * 20)
    chunks = chunk_text(long_md, chunk_size=300, chunk_overlap=60, filename="guide.md", file_type="md")
    assert len(chunks) >= 3
    assert chunks[0].metadata["section"] == "Chapter One"
    assert any(c.metadata.get("section") == "Chapter Two" for c in chunks)
    # Overlap check: non-empty chunks with reasonable size
    assert all(0 < c.char_count <= 320 for c in chunks)

    # Unsupported extension rejected
    with pytest.raises(Exception) as exc_info:
        detect_file_type("malware.exe", "application/octet-stream")
    assert "Unsupported document format" in str(exc_info.value)


@pytest.mark.asyncio
async def test_model_adapters_embed_and_rerank_protocols(monkeypatch):
    captured: list[dict[str, Any]] = []

    class _FakeResponse:
        def __init__(self, status_code: int, body: Any):
            self.status_code = status_code
            self._body = body
            self.text = str(body)

        def json(self):
            return self._body

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url: str, headers=None, json=None):
            captured.append({"url": url, "headers": headers, "json": json})
            if url.endswith("/embeddings"):
                return _FakeResponse(
                    200,
                    {
                        "data": [
                            {"index": 1, "embedding": [0.0, 1.0]},
                            {"index": 0, "embedding": [1.0, 0.0]},
                        ]
                    },
                )
            if url.endswith("/rerank") and "tei.local" in url:
                # TEI top-level list response format
                return _FakeResponse(200, [{"index": 1, "score": 0.92}, {"index": 0, "score": 0.21}])
            if url.endswith("/rerank"):
                # Cohere / Jina / SiliconFlow / vLLM format
                return _FakeResponse(
                    200,
                    {"results": [{"index": 1, "relevance_score": 0.95}, {"index": 0, "relevance_score": 0.15}]},
                )
            if ":predict" in url:
                return _FakeResponse(200, {"predictions": [{"embeddings": {"values": [0.5, 0.5]}}]})
            if ":rank" in url:
                return _FakeResponse(
                    200,
                    {"records": [{"id": "1", "score": 0.89}, {"id": "0", "score": 0.31}]},
                )
            return _FakeResponse(404, {"error": "not found"})

    monkeypatch.setattr(httpx, "AsyncClient", _FakeAsyncClient)

    # 1. OpenAI-compatible embed + standard /rerank
    oai = OpenAICompatibleAdapter()
    vecs = await oai.embed(
        texts=["doc a", "doc b"],
        model_id="text-embedding-3-small",
        base_url="https://api.openai.com/v1",
        secret={"api_key": "sk-test"},
        default_params={"dimensions": 2},
        extra_headers={},
        extra_config={"_allow_internal": True},
    )
    assert vecs == [[1.0, 0.0], [0.0, 1.0]]  # Properly sorted by index!

    rr = await oai.rerank(
        query="q",
        documents=["d0", "d1"],
        model_id="BAAI/bge-reranker-v2-m3",
        base_url="https://api.siliconflow.cn/v1",
        secret={"api_key": "sk-sf"},
        default_params={},
        extra_headers={},
        extra_config={"_allow_internal": True},
        top_n=2,
    )
    assert rr[0] == {"index": 1, "score": 0.95}

    # 2. Dedicated RerankHttpAdapter (TEI list response)
    rr_http = RerankHttpAdapter()
    tei_rr = await rr_http.rerank(
        query="q",
        documents=["d0", "d1"],
        model_id="bge-reranker",
        base_url="https://tei.local/rerank",
        secret={},
        default_params={},
        extra_headers={},
        extra_config={"_allow_internal": True},
    )
    assert tei_rr[0] == {"index": 1, "score": 0.92}

    # 3. Vertex AI Embed & Discovery Engine Ranking API + tenant ADC guard
    vx = VertexAIAdapter()
    with pytest.raises(Exception) as adc_exc:
        await vx.rerank(
            query="q",
            documents=["d0"],
            model_id="semantic-ranker-default@latest",
            base_url=None,
            secret={},
            default_params={},
            extra_headers={},
            extra_config={"project_id": "gcp-proj", "_allow_adc": False},
        )
    assert "Service Account JSON" in str(adc_exc.value)

    async def _fake_token(self, secret, extra_config):
        return "ya29.fake-token"

    monkeypatch.setattr(VertexAIAdapter, "_get_access_token", _fake_token)
    vx_vecs = await vx.embed(
        texts=["hello"],
        model_id="text-embedding-004",
        base_url=None,
        secret={},
        default_params={},
        extra_headers={},
        extra_config={"project_id": "gcp-proj", "location": "us-central1"},
        task_type="RETRIEVAL_QUERY",
    )
    assert vx_vecs == [[0.5, 0.5]]

    vx_rr = await vx.rerank(
        query="policy",
        documents=["irrelevant", "exact policy match"],
        model_id="semantic-ranker-default@latest",
        base_url=None,
        secret={},
        default_params={},
        extra_headers={},
        extra_config={"project_id": "gcp-proj", "ranking_location": "global"},
        top_n=2,
    )
    assert vx_rr[0] == {"index": 1, "score": 0.89}
    assert any("discoveryengine.googleapis.com/v1/projects/gcp-proj/locations/global/rankingConfigs/default_ranking_config:rank" in c["url"] for c in captured)


@pytest.mark.asyncio
async def test_knowledge_base_e2e_rag_rerank_fallback_and_isolation(tmp_path, monkeypatch):
    db_file = tmp_path / "test_kb_rag.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_PATH", str(tmp_path / "storage"))
    monkeypatch.setenv("APP_ENV", "development")

    from app.core import config, database, storage

    config.get_settings.cache_clear()
    database._engine = None
    database._session_factory = None
    storage._storage = None

    from app.main import create_app

    app = create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Admin login + create 2 tenants + users
            admin_tok = (
                await client.post(
                    "/api/v1/auth/login",
                    json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
                )
            ).json()["access_token"]
            admin_auth = {"Authorization": f"Bearer {admin_tok}"}

            ta = (await client.post("/api/v1/tenants", headers=admin_auth, json={"slug": "acme", "name": "Acme"})).json()
            tb = (await client.post("/api/v1/tenants", headers=admin_auth, json={"slug": "beta", "name": "Beta"})).json()
            ta_id, tb_id = ta["id"], tb["id"]

            await client.post(
                "/api/v1/users",
                headers=admin_auth,
                json={
                    "email": "alice@acme.local",
                    "display_name": "Alice",
                    "password": "Password123!",
                    "memberships": [{"tenant_id": ta_id, "role": "tenant_admin"}],
                },
            )
            await client.post(
                "/api/v1/users",
                headers=admin_auth,
                json={
                    "email": "charlie@acme.local",
                    "display_name": "Charlie",
                    "password": "Password123!",
                    "memberships": [{"tenant_id": ta_id, "role": "member"}],
                },
            )
            await client.post(
                "/api/v1/users",
                headers=admin_auth,
                json={
                    "email": "bob@beta.local",
                    "display_name": "Bob",
                    "password": "Password123!",
                    "memberships": [{"tenant_id": tb_id, "role": "developer"}],
                },
            )

            alice_tok = (await client.post("/api/v1/auth/login", json={"email": "alice@acme.local", "password": "Password123!"})).json()["access_token"]
            charlie_tok = (await client.post("/api/v1/auth/login", json={"email": "charlie@acme.local", "password": "Password123!"})).json()["access_token"]
            bob_tok = (await client.post("/api/v1/auth/login", json={"email": "bob@beta.local", "password": "Password123!"})).json()["access_token"]

            admin_ta_h = {**admin_auth, "X-Tenant-ID": ta_id}
            alice_h = {"Authorization": f"Bearer {alice_tok}", "X-Tenant-ID": ta_id}
            charlie_h = {"Authorization": f"Bearer {charlie_tok}", "X-Tenant-ID": ta_id}
            bob_h = {"Authorization": f"Bearer {bob_tok}", "X-Tenant-ID": tb_id}

            # 1. Global KB created by platform_admin; non-admin cannot write
            g_kb = await client.post(
                "/api/v1/knowledge-bases",
                headers=admin_ta_h,
                json={"scope": "global", "slug": "corp-handbook", "name": "Corp Handbook"},
            )
            assert g_kb.status_code == 201
            g_kb_id = g_kb.json()["id"]

            assert (await client.post("/api/v1/knowledge-bases", headers=alice_h, json={"scope": "global", "slug": "bad", "name": "Bad"})).status_code == 403
            assert (await client.patch(f"/api/v1/knowledge-bases/{g_kb_id}", headers=alice_h, json={"name": "Hacked"})).status_code == 403
            assert (await client.delete(f"/api/v1/knowledge-bases/{g_kb_id}", headers=alice_h)).status_code == 403
            assert (
                await client.post(
                    f"/api/v1/knowledge-bases/{g_kb_id}/documents/upload",
                    headers=alice_h,
                    files={"file": ("x.txt", b"hello", "text/plain")},
                )
            ).status_code == 403
            # Both tenants can see global KB
            assert any(x["id"] == g_kb_id for x in (await client.get("/api/v1/knowledge-bases", headers=bob_h)).json()["items"])

            # 2. Tenant KB CRUD & validation + RBAC
            # Member cannot create KB
            assert (
                await client.post(
                    "/api/v1/knowledge-bases",
                    headers=charlie_h,
                    json={"scope": "tenant", "slug": "member-kb", "name": "Nope"},
                )
            ).status_code == 403
            # Invalid overlap >= chunk_size
            assert (
                await client.post(
                    "/api/v1/knowledge-bases",
                    headers=alice_h,
                    json={"scope": "tenant", "slug": "bad-ov", "name": "Bad", "chunk_size": 200, "chunk_overlap": 200},
                )
            ).status_code == 422

            t_kb_resp = await client.post(
                "/api/v1/knowledge-bases",
                headers=alice_h,
                json={
                    "scope": "tenant",
                    "slug": "finance-rag",
                    "name": "Finance & HR Docs",
                    "description": "Internal reimbursement and travel rules",
                    "chunk_size": 400,
                    "chunk_overlap": 50,
                },
            )
            assert t_kb_resp.status_code == 201
            kb_id = t_kb_resp.json()["id"]

            # Duplicate slug -> 409
            assert (
                await client.post(
                    "/api/v1/knowledge-bases",
                    headers=alice_h,
                    json={"scope": "tenant", "slug": "finance-rag", "name": "Dup"},
                )
            ).status_code == 409

            # Cross-tenant isolation: Bob cannot read, upload, or hit-test Alice's KB
            assert (await client.get(f"/api/v1/knowledge-bases/{kb_id}", headers=bob_h)).status_code == 403
            assert (
                await client.post(
                    f"/api/v1/knowledge-bases/{kb_id}/hit-test",
                    headers=bob_h,
                    json={"query": "reimbursement"},
                )
            ).status_code == 403

            # 3. Document uploads: empty & unsupported rejected; MD, TXT, DOCX, XLSX, PDF succeed
            assert (
                await client.post(
                    f"/api/v1/knowledge-bases/{kb_id}/documents/upload",
                    headers=alice_h,
                    files={"file": ("empty.txt", b"", "text/plain")},
                )
            ).status_code == 422
            assert (
                await client.post(
                    f"/api/v1/knowledge-bases/{kb_id}/documents/upload",
                    headers=alice_h,
                    files={"file": ("bin.exe", b"MZ...", "application/octet-stream")},
                )
            ).status_code == 422

            md_content = (
                "# 差旅报销规范\n\n"
                "员工出差住宿标准：一线城市每晚最高报销 800 元，二线城市每晚 500 元。\n"
                "餐饮补贴每天固定 150 元，无需发票。\n\n"
                "# 年假审批流程\n\n"
                "正式员工每年享有 15 天带薪年假，超过 3 天需直属主管和部门总监二级审批。"
            ).encode()
            up_md = await client.post(
                f"/api/v1/knowledge-bases/{kb_id}/documents/upload",
                headers=alice_h,
                files={"file": ("travel_policy.md", md_content, "text/markdown")},
            )
            assert up_md.status_code == 201
            doc_md = up_md.json()
            assert doc_md["status"] == "ready"
            assert doc_md["chunk_count"] >= 1
            assert doc_md["metadata"]["vector_indexed"] is False

            up_pdf = await client.post(
                f"/api/v1/knowledge-bases/{kb_id}/documents/upload",
                headers=alice_h,
                files={"file": ("security.pdf", _build_minimal_pdf("Rotate production API keys every 90 days"), "application/pdf")},
            )
            assert up_pdf.status_code == 201
            assert up_pdf.json()["status"] == "ready"

            # Chunk inspector (member Charlie can read!)
            chunks_resp = await client.get(
                f"/api/v1/knowledge-bases/{kb_id}/documents/{doc_md['id']}/chunks?q=报销",
                headers=charlie_h,
            )
            assert chunks_resp.status_code == 200
            assert chunks_resp.json()["total"] >= 1
            assert chunks_resp.json()["items"][0]["has_embedding"] is False

            # 4. Hit Testing WITHOUT embedding model -> automatic keyword fallback!
            ht_kw = await client.post(
                f"/api/v1/knowledge-bases/{kb_id}/hit-test",
                headers=charlie_h,
                json={"query": "一线城市住宿报销标准", "retrieval_mode": "hybrid", "enable_rerank": False},
            )
            assert ht_kw.status_code == 200
            kw_data = ht_kw.json()
            assert kw_data["stats"]["effective_mode"] == "keyword"
            assert "no_embedding_model" in (kw_data["stats"]["fallback_reason"] or "")
            assert len(kw_data["hits"]) >= 1
            assert "800" in kw_data["hits"][0]["content"]

            # 5. Configure Embedding & Rerank models in Model Gateway + Reindex KB
            emb_prov = (
                await client.post(
                    "/api/v1/models/providers",
                    headers=alice_h,
                    json={
                        "scope": "tenant",
                        "name": "Local Embed",
                        "provider_type": "openai_compatible",
                        "base_url": "https://embed.example.com/v1",
                    },
                )
            ).json()
            emb_model = (
                await client.post(
                    "/api/v1/models/configs",
                    headers=alice_h,
                    json={
                        "scope": "tenant",
                        "provider_id": emb_prov["id"],
                        "alias": "emb-default",
                        "model_id": "text-embedding-3-small",
                        "display_name": "Text Embedding 3 Small",
                        "capabilities": ["embedding"],
                    },
                )
            ).json()

            rr_prov = (
                await client.post(
                    "/api/v1/models/providers",
                    headers=alice_h,
                    json={
                        "scope": "tenant",
                        "name": "SiliconFlow Rerank",
                        "provider_type": "rerank_http",
                        "base_url": "https://api.siliconflow.cn/v1/rerank",
                    },
                )
            ).json()
            rr_model = (
                await client.post(
                    "/api/v1/models/configs",
                    headers=alice_h,
                    json={
                        "scope": "tenant",
                        "provider_id": rr_prov["id"],
                        "alias": "bge-rerank",
                        "model_id": "BAAI/bge-reranker-v2-m3",
                        "display_name": "BGE Reranker v2 M3",
                        "capabilities": ["rerank"],
                    },
                )
            ).json()

            # Verify /models/resolved?capability=...
            emb_list = (await client.get("/api/v1/models/resolved?capability=embedding", headers=alice_h)).json()["items"]
            rr_list = (await client.get("/api/v1/models/resolved?capability=rerank", headers=alice_h)).json()["items"]
            assert any(m["id"] == emb_model["id"] for m in emb_list)
            assert all("embedding" in m["capabilities"] for m in emb_list)
            assert any(m["id"] == rr_model["id"] for m in rr_list)

            # Bind embedding + default rerank to KB
            patch_kb = await client.patch(
                f"/api/v1/knowledge-bases/{kb_id}",
                headers=alice_h,
                json={"embedding_model_id": emb_model["id"], "default_rerank_model_id": rr_model["id"]},
            )
            assert patch_kb.status_code == 200

            # Mock deterministic embedding & rerank functions
            def _fake_vec(t: str) -> list[float]:
                low = t.lower()
                return [
                    1.0 if ("报销" in t or "住宿" in t or "travel" in low) else 0.05,
                    1.0 if ("api" in low or "rotate" in low or "security" in low) else 0.05,
                    1.0 if ("年假" in t or "leave" in low) else 0.05,
                    0.1,
                ]

            async def _mock_embed(self, texts, *args, **kwargs):
                return [_fake_vec(t) for t in texts]

            rerank_state = {"mode": "flip"}

            async def _mock_rerank(self, query, documents, *args, **kwargs):
                if rerank_state["mode"] == "fail":
                    raise RuntimeError("Rerank service timed out")
                # Intentionally give highest rerank score to whichever doc mentions "Rotate production API keys"
                scored = []
                for idx, d in enumerate(documents):
                    sc = 0.96 if "Rotate production API keys" in d else 0.35
                    scored.append({"index": idx, "score": sc})
                scored.sort(key=lambda x: x["score"], reverse=True)
                return scored

            monkeypatch.setattr(OpenAICompatibleAdapter, "embed", _mock_embed)
            monkeypatch.setattr(RerankHttpAdapter, "rerank", _mock_rerank)

            # Reindex full KB with embedding model
            reidx = await client.post(f"/api/v1/knowledge-bases/{kb_id}/reindex", headers=alice_h)
            assert reidx.status_code == 200
            assert reidx.json()["ready"] == 2
            assert reidx.json()["failed"] == 0

            # Verify chunks now store embeddings
            chunks_after = (
                await client.get(f"/api/v1/knowledge-bases/{kb_id}/documents/{doc_md['id']}/chunks", headers=alice_h)
            ).json()
            assert chunks_after["items"][0]["has_embedding"] is True
            assert chunks_after["items"][0]["embedding_dim"] == 4

            # 6. Hybrid Search (RRF only, rerank disabled)
            ht_rrf = (
                await client.post(
                    f"/api/v1/knowledge-bases/{kb_id}/hit-test",
                    headers=alice_h,
                    json={"query": "住宿报销标准", "retrieval_mode": "hybrid", "enable_rerank": False, "top_k": 5},
                )
            ).json()
            assert ht_rrf["stats"]["effective_mode"] == "hybrid"
            assert ht_rrf["stats"]["rerank_applied"] is False
            assert ht_rrf["hits"][0]["vector_score"] is not None
            assert ht_rrf["hits"][0]["rrf_score"] is not None
            assert ht_rrf["hits"][0]["rerank_score"] is None
            assert "800" in ht_rrf["hits"][0]["content"]

            # 7. Three-Stage Search WITH Rerank + score_threshold
            ht_rerank = (
                await client.post(
                    f"/api/v1/knowledge-bases/{kb_id}/hit-test",
                    headers=alice_h,
                    json={
                        "query": "住宿报销标准",
                        "retrieval_mode": "hybrid",
                        "enable_rerank": True,
                        "score_threshold": 0.5,
                        "top_k": 5,
                    },
                )
            ).json()
            assert ht_rerank["stats"]["rerank_applied"] is True
            assert ht_rerank["stats"]["rerank_fallback"] is False
            assert len(ht_rerank["hits"]) == 1  # Threshold 0.5 filtered out 0.35 hit!
            assert "Rotate production API keys" in ht_rerank["hits"][0]["content"]
            assert ht_rerank["hits"][0]["rerank_score"] == pytest.approx(0.96, abs=1e-4)
            assert ht_rerank["hits"][0]["rrf_score"] is not None

            # 8. Graceful Fallback when Rerank fails/times out
            rerank_state["mode"] = "fail"
            ht_fb = (
                await client.post(
                    f"/api/v1/knowledge-bases/{kb_id}/hit-test",
                    headers=alice_h,
                    json={"query": "住宿报销标准", "retrieval_mode": "hybrid", "enable_rerank": True, "top_k": 5},
                )
            ).json()
            assert ht_fb["stats"]["rerank_applied"] is False
            assert ht_fb["stats"]["rerank_fallback"] is True
            assert "timed out" in (ht_fb["stats"]["rerank_error"] or "")
            assert len(ht_fb["hits"]) >= 1
            assert "800" in ht_fb["hits"][0]["content"]  # Fell back to RRF ordering!

            # 9. Delete document updates KB counters
            del_doc = await client.delete(f"/api/v1/knowledge-bases/{kb_id}/documents/{up_pdf.json()['id']}", headers=alice_h)
            assert del_doc.status_code == 200
            assert del_doc.json()["document_count"] == 1


@pytest.mark.asyncio
async def test_agent_knowledge_binding_snapshot_and_search_knowledge_tool(tmp_path, monkeypatch):
    """Verify Agent KB binding, AgentVersion snapshot, Fork copy, and DeepAgentsHarness `search_knowledge` tool + Trace span."""
    db_file = tmp_path / "test_agent_rag.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_PATH", str(tmp_path / "storage"))
    monkeypatch.setenv("APP_ENV", "development")

    from app.core import config, database, storage

    config.get_settings.cache_clear()
    database._engine = None
    database._session_factory = None
    storage._storage = None

    from app.main import create_app

    app = create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            tok = (
                await client.post(
                    "/api/v1/auth/login",
                    json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
                )
            ).json()["access_token"]
            me = (await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {tok}"})).json()
            tenant_id = me["tenants"][0]["id"]
            headers = {"Authorization": f"Bearer {tok}", "X-Tenant-ID": tenant_id}

            # 1. Create KB & upload doc (keyword-only)
            kb = (
                await client.post(
                    "/api/v1/knowledge-bases",
                    headers=headers,
                    json={"scope": "tenant", "slug": "ops-runbook", "name": "Ops Runbook"},
                )
            ).json()
            await client.post(
                f"/api/v1/knowledge-bases/{kb['id']}/documents/upload",
                headers=headers,
                files={
                    "file": (
                        "runbook.md",
                        b"# Redis Failover\n\nWhen Redis latency exceeds 50ms, run `redis-sentinel failover mymaster`.",
                        "text/markdown",
                    )
                },
            )

            # 2. Create Agent, bind KB, publish v1, fork, verify snapshot
            ag = (
                await client.post(
                    "/api/v1/agents",
                    headers=headers,
                    json={"scope": "tenant", "slug": "sre-bot", "name": "SRE Bot", "system_prompt": "You are an SRE."},
                )
            ).json()
            bind_resp = await client.put(
                f"/api/v1/agents/{ag['id']}/bindings/knowledge",
                headers=headers,
                json=[
                    {
                        "kb_id": kb["id"],
                        "top_k": 3,
                        "retrieval_mode": "hybrid",
                        "score_threshold": 0.0,
                        "enabled": True,
                    }
                ],
            )
            assert bind_resp.status_code == 200
            assert bind_resp.json()["count"] == 1

            detail = (await client.get(f"/api/v1/agents/{ag['id']}", headers=headers)).json()
            assert len(detail["knowledge_bindings"]) == 1
            assert detail["knowledge_bindings"][0]["kb_id"] == kb["id"]

            pub = (
                await client.post(
                    f"/api/v1/agents/{ag['id']}/publish",
                    headers=headers,
                    json={"version_label": "v1.0", "changelog": "Attach Ops Runbook"},
                )
            ).json()
            vers = (await client.get(f"/api/v1/agents/{ag['id']}/versions", headers=headers)).json()["items"]
            assert vers[0]["knowledge_count"] == 1

            # Fork copies KB bindings
            forked = (
                await client.post(
                    f"/api/v1/agents/{ag['id']}/fork",
                    headers=headers,
                    json={"slug": "sre-bot-copy", "name": "SRE Bot Copy"},
                )
            ).json()
            fork_detail = (await client.get(f"/api/v1/agents/{forked['id']}", headers=headers)).json()
            assert len(fork_detail["knowledge_bindings"]) == 1
            assert fork_detail["knowledge_bindings"][0]["kb_id"] == kb["id"]

            # 3. Execute DeepAgentsHarness tool + system prompt directly & via stream_run with mocked LLM
            from app.modules.runtime.deepagents_harness import DeepAgentsHarness, _assemble_system_prompt
            from app.modules.runtime.spi import RunContext

            run_ctx = RunContext(
                tenant_id=tenant_id,
                user_id=me["id"],
                agent_id=ag["id"],
                agent_version_id=pub["version_id"],
                thread_id=str(uuid.uuid4()),
                run_id=str(uuid.uuid4()),
                trace_id=str(uuid.uuid4()),
                root_trace_id=str(uuid.uuid4()),
                system_prompt="You are an SRE.",
                knowledge_bindings=[
                    {
                        "kb_id": kb["id"],
                        "slug": "ops-runbook",
                        "name": "Ops Runbook",
                        "description": "",
                        "chunk_count": 1,
                        "top_k": 3,
                        "retrieval_mode": "hybrid",
                        "rerank_model_id": None,
                        "score_threshold": 0.0,
                    }
                ],
            )
            assembled = _assemble_system_prompt(run_ctx)
            assert "<bound_knowledge_bases>" in assembled
            assert "search_knowledge" in assembled
            assert "ops-runbook" in assembled

            harness = DeepAgentsHarness()
            lc_tools = harness._build_langchain_tools(run_ctx)
            sk_tool = next(t for t in lc_tools if t.name == "search_knowledge")
            tool_out = await sk_tool.ainvoke({"query": "Redis failover command"})
            assert "redis-sentinel failover mymaster" in tool_out
            assert "runbook.md" in tool_out
            assert len(run_ctx.rag_retrievals) == 1
            assert run_ctx.rag_retrievals[0]["citations"][0]["filename"] == "runbook.md"

            # 4. End-to-end LangGraph DeepAgentsHarness stream_run with ScriptedToolChatModel calling `search_knowledge`
            from langchain_core.language_models.chat_models import BaseChatModel
            from langchain_core.messages import AIMessage, BaseMessage
            from langchain_core.outputs import ChatGeneration, ChatResult

            class _ScriptedRagChatModel(BaseChatModel):
                responses: list[AIMessage]
                idx: int = 0

                @property
                def _llm_type(self) -> str:
                    return "scripted-rag-test"

                def bind_tools(self, tools: Any, **kwargs: Any):
                    return self

                def _generate(self, messages: list[BaseMessage], stop=None, run_manager=None, **kwargs):
                    msg = self.responses[min(self.idx, len(self.responses) - 1)]
                    self.idx += 1
                    return ChatResult(generations=[ChatGeneration(message=msg)])

            prov = (
                await client.post(
                    "/api/v1/models/providers",
                    headers=headers,
                    json={"scope": "tenant", "name": "Scripted", "provider_type": "openai_compatible"},
                )
            ).json()
            mcfg = (
                await client.post(
                    "/api/v1/models/configs",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "provider_id": prov["id"],
                        "alias": "scripted-rag",
                        "model_id": "scripted-rag-1",
                        "display_name": "Scripted RAG",
                        "capabilities": ["chat", "tools"],
                    },
                )
            ).json()

            scripted = _ScriptedRagChatModel(
                responses=[
                    AIMessage(
                        content="",
                        tool_calls=[
                            {
                                "id": "call_rag_1",
                                "name": "search_knowledge",
                                "args": {"query": "Redis failover command"},
                            }
                        ],
                    ),
                    AIMessage(content="Run `redis-sentinel failover mymaster` [runbook.md #0]."),
                ]
            )
            monkeypatch.setattr(OpenAICompatibleAdapter, "build_langchain_model", lambda *a, **kw: scripted)

            stream_resp = await client.post(
                f"/api/v1/agents/{ag['id']}/runs/stream",
                headers=headers,
                json={
                    "mode": "published",
                    "model_override": mcfg["id"],
                    "input": {"message": "How do I failover Redis?"},
                },
            )
            assert stream_resp.status_code == 200
            assert "redis-sentinel failover mymaster" in stream_resp.text
            assert "knowledge_retrieval" in stream_resp.text

            # Wait briefly for async trace collector flush and inspect Trace spans
            await asyncio.sleep(0.4)
            traces = (await client.get("/api/v1/traces", headers=headers)).json()["items"]
            assert len(traces) >= 1
            trace_detail = (await client.get(f"/api/v1/traces/{traces[0]['id']}", headers=headers)).json()
            rag_spans = [s for s in trace_detail["spans"] if s["span_type"] == "knowledge_retrieval"]
            assert len(rag_spans) == 1
            assert rag_spans[0]["name"] == "search_knowledge"
            assert rag_spans[0]["attributes"]["rag.hits_count"] == 1
            assert rag_spans[0]["attributes"]["rag.query"] == "Redis failover command"
            assert rag_spans[0]["output_payload"]["citations"][0]["filename"] == "runbook.md"


def test_chunker_no_data_loss_and_preserves_word_spacing():
    # Near-chunk_size paragraph must never lose trailing content when overlap is enabled
    p1 = "A" * 700
    p2 = "B" * 740 + "UNIQUE_END_MARKER_XYZ"
    chunks = chunk_text(p1 + "\n\n" + p2, chunk_size=800, chunk_overlap=120, filename="big.txt", file_type="txt")
    assert len(chunks) == 2
    assert all(c.char_count <= 800 for c in chunks)
    assert "UNIQUE_END_MARKER_XYZ" in "\n".join(c.content for c in chunks)

    # Long sentence split on spaces must preserve single-space word boundaries (not `\n\n`)
    long_sentence = " ".join(f"word{i}" for i in range(60))
    word_chunks = chunk_text(long_sentence, chunk_size=150, chunk_overlap=30, filename="s.txt", file_type="txt")
    assert len(word_chunks) >= 3
    assert "word0 word1 word2" in word_chunks[0].content
    assert "word0\n\nword1" not in word_chunks[0].content
    assert "word59" in word_chunks[-1].content


def test_pgvector_asyncpg_sql_compilation():
    from sqlalchemy import insert, select
    from sqlalchemy.dialects import sqlite
    from sqlalchemy.dialects.postgresql import asyncpg as pg_asyncpg

    from app.modules.knowledge.models import KnowledgeChunk

    ins = insert(KnowledgeChunk).values(
        id=uuid.uuid4(),
        kb_id=uuid.uuid4(),
        document_id=uuid.uuid4(),
        chunk_index=0,
        content="vector test",
        char_count=11,
        token_estimate=4,
        embedding=[0.1, 0.2, 0.3],
        embedding_dim=3,
        metadata_={},
    )
    sel = select(KnowledgeChunk.id, KnowledgeChunk.embedding)

    pg_ins_sql = str(ins.compile(dialect=pg_asyncpg.dialect()))
    pg_sel_sql = str(sel.compile(dialect=pg_asyncpg.dialect()))
    assert "CAST(CAST($8 AS TEXT) AS vector)" in pg_ins_sql
    assert "CAST(knowledge_chunks.embedding AS TEXT)" in pg_sel_sql

    sq_ins_sql = str(ins.compile(dialect=sqlite.dialect()))
    assert "CAST" not in sq_ins_sql


@pytest.mark.asyncio
async def test_vertex_ai_ssrf_url_injection_blocked_and_global_endpoint(monkeypatch):
    from app.modules.models.spi import GoogleGenAIAdapter

    captured_urls: list[str] = []

    class _FakeResp:
        def __init__(self, body: Any):
            self.status_code = 200
            self._body = body
            self.text = str(body)

        def json(self):
            return self._body

    class _FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url: str, **kwargs):
            captured_urls.append(url)
            if ":predict" in url:
                return _FakeResp({"predictions": [{"embeddings": {"values": [0.25, 0.75]}}]})
            if ":batchEmbedContents" in url:
                return _FakeResp({"embeddings": [{"values": [0.1, 0.9]}]})
            if "/embeddings" in url:
                return _FakeResp({"data": [{"index": 0, "embedding": [0.2, 0.8]}]})
            return _FakeResp({})

    monkeypatch.setattr(httpx, "AsyncClient", _FakeClient)

    vx = VertexAIAdapter()

    async def _fake_tok(self, secret, extra_config):
        return "ya29.fake"

    monkeypatch.setattr(VertexAIAdapter, "_get_access_token", _fake_tok)

    # Malicious location attempting SSRF / OAuth token exfiltration MUST be blocked
    with pytest.raises(Exception) as exc1:
        await vx.embed(
            texts=["hello"],
            model_id="text-embedding-004",
            base_url=None,
            secret={},
            default_params={},
            extra_headers={},
            extra_config={"project_id": "gcp-proj", "location": "evil.attacker.com/exfil?x="},
        )
    assert "Invalid GCP location" in str(exc1.value)

    with pytest.raises(Exception) as exc2:
        await vx.rerank(
            query="q",
            documents=["d"],
            model_id="semantic-ranker-default@latest",
            base_url=None,
            secret={},
            default_params={},
            extra_headers={},
            extra_config={"project_id": "gcp-proj", "ranking_location": "../evil"},
        )
    assert "Invalid GCP ranking_location" in str(exc2.value)

    # location="global" must route to aiplatform.googleapis.com (not global-aiplatform)
    vecs = await vx.embed(
        texts=["hello"],
        model_id="text-embedding-004",
        base_url=None,
        secret={},
        default_params={},
        extra_headers={},
        extra_config={"project_id": "gcp-proj", "location": "global"},
    )
    assert vecs == [[0.25, 0.75]]
    assert captured_urls[-1].startswith("https://aiplatform.googleapis.com/v1/projects/gcp-proj/locations/global/")

    # OpenAI & Google GenAI base_url with trailing endpoint paths should not double-append
    oai = OpenAICompatibleAdapter()
    await oai.embed(
        texts=["x"],
        model_id="text-embedding-3-small",
        base_url="https://api.openai.com/v1/embeddings",
        secret={"api_key": "sk"},
        default_params={},
        extra_headers={},
        extra_config={"_allow_internal": True},
    )
    assert captured_urls[-1] == "https://api.openai.com/v1/embeddings"

    genai = GoogleGenAIAdapter()
    await genai.embed(
        texts=["x"],
        model_id="text-embedding-004",
        base_url="https://generativelanguage.googleapis.com/v1beta",
        secret={"api_key": "gk"},
        default_params={},
        extra_headers={},
        extra_config={"_allow_internal": True},
    )
    assert captured_urls[-1] == "https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:batchEmbedContents"


@pytest.mark.asyncio
async def test_multi_kb_per_kb_settings_parallel_rag_spans_stale_rerank_and_keyword_scale(tmp_path, monkeypatch):
    """Covers:
    1. Multi-KB search_knowledge honors per-KB retrieval_mode, rerank_model_id, and score_threshold when kb_slug is omitted.
    2. Parallel search_knowledge tool calls record distinct, correctly matched Trace spans.
    3. Soft-deleted KB default_rerank_model_id gracefully falls back to RRF on hit-test (not 404).
    4. Keyword pre-filter prioritizes multi-term rare matches past 200 noisy stopword chunks & escapes SQL wildcards.
    5. /models/resolved?capability=chat keeps legacy empty-capability models and excludes embedding/rerank-only models.
    """
    db_file = tmp_path / "test_rag_edge_cases.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_PATH", str(tmp_path / "storage"))
    monkeypatch.setenv("APP_ENV", "development")

    from app.core import config, database, storage

    config.get_settings.cache_clear()
    database._engine = None
    database._session_factory = None
    storage._storage = None

    from app.main import create_app

    app = create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            tok = (
                await client.post(
                    "/api/v1/auth/login",
                    json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
                )
            ).json()["access_token"]
            me = (await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {tok}"})).json()
            tenant_id = me["tenants"][0]["id"]
            headers = {"Authorization": f"Bearer {tok}", "X-Tenant-ID": tenant_id}

            # Create providers & models (including empty-capability legacy chat model + rerank model)
            oai_prov = (
                await client.post(
                    "/api/v1/models/providers",
                    headers=headers,
                    json={"scope": "tenant", "name": "OAI", "provider_type": "openai_compatible"},
                )
            ).json()
            legacy_chat = (
                await client.post(
                    "/api/v1/models/configs",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "provider_id": oai_prov["id"],
                        "alias": "legacy-chat",
                        "model_id": "gpt-legacy",
                        "display_name": "Legacy Chat",
                        "capabilities": [],
                    },
                )
            ).json()
            emb_only = (
                await client.post(
                    "/api/v1/models/configs",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "provider_id": oai_prov["id"],
                        "alias": "emb-only",
                        "model_id": "text-embedding-3-small",
                        "display_name": "Embed Only",
                        "capabilities": ["embedding"],
                    },
                )
            ).json()
            rr_prov = (
                await client.post(
                    "/api/v1/models/providers",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "name": "RR",
                        "provider_type": "rerank_http",
                        "base_url": "https://rerank.example.com/v1/rerank",
                    },
                )
            ).json()
            rr_model = (
                await client.post(
                    "/api/v1/models/configs",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "provider_id": rr_prov["id"],
                        "alias": "rr-1",
                        "model_id": "bge-reranker",
                        "display_name": "BGE Rerank",
                        "capabilities": ["rerank"],
                    },
                )
            ).json()

            chat_models = (await client.get("/api/v1/models/resolved?capability=chat", headers=headers)).json()["items"]
            chat_ids = {m["id"] for m in chat_models}
            assert legacy_chat["id"] in chat_ids
            assert emb_only["id"] not in chat_ids
            assert rr_model["id"] not in chat_ids

            # Create KB1 (keyword-only, no rerank) and KB2 (with rerank)
            kb1 = (
                await client.post(
                    "/api/v1/knowledge-bases",
                    headers=headers,
                    json={"scope": "tenant", "slug": "kb-billing", "name": "Billing KB"},
                )
            ).json()
            kb2 = (
                await client.post(
                    "/api/v1/knowledge-bases",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "slug": "kb-security",
                        "name": "Security KB",
                        "default_rerank_model_id": rr_model["id"],
                    },
                )
            ).json()

            await client.post(
                f"/api/v1/knowledge-bases/{kb1['id']}/documents/upload",
                headers=headers,
                files={"file": ("billing.md", b"Billing quota limit is 500 USD per month with 100% alert.", "text/markdown")},
            )
            await client.post(
                f"/api/v1/knowledge-bases/{kb2['id']}/documents/upload",
                headers=headers,
                files={"file": ("security.md", b"Security rotation policy: rotate Vault DEK every 30 days.", "text/markdown")},
            )

            # Seed 215 noisy chunks containing common word "the" + 1 target chunk at the end in KB1
            async with database.get_session_factory()() as db:
                from sqlalchemy import select as sa_select

                from app.modules.knowledge.models import KnowledgeChunk, KnowledgeDocument

                doc1 = (
                    await db.execute(sa_select(KnowledgeDocument).where(KnowledgeDocument.kb_id == uuid.UUID(kb1["id"])))
                ).scalar_one()
                for idx in range(1, 216):
                    db.add(
                        KnowledgeChunk(
                            kb_id=uuid.UUID(kb1["id"]),
                            document_id=doc1.id,
                            chunk_index=idx,
                            content=f"The generic boilerplate entry number {idx} for the platform.",
                            char_count=55,
                            token_estimate=18,
                            metadata_={"filename": "billing.md"},
                        )
                    )
                db.add(
                    KnowledgeChunk(
                        kb_id=uuid.UUID(kb1["id"]),
                        document_id=doc1.id,
                        chunk_index=216,
                        content="The exact rare protocol is quantum_failover_alpha with 100% uptime.",
                        char_count=67,
                        token_estimate=22,
                        metadata_={"filename": "billing.md"},
                    )
                )
                await db.commit()

            # Query with stopwords + rare token must still find chunk #216 past 215 noisy chunks
            ht_scale = (
                await client.post(
                    f"/api/v1/knowledge-bases/{kb1['id']}/hit-test",
                    headers=headers,
                    json={"query": "what is the quantum_failover_alpha", "retrieval_mode": "keyword", "enable_rerank": False},
                )
            ).json()
            assert len(ht_scale["hits"]) >= 1
            assert "quantum_failover_alpha" in ht_scale["hits"][0]["content"]

            # Literal "%" / "_" wildcard query must NOT match all 217 chunks as SQL wildcards
            ht_wild = (
                await client.post(
                    f"/api/v1/knowledge-bases/{kb1['id']}/hit-test",
                    headers=headers,
                    json={"query": "%__%", "retrieval_mode": "keyword", "enable_rerank": False, "top_k": 50},
                )
            ).json()
            assert len(ht_wild["hits"]) == 0

            ht_pct = (
                await client.post(
                    f"/api/v1/knowledge-bases/{kb1['id']}/hit-test",
                    headers=headers,
                    json={"query": "100%", "retrieval_mode": "keyword", "enable_rerank": False, "top_k": 50},
                )
            ).json()
            # Top 2 hits must be the two exact "100%" chunks (with phrase bonus above boilerplate #100)
            assert len(ht_pct["hits"]) == 3
            assert all("100%" in h["content"] for h in ht_pct["hits"][:2])

            # Mock rerank to verify KB2 runs rerank even when KB1 is bound first with no rerank!
            rerank_calls: list[list[str]] = []

            async def _mock_rr(self, query, documents, *args, **kwargs):
                rerank_calls.append(list(documents))
                return [{"index": i, "score": 0.93} for i in range(len(documents))]

            monkeypatch.setattr(RerankHttpAdapter, "rerank", _mock_rr)

            ag = (
                await client.post(
                    "/api/v1/agents",
                    headers=headers,
                    json={"scope": "tenant", "slug": "multi-kb-bot", "name": "Multi KB Bot"},
                )
            ).json()
            await client.put(
                f"/api/v1/agents/{ag['id']}/bindings/knowledge",
                headers=headers,
                json=[
                    {
                        "kb_id": kb1["id"],
                        "top_k": 3,
                        "retrieval_mode": "keyword",
                        "rerank_model_id": None,
                        "score_threshold": 0.0,
                    },
                    {
                        "kb_id": kb2["id"],
                        "top_k": 3,
                        "retrieval_mode": "hybrid",
                        "rerank_model_id": rr_model["id"],
                        "score_threshold": 0.5,
                    },
                ],
            )
            await client.post(f"/api/v1/agents/{ag['id']}/publish", headers=headers, json={"version_label": "v1"})

            # Test direct multi-KB search_knowledge without kb_slug
            from app.modules.runtime.deepagents_harness import DeepAgentsHarness
            from app.modules.runtime.spi import RunContext

            rctx = RunContext(
                tenant_id=tenant_id,
                user_id=me["id"],
                agent_id=ag["id"],
                agent_version_id=None,
                thread_id=str(uuid.uuid4()),
                run_id=str(uuid.uuid4()),
                trace_id=str(uuid.uuid4()),
                root_trace_id=str(uuid.uuid4()),
                system_prompt="Helper",
                knowledge_bindings=[
                    {
                        "kb_id": kb1["id"],
                        "slug": "kb-billing",
                        "name": "Billing KB",
                        "top_k": 3,
                        "retrieval_mode": "keyword",
                        "rerank_model_id": None,
                        "score_threshold": 0.0,
                    },
                    {
                        "kb_id": kb2["id"],
                        "slug": "kb-security",
                        "name": "Security KB",
                        "top_k": 3,
                        "retrieval_mode": "hybrid",
                        "rerank_model_id": rr_model["id"],
                        "score_threshold": 0.5,
                    },
                ],
            )
            sk_tool = next(t for t in DeepAgentsHarness()._build_langchain_tools(rctx) if t.name == "search_knowledge")
            multi_out = await sk_tool.ainvoke({"query": "Vault DEK security rotation"})
            assert "Vault DEK" in multi_out
            assert len(rerank_calls) == 1  # KB2 ran rerank even though KB1 was first with rerank=None!
            assert rctx.rag_retrievals[-1]["stats"]["rerank_applied"] is True

            # Test parallel search_knowledge tool calls produce distinct, correctly matched Trace spans
            from langchain_core.language_models.chat_models import BaseChatModel
            from langchain_core.messages import AIMessage, BaseMessage
            from langchain_core.outputs import ChatGeneration, ChatResult

            class _ParallelRagChatModel(BaseChatModel):
                responses: list[AIMessage]
                idx: int = 0

                @property
                def _llm_type(self) -> str:
                    return "parallel-rag-test"

                def bind_tools(self, tools: Any, **kwargs: Any):
                    return self

                def _generate(self, messages: list[BaseMessage], stop=None, run_manager=None, **kwargs):
                    msg = self.responses[min(self.idx, len(self.responses) - 1)]
                    self.idx += 1
                    return ChatResult(generations=[ChatGeneration(message=msg)])

            scripted = _ParallelRagChatModel(
                responses=[
                    AIMessage(
                        content="",
                        tool_calls=[
                            {
                                "id": "call_p1",
                                "name": "search_knowledge",
                                "args": {"query": "Billing quota limit", "kb_slug": "kb-billing"},
                            },
                            {
                                "id": "call_p2",
                                "name": "search_knowledge",
                                "args": {"query": "Vault DEK rotation", "kb_slug": "kb-security"},
                            },
                        ],
                    ),
                    AIMessage(content="Quota is 500 USD and DEK rotates every 30 days."),
                ]
            )
            monkeypatch.setattr(OpenAICompatibleAdapter, "build_langchain_model", lambda *a, **kw: scripted)

            stream_resp = await client.post(
                f"/api/v1/agents/{ag['id']}/runs/stream",
                headers=headers,
                json={
                    "mode": "published",
                    "model_override": legacy_chat["id"],
                    "input": {"message": "Check billing quota and Vault DEK rotation"},
                },
            )
            assert stream_resp.status_code == 200
            await asyncio.sleep(0.4)
            traces = (await client.get("/api/v1/traces", headers=headers)).json()["items"]
            td = (await client.get(f"/api/v1/traces/{traces[0]['id']}", headers=headers)).json()
            rag_spans = [s for s in td["spans"] if s["span_type"] == "knowledge_retrieval"]
            assert len(rag_spans) == 2
            span_by_query = {s["attributes"]["rag.query"]: s for s in rag_spans}
            assert set(span_by_query.keys()) == {"Billing quota limit", "Vault DEK rotation"}
            assert span_by_query["Billing quota limit"]["output_payload"]["citations"][0]["filename"] == "billing.md"
            assert span_by_query["Vault DEK rotation"]["output_payload"]["citations"][0]["filename"] == "security.md"

            # Soft-delete the default rerank model -> hit-test on KB2 must gracefully fall back (NOT 404!)
            del_rr = await client.delete(f"/api/v1/models/configs/{rr_model['id']}", headers=headers)
            assert del_rr.status_code == 200
            ht_stale = await client.post(
                f"/api/v1/knowledge-bases/{kb2['id']}/hit-test",
                headers=headers,
                json={"query": "Vault DEK rotation", "enable_rerank": True},
            )
            assert ht_stale.status_code == 200
            stale_data = ht_stale.json()
            assert stale_data["stats"]["rerank_applied"] is False
            assert stale_data["stats"]["rerank_fallback"] is True
            assert len(stale_data["hits"]) >= 1


def test_knowledge_migration_idempotent_online_and_offline(tmp_path, monkeypatch, capsys):
    import json
    from pathlib import Path

    import sqlalchemy as sa
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import event

    from app.core.config import get_settings
    from app.core.database import Base
    from app.modules.agents.models import AgentKnowledgeBinding
    from app.modules.knowledge.models import KnowledgeBase, KnowledgeChunk, KnowledgeDocument

    backend_dir = Path(__file__).resolve().parents[1]

    def _make_alembic_cfg() -> Config:
        cfg = Config(str(backend_dir / "alembic.ini"))
        cfg.set_main_option("script_location", str(backend_dir / "app" / "migrations"))
        cfg.set_main_option("path_separator", "os")
        return cfg

    tenant_hex = uuid.uuid4().hex
    user_hex = uuid.uuid4().hex
    model_hex = uuid.uuid4().hex
    agent_hex = uuid.uuid4().hex
    version_hex = uuid.uuid4().hex

    def _seed_pre_migration_db(db_url: str, *, precreate_kb_tables: bool = False) -> sa.Engine:
        engine = sa.create_engine(db_url)
        with engine.begin() as conn:
            conn.exec_driver_sql("CREATE TABLE tenants (id CHAR(32) PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE users (id CHAR(32) PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE model_configs (id CHAR(32) PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE agents (id CHAR(32) PRIMARY KEY)")
            conn.exec_driver_sql(
                "CREATE TABLE agent_versions (id CHAR(32) PRIMARY KEY, agent_id CHAR(32) NOT NULL)"
            )
            conn.exec_driver_sql(
                "CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY)"
            )
            conn.exec_driver_sql("INSERT INTO tenants (id) VALUES (?)", (tenant_hex,))
            conn.exec_driver_sql("INSERT INTO users (id) VALUES (?)", (user_hex,))
            conn.exec_driver_sql("INSERT INTO model_configs (id) VALUES (?)", (model_hex,))
            conn.exec_driver_sql("INSERT INTO agents (id) VALUES (?)", (agent_hex,))
            conn.exec_driver_sql(
                "INSERT INTO agent_versions (id, agent_id) VALUES (?, ?)",
                (version_hex, agent_hex),
            )
            conn.exec_driver_sql("INSERT INTO alembic_version (version_num) VALUES ('e8c3f1a92b15')")
        if precreate_kb_tables:
            Base.metadata.create_all(
                engine,
                tables=[
                    KnowledgeBase.__table__,
                    KnowledgeDocument.__table__,
                    KnowledgeChunk.__table__,
                    AgentKnowledgeBinding.__table__,
                ],
            )
        return engine

    def _populate_kb_rows(engine: sa.Engine) -> None:
        kb_hex = uuid.uuid4().hex
        doc_hex = uuid.uuid4().hex
        chunk_hex = uuid.uuid4().hex
        now = "2026-12-25 00:00:00"
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "INSERT INTO knowledge_bases "
                "(id, scope, tenant_id, slug, name, embedding_model_id, default_rerank_model_id, "
                "chunk_size, chunk_overlap, default_top_k, default_retrieval_mode, "
                "default_score_threshold, document_count, chunk_count, enabled, created_by, "
                "created_at, updated_at) "
                "VALUES (?, 'tenant', ?, 'kb-1', 'KB 1', ?, ?, 800, 120, 5, 'hybrid', 0, 1, 1, 1, ?, ?, ?)",
                (kb_hex, tenant_hex, model_hex, model_hex, user_hex, now, now),
            )
            conn.exec_driver_sql(
                "INSERT INTO knowledge_documents "
                "(id, kb_id, tenant_id, filename, file_type, mime_type, size_bytes, storage_uri, "
                "content_sha256, status, chunk_count, char_count, metadata, created_by, created_at, updated_at) "
                "VALUES (?, ?, ?, 'a.md', 'md', 'text/markdown', 10, 'local://a.md', 'abc', 'ready', "
                "1, 10, '{}', ?, ?, ?)",
                (doc_hex, kb_hex, tenant_hex, user_hex, now, now),
            )
            conn.exec_driver_sql(
                "INSERT INTO knowledge_chunks "
                "(id, kb_id, document_id, chunk_index, content, char_count, token_estimate, metadata, created_at) "
                "VALUES (?, ?, ?, 0, 'hello', 5, 2, '{}', ?)",
                (chunk_hex, kb_hex, doc_hex, now),
            )
            conn.exec_driver_sql(
                "INSERT INTO agent_knowledge_bindings "
                "(agent_id, kb_id, top_k, retrieval_mode, rerank_model_id, score_threshold, enabled, created_at) "
                "VALUES (?, ?, 5, 'hybrid', ?, 0, 1, ?)",
                (agent_hex, kb_hex, model_hex, now),
            )

    kb_tables = {
        "knowledge_bases",
        "knowledge_documents",
        "knowledge_chunks",
        "agent_knowledge_bindings",
    }

    def _enable_sqlite_fks(dbapi_conn, _connection_record):
        if hasattr(dbapi_conn, "execute"):
            try:
                dbapi_conn.execute("PRAGMA foreign_keys=ON")
            except Exception:
                pass

    event.listen(sa.engine.Engine, "connect", _enable_sqlite_fks)
    try:
        # 1. Clean online upgrade with pre-existing agent_versions row + FK-enforced downgrade + repeated no-op downgrade
        clean_url = f"sqlite:///{tmp_path / 'mig_clean.db'}"
        clean_engine = _seed_pre_migration_db(clean_url, precreate_kb_tables=False)
        monkeypatch.setenv("DATABASE_URL_SYNC", clean_url)
        get_settings.cache_clear()

        command.upgrade(_make_alembic_cfg(), "f3a8c1d7e902")
        insp = sa.inspect(clean_engine)
        assert kb_tables.issubset(set(insp.get_table_names()))
        assert any(i["name"] == "idx_kb_docs_kb_time" for i in insp.get_indexes("knowledge_documents"))
        assert any(i["name"] == "idx_kb_chunks_kb_doc_idx" for i in insp.get_indexes("knowledge_chunks"))
        assert any(c["name"] == "knowledge_snapshot" for c in insp.get_columns("agent_versions"))
        with clean_engine.connect() as conn:
            snap = conn.exec_driver_sql(
                "SELECT knowledge_snapshot FROM agent_versions WHERE id = ?", (version_hex,)
            ).scalar_one()
            assert json.loads(snap) == []

        # Populate rows across all 4 KB tables and downgrade with FK enforcement enabled
        _populate_kb_rows(clean_engine)
        command.downgrade(_make_alembic_cfg(), "e8c3f1a92b15")
        insp = sa.inspect(clean_engine)
        assert kb_tables.isdisjoint(set(insp.get_table_names()))
        assert not any(c["name"] == "knowledge_snapshot" for c in insp.get_columns("agent_versions"))

        # Re-stamp and downgrade again when tables/indexes/column (and even agent_versions) are absent -> no-op
        with clean_engine.begin() as conn:
            conn.exec_driver_sql("DROP TABLE agent_versions")
            conn.exec_driver_sql("UPDATE alembic_version SET version_num = 'f3a8c1d7e902'")
        command.downgrade(_make_alembic_cfg(), "e8c3f1a92b15")
        clean_engine.dispose()

        # 2. Live-dev create_all bug reproduction: KB tables + indexes already exist,
        #    agent_versions (with existing row) is missing knowledge_snapshot -> upgrade adds column & backfills [].
        pre_url = f"sqlite:///{tmp_path / 'mig_precreated.db'}"
        pre_engine = _seed_pre_migration_db(pre_url, precreate_kb_tables=True)
        monkeypatch.setenv("DATABASE_URL_SYNC", pre_url)
        get_settings.cache_clear()

        command.upgrade(_make_alembic_cfg(), "f3a8c1d7e902")
        insp = sa.inspect(pre_engine)
        assert kb_tables.issubset(set(insp.get_table_names()))
        assert any(c["name"] == "knowledge_snapshot" for c in insp.get_columns("agent_versions"))
        with pre_engine.connect() as conn:
            snap = conn.exec_driver_sql(
                "SELECT knowledge_snapshot FROM agent_versions WHERE id = ?", (version_hex,)
            ).scalar_one()
            assert json.loads(snap) == []

        # 3. Partial state: tables + column exist, indexes missing -> re-running upgrade restores indexes
        with pre_engine.begin() as conn:
            conn.exec_driver_sql("DROP INDEX idx_kb_docs_kb_time")
            conn.exec_driver_sql("DROP INDEX idx_kb_chunks_kb_doc_idx")
            conn.exec_driver_sql("UPDATE alembic_version SET version_num = 'e8c3f1a92b15'")
        command.upgrade(_make_alembic_cfg(), "f3a8c1d7e902")
        insp = sa.inspect(pre_engine)
        assert any(i["name"] == "idx_kb_docs_kb_time" for i in insp.get_indexes("knowledge_documents"))
        assert any(i["name"] == "idx_kb_chunks_kb_doc_idx" for i in insp.get_indexes("knowledge_chunks"))

        # 4. Partial table recovery: only knowledge_bases + knowledge_documents (without index) exist
        with pre_engine.begin() as conn:
            conn.exec_driver_sql("DROP TABLE agent_knowledge_bindings")
            conn.exec_driver_sql("DROP TABLE knowledge_chunks")
            conn.exec_driver_sql("DROP INDEX idx_kb_docs_kb_time")
            conn.exec_driver_sql("ALTER TABLE agent_versions DROP COLUMN knowledge_snapshot")
            conn.exec_driver_sql("UPDATE alembic_version SET version_num = 'e8c3f1a92b15'")
        command.upgrade(_make_alembic_cfg(), "f3a8c1d7e902")
        insp = sa.inspect(pre_engine)
        assert kb_tables.issubset(set(insp.get_table_names()))
        assert any(i["name"] == "idx_kb_docs_kb_time" for i in insp.get_indexes("knowledge_documents"))
        assert any(i["name"] == "idx_kb_chunks_kb_doc_idx" for i in insp.get_indexes("knowledge_chunks"))
        assert any(c["name"] == "knowledge_snapshot" for c in insp.get_columns("agent_versions"))

        # 5. Full idempotency: re-running upgrade when everything already exists -> no-op
        with pre_engine.begin() as conn:
            conn.exec_driver_sql("UPDATE alembic_version SET version_num = 'e8c3f1a92b15'")
        command.upgrade(_make_alembic_cfg(), "f3a8c1d7e902")

        # 6. Partial downgrade: indexes already dropped + one table already gone -> completes cleanly
        with pre_engine.begin() as conn:
            conn.exec_driver_sql("DROP INDEX idx_kb_chunks_kb_doc_idx")
            conn.exec_driver_sql("DROP TABLE agent_knowledge_bindings")
        command.downgrade(_make_alembic_cfg(), "e8c3f1a92b15")
        insp = sa.inspect(pre_engine)
        assert kb_tables.isdisjoint(set(insp.get_table_names()))
        assert not any(c["name"] == "knowledge_snapshot" for c in insp.get_columns("agent_versions"))
        pre_engine.dispose()

        # 7. Offline --sql mode (PostgreSQL & SQLite) must NEVER call sa.inspect and emits full DDL
        def _forbid_inspect(*_args, **_kwargs):
            raise AssertionError("sa.inspect must not be called in offline --sql mode")

        monkeypatch.setattr(sa, "inspect", _forbid_inspect)
        monkeypatch.setenv("DATABASE_URL_SYNC", "postgresql://agenthub:agenthub@localhost:5432/agenthub")
        get_settings.cache_clear()

        capsys.readouterr()
        command.upgrade(_make_alembic_cfg(), "e8c3f1a92b15:f3a8c1d7e902", sql=True)
        up_sql = capsys.readouterr().out
        for snippet in (
            "CREATE EXTENSION IF NOT EXISTS vector",
            "CREATE TABLE knowledge_bases",
            "CREATE TABLE knowledge_documents",
            "CREATE INDEX idx_kb_docs_kb_time",
            "CREATE TABLE knowledge_chunks",
            "CREATE INDEX idx_kb_chunks_kb_doc_idx",
            "CREATE TABLE agent_knowledge_bindings",
            "ALTER TABLE agent_versions ADD COLUMN knowledge_snapshot JSONB DEFAULT '[]'::jsonb NOT NULL",
        ):
            assert snippet in up_sql, f"Missing offline upgrade DDL: {snippet}"

        command.downgrade(_make_alembic_cfg(), "f3a8c1d7e902:e8c3f1a92b15", sql=True)
        down_sql = capsys.readouterr().out
        drop_order = (
            "ALTER TABLE agent_versions DROP COLUMN knowledge_snapshot",
            "DROP TABLE agent_knowledge_bindings",
            "DROP INDEX idx_kb_chunks_kb_doc_idx",
            "DROP TABLE knowledge_chunks",
            "DROP INDEX idx_kb_docs_kb_time",
            "DROP TABLE knowledge_documents",
            "DROP TABLE knowledge_bases",
        )
        positions = [down_sql.index(snippet) for snippet in drop_order]
        assert positions == sorted(positions), f"Invalid FK drop order in offline downgrade DDL: {positions}"

        # Offline SQLite dialect emits portable DEFAULT '[]' without pgvector extension
        monkeypatch.setenv("DATABASE_URL_SYNC", f"sqlite:///{tmp_path / 'unused_offline.db'}")
        get_settings.cache_clear()
        capsys.readouterr()
        command.upgrade(_make_alembic_cfg(), "e8c3f1a92b15:f3a8c1d7e902", sql=True)
        sqlite_up_sql = capsys.readouterr().out
        assert "CREATE EXTENSION" not in sqlite_up_sql
        assert "ALTER TABLE agent_versions ADD COLUMN knowledge_snapshot JSON DEFAULT '[]' NOT NULL" in sqlite_up_sql
    finally:
        event.remove(sa.engine.Engine, "connect", _enable_sqlite_fks)
        monkeypatch.undo()
        get_settings.cache_clear()


@pytest.mark.asyncio
async def test_embedding_and_rerank_billing_and_dashboard_stats(tmp_path, monkeypatch):
    """Verify Embedding (upload + query) and Rerank calls meter into UsageLedger, BillingMonthlyRollup,
    Billing breakdown/ledger with model_type badges, and Dashboard overview KB assets + unified spend."""
    db_file = tmp_path / "test_rag_billing.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_PATH", str(tmp_path / "storage"))
    monkeypatch.setenv("APP_ENV", "development")

    from app.core import config, database, storage
    from app.modules.models.spi import OpenAICompatibleAdapter, RerankHttpAdapter

    config.get_settings.cache_clear()
    database._engine = None
    database._session_factory = None
    storage._storage = None

    async def fake_embed(self, texts, *args, **kwargs):
        return [[1.0, 0.0, 0.0] for _ in texts]

    async def fake_rerank(self, query, documents, *args, **kwargs):
        return [{"index": i, "score": max(0.1, 0.95 - i * 0.1)} for i in range(len(documents))]

    monkeypatch.setattr(OpenAICompatibleAdapter, "embed", fake_embed)
    monkeypatch.setattr(RerankHttpAdapter, "rerank", fake_rerank)

    from app.main import create_app

    app = create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            token = (
                await client.post(
                    "/api/v1/auth/login",
                    json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
                )
            ).json()["access_token"]
            me = (await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})).json()
            tenant_id = me["tenants"][0]["id"]
            headers = {"Authorization": f"Bearer {token}", "X-Tenant-ID": tenant_id}

            emb_prov = (
                await client.post(
                    "/api/v1/models/providers",
                    headers=headers,
                    json={"scope": "tenant", "name": "EmbProv", "provider_type": "openai_compatible"},
                )
            ).json()
            rr_prov = (
                await client.post(
                    "/api/v1/models/providers",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "name": "RRProv",
                        "provider_type": "rerank_http",
                        "base_url": "https://rerank.example/v1/rerank",
                    },
                )
            ).json()
            emb_model = (
                await client.post(
                    "/api/v1/models/configs",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "provider_id": emb_prov["id"],
                        "alias": "bill-emb",
                        "model_id": "text-embedding-3-small",
                        "display_name": "Emb Small",
                        "capabilities": ["embedding"],
                        "input_price_per_1m": "10.0",
                        "output_price_per_1m": "0",
                    },
                )
            ).json()
            rr_model = (
                await client.post(
                    "/api/v1/models/configs",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "provider_id": rr_prov["id"],
                        "alias": "bill-rr",
                        "model_id": "bge-reranker-v2-m3",
                        "display_name": "BGE Rerank",
                        "capabilities": ["rerank"],
                        "input_price_per_1m": "20.0",
                        "output_price_per_1m": "0",
                    },
                )
            ).json()

            kb = (
                await client.post(
                    "/api/v1/knowledge-bases",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "slug": "billed-kb",
                        "name": "Billed KB",
                        "embedding_model_id": emb_model["id"],
                        "default_rerank_model_id": rr_model["id"],
                    },
                )
            ).json()

            # Upload document -> triggers Embedding billing
            up = await client.post(
                f"/api/v1/knowledge-bases/{kb['id']}/documents/upload",
                headers=headers,
                files={"file": ("policy.md", b"Annual leave approval requires manager sign-off and HR record." * 10, "text/markdown")},
            )
            assert up.status_code == 201

            # Hit test -> triggers Query Embedding + Rerank billing
            ht = await client.post(
                f"/api/v1/knowledge-bases/{kb['id']}/hit-test",
                headers=headers,
                json={"query": "annual leave approval", "retrieval_mode": "hybrid", "enable_rerank": True},
            )
            assert ht.status_code == 200
            assert ht.json()["stats"]["rerank_applied"] is True

            # Verify Billing summary, breakdown, and ledger
            summary = (await client.get("/api/v1/billing/summary", headers=headers)).json()
            assert summary["total_requests"] >= 3  # doc embed + query embed + rerank
            assert summary["total_cost_usd"] > 0

            breakdown = (await client.get("/api/v1/billing/breakdown?group_by=model", headers=headers)).json()["items"]
            by_model = {b["key"]: b for b in breakdown}
            assert by_model["text-embedding-3-small"]["model_type"] == "embedding"
            assert by_model["bge-reranker-v2-m3"]["model_type"] == "rerank"

            ledger = (await client.get("/api/v1/billing/ledger?limit=20", headers=headers)).json()["items"]
            assert any(r["model_type"] == "embedding" and r["has_trace"] is False for r in ledger)
            assert any(r["model_type"] == "rerank" and r["has_trace"] is False for r in ledger)

            # Verify Dashboard overview includes KB assets + unified ledger spend + typed model_usage
            dash = (await client.get("/api/v1/dashboard/overview?days=7", headers=headers)).json()
            assert dash["assets"]["knowledge_bases"] == 1
            assert dash["assets"]["knowledge_documents"] == 1
            assert dash["assets"]["knowledge_chunks"] >= 1
            assert dash["kpis"]["month_spend_usd"] > 0
            dash_models = {m["model_name"]: m for m in dash["model_usage"]}
            assert dash_models["text-embedding-3-small"]["model_type"] == "embedding"
            assert dash_models["bge-reranker-v2-m3"]["model_type"] == "rerank"


@pytest.mark.asyncio
async def test_knowledge_hardening_dedup_outdated_async_download_and_multikb_rerank(tmp_path, monkeypatch):
    """Covers: (1) outdated index detection, (2) multi-KB default rerank fallback,
    (3) async background ingestion & reindex, (4) SHA-256 dedup & storage cleanup on delete,
    (5) original document download & scanned PDF friendly error message.
    """
    db_file = tmp_path / "test_kb_hardening.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_PATH", str(tmp_path / "storage"))
    monkeypatch.setenv("APP_ENV", "development")

    from app.core import config, database, storage

    config.get_settings.cache_clear()
    database._engine = None
    database._session_factory = None
    storage._storage = None

    from app.main import create_app
    from app.modules.knowledge.ingestion import _BG_INGESTION_TASKS
    from app.modules.knowledge.models import KnowledgeBase
    from app.modules.knowledge.retrieval import retrieve_from_knowledge_bases

    async def _fake_rerank(self, query, documents, *args, **kwargs):
        return [{"index": i, "score": 0.9 - i * 0.05} for i in range(len(documents))]

    monkeypatch.setattr(RerankHttpAdapter, "rerank", _fake_rerank)

    app = create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            login = await client.post(
                "/api/v1/auth/login",
                json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
            )
            assert login.status_code == 200
            token = login.json()["access_token"]
            me = (await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})).json()
            tenant_id = me["tenants"][0]["id"]
            headers = {"Authorization": f"Bearer {token}", "X-Tenant-ID": tenant_id}

            # Register a Rerank model
            rr_prov = (
                await client.post(
                    "/api/v1/models/providers",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "name": "Hardening Rerank",
                        "provider_type": "rerank_http",
                        "base_url": "https://rerank.example.com/v1/rerank",
                    },
                )
            ).json()
            rr_model = (
                await client.post(
                    "/api/v1/models/configs",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "provider_id": rr_prov["id"],
                        "alias": "hardening-rr",
                        "model_id": "bge-reranker-v2-m3",
                        "display_name": "BGE Rerank",
                        "capabilities": ["rerank"],
                    },
                )
            ).json()

            # Create two KBs (kb2 has default_rerank_model_id)
            kb1 = (
                await client.post(
                    "/api/v1/knowledge-bases",
                    headers=headers,
                    json={"scope": "tenant", "slug": "kb-one", "name": "KB One", "chunk_size": 500, "chunk_overlap": 50},
                )
            ).json()
            kb2 = (
                await client.post(
                    "/api/v1/knowledge-bases",
                    headers=headers,
                    json={
                        "scope": "tenant",
                        "slug": "kb-two",
                        "name": "KB Two",
                        "default_rerank_model_id": rr_model["id"],
                    },
                )
            ).json()

            # (3) Async upload returns pending immediately and completes in background
            sample_bytes = b"# Expense Policy\nAll travel receipts must be submitted within 14 days.\n"
            up_async = await client.post(
                f"/api/v1/knowledge-bases/{kb1['id']}/documents/upload?async_mode=true",
                headers=headers,
                files={"file": ("expense.md", sample_bytes, "text/markdown")},
            )
            assert up_async.status_code == 201
            doc1_id = up_async.json()["id"]
            assert up_async.json()["status"] in ("pending", "processing", "ready")

            if _BG_INGESTION_TASKS:
                await asyncio.gather(*list(_BG_INGESTION_TASKS))

            docs_after = (await client.get(f"/api/v1/knowledge-bases/{kb1['id']}/documents", headers=headers)).json()["items"]
            assert len(docs_after) == 1
            assert docs_after[0]["status"] == "ready"
            assert docs_after[0]["is_outdated"] is False

            # (4a) Duplicate content upload in same KB is rejected with 409 CONFLICT
            dup = await client.post(
                f"/api/v1/knowledge-bases/{kb1['id']}/documents/upload",
                headers=headers,
                files={"file": ("expense_copy.md", sample_bytes, "text/markdown")},
            )
            assert dup.status_code == 409

            # (5a) Download original document returns exact bytes + nosniff
            dl = await client.get(
                f"/api/v1/knowledge-bases/{kb1['id']}/documents/{doc1_id}/download",
                headers=headers,
            )
            assert dl.status_code == 200
            assert dl.content == sample_bytes
            assert dl.headers.get("x-content-type-options") == "nosniff"
            assert "expense.md" in (dl.headers.get("content-disposition") or "")

            # (5b) Scanned / empty-text PDF produces a clear, friendly error message
            blank_pdf = _build_minimal_pdf("")
            scanned_up = await client.post(
                f"/api/v1/knowledge-bases/{kb1['id']}/documents/upload",
                headers=headers,
                files={"file": ("scanned.pdf", blank_pdf, "application/pdf")},
            )
            assert scanned_up.status_code == 201
            assert scanned_up.json()["status"] == "failed"
            assert "scanned/image-only" in (scanned_up.json()["error_message"] or "")

            # (1) Changing KB chunk_size marks existing ready doc as outdated; async reindex clears it
            patch_kb = await client.patch(
                f"/api/v1/knowledge-bases/{kb1['id']}",
                headers=headers,
                json={"chunk_size": 1000},
            )
            assert patch_kb.status_code == 200
            kb1_detail = (await client.get(f"/api/v1/knowledge-bases/{kb1['id']}", headers=headers)).json()
            assert kb1_detail["outdated_document_count"] == 1
            docs_outdated = (await client.get(f"/api/v1/knowledge-bases/{kb1['id']}/documents", headers=headers)).json()["items"]
            doc1_outdated = next(d for d in docs_outdated if d["id"] == doc1_id)
            assert doc1_outdated["is_outdated"] is True

            # Async single-doc reindex clears outdated flag
            ri = await client.post(
                f"/api/v1/knowledge-bases/{kb1['id']}/documents/{doc1_id}/reindex?async_mode=true",
                headers=headers,
            )
            assert ri.status_code == 200
            if _BG_INGESTION_TASKS:
                await asyncio.gather(*list(_BG_INGESTION_TASKS))
            kb1_detail2 = (await client.get(f"/api/v1/knowledge-bases/{kb1['id']}", headers=headers)).json()
            assert kb1_detail2["outdated_document_count"] == 0

            # (2) Multi-KB retrieval falls back to first KB's default_rerank_model_id
            up2 = await client.post(
                f"/api/v1/knowledge-bases/{kb2['id']}/documents/upload",
                headers=headers,
                files={"file": ("travel.md", b"# Travel Guide\nReceipts are reimbursed in 7 days.\n", "text/markdown")},
            )
            assert up2.status_code == 201
            async with database.get_session_factory()() as db:
                kb1_obj = await db.get(KnowledgeBase, uuid.UUID(kb1["id"]))
                kb2_obj = await db.get(KnowledgeBase, uuid.UUID(kb2["id"]))
                assert kb1_obj is not None and kb2_obj is not None
                multi_res = await retrieve_from_knowledge_bases(
                    db,
                    kbs=[kb1_obj, kb2_obj],
                    tenant_id=uuid.UUID(tenant_id),
                    query="travel receipts reimbursed",
                    retrieval_mode="keyword",
                    enable_rerank=True,
                )
                assert multi_res.stats["rerank_applied"] is True
                assert len(multi_res.hits) >= 2

            # (4b) Deleting document removes its file from object storage
            storage_dir = tmp_path / "storage"
            before_files = list(storage_dir.rglob(f"{doc1_id}_*"))
            assert len(before_files) == 1
            del_resp = await client.delete(
                f"/api/v1/knowledge-bases/{kb1['id']}/documents/{doc1_id}",
                headers=headers,
            )
            assert del_resp.status_code == 200
            after_files = list(storage_dir.rglob(f"{doc1_id}_*"))
            assert len(after_files) == 0
