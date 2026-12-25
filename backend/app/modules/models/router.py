import uuid
from decimal import Decimal

from fastapi import APIRouter, Depends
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
from app.modules.models.models import ModelConfig, ModelProvider
from app.modules.models.spi import provider_registry

router = APIRouter(prefix="/models", tags=["Model Gateway"])


class ProviderCreate(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    name: str
    provider_type: str
    base_url: str | None = None
    secret_id: uuid.UUID | None = None
    extra_headers: dict = Field(default_factory=dict)
    extra_config: dict = Field(default_factory=dict)


class ProviderUpdate(BaseModel):
    name: str | None = None
    provider_type: str | None = None
    base_url: str | None = None
    secret_id: uuid.UUID | None = None
    extra_headers: dict | None = None
    extra_config: dict | None = None


class ModelConfigCreate(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    provider_id: uuid.UUID
    alias: str
    model_id: str
    display_name: str
    context_window: int = Field(default=128000, ge=1)
    capabilities: list[str] = Field(default_factory=lambda: ["tools"])
    default_params: dict = Field(default_factory=dict)
    input_price_per_1m: Decimal = Field(default=Decimal("0"), ge=0)
    output_price_per_1m: Decimal = Field(default=Decimal("0"), ge=0)
    cache_read_price_per_1m: Decimal = Field(default=Decimal("0"), ge=0)


class ModelConfigUpdate(BaseModel):
    provider_id: uuid.UUID | None = None
    alias: str | None = None
    model_id: str | None = None
    display_name: str | None = None
    context_window: int | None = Field(default=None, ge=1)
    capabilities: list[str] | None = None
    default_params: dict | None = None
    input_price_per_1m: Decimal | None = Field(default=None, ge=0)
    output_price_per_1m: Decimal | None = Field(default=None, ge=0)
    cache_read_price_per_1m: Decimal | None = Field(default=None, ge=0)


@router.get("/provider-types")
async def list_provider_types(ctx: RequestContext = Depends(require_role("member", require_tenant=False))):
    return {"items": provider_registry.list_types()}


@router.get("/providers")
async def list_providers(
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(ModelProvider)
        .where(
            ModelProvider.enabled.is_(True),
            or_(ModelProvider.scope == "global", ModelProvider.tenant_id == ctx.tenant_id),
        )
        .order_by(ModelProvider.created_at.desc())
    )
    return {
        "items": [
            {
                "id": str(p.id),
                "scope": p.scope,
                "name": p.name,
                "provider_type": p.provider_type,
                "base_url": p.base_url,
                "secret_id": str(p.secret_id) if p.secret_id else None,
                "extra_headers": p.extra_headers or {},
                "extra_config": p.extra_config or {},
                "enabled": p.enabled,
            }
            for p in res.scalars()
        ]
    }


@router.post("/providers", status_code=201)
async def create_provider(
    body: ProviderCreate,
    ctx: RequestContext = Depends(require_role("tenant_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    provider_registry.get(body.provider_type)
    scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    await validate_secret_access(
        db,
        body.secret_id,
        resource_scope=scope,
        resource_tenant_id=tenant_id,
        ctx=ctx,
    )
    if body.provider_type == "vertex_ai":
        project_id = (body.extra_config or {}).get("project_id") or (body.extra_config or {}).get("project")
        if not project_id:
            raise AppError("VALIDATION_ERROR", "Vertex AI provider requires extra_config.project_id", 422)
        if scope == "tenant" and body.secret_id is None:
            raise AppError(
                "VALIDATION_ERROR",
                "Tenant-scoped Vertex AI provider requires a Service Account JSON secret (ambient ADC is restricted to global providers)",
                422,
            )
    provider = ModelProvider(
        scope=scope,
        tenant_id=tenant_id,
        name=body.name,
        provider_type=body.provider_type,
        base_url=body.base_url,
        secret_id=body.secret_id,
        extra_headers=body.extra_headers,
        extra_config=body.extra_config,
    )
    db.add(provider)
    await db.commit()
    return {
        "id": str(provider.id),
        "scope": provider.scope,
        "name": provider.name,
        "provider_type": provider.provider_type,
    }


@router.patch("/providers/{provider_id}")
async def update_provider(
    provider_id: uuid.UUID,
    body: ProviderUpdate,
    ctx: RequestContext = Depends(require_role("tenant_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    provider = await db.get(ModelProvider, provider_id)
    if not provider or not provider.enabled:
        raise AppError("RESOURCE_NOT_FOUND", "Provider not found", 404)
    if provider.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can update global provider", 403)
    if provider.scope == "tenant" and provider.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "Provider belongs to another tenant", 403)

    updates = body.model_dump(exclude_unset=True)
    if "provider_type" in updates and updates["provider_type"]:
        provider_registry.get(updates["provider_type"])
    if "secret_id" in updates:
        await validate_secret_access(
            db,
            updates["secret_id"],
            resource_scope=provider.scope,
            resource_tenant_id=provider.tenant_id,
            ctx=ctx,
        )
    effective_type = updates.get("provider_type") or provider.provider_type
    effective_extra = updates.get("extra_config") if "extra_config" in updates else (provider.extra_config or {})
    effective_secret = updates.get("secret_id") if "secret_id" in updates else provider.secret_id
    if effective_type == "vertex_ai":
        project_id = (effective_extra or {}).get("project_id") or (effective_extra or {}).get("project")
        if not project_id:
            raise AppError("VALIDATION_ERROR", "Vertex AI provider requires extra_config.project_id", 422)
        if provider.scope == "tenant" and effective_secret is None:
            raise AppError(
                "VALIDATION_ERROR",
                "Tenant-scoped Vertex AI provider requires a Service Account JSON secret",
                422,
            )
    for field, val in updates.items():
        setattr(provider, field, val)
    await db.commit()
    return {
        "id": str(provider.id),
        "scope": provider.scope,
        "name": provider.name,
        "provider_type": provider.provider_type,
        "base_url": provider.base_url,
        "secret_id": str(provider.secret_id) if provider.secret_id else None,
        "extra_headers": provider.extra_headers or {},
        "extra_config": provider.extra_config or {},
    }


@router.post("/providers/{provider_id}/test")
async def test_provider(
    provider_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    provider = await db.get(ModelProvider, provider_id)
    if not provider or not provider.enabled or (provider.scope == "tenant" and provider.tenant_id != ctx.tenant_id):
        raise AppError("RESOURCE_NOT_FOUND", "Provider not found", 404)
    secret = (
        await decrypt_secret(db, provider.secret_id, ctx.tenant_id, resource_scope=provider.scope)
        if provider.secret_id
        else {}
    )
    adapter = provider_registry.get(provider.provider_type)
    extra_cfg = dict(provider.extra_config or {})
    extra_cfg["_allow_adc"] = provider.scope == "global"
    extra_cfg["_allow_internal"] = provider.scope == "global"
    try:
        ok = await adapter.health_check(provider.base_url, secret, extra_cfg)
    except AppError:
        raise
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": ok}


@router.delete("/providers/{provider_id}")
async def delete_provider(
    provider_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("tenant_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    provider = await db.get(ModelProvider, provider_id)
    if not provider:
        raise AppError("RESOURCE_NOT_FOUND", "Provider not found", 404)
    if provider.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can delete global provider", 403)
    if provider.scope == "tenant" and provider.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "Provider belongs to another tenant", 403)
    provider.enabled = False
    await db.commit()
    return {"status": "deleted"}


@router.post("/configs", status_code=201)
async def create_model_config(
    body: ModelConfigCreate,
    ctx: RequestContext = Depends(require_role("tenant_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    provider = await db.get(ModelProvider, body.provider_id)
    if not provider or not provider.enabled:
        raise AppError("RESOURCE_NOT_FOUND", "ModelProvider not found", 404)
    if scope == "global" and provider.scope != "global":
        raise AppError("VALIDATION_ERROR", "Global model config must reference a global provider", 422)
    if provider.scope == "tenant" and provider.tenant_id != tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "Provider belongs to another tenant", 403)

    cfg = ModelConfig(
        scope=scope,
        tenant_id=tenant_id,
        provider_id=body.provider_id,
        alias=body.alias,
        model_id=body.model_id,
        display_name=body.display_name,
        context_window=body.context_window,
        capabilities=body.capabilities,
        default_params=body.default_params,
        input_price_per_1m=body.input_price_per_1m,
        output_price_per_1m=body.output_price_per_1m,
        cache_read_price_per_1m=body.cache_read_price_per_1m,
    )
    db.add(cfg)
    await db.commit()
    return {"id": str(cfg.id), "alias": cfg.alias, "model_id": cfg.model_id, "scope": cfg.scope}


@router.patch("/configs/{config_id}")
async def update_model_config(
    config_id: uuid.UUID,
    body: ModelConfigUpdate,
    ctx: RequestContext = Depends(require_role("tenant_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    cfg = await db.get(ModelConfig, config_id)
    if not cfg or not cfg.enabled:
        raise AppError("RESOURCE_NOT_FOUND", "ModelConfig not found", 404)
    if cfg.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can update global model config", 403)
    if cfg.scope == "tenant" and cfg.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "ModelConfig belongs to another tenant", 403)

    updates = body.model_dump(exclude_unset=True)
    if "provider_id" in updates and updates["provider_id"]:
        provider = await db.get(ModelProvider, updates["provider_id"])
        if not provider or not provider.enabled:
            raise AppError("RESOURCE_NOT_FOUND", "ModelProvider not found", 404)
        if cfg.scope == "global" and provider.scope != "global":
            raise AppError("VALIDATION_ERROR", "Global model config must reference a global provider", 422)
        if provider.scope == "tenant" and provider.tenant_id != cfg.tenant_id and not ctx.is_platform_admin:
            raise AppError("TENANT_FORBIDDEN", "Provider belongs to another tenant", 403)

    for field, val in updates.items():
        setattr(cfg, field, val)
    await db.commit()
    return {
        "id": str(cfg.id),
        "scope": cfg.scope,
        "provider_id": str(cfg.provider_id),
        "alias": cfg.alias,
        "model_id": cfg.model_id,
        "display_name": cfg.display_name,
        "context_window": cfg.context_window,
        "capabilities": cfg.capabilities,
        "default_params": cfg.default_params or {},
        "input_price_per_1m": float(cfg.input_price_per_1m),
        "output_price_per_1m": float(cfg.output_price_per_1m),
        "cache_read_price_per_1m": float(cfg.cache_read_price_per_1m),
    }


@router.delete("/configs/{config_id}")
async def delete_model_config(
    config_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("tenant_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    cfg = await db.get(ModelConfig, config_id)
    if not cfg:
        raise AppError("RESOURCE_NOT_FOUND", "ModelConfig not found", 404)
    if cfg.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can delete global model config", 403)
    if cfg.scope == "tenant" and cfg.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "ModelConfig belongs to another tenant", 403)
    cfg.enabled = False
    await db.commit()
    return {"status": "deleted"}


@router.get("/resolved")
async def list_resolved_models(
    capability: str | None = None,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    """Return effective models for current tenant (tenant alias overrides global alias)."""
    res = await db.execute(
        select(ModelConfig)
        .join(ModelProvider, ModelProvider.id == ModelConfig.provider_id)
        .where(
            ModelConfig.enabled.is_(True),
            ModelProvider.enabled.is_(True),
            or_(ModelConfig.scope == "global", ModelConfig.tenant_id == ctx.tenant_id),
        )
        .order_by(ModelConfig.updated_at.desc())
    )
    by_alias: dict[str, ModelConfig] = {}
    for cfg in res.scalars():
        existing = by_alias.get(cfg.alias)
        if existing is None or cfg.scope == "tenant":
            by_alias[cfg.alias] = cfg

    items = list(by_alias.values())
    if capability:
        cap = capability.strip().lower()
        if cap == "chat":
            items = [
                c
                for c in items
                if (
                    not c.capabilities
                    or "chat" in [str(x).lower() for x in c.capabilities]
                    or not (set(str(x).lower() for x in c.capabilities) <= {"embedding", "rerank"})
                )
            ]
        else:
            items = [c for c in items if cap in [str(x).lower() for x in (c.capabilities or [])]]

    return {
        "items": [
            {
                "id": str(c.id),
                "scope": c.scope,
                "provider_id": str(c.provider_id),
                "alias": c.alias,
                "model_id": c.model_id,
                "display_name": c.display_name,
                "context_window": c.context_window,
                "capabilities": c.capabilities,
                "default_params": c.default_params or {},
                "input_price_per_1m": float(c.input_price_per_1m),
                "output_price_per_1m": float(c.output_price_per_1m),
                "cache_read_price_per_1m": float(c.cache_read_price_per_1m),
            }
            for c in items
        ]
    }
