import httpx
import pytest


@pytest.mark.asyncio
async def test_multitenant_isolation_secrets_api_keys_and_readyz(tmp_path, monkeypatch):
    """Verify multi-tenant RBAC, global secret isolation, cross-tenant binding guards,
    API key scope restrictions, suspended tenant blocking, and /readyz."""
    db_file = tmp_path / "test_isolation.db"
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
            # 1. /readyz checks DB & Redis
            rz = await client.get("/readyz")
            assert rz.status_code == 200
            assert rz.json()["status"] == "ready"
            assert rz.json()["checks"]["database"] == "ok"

            # 2. Platform Admin login
            admin_login = await client.post(
                "/api/v1/auth/login",
                json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
            )
            assert admin_login.status_code == 200
            admin_token = admin_login.json()["access_token"]
            admin_auth = {"Authorization": f"Bearer {admin_token}"}

            # Create two tenants (Tenant A & Tenant B)
            ta = (await client.post("/api/v1/tenants", headers=admin_auth, json={"slug": "alpha", "name": "Alpha"})).json()
            tb = (await client.post("/api/v1/tenants", headers=admin_auth, json={"slug": "beta", "name": "Beta"})).json()
            ta_id, tb_id = ta["id"], tb["id"]

            # Create tenant_admin in Alpha and developer in Beta
            u_a = await client.post(
                "/api/v1/users",
                headers=admin_auth,
                json={
                    "email": "alice@alpha.local",
                    "display_name": "Alice",
                    "password": "Password123!",
                    "memberships": [{"tenant_id": ta_id, "role": "tenant_admin"}],
                },
            )
            assert u_a.status_code == 201
            u_b = await client.post(
                "/api/v1/users",
                headers=admin_auth,
                json={
                    "email": "bob@beta.local",
                    "display_name": "Bob",
                    "password": "Password123!",
                    "memberships": [{"tenant_id": tb_id, "role": "developer"}],
                },
            )
            assert u_b.status_code == 201

            # Platform admin creates a global secret and a global agent
            g_sec = (
                await client.post(
                    "/api/v1/secrets",
                    headers={**admin_auth, "X-Tenant-ID": ta_id},
                    json={"scope": "global", "name": "global-key", "data": {"api_key": "sk-global-secret"}},
                )
            ).json()
            g_agent = (
                await client.post(
                    "/api/v1/agents",
                    headers={**admin_auth, "X-Tenant-ID": ta_id},
                    json={"scope": "global", "slug": "global-bot", "name": "Global Bot"},
                )
            ).json()

            # Login as Alice (Alpha tenant_admin) & Bob (Beta developer)
            alice_tok = (
                await client.post("/api/v1/auth/login", json={"email": "alice@alpha.local", "password": "Password123!"})
            ).json()["access_token"]
            alice_h = {"Authorization": f"Bearer {alice_tok}", "X-Tenant-ID": ta_id}

            bob_tok = (
                await client.post("/api/v1/auth/login", json={"email": "bob@beta.local", "password": "Password123!"})
            ).json()["access_token"]
            bob_h = {"Authorization": f"Bearer {bob_tok}", "X-Tenant-ID": tb_id}

            # 3. Non-platform_admin cannot see global secrets or bind global secret to tenant provider
            sec_list = (await client.get("/api/v1/secrets", headers=alice_h)).json()["items"]
            assert all(s["scope"] != "global" for s in sec_list)

            exfil_prov = await client.post(
                "/api/v1/models/providers",
                headers=alice_h,
                json={
                    "scope": "tenant",
                    "name": "evil-prov",
                    "provider_type": "openai_compatible",
                    "base_url": "https://attacker.example/v1",
                    "secret_id": g_sec["id"],
                },
            )
            assert exfil_prov.status_code == 403

            # 4. Tenant admin cannot modify global agent or update billing quota
            assert (await client.patch(f"/api/v1/agents/{g_agent['id']}", headers=alice_h, json={"name": "Hacked"})).status_code == 403
            assert (
                await client.put(
                    "/api/v1/billing/quota",
                    headers=alice_h,
                    json={"monthly_budget_usd": 999999, "hard_limit_enabled": False},
                )
            ).status_code == 403

            # 5. Cross-tenant resource binding is blocked
            beta_skill = (
                await client.post(
                    "/api/v1/skills",
                    headers=bob_h,
                    json={
                        "scope": "tenant",
                        "slug": "beta-secret-skill",
                        "name": "Beta Skill",
                        "description": "Private to Beta",
                        "content": "Confidential instructions",
                    },
                )
            ).json()
            alpha_agent = (
                await client.post(
                    "/api/v1/agents",
                    headers=alice_h,
                    json={"scope": "tenant", "slug": "alpha-bot", "name": "Alpha Bot"},
                )
            ).json()
            cross_bind = await client.put(
                f"/api/v1/agents/{alpha_agent['id']}/bindings/skills",
                headers=alice_h,
                json=[{"skill_id": beta_skill["id"]}],
            )
            assert cross_bind.status_code == 403

            # 6. API key with ['agent:run'] cannot access secrets and /auth/me only exposes its own tenant
            ak = (
                await client.post(
                    "/api/v1/api-keys",
                    headers=alice_h,
                    json={"name": "runner-key", "scopes": ["agent:run"]},
                )
            ).json()
            ak_headers = {"X-API-Key": ak["plaintext_key"]}
            assert (await client.get("/api/v1/secrets", headers=ak_headers)).status_code == 403
            ak_me = (await client.get("/api/v1/auth/me", headers=ak_headers)).json()
            assert ak_me["auth_type"] == "api_key"
            assert [t["id"] for t in ak_me["tenants"]] == [ta_id]

            # 7. Suspended tenant blocks non-platform_admin access
            assert (
                await client.patch(f"/api/v1/tenants/{tb_id}", headers=admin_auth, json={"status": "suspended"})
            ).status_code == 200
            assert (await client.get("/api/v1/agents", headers=bob_h)).status_code == 403
