import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db, utcnow
from app.core.exceptions import AppError
from app.modules.iam.deps import RequestContext, decrypt_secret, require_role, resolve_scope_and_tenant
from app.modules.mcp.client import discover_mcp_tools
from app.modules.mcp.models import McpServer

router = APIRouter(prefix="/mcp-servers", tags=["MCP Hub"])


class McpServerCreate(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    name: str
    description: str | None = None
    transport: str = Field(default="streamable_http", pattern="^(streamable_http|sse|stdio_sandbox)$")
    endpoint_url: str
    auth_type: str = Field(default="none", pattern="^(none|bearer|api_key_header|oauth2)$")
    auth_config: dict = Field(default_factory=dict)
    secret_id: uuid.UUID | None = None
    timeout_ms: int = 30000


@router.get("")
async def list_mcp_servers(
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(McpServer)
        .where(McpServer.enabled.is_(True), or_(McpServer.scope == "global", McpServer.tenant_id == ctx.tenant_id))
        .order_by(McpServer.updated_at.desc())
    )
    return {
        "items": [
            {
                "id": str(m.id),
                "scope": m.scope,
                "name": m.name,
                "description": m.description,
                "transport": m.transport,
                "endpoint_url": m.endpoint_url,
                "auth_type": m.auth_type,
                "sync_status": m.sync_status,
                "last_synced_at": m.last_synced_at,
                "cached_tools": m.cached_tools,
            }
            for m in res.scalars()
        ]
    }


@router.post("", status_code=201)
async def create_mcp_server(
    body: McpServerCreate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    server = McpServer(
        scope=scope,
        tenant_id=tenant_id,
        name=body.name,
        description=body.description,
        transport=body.transport,
        endpoint_url=body.endpoint_url,
        auth_type=body.auth_type,
        auth_config=body.auth_config,
        secret_id=body.secret_id,
        timeout_ms=body.timeout_ms,
        created_by=ctx.user_id,
    )
    db.add(server)
    await db.commit()
    return {"id": str(server.id), "name": server.name, "transport": server.transport, "scope": server.scope}


@router.post("/{server_id}/sync")
async def sync_mcp_server(
    server_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    server = await db.get(McpServer, server_id)
    if not server or (server.scope == "tenant" and server.tenant_id != ctx.tenant_id):
        raise AppError("RESOURCE_NOT_FOUND", "MCP server not found", 404)
    secret = await decrypt_secret(db, server.secret_id, ctx.tenant_id) if server.secret_id else {}
    tools = await discover_mcp_tools(
        server.endpoint_url or "",
        server.transport,
        server.auth_type,
        server.auth_config,
        secret,
        server.timeout_ms,
    )
    server.cached_tools = tools
    server.last_synced_at = utcnow()
    server.sync_status = "ok"
    await db.commit()
    return {"id": str(server.id), "tool_count": len(tools), "tools": tools}


@router.delete("/{server_id}")
async def delete_mcp_server(
    server_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    server = await db.get(McpServer, server_id)
    if not server:
        raise AppError("RESOURCE_NOT_FOUND", "MCP server not found", 404)
    if server.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can delete global MCP server", 403)
    if server.scope == "tenant" and server.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "MCP server belongs to another tenant", 403)
    server.enabled = False
    await db.commit()
    return {"status": "deleted"}
