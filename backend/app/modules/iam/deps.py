import uuid
from dataclasses import dataclass
from datetime import UTC
from typing import Any

from fastapi import Depends, Header
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db, utcnow
from app.core.exceptions import AppError
from app.core.security import EnvelopeVault, decode_token, hash_api_key
from app.modules.iam.models import ApiKey, Secret, Tenant, TenantMembership, User

ROLE_RANK = {
    "member": 10,
    "developer": 20,
    "tenant_admin": 30,
    "platform_admin": 100,
}


def _api_key_role(scopes: list[str]) -> str:
    scope_set = set(scopes or [])
    if "*" in scope_set or "admin" in scope_set or "tenant:admin" in scope_set:
        return "tenant_admin"
    if any(s.endswith(":write") or s in ("developer", "write") for s in scope_set):
        return "developer"
    return "member"


def _has_scope(scopes: list[str], required_scope: str) -> bool:
    if "*" in scopes or required_scope in scopes:
        return True
    prefix = required_scope.split(":", 1)[0]
    return f"{prefix}:*" in scopes


@dataclass(frozen=True)
class RequestContext:
    user_id: uuid.UUID
    tenant_id: uuid.UUID | None
    role: str
    is_platform_admin: bool
    auth_type: str  # jwt | api_key
    scopes: list[str]


async def get_request_context(
    authorization: str | None = Header(default=None),
    x_api_key: str | None = Header(default=None, alias="X-API-Key"),
    x_tenant_id: str | None = Header(default=None, alias="X-Tenant-ID"),
    db: AsyncSession = Depends(get_db),
) -> RequestContext:
    # 1. API Key authentication
    if x_api_key:
        digest = hash_api_key(x_api_key)
        res = await db.execute(select(ApiKey).where(ApiKey.key_hash == digest))
        api_key = res.scalar_one_or_none()
        if not api_key or api_key.revoked_at is not None:
            raise AppError("AUTH_UNAUTHORIZED", "Invalid or revoked API key", 401)
        if api_key.expires_at:
            exp = api_key.expires_at if api_key.expires_at.tzinfo else api_key.expires_at.replace(tzinfo=UTC)
            if exp < utcnow():
                raise AppError("AUTH_UNAUTHORIZED", "API key expired", 401)
        tenant = await db.get(Tenant, api_key.tenant_id)
        if not tenant or tenant.status != "active":
            raise AppError("TENANT_FORBIDDEN", "Tenant is suspended or inactive", 403)
        api_key.last_used_at = utcnow()
        await db.commit()
        key_scopes = list(api_key.scopes or [])
        return RequestContext(
            user_id=api_key.created_by,
            tenant_id=api_key.tenant_id,
            role=_api_key_role(key_scopes),
            is_platform_admin=False,
            auth_type="api_key",
            scopes=key_scopes,
        )

    # 2. JWT Bearer authentication
    if not authorization or not authorization.startswith("Bearer "):
        raise AppError("AUTH_UNAUTHORIZED", "Missing Bearer token or X-API-Key", 401)
    token = authorization.removeprefix("Bearer ").strip()
    try:
        payload = decode_token(token)
    except Exception as exc:
        raise AppError("AUTH_UNAUTHORIZED", f"Invalid access token: {exc}", 401) from exc

    if payload.get("type") != "access":
        raise AppError("AUTH_UNAUTHORIZED", "Invalid token type", 401)

    user_id = uuid.UUID(payload["sub"])
    res = await db.execute(select(User).where(User.id == user_id, User.status == "active"))
    user = res.scalar_one_or_none()
    if not user:
        raise AppError("AUTH_UNAUTHORIZED", "User not found or disabled", 401)

    tenant_uuid: uuid.UUID | None = None
    role = "platform_admin" if user.is_platform_admin else "member"

    if x_tenant_id:
        try:
            tenant_uuid = uuid.UUID(x_tenant_id)
        except ValueError as exc:
            raise AppError("VALIDATION_ERROR", "Invalid X-Tenant-ID UUID", 422) from exc

        tenant = await db.get(Tenant, tenant_uuid)
        if not tenant:
            raise AppError("RESOURCE_NOT_FOUND", "Tenant not found", 404)
        if tenant.status != "active" and not user.is_platform_admin:
            raise AppError("TENANT_FORBIDDEN", "Tenant is suspended or inactive", 403)

        if not user.is_platform_admin:
            m_res = await db.execute(
                select(TenantMembership).where(
                    TenantMembership.tenant_id == tenant_uuid,
                    TenantMembership.user_id == user.id,
                )
            )
            membership = m_res.scalar_one_or_none()
            if not membership:
                raise AppError("TENANT_FORBIDDEN", "User does not belong to target tenant", 403)
            role = membership.role

    return RequestContext(
        user_id=user.id,
        tenant_id=tenant_uuid,
        role=role,
        is_platform_admin=user.is_platform_admin,
        auth_type="jwt",
        scopes=["*"],
    )


def require_role(
    min_role: str,
    require_tenant: bool = True,
    *,
    required_scope: str | None = None,
    allow_api_key: bool = True,
):
    async def _checker(ctx: RequestContext = Depends(get_request_context)) -> RequestContext:
        if not allow_api_key and ctx.auth_type == "api_key":
            raise AppError("RBAC_DENIED", "API keys are not permitted for this endpoint", 403)
        if require_tenant and ctx.tenant_id is None:
            raise AppError("TENANT_FORBIDDEN", "X-Tenant-ID header is required for this endpoint", 403)
        if ROLE_RANK.get(ctx.role, 0) < ROLE_RANK.get(min_role, 999):
            raise AppError("RBAC_DENIED", f"Requires role '{min_role}' or higher", 403)
        if required_scope and ctx.auth_type == "api_key" and not _has_scope(ctx.scopes, required_scope):
            raise AppError("RBAC_DENIED", f"API key missing required scope '{required_scope}'", 403)
        return ctx

    return _checker


def resolve_scope_and_tenant(ctx: RequestContext, requested_scope: str) -> tuple[str, uuid.UUID | None]:
    if requested_scope == "global":
        if not ctx.is_platform_admin:
            raise AppError("RBAC_DENIED", "Only platform_admin can manage global resources", 403)
        return "global", None
    if ctx.tenant_id is None:
        raise AppError("TENANT_FORBIDDEN", "Tenant context is required for tenant-scoped resources", 403)
    return "tenant", ctx.tenant_id


async def validate_secret_access(
    db: AsyncSession,
    secret_id: uuid.UUID | None,
    *,
    resource_scope: str,
    resource_tenant_id: uuid.UUID | None,
    ctx: RequestContext,
) -> Secret | None:
    """Validate that a secret exists and matches the target resource's scope & tenant boundary."""
    if secret_id is None:
        return None
    secret = await db.get(Secret, secret_id)
    if not secret:
        raise AppError("RESOURCE_NOT_FOUND", "Secret not found", 404)
    if secret.scope == "global":
        if not ctx.is_platform_admin:
            raise AppError("RBAC_DENIED", "Only platform_admin can reference global secrets", 403)
        if resource_scope != "global":
            raise AppError(
                "VALIDATION_ERROR",
                "Tenant-scoped resources cannot reference global secrets",
                422,
            )
    else:
        if resource_scope == "global":
            raise AppError(
                "VALIDATION_ERROR",
                "Global resources cannot reference tenant-scoped secrets",
                422,
            )
        if secret.tenant_id != resource_tenant_id:
            raise AppError("TENANT_FORBIDDEN", "Secret belongs to another tenant", 403)
    return secret


async def decrypt_secret(
    db: AsyncSession,
    secret_id: uuid.UUID,
    tenant_id: uuid.UUID | None,
    *,
    resource_scope: str | None = None,
) -> dict[str, Any]:
    res = await db.execute(select(Secret).where(Secret.id == secret_id))
    secret = res.scalar_one_or_none()
    if not secret:
        raise AppError("RESOURCE_NOT_FOUND", "Secret not found", 404)
    if resource_scope == "tenant" and secret.scope == "global":
        raise AppError("TENANT_FORBIDDEN", "Tenant resource cannot decrypt global secret", 403)
    if resource_scope == "global" and secret.scope != "global":
        raise AppError("TENANT_FORBIDDEN", "Global resource cannot decrypt tenant secret", 403)
    if secret.scope == "tenant" and secret.tenant_id != tenant_id:
        raise AppError("TENANT_FORBIDDEN", "Cannot access secret belonging to another tenant", 403)
    vault = EnvelopeVault()
    return vault.decrypt_dict(secret.encrypted_dek, secret.ciphertext, secret.nonce)
