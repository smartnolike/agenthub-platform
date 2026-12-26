from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import select, text

import app.core.all_models  # noqa: F401
from app.core.config import get_settings
from app.core.database import Base, get_engine, get_session_factory, new_uuid
from app.core.exceptions import register_exception_handlers
from app.core.extensions import register_ee_routers, run_ee_shutdown, run_ee_startup
from app.core.security import hash_password
from app.modules.agents.router import router as agents_router
from app.modules.billing.models import TenantQuota
from app.modules.billing.router import router as billing_router
from app.modules.iam.models import Tenant, TenantMembership, User
from app.modules.iam.router import router as iam_router
from app.modules.knowledge.router import router as knowledge_router
from app.modules.mcp.router import router as mcp_router
from app.modules.models.router import router as models_router
from app.modules.observability.collector import trace_collector
from app.modules.observability.router import router as traces_router
from app.modules.runtime.checkpointer import close_checkpointer, init_checkpointer
from app.modules.runtime.deepagents_harness import DeepAgentsHarness
from app.modules.runtime.router import router as runtime_router
from app.modules.runtime.spi import harness_registry
from app.modules.sandbox.manager import sandbox_sweeper
from app.modules.skills.router import router as skills_router
from app.modules.tools.router import router as tools_router


async def _bootstrap_initial_data() -> None:
    settings = get_settings()
    factory = get_session_factory()
    async with factory() as db:
        res = await db.execute(select(User).where(User.email == settings.bootstrap_admin_email))
        admin = res.scalar_one_or_none()
        if not admin:
            admin = User(
                email=settings.bootstrap_admin_email,
                display_name="Platform Admin",
                password_hash=hash_password(settings.bootstrap_admin_password),
                is_platform_admin=True,
            )
            db.add(admin)
            await db.flush()

        t_res = await db.execute(select(Tenant).where(Tenant.slug == "default"))
        tenant = t_res.scalar_one_or_none()
        if not tenant:
            tenant = Tenant(slug="default", name="Platform Core")
            db.add(tenant)
            await db.flush()
            db.add(TenantQuota(tenant_id=tenant.id))
            db.add(TenantMembership(tenant_id=tenant.id, user_id=admin.id, role="tenant_admin"))
        elif tenant.name == "Default Workspace":
            tenant.name = "Platform Core"
        await db.commit()


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()
    if settings.app_env != "development":
        if (
            "dev-jwt-secret" in settings.secret_key
            or len(settings.secret_key) < 32
            or "dev-master-key" in settings.vault_master_key
            or len(settings.vault_master_key) < 32
        ):
            raise RuntimeError(
                "Refusing to start in non-development mode with default or short SECRET_KEY / VAULT_MASTER_KEY. "
                "Please configure strong >=32-char secrets via environment variables."
            )

    harness_registry.register(DeepAgentsHarness())
    trace_collector.start()

    if settings.app_env == "development":
        engine = get_engine()
        async with engine.begin() as conn:
            if conn.dialect.name == "postgresql":
                await conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))
            await conn.run_sync(Base.metadata.create_all)
        await _bootstrap_initial_data()

    await init_checkpointer()
    if settings.sandbox_sweeper_enabled:
        sandbox_sweeper.start()
    await run_ee_startup(app)

    yield
    await run_ee_shutdown(app)
    await sandbox_sweeper.stop()
    await close_checkpointer()
    await trace_collector.stop()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)

    allowed_origins = [o.strip() for o in settings.cors_origins.split(",") if o.strip()]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def attach_request_id(request: Request, call_next):
        req_id = request.headers.get("X-Request-ID") or str(new_uuid())
        request.state.request_id = req_id
        response = await call_next(request)
        response.headers["X-Request-ID"] = req_id
        return response

    register_exception_handlers(app)

    api_prefix = "/api/v1"
    app.include_router(iam_router, prefix=api_prefix)
    app.include_router(billing_router, prefix=api_prefix)
    app.include_router(models_router, prefix=api_prefix)
    app.include_router(knowledge_router, prefix=api_prefix)
    app.include_router(skills_router, prefix=api_prefix)
    app.include_router(tools_router, prefix=api_prefix)
    app.include_router(mcp_router, prefix=api_prefix)
    app.include_router(agents_router, prefix=api_prefix)
    app.include_router(runtime_router, prefix=api_prefix)
    app.include_router(traces_router, prefix=api_prefix)
    register_ee_routers(app, api_prefix=api_prefix)

    @app.get("/healthz")
    async def healthz():
        return {"status": "ok", "harnesses": harness_registry.list_types()}

    @app.get("/readyz")
    async def readyz():
        checks: dict[str, str] = {}
        try:
            async with get_session_factory()() as db:
                await db.execute(text("SELECT 1"))
            checks["database"] = "ok"
        except Exception as exc:
            checks["database"] = f"error: {type(exc).__name__}"
            return JSONResponse(status_code=503, content={"status": "not_ready", "checks": checks})

        try:
            from app.core.redis import InMemoryCache, get_redis

            redis_client = await get_redis()
            if isinstance(redis_client, InMemoryCache):
                checks["redis"] = "in_memory_fallback"
            else:
                await redis_client.ping()
                checks["redis"] = "ok"
        except Exception as exc:
            checks["redis"] = f"degraded: {type(exc).__name__}"

        return {"status": "ready", "checks": checks}

    return app


app = create_app()
