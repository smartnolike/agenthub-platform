import io

import httpx
import pytest
from docx import Document
from openpyxl import Workbook

from app.core import storage as storage_mod
from app.modules.runtime.attachments import extract_text_preview, prepare_user_message_with_attachments


def test_extract_text_preview_docx_xlsx_and_text():
    # Plain text / CSV
    txt, trunc = extract_text_preview("report.csv", "text/csv", b"col1,col2\n1,2\n")
    assert txt == "col1,col2\n1,2\n"
    assert trunc is False

    # DOCX
    doc_buf = io.BytesIO()
    doc = Document()
    doc.add_paragraph("Quarterly Revenue Summary")
    doc.save(doc_buf)
    docx_txt, docx_trunc = extract_text_preview(
        "q4.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        doc_buf.getvalue(),
    )
    assert docx_txt is not None and "Quarterly Revenue Summary" in docx_txt
    assert docx_trunc is False

    # XLSX
    xl_buf = io.BytesIO()
    wb = Workbook()
    ws = wb.active
    ws.title = "Metrics"
    ws.append(["Region", "Sales"])
    ws.append(["APAC", 4200])
    wb.save(xl_buf)
    xl_txt, xl_trunc = extract_text_preview(
        "sales.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        xl_buf.getvalue(),
    )
    assert xl_txt is not None and "[Sheet: Metrics]" in xl_txt and "APAC\t4200" in xl_txt
    assert xl_trunc is False


@pytest.mark.asyncio
async def test_prepare_user_message_multimodal_and_sandbox_sync(tmp_path, monkeypatch):
    storage_mod._storage = storage_mod.LocalObjectStorage(str(tmp_path / "store"))
    png_bytes = b"\x89PNG\r\n\x1a\nfake-png-content"
    csv_bytes = b"k,v\na,1\n"
    img_uri = await storage_mod.get_storage().put_bytes("uploads/t1/img.png", png_bytes)
    csv_uri = await storage_mod.get_storage().put_bytes("uploads/t1/data.csv", csv_bytes)

    written: dict[str, bytes] = {}

    class _FakeProvider:
        async def write_file(self, handle, path: str, data: bytes) -> None:
            written[path] = data

    class _FakeSandboxMgr:
        provider = _FakeProvider()

        async def get_or_create(self):
            return "fake-handle"

    msg, synced = await prepare_user_message_with_attachments(
        user_message="Analyze these files",
        attachments=[
            {"id": "1", "filename": "chart.png", "mime_type": "image/png", "size_bytes": len(png_bytes), "storage_uri": img_uri},
            {"id": "2", "filename": "data.csv", "mime_type": "text/csv", "size_bytes": len(csv_bytes), "storage_uri": csv_uri},
        ],
        sandbox_manager=_FakeSandboxMgr(),
    )
    assert synced == ["/workspace/uploads/chart.png", "/workspace/uploads/data.csv"]
    assert written["/workspace/uploads/chart.png"] == png_bytes
    assert written["/workspace/uploads/data.csv"] == csv_bytes

    # Multimodal HumanMessage with text + image_url block
    assert isinstance(msg.content, list)
    assert msg.content[0]["type"] == "text"
    assert "k,v" in msg.content[0]["text"]
    assert "/workspace/uploads/data.csv" in msg.content[0]["text"]
    assert msg.content[1]["type"] == "image_url"
    assert msg.content[1]["image_url"]["url"].startswith("data:image/png;base64,")


@pytest.mark.asyncio
async def test_chat_attachment_upload_and_stream_e2e(tmp_path, monkeypatch):
    db_file = tmp_path / "test_attach.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_PATH", str(tmp_path / "storage"))
    monkeypatch.setenv("APP_ENV", "development")

    from app.core import config, database

    config.get_settings.cache_clear()
    database._engine = None
    database._session_factory = None
    storage_mod._storage = None

    from app.main import create_app

    app = create_app()
    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            login = await client.post(
                "/api/v1/auth/login",
                json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
            )
            token = login.json()["access_token"]
            me = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
            tenant_id = me.json()["tenants"][0]["id"]
            headers = {"Authorization": f"Bearer {token}", "X-Tenant-ID": tenant_id}

            ag = (
                await client.post(
                    "/api/v1/agents",
                    headers=headers,
                    json={"scope": "tenant", "slug": "att-bot", "name": "Attachment Bot"},
                )
            ).json()

            # 1. Upload attachment
            up = await client.post(
                "/api/v1/attachments/upload",
                headers=headers,
                files={"file": ("notes.txt", b"Hello from attachment!", "text/plain")},
            )
            assert up.status_code == 201
            att = up.json()
            assert att["filename"] == "notes.txt"
            assert att["size_bytes"] == 22

            # 2. Stream run with attachment
            run_resp = await client.post(
                f"/api/v1/agents/{ag['id']}/runs/stream",
                headers=headers,
                json={
                    "mode": "draft",
                    "input": {"message": "Summarize this file", "attachments": [att]},
                },
            )
            assert run_resp.status_code == 200
            assert "notes.txt" in run_resp.text

            # 3. Verify thread message saved attachment metadata
            threads = (await client.get("/api/v1/threads", headers=headers)).json()["items"]
            assert len(threads) == 1
            msgs = (await client.get(f"/api/v1/threads/{threads[0]['id']}/messages", headers=headers)).json()["items"]
            user_msg = next(m for m in msgs if m["role"] == "user")
            assert len(user_msg["artifacts"]) == 1
            assert user_msg["artifacts"][0]["id"] == att["id"]

            # 4. Verify authenticated download with security headers
            dl = await client.get(att["download_url"], headers=headers)
            assert dl.status_code == 200
            assert dl.content == b"Hello from attachment!"
            assert dl.headers.get("x-content-type-options") == "nosniff"
            assert "sandbox" in (dl.headers.get("content-security-policy") or "")
