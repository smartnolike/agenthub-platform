import asyncio
import base64
import time

from app.core.database import new_uuid
from app.core.exceptions import AppError
from app.modules.sandbox.spi import ExecResult, SandboxHandle, SandboxSpec


class DockerSandboxProvider:
    """Local Docker hardened container sandbox for dev & single-node private deployments."""

    provider_name = "docker"

    async def acquire(self, spec: SandboxSpec) -> SandboxHandle:
        session_id = str(new_uuid())
        container_name = f"aghub-sbx-{session_id[:12]}"
        cmd = [
            "docker",
            "run",
            "-d",
            "--rm",
            "--name",
            container_name,
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--memory",
            spec.memory_limit.lower().replace("gi", "g").replace("mi", "m"),
            "--pids-limit",
            "128",
            "--network",
            "none" if spec.network_egress == "none" else "bridge",
            "-w",
            "/workspace",
            spec.image,
            "sh",
            "-c",
            "mkdir -p /workspace && sleep 3600",
        ]
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
        stdout, stderr = await proc.communicate()
        if proc.returncode != 0:
            raise AppError("SANDBOX_UNAVAILABLE", f"Docker sandbox start failed: {stderr.decode()}", 503)
        container_id = stdout.decode().strip()
        return SandboxHandle(session_id=session_id, provider=self.provider_name, external_ref=container_id)

    async def exec(self, handle: SandboxHandle, command: str, timeout_s: int = 60, cwd: str = "/workspace") -> ExecResult:
        t0 = time.monotonic()
        proc = await asyncio.create_subprocess_exec(
            "docker",
            "exec",
            "-w",
            cwd,
            handle.external_ref,
            "sh",
            "-c",
            command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout_s)
        except TimeoutError:
            proc.kill()
            return ExecResult(exit_code=124, stdout="", stderr="Command timed out", duration_ms=timeout_s * 1000)
        elapsed = int((time.monotonic() - t0) * 1000)
        return ExecResult(
            exit_code=proc.returncode or 0,
            stdout=stdout.decode("utf-8", errors="replace")[:32000],
            stderr=stderr.decode("utf-8", errors="replace")[:16000],
            duration_ms=elapsed,
        )

    async def write_file(self, handle: SandboxHandle, path: str, content: bytes) -> None:
        b64 = base64.b64encode(content).decode("ascii")
        cmd = f"mkdir -p \"$(dirname '{path}')\" && printf '%s' '{b64}' | base64 -d > '{path}'"
        res = await self.exec(handle, cmd, timeout_s=15)
        if res.exit_code != 0:
            raise AppError("SANDBOX_UNAVAILABLE", f"Failed to write file in docker sandbox: {res.stderr}", 503)

    async def read_file(self, handle: SandboxHandle, path: str) -> bytes:
        res = await self.exec(handle, f"base64 '{path}'", timeout_s=15)
        if res.exit_code != 0:
            raise AppError("RESOURCE_NOT_FOUND", f"Failed to read file {path}: {res.stderr}", 404)
        return base64.b64decode(res.stdout.strip())

    async def release(self, handle: SandboxHandle) -> None:
        proc = await asyncio.create_subprocess_exec(
            "docker", "rm", "-f", handle.external_ref, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL
        )
        await proc.communicate()
