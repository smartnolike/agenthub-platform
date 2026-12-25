import uuid

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db, utcnow
from app.core.exceptions import AppError
from app.modules.agents.models import Agent, AgentMcpBinding
from app.modules.iam.deps import (
    RequestContext,
    decrypt_secret,
    require_role,
    resolve_scope_and_tenant,
    validate_secret_access,
)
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
    timeout_ms: int = Field(default=30000, ge=1000, le=300000)


class McpServerUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    transport: str | None = Field(default=None, pattern="^(streamable_http|sse|stdio_sandbox)$")
    endpoint_url: str | None = None
    auth_type: str | None = Field(default=None, pattern="^(none|bearer|api_key_header|oauth2)$")
    auth_config: dict | None = None
    secret_id: uuid.UUID | None = None
    timeout_ms: int | None = Field(default=None, ge=1000, le=300000)


def _serialize_mcp(m: McpServer) -> dict:
    return {
        "id": str(m.id),
        "scope": m.scope,
        "name": m.name,
        "description": m.description,
        "transport": m.transport,
        "endpoint_url": m.endpoint_url,
        "auth_type": m.auth_type,
        "auth_config": m.auth_config or {},
        "secret_id": str(m.secret_id) if m.secret_id else None,
        "timeout_ms": m.timeout_ms,
        "sync_status": m.sync_status,
        "last_synced_at": m.last_synced_at,
        "cached_tools": m.cached_tools or [],
        "updated_at": m.updated_at,
    }


@router.get("")
async def list_mcp_servers(
    q: str | None = Query(default=None),
    transport: str | None = Query(default=None),
    sync_status: str | None = Query(default=None),
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(McpServer).where(
        McpServer.enabled.is_(True),
        or_(McpServer.scope == "global", McpServer.tenant_id == ctx.tenant_id),
    )
    if transport:
        stmt = stmt.where(McpServer.transport == transport)
    if sync_status:
        stmt = stmt.where(McpServer.sync_status == sync_status)
    stmt = stmt.order_by(McpServer.updated_at.desc())

    rows = list((await db.execute(stmt)).scalars())
    if q:
        ql = q.lower()
        rows = [
            m
            for m in rows
            if ql in m.name.lower()
            or ql in (m.description or "").lower()
            or ql in (m.endpoint_url or "").lower()
            or any(ql in str(t.get("name", "")).lower() for t in (m.cached_tools or []))
        ]

    return {"items": [_serialize_mcp(m) for m in rows]}


@router.get("/{server_id}")
async def get_mcp_server_detail(
    server_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    server = await db.get(McpServer, server_id)
    if not server or not server.enabled or (
        server.scope == "tenant" and server.tenant_id != ctx.tenant_id and not ctx.is_platform_admin
    ):
        raise AppError("RESOURCE_NOT_FOUND", "MCP server not found", 404)

    bindings = (
        await db.execute(
            select(AgentMcpBinding, Agent)
            .join(Agent, Agent.id == AgentMcpBinding.agent_id)
            .where(
                AgentMcpBinding.mcp_server_id == server.id,
                AgentMcpBinding.enabled.is_(True),
                Agent.status != "archived",
                or_(Agent.scope == "global", Agent.tenant_id == ctx.tenant_id),
            )
        )
    ).all()

    data = _serialize_mcp(server)
    data["bound_agents"] = [
        {
            "agent_id": str(ag.id),
            "name": ag.name,
            "slug": ag.slug,
            "scope": ag.scope,
            "allowed_tools": b.allowed_tools,
            "approval_required_tools": b.approval_required_tools or [],
        }
        for b, ag in bindings
    ]
    return data


@router.post("", status_code=201)
async def create_mcp_server(
    body: McpServerCreate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    await validate_secret_access(
        db,
        body.secret_id,
        resource_scope=scope,
        resource_tenant_id=tenant_id,
        ctx=ctx,
    )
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


@router.patch("/{server_id}")
async def update_mcp_server(
    server_id: uuid.UUID,
    body: McpServerUpdate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    server = await db.get(McpServer, server_id)
    if not server or not server.enabled:
        raise AppError("RESOURCE_NOT_FOUND", "MCP server not found", 404)
    if server.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can update global MCP server", 403)
    if server.scope == "tenant" and server.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "MCP server belongs to another tenant", 403)

    updates = body.model_dump(exclude_unset=True)
    if "secret_id" in updates:
        await validate_secret_access(
            db,
            updates["secret_id"],
            resource_scope=server.scope,
            resource_tenant_id=server.tenant_id,
            ctx=ctx,
        )
    for field, val in updates.items():
        setattr(server, field, val)
    if "endpoint_url" in updates or "transport" in updates or "auth_type" in updates or "secret_id" in updates:
        server.sync_status = "pending"
    await db.commit()
    return _serialize_mcp(server)


@router.post("/{server_id}/sync")
async def sync_mcp_server(
    server_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    server = await db.get(McpServer, server_id)
    if not server or not server.enabled or (server.scope == "tenant" and server.tenant_id != ctx.tenant_id):
        raise AppError("RESOURCE_NOT_FOUND", "MCP server not found", 404)
    if server.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can sync global MCP server", 403)
    secret = (
        await decrypt_secret(db, server.secret_id, ctx.tenant_id, resource_scope=server.scope)
        if server.secret_id
        else {}
    )
    tools = await discover_mcp_tools(
        server.endpoint_url or "",
        server.transport,
        server.auth_type,
        server.auth_config,
        secret,
        server.timeout_ms,
        allow_internal=(server.scope == "global"),
    )
    server.cached_tools = tools
    server.last_synced_at = utcnow()
    server.sync_status = "ok"
    await db.commit()
    return {"id": str(server.id), "tool_count": len(tools), "tools": tools}


@router.delete("/{server_id}")
async def delete_mcp_server(
    server_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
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
