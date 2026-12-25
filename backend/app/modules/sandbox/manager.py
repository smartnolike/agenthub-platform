import asyncio
import logging
import uuid
from datetime import timedelta

from sqlalchemy import func, select

from app.core.config import get_settings
from app.core.database import get_session_factory, utcnow
from app.core.exceptions import AppError
from app.modules.billing.models import TenantQuota
from app.modules.runtime.models import SandboxSession
from app.modules.sandbox.docker_provider import DockerSandboxProvider
from app.modules.sandbox.gke_provider import GKEAgentSandboxProvider
from app.modules.sandbox.spi import SandboxHandle, SandboxProvider, SandboxSpec

logger = logging.getLogger(__name__)


def get_sandbox_provider(provider_name: str | None = None) -> SandboxProvider:
    name = provider_name or get_settings().sandbox_provider
    if name == "gke_agent_sandbox":
        return GKEAgentSandboxProvider()
    return DockerSandboxProvider()


class ThreadSandboxAccessor:
    """Lazy-provisioning, thread-scoped sandbox accessor injected into RunContext.

    Uses short-lived DB sessions guarded by an async lock so parallel tool calls
    inside a streaming run never share a single request-scoped AsyncSession.
    """

    def __init__(self, tenant_id: uuid.UUID, thread_id: uuid.UUID, policy: dict):
        self._tenant_id = tenant_id
        self._thread_id = thread_id
        self._policy = policy
        self.provider: SandboxProvider = get_sandbox_provider(policy.get("provider"))
        self._handle: SandboxHandle | None = None
        self._lock = asyncio.Lock()

    async def get_or_create(self) -> SandboxHandle:
        if self._handle is not None:
            return self._handle

        async with self._lock:
            if self._handle is not None:
                return self._handle

            factory = get_session_factory()
            async with factory() as db:
                res = await db.execute(
                    select(SandboxSession)
                    .where(
                        SandboxSession.thread_id == self._thread_id,
                        SandboxSession.status == "ready",
                    )
                    .order_by(SandboxSession.last_active_at.desc())
                    .limit(1)
                )
                existing = res.scalar_one_or_none()
                if existing:
                    existing.last_active_at = utcnow()
                    await db.commit()
                    self._handle = SandboxHandle(
                        session_id=str(existing.id),
                        provider=existing.provider,
                        external_ref=existing.external_ref,
                        endpoint_url=existing.endpoint_url or "",
                        k8s_namespace=existing.k8s_namespace,
                    )
                    return self._handle

                # Enforce tenant max_sandboxes quota before acquiring a new sandbox
                quota = await db.get(TenantQuota, self._tenant_id)
                max_sbx = quota.max_sandboxes if quota else 5
                active_count = (
                    await db.execute(
                        select(func.count(SandboxSession.id)).where(
                            SandboxSession.tenant_id == self._tenant_id,
                            SandboxSession.status.in_(["creating", "ready"]),
                        )
                    )
                ).scalar_one()
                if active_count >= max_sbx:
                    raise AppError(
                        "QUOTA_EXCEEDED",
                        f"Active sandbox limit ({max_sbx}) reached for tenant",
                        429,
                        {"active_sandboxes": active_count, "max_sandboxes": max_sbx},
                    )

            spec = SandboxSpec(
                tenant_id=str(self._tenant_id),
                thread_id=str(self._thread_id),
                image=self._policy.get("image", get_settings().docker_sandbox_image),
                warm_pool=self._policy.get("warm_pool", get_settings().gke_sandbox_warm_pool),
                ttl_seconds=int(self._policy.get("ttl_seconds", 900)),
                network_egress=self._policy.get("network_egress", "restricted"),
            )
            handle = await self.provider.acquire(spec)
            async with factory() as db:
                session = SandboxSession(
                    id=uuid.UUID(handle.session_id),
                    tenant_id=self._tenant_id,
                    thread_id=self._thread_id,
                    provider=handle.provider,
                    external_ref=handle.external_ref,
                    k8s_namespace=handle.k8s_namespace,
                    endpoint_url=handle.endpoint_url,
                    status="ready",
                    ttl_seconds=spec.ttl_seconds,
                )
                db.add(session)
                await db.commit()
            self._handle = handle
            return handle


class SandboxSweeper:
    """Periodic background sweeper that destroys idle expired Docker / GKE Agent Sandboxes."""

    def __init__(self, interval_seconds: int = 60) -> None:
        self._interval = interval_seconds
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    async def sweep_once(self) -> int:
        factory = get_session_factory()
        reclaimed = 0
        now = utcnow()
        async with factory() as db:
            rows = (
                await db.execute(select(SandboxSession).where(SandboxSession.status == "ready"))
            ).scalars().all()
            for sess in rows:
                expires_at = sess.last_active_at + timedelta(seconds=sess.ttl_seconds)
                if expires_at <= now:
                    provider = get_sandbox_provider(sess.provider)
                    handle = SandboxHandle(
                        session_id=str(sess.id),
                        provider=sess.provider,
                        external_ref=sess.external_ref,
                        endpoint_url=sess.endpoint_url or "",
                        k8s_namespace=sess.k8s_namespace,
                    )
                    try:
                        await provider.release(handle)
                    except Exception as exc:
                        logger.warning("Failed to release expired sandbox %s: %s", sess.external_ref, exc)
                    sess.status = "destroyed"
                    sess.destroyed_at = utcnow()
                    reclaimed += 1
            if reclaimed:
                await db.commit()
                logger.info("SandboxSweeper reclaimed %d expired sandbox sessions", reclaimed)
        return reclaimed

    async def _loop(self) -> None:
        while True:
            try:
                await asyncio.sleep(self._interval)
                await self.sweep_once()
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.exception("SandboxSweeper loop error: %s", exc)


sandbox_sweeper = SandboxSweeper(interval_seconds=60)
