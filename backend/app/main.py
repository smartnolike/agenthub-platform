from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select

import app.core.all_models  # noqa: F401
from app.core.config import get_settings
from app.core.database import Base, get_engine, get_session_factory, new_uuid
from app.core.exceptions import register_exception_handlers
from app.core.security import hash_password
from app.modules.agents.router import router as agents_router
from app.modules.billing.models import TenantQuota
from app.modules.billing.router import router as billing_router
from app.modules.iam.models import Tenant, TenantMembership, User
from app.modules.iam.router import router as iam_router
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
    harness_registry.register(DeepAgentsHarness())
    trace_collector.start()

    if get_settings().app_env == "development":
        engine = get_engine()
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        await _bootstrap_initial_data()

    await init_checkpointer()
    sandbox_sweeper.start()

    yield
    await sandbox_sweeper.stop()
    await close_checkpointer()
    await trace_collector.stop()


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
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
    app.include_router(skills_router, prefix=api_prefix)
    app.include_router(tools_router, prefix=api_prefix)
    app.include_router(mcp_router, prefix=api_prefix)
    app.include_router(agents_router, prefix=api_prefix)
    app.include_router(runtime_router, prefix=api_prefix)
    app.include_router(traces_router, prefix=api_prefix)

    @app.get("/healthz")
    async def healthz():
        return {"status": "ok", "harnesses": harness_registry.list_types()}

    return app


app = create_app()
