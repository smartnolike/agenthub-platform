from contextlib import asynccontextmanager
from typing import Any

try:
    import httpx2 as mcp_httpx
except ImportError:
    import httpx as mcp_httpx
from mcp import ClientSession
from mcp.client.sse import sse_client
from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

from app.core.exceptions import AppError
from app.core.net import validate_outbound_url


def _format_exc(exc: BaseException) -> str:
    if isinstance(exc, BaseExceptionGroup) and exc.exceptions:
        return "; ".join(_format_exc(sub) for sub in exc.exceptions)
    return str(exc) or exc.__class__.__name__


def build_mcp_headers(auth_type: str, auth_config: dict[str, Any], secret: dict[str, Any]) -> dict[str, str]:
    headers: dict[str, str] = {}
    if auth_type == "bearer" and (secret.get("token") or secret.get("api_key")):
        tok = secret.get("token") or secret.get("api_key")
        headers["Authorization"] = f"Bearer {tok}"
    elif auth_type == "api_key_header" and (secret.get("api_key") or secret.get("token")):
        header_name = auth_config.get("header_name", "X-API-Key")
        headers[header_name] = str(secret.get("api_key") or secret.get("token"))
    return headers


@asynccontextmanager
async def _open_mcp_session(
    endpoint_url: str,
    transport: str,
    headers: dict[str, str],
    timeout_s: float,
    *,
    allow_internal: bool = False,
):
    validate_outbound_url(endpoint_url, allow_internal=allow_internal)
    if transport == "streamable_http":
        http_client = create_mcp_http_client(
            headers=headers or None,
            timeout=mcp_httpx.Timeout(timeout_s, read=max(timeout_s, 60.0)),
        )
        async with http_client:
            async with streamable_http_client(endpoint_url, http_client=http_client) as streams:
                read_stream, write_stream = streams[0], streams[1]
                async with ClientSession(read_stream, write_stream) as session:
                    await session.initialize()
                    yield session
    elif transport == "sse":
        async with sse_client(
            endpoint_url,
            headers=headers or None,
            timeout=timeout_s,
            sse_read_timeout=max(timeout_s, 60.0),
        ) as (read_stream, write_stream):
            async with ClientSession(read_stream, write_stream) as session:
                await session.initialize()
                yield session
    else:
        raise AppError("MCP_CONNECT_FAILED", f"Transport '{transport}' is not supported", 400)


async def discover_mcp_tools(
    endpoint_url: str,
    transport: str,
    auth_type: str,
    auth_config: dict[str, Any],
    secret: dict[str, Any],
    timeout_ms: int = 15000,
    *,
    allow_internal: bool = False,
) -> list[dict[str, Any]]:
    """Discover tools from a remote Streamable HTTP / SSE MCP server using official mcp SDK."""
    headers = build_mcp_headers(auth_type, auth_config, secret)
    timeout_s = max(5.0, timeout_ms / 1000.0)
    try:
        async with _open_mcp_session(endpoint_url, transport, headers, timeout_s, allow_internal=allow_internal) as session:
            result = await session.list_tools()
            return [
                {
                    "name": t.name,
                    "description": t.description or "",
                    "inputSchema": getattr(t, "input_schema", None)
                    or getattr(t, "inputSchema", None)
                    or {"type": "object", "properties": {}},
                }
                for t in result.tools
            ]
    except AppError:
        raise
    except Exception as exc:
        raise AppError("MCP_CONNECT_FAILED", f"Failed to sync MCP tools from {endpoint_url}: {_format_exc(exc)}", 502) from exc


async def call_mcp_tool(
    endpoint_url: str,
    auth_type: str,
    auth_config: dict[str, Any],
    secret: dict[str, Any],
    tool_name: str,
    arguments: dict[str, Any],
    timeout_ms: int = 30000,
    transport: str = "streamable_http",
    *,
    allow_internal: bool = False,
) -> Any:
    """Invoke a remote MCP tool via official mcp SDK (handles initialize handshake & sessions)."""
    headers = build_mcp_headers(auth_type, auth_config, secret)
    timeout_s = max(5.0, timeout_ms / 1000.0)
    try:
        async with _open_mcp_session(endpoint_url, transport, headers, timeout_s, allow_internal=allow_internal) as session:
            result = await session.call_tool(tool_name, arguments=arguments)
    except AppError:
        raise
    except Exception as exc:
        raise AppError("MCP_CONNECT_FAILED", f"Failed to invoke MCP tool '{tool_name}': {_format_exc(exc)}", 502) from exc

    parts = []
    for block in getattr(result, "content", []) or []:
        if hasattr(block, "text"):
            parts.append(block.text)
        elif hasattr(block, "model_dump"):
            parts.append(block.model_dump())
        else:
            parts.append(str(block))
    content_out: Any = parts[0] if len(parts) == 1 else parts
    if getattr(result, "is_error", False) or getattr(result, "isError", False):
        return f"[MCP Tool Error] {content_out}"
    return content_out
