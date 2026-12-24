import httpx
import pytest


async def _make_app(tmp_path, monkeypatch):
    db_file = tmp_path / "test_console.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_PATH", str(tmp_path / "storage"))
    monkeypatch.setenv("APP_ENV", "development")

    from app.core import config, database, storage
    from app.modules.runtime import checkpointer

    config.get_settings.cache_clear()
    database._engine = None
    database._session_factory = None
    storage._storage = None
    checkpointer._checkpointer = None
    checkpointer._pool = None

    from app.main import create_app

    return create_app()


async def _login_headers(client: httpx.AsyncClient) -> dict[str, str]:
    login = await client.post(
        "/api/v1/auth/login",
        json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
    )
    assert login.status_code == 200
    token = login.json()["access_token"]
    me = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    tenant_id = me.json()["tenants"][0]["id"]
    return {"Authorization": f"Bearer {token}", "X-Tenant-ID": tenant_id}


@pytest.mark.asyncio
async def test_vault_mcp_tool_model_patch_and_github_batch_sync(tmp_path, monkeypatch):
    app = await _make_app(tmp_path, monkeypatch)

    # Mock GitHub discover & batch fetch
    from app.modules.skills import router as skills_router

    async def fake_discover(repo_url, branch=None, root_subpath="skills", github_token=None):
        return {
            "repo_url": "https://github.com/org/agent-skills",
            "owner": "org",
            "repo": "agent-skills",
            "branch": branch or "master",
            "root_subpath": root_subpath or "skills",
            "commit_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "items": [
                {
                    "subpath": "skills/sql-audit",
                    "slug": "sql-audit",
                    "name": "SQL Audit",
                    "description": "Audit SQL queries",
                    "file_count": 2,
                    "has_scripts": True,
                    "kind": "progressive",
                },
                {
                    "subpath": "skills/k8s-ops",
                    "slug": "k8s-ops",
                    "name": "K8s Ops",
                    "description": "Kubernetes runbooks",
                    "file_count": 1,
                    "has_scripts": False,
                    "kind": "inline",
                },
            ],
        }

    async def fake_fetch_multi(repo_url, subpaths, branch=None, github_token=None):
        return (
            branch or "master",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            {
                "skills/sql-audit": {
                    "SKILL.md": b"---\nname: SQL Audit\ndescription: Audit SQL queries\n---\n# SQL Audit\nRun lint.",
                    "scripts/lint.py": b"print('ok')",
                },
                "skills/k8s-ops": {
                    "SKILL.md": b"---\nname: K8s Ops\ndescription: Kubernetes runbooks\n---\n# K8s Ops\nCheck pods.",
                },
            },
        )

    monkeypatch.setattr(skills_router, "discover_skills_in_github_repo", fake_discover)
    monkeypatch.setattr(skills_router, "fetch_multiple_skills_from_github", fake_fetch_multi)

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            headers = await _login_headers(client)

            # 1. Secret category + PATCH metadata & secret rotation
            s_res = await client.post(
                "/api/v1/secrets",
                headers=headers,
                json={
                    "scope": "tenant",
                    "name": "mcp-prod-token",
                    "category": "mcp_auth",
                    "description": "Initial MCP token",
                    "data": {"api_key": "tok-1"},
                },
            )
            assert s_res.status_code == 201
            assert s_res.json()["category"] == "mcp_auth"
            sec_id = s_res.json()["id"]

            # Metadata-only update keeps key_version=1
            p1 = await client.patch(
                f"/api/v1/secrets/{sec_id}",
                headers=headers,
                json={"description": "Updated desc"},
            )
            assert p1.status_code == 200
            assert p1.json()["key_version"] == 1

            # Value rotation increments key_version=2
            p2 = await client.patch(
                f"/api/v1/secrets/{sec_id}",
                headers=headers,
                json={"data": {"api_key": "tok-2"}},
            )
            assert p2.status_code == 200
            assert p2.json()["key_version"] == 2

            # 2. MCP create, PATCH, search, and detail view with bound_agents
            m_res = await client.post(
                "/api/v1/mcp-servers",
                headers=headers,
                json={
                    "scope": "tenant",
                    "name": "ops-mcp",
                    "transport": "streamable_http",
                    "endpoint_url": "https://mcp.example.com/v1",
                    "auth_type": "bearer",
                    "secret_id": sec_id,
                },
            )
            assert m_res.status_code == 201
            mcp_id = m_res.json()["id"]

            m_patch = await client.patch(
                f"/api/v1/mcp-servers/{mcp_id}",
                headers=headers,
                json={"name": "ops-mcp-v2", "endpoint_url": "https://mcp.example.com/v2", "timeout_ms": 45000},
            )
            assert m_patch.status_code == 200
            assert m_patch.json()["name"] == "ops-mcp-v2"
            assert m_patch.json()["timeout_ms"] == 45000

            m_search = await client.get("/api/v1/mcp-servers?q=ops-mcp-v2", headers=headers)
            assert len(m_search.json()["items"]) == 1

            # Verify secret usage_count reflects MCP binding
            sec_list = await client.get("/api/v1/secrets?category=mcp_auth", headers=headers)
            assert sec_list.json()["items"][0]["usage_count"] == 1

            # 3. Tool create & PATCH
            t_res = await client.post(
                "/api/v1/tools",
                headers=headers,
                json={
                    "scope": "tenant",
                    "name": "lookup_ticket",
                    "display_name": "Lookup Ticket",
                    "description": "Lookup Jira ticket",
                    "tool_type": "http_api",
                    "execution_config": {"method": "GET", "url": "https://jira.example.com/1"},
                },
            )
            assert t_res.status_code == 201
            tool_id = t_res.json()["id"]
            t_patch = await client.patch(
                f"/api/v1/tools/{tool_id}",
                headers=headers,
                json={"display_name": "Lookup Ticket v2", "require_approval": True},
            )
            assert t_patch.status_code == 200
            assert t_patch.json()["display_name"] == "Lookup Ticket v2"
            assert t_patch.json()["require_approval"] is True

            # 4. Model Provider & Config PATCH
            prov = await client.post(
                "/api/v1/models/providers",
                headers=headers,
                json={"scope": "tenant", "name": "openai-old", "provider_type": "openai_compatible"},
            )
            prov_id = prov.json()["id"]
            prov_p = await client.patch(
                f"/api/v1/models/providers/{prov_id}",
                headers=headers,
                json={"name": "openai-new", "base_url": "https://api.openai.com/v1"},
            )
            assert prov_p.status_code == 200
            assert prov_p.json()["name"] == "openai-new"

            mcfg = await client.post(
                "/api/v1/models/configs",
                headers=headers,
                json={
                    "scope": "tenant",
                    "provider_id": prov_id,
                    "alias": "smart",
                    "model_id": "gpt-4o-mini",
                    "display_name": "GPT 4o Mini",
                },
            )
            cfg_id = mcfg.json()["id"]
            cfg_p = await client.patch(
                f"/api/v1/models/configs/{cfg_id}",
                headers=headers,
                json={"model_id": "gpt-4o", "display_name": "GPT 4o", "input_price_per_1m": "2.5"},
            )
            assert cfg_p.status_code == 200
            assert cfg_p.json()["model_id"] == "gpt-4o"
            assert cfg_p.json()["input_price_per_1m"] == 2.5

            # 5. GitHub Monorepo Discover -> Batch Sync -> Idempotent Re-Sync -> Detail
            disc1 = await client.post(
                "/api/v1/skills/github/discover",
                headers=headers,
                json={"scope": "tenant", "github_repo_url": "https://github.com/org/agent-skills", "github_branch": "master", "root_subpath": "skills"},
            )
            assert disc1.status_code == 200
            assert len(disc1.json()["items"]) == 2
            assert all(it["sync_state"] == "new" for it in disc1.json()["items"])

            sync1 = await client.post(
                "/api/v1/skills/github/batch-sync",
                headers=headers,
                json={
                    "scope": "tenant",
                    "github_repo_url": "https://github.com/org/agent-skills",
                    "github_branch": "master",
                    "root_subpath": "skills",
                    "items": [
                        {"subpath": "skills/sql-audit", "slug": "sql-audit", "kind": "progressive"},
                        {"subpath": "skills/k8s-ops", "slug": "k8s-ops", "kind": "inline"},
                    ],
                },
            )
            assert sync1.status_code == 201
            assert sync1.json()["created"] == 2
            assert sync1.json()["skipped"] == 0

            # Second discover shows up_to_date
            disc2 = await client.post(
                "/api/v1/skills/github/discover",
                headers=headers,
                json={"scope": "tenant", "github_repo_url": "https://github.com/org/agent-skills", "github_branch": "master", "root_subpath": "skills"},
            )
            assert all(it["sync_state"] == "up_to_date" for it in disc2.json()["items"])

            # Second batch sync skips both idempotently
            sync2 = await client.post(
                "/api/v1/skills/github/batch-sync",
                headers=headers,
                json={
                    "scope": "tenant",
                    "github_repo_url": "https://github.com/org/agent-skills",
                    "github_branch": "master",
                    "root_subpath": "skills",
                    "items": [
                        {"subpath": "skills/sql-audit", "slug": "sql-audit", "kind": "progressive"},
                        {"subpath": "skills/k8s-ops", "slug": "k8s-ops", "kind": "inline"},
                    ],
                },
            )
            assert sync2.status_code == 201
            assert sync2.json()["skipped"] == 2

            # Skill detail + MCP detail endpoints
            first_skill_id = sync1.json()["results"][0]["skill_id"]
            sk_det = await client.get(f"/api/v1/skills/{first_skill_id}", headers=headers)
            assert sk_det.status_code == 200
            assert sk_det.json()["slug"] == "sql-audit"

            mcp_det = await client.get(f"/api/v1/mcp-servers/{mcp_id}", headers=headers)
            assert mcp_det.status_code == 200
            assert "bound_agents" in mcp_det.json()
