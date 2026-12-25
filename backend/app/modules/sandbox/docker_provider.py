import asyncio
import shlex
import subprocess
import time

from app.core.database import new_uuid
from app.core.exceptions import AppError
from app.modules.sandbox.spi import ExecResult, SandboxHandle, SandboxSpec


def _run_docker_sync(
    args: list[str],
    *,
    input_bytes: bytes | None = None,
    timeout_s: int | None = 60,
) -> subprocess.CompletedProcess[bytes]:
    """Run docker CLI synchronously inside a worker thread (cross-platform: works on Windows SelectorEventLoop)."""
    try:
        return subprocess.run(
            ["docker", *args],
            input=input_bytes,
            capture_output=True,
            timeout=timeout_s,
            check=False,
        )
    except FileNotFoundError as exc:
        raise AppError(
            "SANDBOX_UNAVAILABLE",
            "Docker CLI ('docker') not found in PATH. Ensure Docker Desktop is installed and running.",
            503,
        ) from exc


class DockerSandboxProvider:
    """Local Docker hardened container sandbox for dev & single-node private deployments."""

    provider_name = "docker"

    async def acquire(self, spec: SandboxSpec) -> SandboxHandle:
        session_id = str(new_uuid())
        container_name = f"aghub-sbx-{session_id[:12]}"
        args = [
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
            "--entrypoint",
            "",
            spec.image,
            "sh",
            "-c",
            "mkdir -p /workspace && sleep 3600",
        ]
        try:
            proc = await asyncio.to_thread(_run_docker_sync, args, timeout_s=120)
        except subprocess.TimeoutExpired as exc:
            raise AppError(
                "SANDBOX_UNAVAILABLE",
                f"Docker sandbox start timed out (image '{spec.image}' may still be pulling)",
                503,
            ) from exc
        if proc.returncode != 0:
            err_text = proc.stderr.decode("utf-8", errors="replace").strip()
            raise AppError("SANDBOX_UNAVAILABLE", f"Docker sandbox start failed: {err_text}", 503)
        container_id = proc.stdout.decode("utf-8", errors="replace").strip()
        return SandboxHandle(session_id=session_id, provider=self.provider_name, external_ref=container_id)

    async def exec(self, handle: SandboxHandle, command: str, timeout_s: int = 60, cwd: str = "/workspace") -> ExecResult:
        t0 = time.monotonic()
        args = ["exec", "-w", cwd, handle.external_ref, "sh", "-c", command]
        try:
            proc = await asyncio.to_thread(_run_docker_sync, args, timeout_s=timeout_s)
        except subprocess.TimeoutExpired:
            return ExecResult(exit_code=124, stdout="", stderr="Command timed out", duration_ms=timeout_s * 1000)
        elapsed = int((time.monotonic() - t0) * 1000)
        return ExecResult(
            exit_code=proc.returncode or 0,
            stdout=proc.stdout.decode("utf-8", errors="replace")[:32000],
            stderr=proc.stderr.decode("utf-8", errors="replace")[:16000],
            duration_ms=elapsed,
        )

    async def write_file(self, handle: SandboxHandle, path: str, content: bytes) -> None:
        quoted = shlex.quote(path)
        shell_cmd = f"mkdir -p \"$(dirname {quoted})\" && cat > {quoted}"
        args = ["exec", "-i", handle.external_ref, "sh", "-c", shell_cmd]
        try:
            proc = await asyncio.to_thread(_run_docker_sync, args, input_bytes=content, timeout_s=30)
        except subprocess.TimeoutExpired as exc:
            raise AppError("SANDBOX_UNAVAILABLE", f"Timed out writing file '{path}' in docker sandbox", 503) from exc
        if proc.returncode != 0:
            err_text = proc.stderr.decode("utf-8", errors="replace").strip()
            raise AppError("SANDBOX_UNAVAILABLE", f"Failed to write file in docker sandbox: {err_text}", 503)

    async def read_file(self, handle: SandboxHandle, path: str) -> bytes:
        args = ["exec", handle.external_ref, "cat", "--", path]
        try:
            proc = await asyncio.to_thread(_run_docker_sync, args, timeout_s=30)
        except subprocess.TimeoutExpired as exc:
            raise AppError("SANDBOX_UNAVAILABLE", f"Timed out reading file '{path}' from docker sandbox", 503) from exc
        if proc.returncode != 0:
            err_text = proc.stderr.decode("utf-8", errors="replace").strip()
            raise AppError("RESOURCE_NOT_FOUND", f"Failed to read file {path}: {err_text}", 404)
        return proc.stdout

    async def release(self, handle: SandboxHandle) -> None:
        try:
            await asyncio.to_thread(_run_docker_sync, ["rm", "-f", handle.external_ref], timeout_s=15)
        except Exception:
            pass
