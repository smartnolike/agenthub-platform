import base64
import time

import httpx

from app.core.config import get_settings
from app.core.database import new_uuid
from app.core.exceptions import AppError
from app.modules.sandbox.spi import ExecResult, SandboxHandle, SandboxSpec


class GKEAgentSandboxProvider:
    """Production GCP GKE Agent Sandbox provider (kubernetes-sigs/agent-sandbox).

    Claims a pre-warmed gVisor-isolated Pod via SandboxClaim CRD from a WarmPool
    for sub-second cold start and communicates with the sandbox router over HTTP.
    """

    provider_name = "gke_agent_sandbox"

    def __init__(self, router_base_url: str | None = None, namespace: str | None = None):
        settings = get_settings()
        self._namespace = namespace or settings.gke_sandbox_namespace
        self._router_base_url = (router_base_url or f"http://sandbox-router.{self._namespace}.svc.cluster.local:8080").rstrip("/")

    async def acquire(self, spec: SandboxSpec) -> SandboxHandle:
        session_id = str(new_uuid())
        claim_name = f"aghub-claim-{session_id[:12]}"
        warm_pool = spec.warm_pool or get_settings().gke_sandbox_warm_pool

        try:
            from kubernetes_asyncio import client
            from kubernetes_asyncio import config as k8s_config

            try:
                k8s_config.load_incluster_config()
            except Exception:
                await k8s_config.load_kube_config()

            async with client.ApiClient() as api_client:
                custom_api = client.CustomObjectsApi(api_client)
                claim_manifest = {
                    "apiVersion": "extensions.agents.x-k8s.io/v1alpha1",
                    "kind": "SandboxClaim",
                    "metadata": {
                        "name": claim_name,
                        "namespace": self._namespace,
                        "labels": {
                            "agenthub.io/tenant-id": spec.tenant_id[:63],
                            "agenthub.io/thread-id": spec.thread_id[:63],
                        },
                    },
                    "spec": {
                        "sandboxTemplateRef": {"name": warm_pool},
                    },
                }
                await custom_api.create_namespaced_custom_object(
                    group="extensions.agents.x-k8s.io",
                    version="v1alpha1",
                    namespace=self._namespace,
                    plural="sandboxclaims",
                    body=claim_manifest,
                )
        except Exception as exc:
            raise AppError("SANDBOX_UNAVAILABLE", f"GKE SandboxClaim failed: {exc}", 503) from exc

        return SandboxHandle(
            session_id=session_id,
            provider=self.provider_name,
            external_ref=claim_name,
            endpoint_url=f"{self._router_base_url}/sandboxes/{self._namespace}/{claim_name}",
            k8s_namespace=self._namespace,
        )

    async def exec(self, handle: SandboxHandle, command: str, timeout_s: int = 60, cwd: str = "/workspace") -> ExecResult:
        t0 = time.monotonic()
        async with httpx.AsyncClient(timeout=timeout_s + 5) as client:
            resp = await client.post(
                f"{handle.endpoint_url}/exec",
                json={"command": command, "cwd": cwd, "timeout_s": timeout_s},
            )
            if resp.status_code >= 400:
                raise AppError("SANDBOX_UNAVAILABLE", f"GKE sandbox exec failed: {resp.text}", 503)
            data = resp.json()
        return ExecResult(
            exit_code=int(data.get("exit_code", 0)),
            stdout=str(data.get("stdout", ""))[:32000],
            stderr=str(data.get("stderr", ""))[:16000],
            duration_ms=int((time.monotonic() - t0) * 1000),
        )

    async def write_file(self, handle: SandboxHandle, path: str, content: bytes) -> None:
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(
                f"{handle.endpoint_url}/files/write",
                json={"path": path, "content_base64": base64.b64encode(content).decode("ascii")},
            )
            resp.raise_for_status()

    async def read_file(self, handle: SandboxHandle, path: str) -> bytes:
        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.get(f"{handle.endpoint_url}/files/read", params={"path": path})
            resp.raise_for_status()
            return base64.b64decode(resp.json()["content_base64"])

    async def release(self, handle: SandboxHandle) -> None:
        try:
            from kubernetes_asyncio import client
            from kubernetes_asyncio import config as k8s_config

            try:
                k8s_config.load_incluster_config()
            except Exception:
                await k8s_config.load_kube_config()

            async with client.ApiClient() as api_client:
                custom_api = client.CustomObjectsApi(api_client)
                await custom_api.delete_namespaced_custom_object(
                    group="extensions.agents.x-k8s.io",
                    version="v1alpha1",
                    namespace=handle.k8s_namespace or self._namespace,
                    plural="sandboxclaims",
                    name=handle.external_ref,
                )
        except Exception:
            pass
