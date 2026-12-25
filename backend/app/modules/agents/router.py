import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import delete, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.exceptions import AppError
from app.modules.agents.models import (
    Agent,
    AgentKnowledgeBinding,
    AgentMcpBinding,
    AgentSkillBinding,
    AgentToolBinding,
    AgentVersion,
)
from app.modules.iam.deps import RequestContext, require_role, resolve_scope_and_tenant
from app.modules.knowledge.models import KnowledgeBase
from app.modules.mcp.models import McpServer
from app.modules.models.models import ModelConfig
from app.modules.skills.models import Skill
from app.modules.tools.models import CustomTool

router = APIRouter(prefix="/agents", tags=["Agent Hub"])


class AgentCreate(BaseModel):
    scope: str = Field(default="tenant", pattern="^(global|tenant)$")
    slug: str = Field(min_length=2, max_length=128)
    name: str
    description: str | None = None
    is_template: bool = False
    harness_type: str = "deepagents"
    harness_config: dict = Field(default_factory=dict)
    default_model_id: uuid.UUID | None = None
    system_prompt: str = ""
    sandbox_policy: dict = Field(default_factory=lambda: {"enabled": False})


class AgentUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    harness_type: str | None = None
    harness_config: dict | None = None
    default_model_id: uuid.UUID | None = None
    system_prompt: str | None = None
    sandbox_policy: dict | None = None


class SkillBindingItem(BaseModel):
    skill_id: uuid.UUID
    pinned_version_id: uuid.UUID | None = None
    priority: int = 100
    enabled: bool = True


class ToolBindingItem(BaseModel):
    custom_tool_id: uuid.UUID
    require_approval_override: bool | None = None
    enabled: bool = True


class McpBindingItem(BaseModel):
    mcp_server_id: uuid.UUID
    allowed_tools: list[str] | None = None
    approval_required_tools: list[str] = Field(default_factory=list)
    enabled: bool = True


class KnowledgeBindingItem(BaseModel):
    kb_id: uuid.UUID
    top_k: int = Field(default=5, ge=1, le=50)
    retrieval_mode: str = Field(default="hybrid", pattern="^(hybrid|vector|keyword)$")
    rerank_model_id: uuid.UUID | None = None
    score_threshold: float = Field(default=0.0, ge=0.0, le=1.0)
    enabled: bool = True


class PublishAgentRequest(BaseModel):
    version_label: str | None = None
    changelog: str | None = None


class RollbackAgentRequest(BaseModel):
    version_id: uuid.UUID


class ForkAgentRequest(BaseModel):
    slug: str
    name: str | None = None


async def _get_visible_agent(db: AsyncSession, agent_id: uuid.UUID, ctx: RequestContext) -> Agent:
    agent = await db.get(Agent, agent_id)
    if not agent:
        raise AppError("RESOURCE_NOT_FOUND", "Agent not found", 404)
    if agent.scope == "tenant" and agent.tenant_id != ctx.tenant_id and not ctx.is_platform_admin:
        raise AppError("TENANT_FORBIDDEN", "Agent belongs to another tenant", 403)
    return agent


async def _get_writable_agent(db: AsyncSession, agent_id: uuid.UUID, ctx: RequestContext) -> Agent:
    agent = await _get_visible_agent(db, agent_id, ctx)
    if agent.scope == "global" and not ctx.is_platform_admin:
        raise AppError("RBAC_DENIED", "Only platform_admin can modify global agents", 403)
    return agent


def _assert_resource_bindable(
    resource: object | None,
    *,
    label: str,
    target_scope: str,
    target_tenant_id: uuid.UUID | None,
) -> None:
    if resource is None or not getattr(resource, "enabled", True):
        raise AppError("RESOURCE_NOT_FOUND", f"{label} not found or disabled", 404)
    res_scope = getattr(resource, "scope", "tenant")
    res_tenant = getattr(resource, "tenant_id", None)
    if target_scope == "global":
        if res_scope != "global":
            raise AppError("VALIDATION_ERROR", f"Global agent can only bind global {label}", 422)
    elif res_scope == "tenant" and res_tenant != target_tenant_id:
        raise AppError("TENANT_FORBIDDEN", f"{label} belongs to another tenant", 403)


@router.get("")
async def list_agents(
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(Agent)
        .where(
            Agent.status != "archived",
            or_(Agent.scope == "global", Agent.tenant_id == ctx.tenant_id),
        )
        .order_by(Agent.updated_at.desc())
    )
    return {
        "items": [
            {
                "id": str(a.id),
                "scope": a.scope,
                "slug": a.slug,
                "name": a.name,
                "description": a.description,
                "is_template": a.is_template,
                "harness_type": a.harness_type,
                "status": a.status,
                "published_version_id": str(a.published_version_id) if a.published_version_id else None,
                "latest_version_number": a.latest_version_number,
                "updated_at": a.updated_at,
            }
            for a in res.scalars()
        ]
    }


@router.post("", status_code=201)
async def create_agent(
    body: AgentCreate,
    ctx: RequestContext = Depends(require_role("developer", require_tenant=False)),
    db: AsyncSession = Depends(get_db),
):
    scope, tenant_id = resolve_scope_and_tenant(ctx, body.scope)
    if body.default_model_id:
        m_cfg = await db.get(ModelConfig, body.default_model_id)
        _assert_resource_bindable(m_cfg, label="ModelConfig", target_scope=scope, target_tenant_id=tenant_id)
    agent = Agent(
        scope=scope,
        tenant_id=tenant_id,
        slug=body.slug,
        name=body.name,
        description=body.description,
        is_template=body.is_template,
        harness_type=body.harness_type,
        harness_config=body.harness_config,
        default_model_id=body.default_model_id,
        system_prompt=body.system_prompt,
        sandbox_policy=body.sandbox_policy,
        created_by=ctx.user_id,
    )
    db.add(agent)
    await db.commit()
    return {"id": str(agent.id), "slug": agent.slug, "name": agent.name, "scope": agent.scope}


@router.get("/{agent_id}")
async def get_agent_detail(
    agent_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    agent = await _get_visible_agent(db, agent_id, ctx)
    s_rows = (
        await db.execute(select(AgentSkillBinding).where(AgentSkillBinding.agent_id == agent.id))
    ).scalars().all()
    t_rows = (
        await db.execute(select(AgentToolBinding).where(AgentToolBinding.agent_id == agent.id))
    ).scalars().all()
    m_rows = (
        await db.execute(select(AgentMcpBinding).where(AgentMcpBinding.agent_id == agent.id))
    ).scalars().all()
    k_rows = (
        await db.execute(select(AgentKnowledgeBinding).where(AgentKnowledgeBinding.agent_id == agent.id))
    ).scalars().all()

    return {
        "id": str(agent.id),
        "scope": agent.scope,
        "slug": agent.slug,
        "name": agent.name,
        "description": agent.description,
        "is_template": agent.is_template,
        "harness_type": agent.harness_type,
        "harness_config": agent.harness_config,
        "default_model_id": str(agent.default_model_id) if agent.default_model_id else None,
        "system_prompt": agent.system_prompt,
        "sandbox_policy": agent.sandbox_policy,
        "status": agent.status,
        "published_version_id": str(agent.published_version_id) if agent.published_version_id else None,
        "latest_version_number": agent.latest_version_number,
        "skill_bindings": [
            {
                "skill_id": str(x.skill_id),
                "pinned_version_id": str(x.pinned_version_id) if x.pinned_version_id else None,
                "priority": x.priority,
                "enabled": x.enabled,
            }
            for x in s_rows
        ],
        "tool_bindings": [
            {
                "custom_tool_id": str(x.custom_tool_id),
                "require_approval_override": x.require_approval_override,
                "enabled": x.enabled,
            }
            for x in t_rows
        ],
        "mcp_bindings": [
            {
                "mcp_server_id": str(x.mcp_server_id),
                "allowed_tools": x.allowed_tools,
                "approval_required_tools": x.approval_required_tools,
                "enabled": x.enabled,
            }
            for x in m_rows
        ],
        "knowledge_bindings": [
            {
                "kb_id": str(x.kb_id),
                "top_k": x.top_k,
                "retrieval_mode": x.retrieval_mode,
                "rerank_model_id": str(x.rerank_model_id) if x.rerank_model_id else None,
                "score_threshold": float(x.score_threshold),
                "enabled": x.enabled,
            }
            for x in k_rows
        ],
    }


@router.patch("/{agent_id}")
async def update_agent(
    agent_id: uuid.UUID,
    body: AgentUpdate,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    agent = await _get_writable_agent(db, agent_id, ctx)
    updates = body.model_dump(exclude_unset=True)
    if "default_model_id" in updates and updates["default_model_id"]:
        m_cfg = await db.get(ModelConfig, updates["default_model_id"])
        _assert_resource_bindable(m_cfg, label="ModelConfig", target_scope=agent.scope, target_tenant_id=agent.tenant_id)
    for field, val in updates.items():
        setattr(agent, field, val)
    await db.commit()
    return {"id": str(agent.id), "status": "updated"}


@router.delete("/{agent_id}")
async def delete_agent(
    agent_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    agent = await _get_writable_agent(db, agent_id, ctx)
    agent.status = "archived"
    await db.commit()
    return {"id": str(agent.id), "status": "archived"}


@router.post("/{agent_id}/fork", status_code=201)
async def fork_agent(
    agent_id: uuid.UUID,
    body: ForkAgentRequest,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    src = await _get_visible_agent(db, agent_id, ctx)
    forked = Agent(
        scope="tenant",
        tenant_id=ctx.tenant_id,
        slug=body.slug,
        name=body.name or f"{src.name} (Copy)",
        description=src.description,
        forked_from_agent_id=src.id,
        harness_type=src.harness_type,
        harness_config=dict(src.harness_config),
        default_model_id=src.default_model_id,
        system_prompt=src.system_prompt,
        sandbox_policy=dict(src.sandbox_policy),
        created_by=ctx.user_id,
    )
    db.add(forked)
    await db.flush()

    # Copy active skill, tool, and MCP bindings from source agent
    for sb in (
        await db.execute(select(AgentSkillBinding).where(AgentSkillBinding.agent_id == src.id, AgentSkillBinding.enabled.is_(True)))
    ).scalars():
        db.add(
            AgentSkillBinding(
                agent_id=forked.id,
                skill_id=sb.skill_id,
                pinned_version_id=sb.pinned_version_id,
                priority=sb.priority,
                enabled=sb.enabled,
            )
        )
    for tb in (
        await db.execute(select(AgentToolBinding).where(AgentToolBinding.agent_id == src.id, AgentToolBinding.enabled.is_(True)))
    ).scalars():
        db.add(
            AgentToolBinding(
                agent_id=forked.id,
                custom_tool_id=tb.custom_tool_id,
                require_approval_override=tb.require_approval_override,
                enabled=tb.enabled,
            )
        )
    for mb in (
        await db.execute(select(AgentMcpBinding).where(AgentMcpBinding.agent_id == src.id, AgentMcpBinding.enabled.is_(True)))
    ).scalars():
        db.add(
            AgentMcpBinding(
                agent_id=forked.id,
                mcp_server_id=mb.mcp_server_id,
                allowed_tools=mb.allowed_tools,
                approval_required_tools=list(mb.approval_required_tools or []),
                enabled=mb.enabled,
            )
        )
    for kb in (
        await db.execute(
            select(AgentKnowledgeBinding).where(
                AgentKnowledgeBinding.agent_id == src.id, AgentKnowledgeBinding.enabled.is_(True)
            )
        )
    ).scalars():
        db.add(
            AgentKnowledgeBinding(
                agent_id=forked.id,
                kb_id=kb.kb_id,
                top_k=kb.top_k,
                retrieval_mode=kb.retrieval_mode,
                rerank_model_id=kb.rerank_model_id,
                score_threshold=kb.score_threshold,
                enabled=kb.enabled,
            )
        )

    await db.commit()
    return {"id": str(forked.id), "slug": forked.slug, "forked_from_agent_id": str(src.id)}


@router.put("/{agent_id}/bindings/skills")
async def set_skill_bindings(
    agent_id: uuid.UUID,
    items: list[SkillBindingItem],
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    agent = await _get_writable_agent(db, agent_id, ctx)
    for item in items:
        sk = await db.get(Skill, item.skill_id)
        _assert_resource_bindable(sk, label="Skill", target_scope=agent.scope, target_tenant_id=agent.tenant_id)
    await db.execute(delete(AgentSkillBinding).where(AgentSkillBinding.agent_id == agent.id))
    for item in items:
        db.add(AgentSkillBinding(agent_id=agent.id, **item.model_dump()))
    await db.commit()
    return {"count": len(items)}


@router.put("/{agent_id}/bindings/tools")
async def set_tool_bindings(
    agent_id: uuid.UUID,
    items: list[ToolBindingItem],
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    agent = await _get_writable_agent(db, agent_id, ctx)
    for item in items:
        ct = await db.get(CustomTool, item.custom_tool_id)
        _assert_resource_bindable(ct, label="CustomTool", target_scope=agent.scope, target_tenant_id=agent.tenant_id)
    await db.execute(delete(AgentToolBinding).where(AgentToolBinding.agent_id == agent.id))
    for item in items:
        db.add(AgentToolBinding(agent_id=agent.id, **item.model_dump()))
    await db.commit()
    return {"count": len(items)}


@router.put("/{agent_id}/bindings/mcp")
async def set_mcp_bindings(
    agent_id: uuid.UUID,
    items: list[McpBindingItem],
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    agent = await _get_writable_agent(db, agent_id, ctx)
    for item in items:
        srv = await db.get(McpServer, item.mcp_server_id)
        _assert_resource_bindable(srv, label="McpServer", target_scope=agent.scope, target_tenant_id=agent.tenant_id)
    await db.execute(delete(AgentMcpBinding).where(AgentMcpBinding.agent_id == agent.id))
    for item in items:
        db.add(AgentMcpBinding(agent_id=agent.id, **item.model_dump()))
    await db.commit()
    return {"count": len(items)}


@router.put("/{agent_id}/bindings/knowledge")
async def set_knowledge_bindings(
    agent_id: uuid.UUID,
    items: list[KnowledgeBindingItem],
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    agent = await _get_writable_agent(db, agent_id, ctx)
    for item in items:
        kb = await db.get(KnowledgeBase, item.kb_id)
        _assert_resource_bindable(kb, label="KnowledgeBase", target_scope=agent.scope, target_tenant_id=agent.tenant_id)
        if item.rerank_model_id:
            m_cfg = await db.get(ModelConfig, item.rerank_model_id)
            _assert_resource_bindable(
                m_cfg, label="Rerank ModelConfig", target_scope=agent.scope, target_tenant_id=agent.tenant_id
            )
    await db.execute(delete(AgentKnowledgeBinding).where(AgentKnowledgeBinding.agent_id == agent.id))
    for item in items:
        db.add(AgentKnowledgeBinding(agent_id=agent.id, **item.model_dump()))
    await db.commit()
    return {"count": len(items)}


@router.post("/{agent_id}/publish", status_code=201)
async def publish_agent(
    agent_id: uuid.UUID,
    body: PublishAgentRequest,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    """Freeze an immutable AgentVersion snapshot (including exact skill/tool/mcp bindings)."""
    agent = await _get_writable_agent(db, agent_id, ctx)
    next_num = agent.latest_version_number + 1
    label = body.version_label or f"v{next_num}"

    s_rows = (await db.execute(select(AgentSkillBinding).where(AgentSkillBinding.agent_id == agent.id, AgentSkillBinding.enabled.is_(True)))).scalars().all()
    skills_snapshot = []
    for sb in s_rows:
        resolved_ver_id = sb.pinned_version_id
        if not resolved_ver_id:
            skill_obj = await db.get(Skill, sb.skill_id)
            resolved_ver_id = skill_obj.published_version_id if skill_obj else None
        skills_snapshot.append(
            {
                "skill_id": str(sb.skill_id),
                "skill_version_id": str(resolved_ver_id) if resolved_ver_id else None,
                "priority": sb.priority,
            }
        )

    t_rows = (await db.execute(select(AgentToolBinding).where(AgentToolBinding.agent_id == agent.id, AgentToolBinding.enabled.is_(True)))).scalars().all()
    tools_snapshot = [
        {"custom_tool_id": str(tb.custom_tool_id), "require_approval_override": tb.require_approval_override}
        for tb in t_rows
    ]

    m_rows = (await db.execute(select(AgentMcpBinding).where(AgentMcpBinding.agent_id == agent.id, AgentMcpBinding.enabled.is_(True)))).scalars().all()
    mcp_snapshot = [
        {
            "mcp_server_id": str(mb.mcp_server_id),
            "allowed_tools": mb.allowed_tools,
            "approval_required_tools": mb.approval_required_tools,
        }
        for mb in m_rows
    ]

    k_rows = (
        await db.execute(
            select(AgentKnowledgeBinding).where(
                AgentKnowledgeBinding.agent_id == agent.id, AgentKnowledgeBinding.enabled.is_(True)
            )
        )
    ).scalars().all()
    knowledge_snapshot = [
        {
            "kb_id": str(kb.kb_id),
            "top_k": kb.top_k,
            "retrieval_mode": kb.retrieval_mode,
            "rerank_model_id": str(kb.rerank_model_id) if kb.rerank_model_id else None,
            "score_threshold": float(kb.score_threshold),
        }
        for kb in k_rows
    ]

    ver = AgentVersion(
        agent_id=agent.id,
        version_number=next_num,
        version_label=label,
        status="published",
        harness_type=agent.harness_type,
        harness_config=dict(agent.harness_config),
        default_model_id=agent.default_model_id,
        system_prompt=agent.system_prompt,
        sandbox_policy=dict(agent.sandbox_policy),
        skills_snapshot=skills_snapshot,
        tools_snapshot=tools_snapshot,
        mcp_snapshot=mcp_snapshot,
        knowledge_snapshot=knowledge_snapshot,
        changelog=body.changelog,
        published_by=ctx.user_id,
    )
    db.add(ver)
    await db.flush()

    agent.latest_version_number = next_num
    agent.published_version_id = ver.id
    agent.status = "published"
    await db.commit()
    return {
        "agent_id": str(agent.id),
        "version_id": str(ver.id),
        "version_number": ver.version_number,
        "version_label": ver.version_label,
    }


@router.get("/{agent_id}/versions")
async def list_agent_versions(
    agent_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    agent = await _get_visible_agent(db, agent_id, ctx)
    res = await db.execute(
        select(AgentVersion).where(AgentVersion.agent_id == agent.id).order_by(AgentVersion.version_number.desc())
    )
    return {
        "published_version_id": str(agent.published_version_id) if agent.published_version_id else None,
        "items": [
            {
                "id": str(v.id),
                "version_number": v.version_number,
                "version_label": v.version_label,
                "harness_type": v.harness_type,
                "changelog": v.changelog,
                "published_at": v.published_at,
                "skills_count": len(v.skills_snapshot),
                "tools_count": len(v.tools_snapshot),
                "mcp_count": len(v.mcp_snapshot),
                "knowledge_count": len(v.knowledge_snapshot or []),
            }
            for v in res.scalars()
        ],
    }


@router.post("/{agent_id}/rollback")
async def rollback_agent(
    agent_id: uuid.UUID,
    body: RollbackAgentRequest,
    ctx: RequestContext = Depends(require_role("developer")),
    db: AsyncSession = Depends(get_db),
):
    agent = await _get_writable_agent(db, agent_id, ctx)
    ver = await db.get(AgentVersion, body.version_id)
    if not ver or ver.agent_id != agent.id:
        raise AppError("RESOURCE_NOT_FOUND", "Target agent version not found", 404)
    agent.published_version_id = ver.id
    await db.commit()
    return {"agent_id": str(agent.id), "published_version_id": str(ver.id), "version_label": ver.version_label}
