import asyncio
import io
import zipfile

import httpx
import pytest


@pytest.mark.asyncio
async def test_full_platform_vertical_slice(tmp_path, monkeypatch):
    """End-to-end test covering IAM, Vault, Models, Skills (inline+progressive+rollback),
    Custom Tools, MCP, Agent publish+rollback, SSE DeepAgents dry-run, Async Trace & Billing."""
    db_file = tmp_path / "test_agenthub.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_PATH", str(tmp_path / "storage"))
    monkeypatch.setenv("APP_ENV", "development")

    # Reset cached settings & engine for isolated test run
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
            # 1. Health check
            h = await client.get("/healthz")
            assert h.status_code == 200
            assert "deepagents" in h.json()["harnesses"]

            # 2. Login as bootstrapped platform admin
            login = await client.post(
                "/api/v1/auth/login",
                json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
            )
            assert login.status_code == 200
            token = login.json()["access_token"]
            auth_headers = {"Authorization": f"Bearer {token}"}

            me = await client.get("/api/v1/auth/me", headers=auth_headers)
            assert me.status_code == 200
            tenant_id = me.json()["tenants"][0]["id"]
            headers = {**auth_headers, "X-Tenant-ID": tenant_id}

            # 3. Create encrypted Secret in Vault
            sec = await client.post(
                "/api/v1/secrets",
                headers=headers,
                json={"scope": "tenant", "name": "openai-key", "data": {"api_key": "sk-test-secret"}},
            )
            assert sec.status_code == 201
            secret_id = sec.json()["id"]

            # 4. Create Inline Skill + v2 + Rollback to v1
            sk1 = await client.post(
                "/api/v1/skills",
                headers=headers,
                json={
                    "scope": "tenant",
                    "slug": "code-style",
                    "name": "Code Style",
                    "description": "Strict Python style rules",
                    "content": "Always use type hints.",
                },
            )
            assert sk1.status_code == 201
            skill_id = sk1.json()["id"]
            v1_id = sk1.json()["version_id"]

            sk_v2 = await client.post(
                f"/api/v1/skills/{skill_id}/versions",
                headers=headers,
                json={"content": "Use type hints + docstrings.", "version_label": "1.1.0"},
            )
            assert sk_v2.status_code == 201

            rb_sk = await client.post(
                f"/api/v1/skills/{skill_id}/rollback",
                headers=headers,
                json={"version_id": v1_id},
            )
            assert rb_sk.status_code == 200
            assert rb_sk.json()["published_version_id"] == v1_id

            # 5. Upload Progressive Skill (.zip with SKILL.md + script)
            zbuf = io.BytesIO()
            with zipfile.ZipFile(zbuf, "w") as zf:
                zf.writestr("SKILL.md", "---\nname: sql-audit\ndescription: Audit SQL queries\n---\nRun lint.py.")
                zf.writestr("scripts/lint.py", "print('SQL OK')")
            up = await client.post(
                "/api/v1/skills/upload",
                headers=headers,
                data={"scope": "tenant", "slug": "sql-audit"},
                files={"file": ("sql-audit.zip", zbuf.getvalue(), "application/zip")},
            )
            assert up.status_code == 201
            assert up.json()["file_count"] == 2

            # 6. Create Custom Tool (http_api) & MCP Server
            tool_resp = await client.post(
                "/api/v1/tools",
                headers=headers,
                json={
                    "scope": "tenant",
                    "name": "query_crm",
                    "display_name": "Query CRM",
                    "description": "Fetch customer info",
                    "tool_type": "http_api",
                    "execution_config": {"method": "GET", "url": "https://api.example.com/crm"},
                    "secret_id": secret_id,
                },
            )
            assert tool_resp.status_code == 201
            tool_id = tool_resp.json()["id"]

            mcp_resp = await client.post(
                "/api/v1/mcp-servers",
                headers=headers,
                json={
                    "scope": "tenant",
                    "name": "github-mcp",
                    "transport": "streamable_http",
                    "endpoint_url": "https://mcp.example.com/sse",
                },
            )
            assert mcp_resp.status_code == 201
            mcp_id = mcp_resp.json()["id"]

            # 7. Create Agent, bind Skill + Custom Tool + MCP, Publish v1 & v2, Rollback to v1
            ag = await client.post(
                "/api/v1/agents",
                headers=headers,
                json={
                    "scope": "tenant",
                    "slug": "ops-assistant",
                    "name": "Ops Assistant",
                    "harness_type": "deepagents",
                    "system_prompt": "You are an SRE assistant.",
                },
            )
            assert ag.status_code == 201
            agent_id = ag.json()["id"]

            assert (
                await client.put(
                    f"/api/v1/agents/{agent_id}/bindings/skills",
                    headers=headers,
                    json=[{"skill_id": skill_id}, {"skill_id": up.json()["id"]}],
                )
            ).status_code == 200
            assert (
                await client.put(
                    f"/api/v1/agents/{agent_id}/bindings/tools",
                    headers=headers,
                    json=[{"custom_tool_id": tool_id}],
                )
            ).status_code == 200
            assert (
                await client.put(
                    f"/api/v1/agents/{agent_id}/bindings/mcp",
                    headers=headers,
                    json=[{"mcp_server_id": mcp_id, "allowed_tools": ["search_code"]}],
                )
            ).status_code == 200

            pub1 = await client.post(
                f"/api/v1/agents/{agent_id}/publish",
                headers=headers,
                json={"version_label": "v1.0", "changelog": "Initial release"},
            )
            assert pub1.status_code == 201
            agent_v1_id = pub1.json()["version_id"]

            pub2 = await client.post(
                f"/api/v1/agents/{agent_id}/publish",
                headers=headers,
                json={"version_label": "v2.0", "changelog": "Second release"},
            )
            assert pub2.status_code == 201

            rb_ag = await client.post(
                f"/api/v1/agents/{agent_id}/rollback",
                headers=headers,
                json={"version_id": agent_v1_id},
            )
            assert rb_ag.status_code == 200

            # 8. Stream Agent Run (SSE) against published v1 snapshot
            run_resp = await client.post(
                f"/api/v1/agents/{agent_id}/runs/stream",
                headers=headers,
                json={"mode": "published", "input": {"message": "Check production alerts"}},
            )
            assert run_resp.status_code == 200
            body_text = run_resp.text
            assert "event: run.started" in body_text
            assert "event: llm.delta" in body_text
            assert "event: run.completed" in body_text

            # 9. Allow async TraceCollector worker to flush, then verify Trace + Span + Billing
            await asyncio.sleep(0.3)
            traces = await client.get("/api/v1/traces", headers=headers)
            assert traces.status_code == 200
            assert len(traces.json()["items"]) == 1
            trace_id = traces.json()["items"][0]["id"]
            assert traces.json()["items"][0]["agent_version_id"] == agent_v1_id

            detail = await client.get(f"/api/v1/traces/{trace_id}", headers=headers)
            assert detail.status_code == 200
            assert len(detail.json()["spans"]) >= 1

            summary = await client.get("/api/v1/billing/summary", headers=headers)
            assert summary.status_code == 200
            # Dry-run requests must not pollute real billing usage rollups
            assert summary.json()["total_requests"] == 0
            assert summary.json()["total_cost_usd"] == 0.0

            dash = await client.get("/api/v1/dashboard/overview?days=7", headers=headers)
            assert dash.status_code == 200
            assert dash.json()["kpis"]["total_runs"] >= 1
            assert len(dash.json()["daily_trend"]) == 7


def test_json_schema_to_pydantic_args_schema():
    from app.modules.runtime.deepagents_harness import json_schema_to_pydantic

    model_cls = json_schema_to_pydantic(
        "search_issues",
        {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "Search keyword"},
                "limit": {"type": "integer", "default": 10},
            },
            "required": ["query"],
        },
    )
    inst = model_cls(query="timeout")
    assert inst.query == "timeout"
    assert inst.limit == 10
