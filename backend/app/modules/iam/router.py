import uuid
from datetime import timedelta

from fastapi import APIRouter, Cookie, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_db, new_uuid, utcnow
from app.core.exceptions import AppError
from app.core.redis import get_redis
from app.core.security import (
    EnvelopeVault,
    create_access_token,
    create_refresh_token,
    decode_token,
    generate_api_key,
    hash_password,
    verify_password,
)
from app.modules.agents.models import Agent
from app.modules.billing.models import TenantQuota
from app.modules.iam.deps import RequestContext, get_request_context, require_role, resolve_scope_and_tenant
from app.modules.iam.models import ApiKey, Secret, Tenant, TenantMembership, User

router = APIRouter(tags=["IAM & Tenants"])


class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    password: str


class TenantCreate(BaseModel):
    slug: str = Field(min_length=2, max_length=64)
    name: str = Field(min_length=1, max_length=128)
    initial_admin_user_id: uuid.UUID | None = None


class TenantUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    status: str | None = Field(default=None, pattern="^(active|suspended)$")


class MemberAddRequest(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    display_name: str | None = None
    password: str | None = None
    role: str = Field(default="developer", pattern="^(tenant_admin|developer|member)$")


class MemberRoleUpdate(BaseModel):
    role: str = Field(pattern="^(tenant_admin|developer|member)$")


class UserMembershipInput(BaseModel):
    tenant_id: uuid.UUID
    role: str = Field(default="developer", pattern="^(tenant_admin|developer|member)$")


class UserCreate(BaseModel):
    email: str = Field(min_length=3, max_length=255)
    display_name: str | None = None
    password: str = Field(min_length=6, max_length=128)
    is_platform_admin: bool = False
    memberships: list[UserMembershipInput] = Field(default_factory=list)


class UserUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=128)
    status: str | None = Field(default=None, pattern="^(active|disabled)$")
    is_platform_admin: bool | None = None
    password: str | None = Field(default=None, min_length=6, max_length=128)


class UserMembershipsSyncRequest(BaseModel):
    memberships: list[UserMembershipInput] = Field(default_factory=list)


class ApiKeyCreate(BaseModel):
    name: str = Field(min_length=1, max_length=128)
    scopes: list[str] = Field(default_factory=lambda: ["agent:run"])
    expires_in_days: int | None = Field(default=90, ge=1, le=365)


class SecretCreate(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    name: str = Field(min_length=1, max_length=128)
    category: str = Field(
        default="general",
        pattern="^(llm_api_key|mcp_auth|tool_auth|github_pat|general)$",
    )
    description: str | None = None
    data: dict


class SecretUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    category: str | None = Field(
        default=None,
        pattern="^(llm_api_key|mcp_auth|tool_auth|github_pat|general)$",
    )
    description: str | None = None
    data: dict | None = None


@router.post("/auth/login")
async def login(body: LoginRequest, response: Response, db: AsyncSession = Depends(get_db)):
    res = await db.execute(select(User).where(User.email == body.email))
    user = res.scalar_one_or_none()
    if not user or not user.password_hash or not verify_password(body.password, user.password_hash):
        raise AppError("AUTH_UNAUTHORIZED", "Invalid email or password", 401)
    if user.status != "active":
        raise AppError("AUTH_UNAUTHORIZED", "Account disabled", 401)

    user.last_login_at = utcnow()
    await db.commit()

    access_token = create_access_token(str(user.id), {"is_platform_admin": user.is_platform_admin})
    jti = str(new_uuid())
    refresh_token = create_refresh_token(str(user.id), jti)

    redis = await get_redis()
    settings = get_settings()
    await redis.set(f"refresh:{jti}", str(user.id), ex=settings.refresh_token_expire_days * 86400)

    response.set_cookie(
        key="agenthub_refresh",
        value=refresh_token,
        httponly=True,
        secure=settings.app_env != "development",
        samesite="lax",
        path="/api/v1/auth",
        max_age=settings.refresh_token_expire_days * 86400,
    )
    return {"access_token": access_token, "token_type": "bearer"}


@router.post("/auth/refresh")
async def refresh_token(
    response: Response,
    agenthub_refresh: str | None = Cookie(default=None),
    db: AsyncSession = Depends(get_db),
):
    if not agenthub_refresh:
        raise AppError("AUTH_UNAUTHORIZED", "Missing refresh cookie", 401)
    try:
        payload = decode_token(agenthub_refresh)
    except Exception as exc:
        raise AppError("AUTH_UNAUTHORIZED", f"Invalid refresh token: {exc}", 401) from exc

    if payload.get("type") != "refresh":
        raise AppError("AUTH_UNAUTHORIZED", "Invalid refresh token type", 401)

    jti = payload.get("jti")
    redis = await get_redis()
    if not jti or not await redis.get(f"refresh:{jti}"):
        raise AppError("AUTH_UNAUTHORIZED", "Refresh token revoked or expired", 401)

    user = await db.get(User, uuid.UUID(payload["sub"]))
    if not user or user.status != "active":
        raise AppError("AUTH_UNAUTHORIZED", "User disabled", 401)

    # Rotate refresh token jti
    settings = get_settings()
    await redis.delete(f"refresh:{jti}")
    new_jti = str(new_uuid())
    new_refresh = create_refresh_token(str(user.id), new_jti)
    await redis.set(f"refresh:{new_jti}", str(user.id), ex=settings.refresh_token_expire_days * 86400)
    response.set_cookie(
        key="agenthub_refresh",
        value=new_refresh,
        httponly=True,
        secure=settings.app_env != "development",
        samesite="lax",
        path="/api/v1/auth",
        max_age=settings.refresh_token_expire_days * 86400,
    )

    access_token = create_access_token(str(user.id), {"is_platform_admin": user.is_platform_admin})
    return {"access_token": access_token, "token_type": "bearer"}


@router.post("/auth/logout")
async def logout(response: Response, agenthub_refresh: str | None = Cookie(default=None)):
    if agenthub_refresh:
        try:
            payload = decode_token(agenthub_refresh)
            jti = payload.get("jti")
            if jti:
                redis = await get_redis()
                await redis.delete(f"refresh:{jti}")
        except Exception:
            pass
    response.delete_cookie("agenthub_refresh", path="/api/v1/auth")
    return {"status": "ok"}


@router.get("/auth/me")
async def get_me(ctx: RequestContext = Depends(get_request_context), db: AsyncSession = Depends(get_db)):
    user = await db.get(User, ctx.user_id)
    if not user:
        raise AppError("AUTH_UNAUTHORIZED", "User not found", 401)

    if ctx.auth_type == "api_key":
        tenant = await db.get(Tenant, ctx.tenant_id) if ctx.tenant_id else None
        tenants = (
            [{"id": str(tenant.id), "slug": tenant.slug, "name": tenant.name, "role": ctx.role}]
            if tenant and tenant.status == "active"
            else []
        )
    elif ctx.is_platform_admin:
        t_res = await db.execute(select(Tenant).where(Tenant.status == "active").order_by(Tenant.created_at))
        tenants = [{"id": str(t.id), "slug": t.slug, "name": t.name, "role": "platform_admin"} for t in t_res.scalars()]
    else:
        q = (
            select(Tenant, TenantMembership.role)
            .join(TenantMembership, TenantMembership.tenant_id == Tenant.id)
            .where(TenantMembership.user_id == user.id, Tenant.status == "active")
        )
        rows = (await db.execute(q)).all()
        tenants = [{"id": str(t.id), "slug": t.slug, "name": t.name, "role": r} for t, r in rows]

    return {
        "id": str(user.id),
        "email": user.email,
        "display_name": user.display_name,
        "is_platform_admin": ctx.is_platform_admin,
        "auth_type": ctx.auth_type,
        "tenants": tenants,
    }


@router.get("/tenants")
async def list_tenants(
    ctx: RequestContext = Depends(require_role("platform_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(select(Tenant).order_by(Tenant.created_at.desc()))
    tenants = list(res.scalars())

    member_counts_res = await db.execute(
        select(TenantMembership.tenant_id, func.count(TenantMembership.id)).group_by(TenantMembership.tenant_id)
    )
    member_counts = {row[0]: int(row[1]) for row in member_counts_res.all()}

    agent_counts_res = await db.execute(
        select(Agent.tenant_id, func.count(Agent.id))
        .where(Agent.tenant_id.is_not(None), Agent.status != "archived")
        .group_by(Agent.tenant_id)
    )
    agent_counts = {row[0]: int(row[1]) for row in agent_counts_res.all()}

    return {
        "items": [
            {
                "id": str(t.id),
                "slug": t.slug,
                "name": t.name,
                "status": t.status,
                "member_count": member_counts.get(t.id, 0),
                "agent_count": agent_counts.get(t.id, 0),
                "created_at": t.created_at,
            }
            for t in tenants
        ]
    }


@router.post("/tenants", status_code=201)
async def create_tenant(
    body: TenantCreate,
    ctx: RequestContext = Depends(require_role("platform_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    exists = await db.execute(select(Tenant).where(Tenant.slug == body.slug))
    if exists.scalar_one_or_none():
        raise AppError("CONFLICT", f"Tenant slug '{body.slug}' already exists", 409)

    tenant = Tenant(slug=body.slug, name=body.name)
    db.add(tenant)
    await db.flush()
    db.add(TenantQuota(tenant_id=tenant.id))
    if body.initial_admin_user_id:
        init_user = await db.get(User, body.initial_admin_user_id)
        if not init_user:
            raise AppError("RESOURCE_NOT_FOUND", "Initial admin user not found", 404)
        db.add(TenantMembership(tenant_id=tenant.id, user_id=init_user.id, role="tenant_admin"))
    await db.commit()
    return {"id": str(tenant.id), "slug": tenant.slug, "name": tenant.name, "status": tenant.status}


@router.patch("/tenants/{tenant_id}")
async def update_tenant(
    tenant_id: uuid.UUID,
    body: TenantUpdate,
    ctx: RequestContext = Depends(require_role("platform_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    tenant = await db.get(Tenant, tenant_id)
    if not tenant:
        raise AppError("RESOURCE_NOT_FOUND", "Tenant not found", 404)
    if body.name is not None:
        tenant.name = body.name.strip()
    if body.status is not None:
        tenant.status = body.status
    await db.commit()
    return {"id": str(tenant.id), "slug": tenant.slug, "name": tenant.name, "status": tenant.status}


@router.get("/tenants/{tenant_id}/members")
async def list_tenant_members(
    tenant_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    if not ctx.is_platform_admin and ctx.tenant_id != tenant_id:
        raise AppError("TENANT_FORBIDDEN", "Cannot view another tenant's members", 403)
    q = (
        select(TenantMembership, User)
        .join(User, User.id == TenantMembership.user_id)
        .where(TenantMembership.tenant_id == tenant_id)
        .order_by(TenantMembership.created_at.desc())
    )
    rows = (await db.execute(q)).all()
    return {
        "items": [
            {
                "user_id": str(u.id),
                "email": u.email,
                "display_name": u.display_name,
                "role": m.role,
                "status": u.status,
                "is_platform_admin": u.is_platform_admin,
                "joined_at": m.created_at,
            }
            for m, u in rows
        ]
    }


@router.post("/tenants/{tenant_id}/members", status_code=201)
async def add_tenant_member(
    tenant_id: uuid.UUID,
    body: MemberAddRequest,
    ctx: RequestContext = Depends(require_role("tenant_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    if not ctx.is_platform_admin and ctx.tenant_id != tenant_id:
        raise AppError("TENANT_FORBIDDEN", "Cannot manage another tenant's members", 403)

    res = await db.execute(select(User).where(User.email == body.email))
    user = res.scalar_one_or_none()
    if not user:
        if not body.password:
            raise AppError("VALIDATION_ERROR", "Password required when creating a new user", 422)
        user = User(
            email=body.email,
            display_name=body.display_name or body.email.split("@")[0],
            password_hash=hash_password(body.password),
        )
        db.add(user)
        await db.flush()

    m_res = await db.execute(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user.id,
        )
    )
    membership = m_res.scalar_one_or_none()
    if membership:
        membership.role = body.role
    else:
        membership = TenantMembership(tenant_id=tenant_id, user_id=user.id, role=body.role)
        db.add(membership)
    await db.commit()
    return {"user_id": str(user.id), "email": user.email, "tenant_id": str(tenant_id), "role": membership.role}


@router.patch("/tenants/{tenant_id}/members/{user_id}")
async def update_tenant_member_role(
    tenant_id: uuid.UUID,
    user_id: uuid.UUID,
    body: MemberRoleUpdate,
    ctx: RequestContext = Depends(require_role("tenant_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    if not ctx.is_platform_admin and ctx.tenant_id != tenant_id:
        raise AppError("TENANT_FORBIDDEN", "Cannot manage another tenant's members", 403)
    res = await db.execute(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
        )
    )
    membership = res.scalar_one_or_none()
    if not membership:
        raise AppError("RESOURCE_NOT_FOUND", "Membership not found", 404)
    membership.role = body.role
    await db.commit()
    return {"user_id": str(user_id), "tenant_id": str(tenant_id), "role": membership.role}


@router.delete("/tenants/{tenant_id}/members/{user_id}")
async def remove_tenant_member(
    tenant_id: uuid.UUID,
    user_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("tenant_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    if not ctx.is_platform_admin and ctx.tenant_id != tenant_id:
        raise AppError("TENANT_FORBIDDEN", "Cannot manage another tenant's members", 403)
    res = await db.execute(
        select(TenantMembership).where(
            TenantMembership.tenant_id == tenant_id,
            TenantMembership.user_id == user_id,
        )
    )
    membership = res.scalar_one_or_none()
    if not membership:
        raise AppError("RESOURCE_NOT_FOUND", "Membership not found", 404)
    await db.delete(membership)
    await db.commit()
    return {"status": "removed"}


@router.get("/users")
async def list_users(
    ctx: RequestContext = Depends(require_role("platform_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    users = list((await db.execute(select(User).order_by(User.created_at.desc()))).scalars())
    m_rows = (
        await db.execute(
            select(TenantMembership, Tenant)
            .join(Tenant, Tenant.id == TenantMembership.tenant_id)
            .order_by(Tenant.created_at)
        )
    ).all()
    by_user: dict[uuid.UUID, list[dict]] = {}
    for m, t in m_rows:
        by_user.setdefault(m.user_id, []).append(
            {
                "tenant_id": str(t.id),
                "tenant_slug": t.slug,
                "tenant_name": t.name,
                "role": m.role,
            }
        )
    return {
        "items": [
            {
                "id": str(u.id),
                "email": u.email,
                "display_name": u.display_name,
                "status": u.status,
                "is_platform_admin": u.is_platform_admin,
                "last_login_at": u.last_login_at,
                "created_at": u.created_at,
                "memberships": by_user.get(u.id, []),
            }
            for u in users
        ]
    }


@router.post("/users", status_code=201)
async def create_user(
    body: UserCreate,
    ctx: RequestContext = Depends(require_role("platform_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    email = body.email.strip().lower()
    exists = await db.execute(select(User).where(User.email == email))
    if exists.scalar_one_or_none():
        raise AppError("CONFLICT", f"User email '{email}' already exists", 409)

    user = User(
        email=email,
        display_name=(body.display_name or "").strip() or email.split("@")[0],
        password_hash=hash_password(body.password),
        is_platform_admin=body.is_platform_admin,
    )
    db.add(user)
    await db.flush()

    seen_tenants: set[uuid.UUID] = set()
    for item in body.memberships:
        if item.tenant_id in seen_tenants:
            continue
        tenant = await db.get(Tenant, item.tenant_id)
        if not tenant:
            raise AppError("RESOURCE_NOT_FOUND", f"Tenant '{item.tenant_id}' not found", 404)
        seen_tenants.add(item.tenant_id)
        db.add(TenantMembership(tenant_id=item.tenant_id, user_id=user.id, role=item.role))

    await db.commit()
    return {
        "id": str(user.id),
        "email": user.email,
        "display_name": user.display_name,
        "status": user.status,
        "is_platform_admin": user.is_platform_admin,
    }


@router.patch("/users/{user_id}")
async def update_user(
    user_id: uuid.UUID,
    body: UserUpdate,
    ctx: RequestContext = Depends(require_role("platform_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise AppError("RESOURCE_NOT_FOUND", "User not found", 404)
    if user.id == ctx.user_id:
        if body.status == "disabled":
            raise AppError("VALIDATION_ERROR", "Cannot disable your own account", 400)
        if body.is_platform_admin is False:
            raise AppError("VALIDATION_ERROR", "Cannot revoke your own platform admin privilege", 400)

    if body.display_name is not None:
        user.display_name = body.display_name.strip()
    if body.status is not None:
        user.status = body.status
    if body.is_platform_admin is not None:
        user.is_platform_admin = body.is_platform_admin
    if body.password:
        user.password_hash = hash_password(body.password)

    await db.commit()
    return {
        "id": str(user.id),
        "email": user.email,
        "display_name": user.display_name,
        "status": user.status,
        "is_platform_admin": user.is_platform_admin,
    }


@router.put("/users/{user_id}/memberships")
async def sync_user_memberships(
    user_id: uuid.UUID,
    body: UserMembershipsSyncRequest,
    ctx: RequestContext = Depends(require_role("platform_admin", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    user = await db.get(User, user_id)
    if not user:
        raise AppError("RESOURCE_NOT_FOUND", "User not found", 404)

    desired: dict[uuid.UUID, str] = {}
    for item in body.memberships:
        tenant = await db.get(Tenant, item.tenant_id)
        if not tenant:
            raise AppError("RESOURCE_NOT_FOUND", f"Tenant '{item.tenant_id}' not found", 404)
        desired[item.tenant_id] = item.role

    await db.execute(delete(TenantMembership).where(TenantMembership.user_id == user_id))
    for tid, role in desired.items():
        db.add(TenantMembership(tenant_id=tid, user_id=user_id, role=role))
    await db.commit()
    return {"user_id": str(user_id), "count": len(desired)}


@router.get("/api-keys")
async def list_api_keys(
    ctx: RequestContext = Depends(require_role("developer", allow_api_key=False)),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(ApiKey).where(ApiKey.tenant_id == ctx.tenant_id, ApiKey.revoked_at.is_(None)).order_by(ApiKey.created_at.desc())
    )
    return {
        "items": [
            {
                "id": str(k.id),
                "name": k.name,
                "key_prefix": k.key_prefix,
                "scopes": k.scopes,
                "expires_at": k.expires_at,
                "last_used_at": k.last_used_at,
            }
            for k in res.scalars()
        ]
    }


@router.post("/api-keys", status_code=201)
async def create_api_key(
    body: ApiKeyCreate,
    ctx: RequestContext = Depends(require_role("developer", allow_api_key=False)),
    db: AsyncSession = Depends(get_db),
):
    plaintext, prefix, digest = generate_api_key()
    expires_at = utcnow() + timedelta(days=body.expires_in_days) if body.expires_in_days else None
    key = ApiKey(
        tenant_id=ctx.tenant_id,
        created_by=ctx.user_id,
        name=body.name,
        key_prefix=prefix,
        key_hash=digest,
        scopes=body.scopes,
        expires_at=expires_at,
    )
    db.add(key)
    await db.commit()
    return {
        "id": str(key.id),
        "name": key.name,
        "key_prefix": key.key_prefix,
        "plaintext_key": plaintext,  # Returned once only
        "expires_at": key.expires_at,
    }


@router.delete("/api-keys/{key_id}")
async def revoke_api_key(
    key_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer", allow_api_key=False)),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(select(ApiKey).where(ApiKey.id == key_id, ApiKey.tenant_id == ctx.tenant_id))
    key = res.scalar_one_or_none()
    if not key:
        raise AppError("RESOURCE_NOT_FOUND", "API key not found", 404)
    key.revoked_at = utcnow()
    await db.commit()
    return {"status": "revoked"}


@router.get("/secrets")
async def list_secrets(
    category: str | None = None,
    q: str | None = None,
    ctx: RequestContext = Depends(require_role("developer", allow_api_key=False)),
    db: AsyncSession = Depends(get_db),
):
    from sqlalchemy import func

    from app.modules.mcp.models import McpServer
    from app.modules.models.models import ModelProvider
    from app.modules.skills.models import Skill
    from app.modules.tools.models import CustomTool

    if ctx.is_platform_admin:
        stmt = select(Secret).where(or_(Secret.scope == "global", Secret.tenant_id == ctx.tenant_id))
    else:
        stmt = select(Secret).where(Secret.scope == "tenant", Secret.tenant_id == ctx.tenant_id)
    if category:
        stmt = stmt.where(Secret.category == category)
    stmt = stmt.order_by(Secret.updated_at.desc())
    rows = list((await db.execute(stmt)).scalars())
    if q:
        ql = q.lower()
        rows = [s for s in rows if ql in s.name.lower() or ql in (s.description or "").lower()]

    # Aggregate active resource references per secret_id
    usage_counts: dict[uuid.UUID, int] = {}
    for model_cls, col in (
        (ModelProvider, ModelProvider.secret_id),
        (McpServer, McpServer.secret_id),
        (CustomTool, CustomTool.secret_id),
        (Skill, Skill.github_secret_id),
    ):
        cnt_rows = (
            await db.execute(
                select(col, func.count())
                .where(col.is_not(None), model_cls.enabled.is_(True))
                .group_by(col)
            )
        ).all()
        for sid, cnt in cnt_rows:
            if sid:
                usage_counts[sid] = usage_counts.get(sid, 0) + int(cnt)

    return {
        "items": [
            {
                "id": str(s.id),
                "scope": s.scope,
                "name": s.name,
                "category": s.category,
                "description": s.description,
                "key_version": s.key_version,
                "usage_count": usage_counts.get(s.id, 0),
                "updated_at": s.updated_at,
            }
            for s in rows
        ]
    }


@router.post("/secrets", status_code=201)
async def create_secret(
    body: SecretCreate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False, allow_api_key=False)),
    db: AsyncSession = Depends(get_db),
):
    scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    vault = EnvelopeVault()
    enc_dek, ciphertext, nonce = vault.encrypt_dict(body.data)
    secret = Secret(
        scope=scope,
        tenant_id=tenant_id,
        name=body.name,
        category=body.category,
        description=body.description,
        encrypted_dek=enc_dek,
        ciphertext=ciphertext,
        nonce=nonce,
        created_by=ctx.user_id,
    )
    db.add(secret)
    await db.commit()
    return {
        "id": str(secret.id),
        "scope": secret.scope,
        "name": secret.name,
        "category": secret.category,
        "key_version": secret.key_version,
    }


@router.patch("/secrets/{secret_id}")
async def update_secret(
    secret_id: uuid.UUID,
    body: SecretUpdate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False, allow_api_key=False)),
    db: AsyncSession = Depends(get_db),
):
    secret = await db.get(Secret, secret_id)
    if not secret:
        raise AppError("RESOURCE_NOT_FOUND", "Secret not found", 404)
    if secret.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can update global secrets", 403)
    if secret.scope == "tenant" and secret.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "Secret belongs to another tenant", 403)

    if body.name is not None:
        secret.name = body.name
    if body.category is not None:
        secret.category = body.category
    if body.description is not None:
        secret.description = body.description
    if body.data is not None and len(body.data) > 0:
        vault = EnvelopeVault()
        enc_dek, ciphertext, nonce = vault.encrypt_dict(body.data)
        secret.encrypted_dek = enc_dek
        secret.ciphertext = ciphertext
        secret.nonce = nonce
        secret.key_version = int(secret.key_version or 1) + 1

    await db.commit()
    return {
        "id": str(secret.id),
        "scope": secret.scope,
        "name": secret.name,
        "category": secret.category,
        "description": secret.description,
        "key_version": secret.key_version,
        "updated_at": secret.updated_at,
    }


@router.delete("/secrets/{secret_id}")
async def delete_secret(
    secret_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer", allow_api_key=False)),
    db: AsyncSession = Depends(get_db),
):
    secret = await db.get(Secret, secret_id)
    if not secret:
        raise AppError("RESOURCE_NOT_FOUND", "Secret not found", 404)
    if secret.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can delete global secrets", 403)
    if secret.scope == "tenant" and secret.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "Secret belongs to another tenant", 403)
    await db.delete(secret)
    await db.commit()
    return {"status": "deleted"}
