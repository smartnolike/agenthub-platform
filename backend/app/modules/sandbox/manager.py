import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import utcnow
from app.modules.runtime.models import SandboxSession
from app.modules.sandbox.docker_provider import DockerSandboxProvider
from app.modules.sandbox.gke_provider import GKEAgentSandboxProvider
from app.modules.sandbox.spi import SandboxHandle, SandboxProvider, SandboxSpec


def get_sandbox_provider(provider_name: str | None = None) -> SandboxProvider:
    name = provider_name or get_settings().sandbox_provider
    if name == "gke_agent_sandbox":
        return GKEAgentSandboxProvider()
    return DockerSandboxProvider()


class ThreadSandboxAccessor:
    """Lazy-provisioning, thread-scoped sandbox accessor injected into RunContext."""

    def __init__(self, db: AsyncSession, tenant_id: uuid.UUID, thread_id: uuid.UUID, policy: dict):
        self._db = db
        self._tenant_id = tenant_id
        self._thread_id = thread_id
        self._policy = policy
        self.provider: SandboxProvider = get_sandbox_provider(policy.get("provider"))
        self._handle: SandboxHandle | None = None

    async def get_or_create(self) -> SandboxHandle:
        if self._handle is not None:
            return self._handle

        res = await self._db.execute(
            select(SandboxSession).where(
                SandboxSession.thread_id == self._thread_id,
                SandboxSession.status == "ready",
            )
        )
        existing = res.scalar_one_or_none()
        if existing:
            existing.last_active_at = utcnow()
            await self._db.commit()
            self._handle = SandboxHandle(
                session_id=str(existing.id),
                provider=existing.provider,
                external_ref=existing.external_ref,
                endpoint_url=existing.endpoint_url or "",
                k8s_namespace=existing.k8s_namespace,
            )
            return self._handle

        spec = SandboxSpec(
            tenant_id=str(self._tenant_id),
            thread_id=str(self._thread_id),
            image=self._policy.get("image", get_settings().docker_sandbox_image),
            warm_pool=self._policy.get("warm_pool", get_settings().gke_sandbox_warm_pool),
            ttl_seconds=int(self._policy.get("ttl_seconds", 900)),
            network_egress=self._policy.get("network_egress", "restricted"),
        )
        handle = await self.provider.acquire(spec)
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
        self._db.add(session)
        await self._db.commit()
        self._handle = handle
        return handle
