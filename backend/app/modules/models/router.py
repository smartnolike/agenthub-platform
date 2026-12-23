import uuid
from decimal import Decimal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.exceptions import AppError
from app.modules.iam.deps import RequestContext, decrypt_secret, require_role, resolve_scope_and_tenant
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


class ModelConfigCreate(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    provider_id: uuid.UUID
    alias: str
    model_id: str
    display_name: str
    context_window: int = 128000
    capabilities: list[str] = Field(default_factory=lambda: ["tools"])
    default_params: dict = Field(default_factory=dict)
    input_price_per_1m: Decimal = Decimal("0")
    output_price_per_1m: Decimal = Decimal("0")
    cache_read_price_per_1m: Decimal = Decimal("0")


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
        .where(ModelProvider.enabled.is_(True), or_(ModelProvider.scope == "global", ModelProvider.tenant_id == ctx.tenant_id))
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
                "extra_config": p.extra_config,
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
    return {"id": str(provider.id), "scope": provider.scope, "name": provider.name, "provider_type": provider.provider_type}


@router.post("/providers/{provider_id}/test")
async def test_provider(
    provider_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    provider = await db.get(ModelProvider, provider_id)
    if not provider or (provider.scope == "tenant" and provider.tenant_id != ctx.tenant_id):
        raise AppError("RESOURCE_NOT_FOUND", "Provider not found", 404)
    secret = await decrypt_secret(db, provider.secret_id, ctx.tenant_id) if provider.secret_id else {}
    adapter = provider_registry.get(provider.provider_type)
    try:
        ok = await adapter.health_check(provider.base_url, secret, provider.extra_config)
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": ok}


@router.delete("/providers/{provider_id}")
async def delete_provider(
    provider_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("tenant_admin")),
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
    if not provider:
        raise AppError("RESOURCE_NOT_FOUND", "ModelProvider not found", 404)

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


@router.delete("/configs/{config_id}")
async def delete_model_config(
    config_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("tenant_admin")),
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
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    """Return effective models for current tenant (tenant alias overrides global alias)."""
    res = await db.execute(
        select(ModelConfig).where(
            ModelConfig.enabled.is_(True),
            or_(ModelConfig.scope == "global", ModelConfig.tenant_id == ctx.tenant_id),
        )
    )
    by_alias: dict[str, ModelConfig] = {}
    for cfg in res.scalars():
        existing = by_alias.get(cfg.alias)
        if existing is None or cfg.scope == "tenant":
            by_alias[cfg.alias] = cfg

    return {
        "items": [
            {
                "id": str(c.id),
                "scope": c.scope,
                "alias": c.alias,
                "model_id": c.model_id,
                "display_name": c.display_name,
                "context_window": c.context_window,
                "capabilities": c.capabilities,
                "input_price_per_1m": float(c.input_price_per_1m),
                "output_price_per_1m": float(c.output_price_per_1m),
            }
            for c in by_alias.values()
        ]
    }
