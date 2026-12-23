from typing import Protocol

from pydantic import BaseModel


class SandboxSpec(BaseModel):
    tenant_id: str
    thread_id: str
    image: str = "python:3.12-slim"
    warm_pool: str | None = "python-std"
    cpu_limit: str = "1000m"
    memory_limit: str = "1Gi"
    ttl_seconds: int = 900
    network_egress: str = "restricted"


class SandboxHandle(BaseModel):
    session_id: str
    provider: str  # docker | gke_agent_sandbox
    external_ref: str
    endpoint_url: str = ""
    k8s_namespace: str | None = None


class ExecResult(BaseModel):
    exit_code: int
    stdout: str
    stderr: str
    duration_ms: int
    truncated: bool = False


class SandboxProvider(Protocol):
    provider_name: str

    async def acquire(self, spec: SandboxSpec) -> SandboxHandle: ...
    async def exec(self, handle: SandboxHandle, command: str, timeout_s: int = 60, cwd: str = "/workspace") -> ExecResult: ...
    async def write_file(self, handle: SandboxHandle, path: str, content: bytes) -> None: ...
    async def read_file(self, handle: SandboxHandle, path: str) -> bytes: ...
    async def release(self, handle: SandboxHandle) -> None: ...
