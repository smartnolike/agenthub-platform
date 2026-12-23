from typing import Any

import httpx

from app.core.exceptions import AppError


def build_mcp_headers(auth_type: str, auth_config: dict[str, Any], secret: dict[str, Any]) -> dict[str, str]:
    headers: dict[str, str] = {"Accept": "application/json, text/event-stream"}
    if auth_type == "bearer" and secret.get("token"):
        headers["Authorization"] = f"Bearer {secret['token']}"
    elif auth_type == "api_key_header" and secret.get("api_key"):
        header_name = auth_config.get("header_name", "X-API-Key")
        headers[header_name] = str(secret["api_key"])
    return headers


async def discover_mcp_tools(
    endpoint_url: str,
    transport: str,
    auth_type: str,
    auth_config: dict[str, Any],
    secret: dict[str, Any],
    timeout_ms: int = 15000,
) -> list[dict[str, Any]]:
    """Discover tools from a remote Streamable HTTP / SSE MCP server via JSON-RPC tools/list."""
    if transport not in ("streamable_http", "sse"):
        raise AppError("MCP_CONNECT_FAILED", f"Transport '{transport}' not supported in Phase 1", 400)

    headers = build_mcp_headers(auth_type, auth_config, secret)
    payload = {"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}}
    async with httpx.AsyncClient(timeout=timeout_ms / 1000.0) as client:
        try:
            resp = await client.post(endpoint_url, json=payload, headers=headers)
            resp.raise_for_status()
            data = resp.json()
            return list(data.get("result", {}).get("tools", []))
        except Exception as exc:
            raise AppError("MCP_CONNECT_FAILED", f"Failed to sync MCP tools from {endpoint_url}: {exc}", 502) from exc


async def call_mcp_tool(
    endpoint_url: str,
    auth_type: str,
    auth_config: dict[str, Any],
    secret: dict[str, Any],
    tool_name: str,
    arguments: dict[str, Any],
    timeout_ms: int = 30000,
) -> Any:
    headers = build_mcp_headers(auth_type, auth_config, secret)
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": arguments},
    }
    async with httpx.AsyncClient(timeout=timeout_ms / 1000.0) as client:
        resp = await client.post(endpoint_url, json=payload, headers=headers)
        resp.raise_for_status()
        data = resp.json()
        if "error" in data:
            raise AppError("MCP_CONNECT_FAILED", str(data["error"]), 502)
        return data.get("result")
