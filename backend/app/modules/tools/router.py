import uuid
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.exceptions import AppError
from app.modules.iam.deps import (
    RequestContext,
    decrypt_secret,
    require_role,
    resolve_scope_and_tenant,
    validate_secret_access,
)
from app.modules.tools.models import CustomTool
from app.modules.tools.spi import HttpApiTool, ToolSpec

router = APIRouter(prefix="/tools", tags=["Unified Tool Registry"])


class CustomToolCreate(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    name: str = Field(min_length=2, max_length=128)
    display_name: str
    description: str
    tool_type: str = Field(pattern="^(builtin|http_api|python_plugin|sandbox_script)$")
    input_schema: dict[str, Any] = Field(default_factory=lambda: {"type": "object", "properties": {}})
    execution_config: dict[str, Any] = Field(default_factory=dict)
    secret_id: uuid.UUID | None = None
    require_approval: bool = False


class CustomToolUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=128)
    display_name: str | None = None
    description: str | None = None
    tool_type: str | None = Field(default=None, pattern="^(builtin|http_api|python_plugin|sandbox_script)$")
    input_schema: dict[str, Any] | None = None
    execution_config: dict[str, Any] | None = None
    secret_id: uuid.UUID | None = None
    require_approval: bool | None = None


class ToolTestRequest(BaseModel):
    arguments: dict[str, Any] = Field(default_factory=dict)


def _serialize_tool(t: CustomTool) -> dict[str, Any]:
    return {
        "id": str(t.id),
        "scope": t.scope,
        "name": t.name,
        "display_name": t.display_name,
        "description": t.description,
        "tool_type": t.tool_type,
        "input_schema": t.input_schema or {"type": "object", "properties": {}},
        "execution_config": t.execution_config or {},
        "secret_id": str(t.secret_id) if t.secret_id else None,
        "require_approval": t.require_approval,
        "updated_at": t.updated_at,
    }


@router.get("")
async def list_tools(
    q: str | None = Query(default=None),
    tool_type: str | None = Query(default=None),
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(CustomTool).where(
        CustomTool.enabled.is_(True),
        or_(CustomTool.scope == "global", CustomTool.tenant_id == ctx.tenant_id),
    )
    if tool_type:
        stmt = stmt.where(CustomTool.tool_type == tool_type)
    stmt = stmt.order_by(CustomTool.updated_at.desc())
    rows = list((await db.execute(stmt)).scalars())
    if q:
        ql = q.lower()
        rows = [
            t
            for t in rows
            if ql in t.name.lower() or ql in t.display_name.lower() or ql in t.description.lower()
        ]
    return {"items": [_serialize_tool(t) for t in rows]}


@router.post("", status_code=201)
async def create_tool(
    body: CustomToolCreate,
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
    exec_cfg = dict(body.execution_config or {})
    if exec_cfg.get("allow_internal_hosts") and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can enable allow_internal_hosts", 403)
    tool = CustomTool(
        scope=scope,
        tenant_id=tenant_id,
        name=body.name,
        display_name=body.display_name,
        description=body.description,
        tool_type=body.tool_type,
        input_schema=body.input_schema,
        execution_config=exec_cfg,
        secret_id=body.secret_id,
        require_approval=body.require_approval,
        created_by=ctx.user_id,
    )
    db.add(tool)
    await db.commit()
    return {"id": str(tool.id), "name": tool.name, "tool_type": tool.tool_type, "scope": tool.scope}


@router.patch("/{tool_id}")
async def update_tool(
    tool_id: uuid.UUID,
    body: CustomToolUpdate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    tool = await db.get(CustomTool, tool_id)
    if not tool or not tool.enabled:
        raise AppError("RESOURCE_NOT_FOUND", "Tool not found", 404)
    if tool.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can update global tools", 403)
    if tool.scope == "tenant" and tool.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "Tool belongs to another tenant", 403)

    updates = body.model_dump(exclude_unset=True)
    if "secret_id" in updates:
        await validate_secret_access(
            db,
            updates["secret_id"],
            resource_scope=tool.scope,
            resource_tenant_id=tool.tenant_id,
            ctx=ctx,
        )
    if "execution_config" in updates and isinstance(updates["execution_config"], dict):
        if updates["execution_config"].get("allow_internal_hosts") and not ctx.is_platform_admin:
            raise AppError("RBAC_DENIED", "Only platform_admin can enable allow_internal_hosts", 403)
    for field, val in updates.items():
        setattr(tool, field, val)
    await db.commit()
    return _serialize_tool(tool)


@router.post("/{tool_id}/test")
async def test_tool(
    tool_id: uuid.UUID,
    body: ToolTestRequest,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    tool = await db.get(CustomTool, tool_id)
    if not tool or not tool.enabled or (tool.scope == "tenant" and tool.tenant_id != ctx.tenant_id):
        raise AppError("RESOURCE_NOT_FOUND", "Tool not found", 404)
    if tool.tool_type == "http_api":
        secret = (
            await decrypt_secret(db, tool.secret_id, ctx.tenant_id, resource_scope=tool.scope)
            if tool.secret_id
            else {}
        )
        spec = ToolSpec(
            name=tool.name,
            description=tool.description,
            input_schema=tool.input_schema,
            tool_type=tool.tool_type,
            source_id=str(tool.id),
        )
        result = await HttpApiTool(
            spec,
            tool.execution_config,
            secret,
            allow_internal_override=(tool.scope == "global"),
        ).invoke(body.arguments, ctx=None)
        return {"ok": True, "result": result}
    return {"ok": True, "message": f"Tool type '{tool.tool_type}' validated; invoke inside agent runtime."}


@router.delete("/{tool_id}")
async def delete_tool(
    tool_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    tool = await db.get(CustomTool, tool_id)
    if not tool:
        raise AppError("RESOURCE_NOT_FOUND", "Tool not found", 404)
    if tool.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can delete global tools", 403)
    if tool.scope == "tenant" and tool.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "Tool belongs to another tenant", 403)
    tool.enabled = False
    await db.commit()
    return {"status": "deleted"}
