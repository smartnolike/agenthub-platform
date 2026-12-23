import ipaddress
import json
from collections.abc import Awaitable, Callable
from typing import Any, Protocol
from urllib.parse import urlparse

import httpx
from pydantic import BaseModel

from app.core.exceptions import AppError


class ToolSpec(BaseModel):
    name: str
    description: str
    input_schema: dict[str, Any]
    tool_type: str  # builtin | http_api | python_plugin | sandbox_script | mcp
    source_id: str | None = None
    require_approval: bool = False


class ExecutableTool(Protocol):
    spec: ToolSpec

    async def invoke(self, arguments: dict[str, Any], ctx: Any) -> Any: ...


def _check_ssrf(url: str, allow_internal: bool = False) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https"):
        raise AppError("VALIDATION_ERROR", f"Disallowed URL scheme: {parsed.scheme}", 422)
    host = parsed.hostname or ""
    # Always block cloud metadata endpoints
    if host in ("169.254.169.254", "metadata.google.internal"):
        raise AppError("RBAC_DENIED", "Access to cloud metadata endpoint is forbidden", 403)
    if not allow_internal:
        try:
            ip = ipaddress.ip_address(host)
            if ip.is_private or ip.is_loopback or ip.is_link_local:
                raise AppError("RBAC_DENIED", f"Internal IP access blocked: {host}", 403)
        except ValueError:
            if host in ("localhost",):
                raise AppError("RBAC_DENIED", "Localhost access blocked unless allow_internal_hosts is enabled", 403)


class HttpApiTool:
    def __init__(self, spec: ToolSpec, config: dict[str, Any], secret: dict[str, Any] | None = None):
        self.spec = spec
        self._config = config
        self._secret = secret or {}

    async def invoke(self, arguments: dict[str, Any], ctx: Any) -> Any:
        url = str(self._config.get("url", ""))
        for k, v in arguments.items():
            url = url.replace(f"{{{k}}}", str(v))
        _check_ssrf(url, allow_internal=bool(self._config.get("allow_internal_hosts", False)))

        method = str(self._config.get("method", "POST")).upper()
        headers = dict(self._config.get("headers_template") or {})
        if "api_key" in self._secret and "Authorization" not in headers:
            headers["Authorization"] = f"Bearer {self._secret['api_key']}"
        timeout_s = float(self._config.get("timeout_ms", 15000)) / 1000.0

        async with httpx.AsyncClient(timeout=timeout_s) as client:
            if method in ("GET", "DELETE"):
                resp = await client.request(method, url, params=arguments, headers=headers)
            else:
                resp = await client.request(method, url, json=arguments, headers=headers)
            try:
                return {"status_code": resp.status_code, "body": resp.json()}
            except Exception:
                return {"status_code": resp.status_code, "body": resp.text[:4000]}


class SandboxScriptTool:
    def __init__(self, spec: ToolSpec, config: dict[str, Any]):
        self.spec = spec
        self._config = config

    async def invoke(self, arguments: dict[str, Any], ctx: Any) -> Any:
        if not ctx or not getattr(ctx, "sandbox_manager", None):
            raise AppError("SANDBOX_UNAVAILABLE", "Sandbox is not enabled for this agent", 503)
        code = str(self._config.get("code", ""))
        entrypoint = str(self._config.get("entrypoint", "run"))
        wrapper = (
            f"{code}\n\n"
            f"import json\n"
            f"_args = json.loads({json.dumps(json.dumps(arguments))})\n"
            f"_res = {entrypoint}(**_args)\n"
            f"print(json.dumps(_res, ensure_ascii=False))\n"
        )
        handle = await ctx.sandbox_manager.get_or_create()
        await ctx.sandbox_manager.provider.write_file(handle, "/workspace/_tool_run.py", wrapper.encode("utf-8"))
        res = await ctx.sandbox_manager.provider.exec(handle, "python3 /workspace/_tool_run.py", timeout_s=60)
        return {"exit_code": res.exit_code, "stdout": res.stdout, "stderr": res.stderr}


PluginHandler = Callable[[dict[str, Any], Any], Awaitable[Any]]


class PythonPluginRegistry:
    def __init__(self) -> None:
        self._handlers: dict[str, PluginHandler] = {}

    def register(self, plugin_key: str, handler: PluginHandler) -> None:
        self._handlers[plugin_key] = handler

    def get(self, plugin_key: str) -> PluginHandler | None:
        return self._handlers.get(plugin_key)


plugin_registry = PythonPluginRegistry()
