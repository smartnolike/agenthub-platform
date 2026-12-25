import uuid
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base, JSONType, TZDateTime, new_uuid, utcnow


class Agent(Base):
    __tablename__ = "agents"
    __table_args__ = (
        CheckConstraint(
            "(scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)",
            name="chk_agents_scope",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    scope: Mapped[str] = mapped_column(String(16), nullable=False, default="tenant")
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True)
    slug: Mapped[str] = mapped_column(String(128), nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_template: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    forked_from_agent_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("agents.id", ondelete="SET NULL"), nullable=True)
    harness_type: Mapped[str] = mapped_column(String(32), nullable=False, default="deepagents")
    harness_config: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    default_model_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("model_configs.id"), nullable=True)
    system_prompt: Mapped[str] = mapped_column(Text, nullable=False, default="")
    sandbox_policy: Mapped[dict] = mapped_column(JSONType, nullable=False, default=lambda: {"enabled": False})
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="draft")
    published_version_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    latest_version_number: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow, onupdate=utcnow)


class AgentVersion(Base):
    __tablename__ = "agent_versions"
    __table_args__ = (
        UniqueConstraint("agent_id", "version_number", name="uq_agent_ver_num"),
        UniqueConstraint("agent_id", "version_label", name="uq_agent_ver_label"),
        Index("idx_agent_versions_lookup", "agent_id", "version_number"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    agent_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("agents.id", ondelete="CASCADE"), nullable=False)
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    version_label: Mapped[str] = mapped_column(String(32), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="published")
    harness_type: Mapped[str] = mapped_column(String(32), nullable=False)
    harness_config: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    default_model_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("model_configs.id"), nullable=True)
    system_prompt: Mapped[str] = mapped_column(Text, nullable=False, default="")
    sandbox_policy: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    skills_snapshot: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    tools_snapshot: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    mcp_snapshot: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    knowledge_snapshot: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    changelog: Mapped[str | None] = mapped_column(Text, nullable=True)
    published_by: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("users.id"), nullable=True)
    published_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow)


class AgentSkillBinding(Base):
    __tablename__ = "agent_skill_bindings"

    agent_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True)
    skill_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("skills.id", ondelete="CASCADE"), primary_key=True)
    pinned_version_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("skill_versions.id"), nullable=True)
    priority: Mapped[int] = mapped_column(Integer, nullable=False, default=100)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow)


class AgentToolBinding(Base):
    __tablename__ = "agent_tool_bindings"

    agent_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True)
    custom_tool_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("custom_tools.id", ondelete="CASCADE"), primary_key=True)
    require_approval_override: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow)


class AgentMcpBinding(Base):
    __tablename__ = "agent_mcp_bindings"

    agent_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True)
    mcp_server_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("mcp_servers.id", ondelete="CASCADE"), primary_key=True)
    allowed_tools: Mapped[list | None] = mapped_column(JSONType, nullable=True)
    approval_required_tools: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow)


class AgentKnowledgeBinding(Base):
    __tablename__ = "agent_knowledge_bindings"

    agent_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("agents.id", ondelete="CASCADE"), primary_key=True)
    kb_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("knowledge_bases.id", ondelete="CASCADE"), primary_key=True)
    top_k: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    retrieval_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="hybrid")
    rerank_model_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("model_configs.id", ondelete="SET NULL"), nullable=True
    )
    score_threshold: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow)
