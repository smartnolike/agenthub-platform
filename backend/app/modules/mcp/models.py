import uuid
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, ForeignKey, Integer, String, Text, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base, JSONType, TZDateTime, new_uuid, utcnow


class McpServer(Base):
    __tablename__ = "mcp_servers"
    __table_args__ = (
        CheckConstraint(
            "(scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)",
            name="chk_mcp_scope",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    scope: Mapped[str] = mapped_column(String(16), nullable=False, default="tenant")
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("tenants.id", ondelete="CASCADE"), nullable=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    transport: Mapped[str] = mapped_column(String(24), nullable=False, default="streamable_http")
    endpoint_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    auth_type: Mapped[str] = mapped_column(String(24), nullable=False, default="none")
    auth_config: Mapped[dict] = mapped_column(JSONType, nullable=False, default=dict)
    secret_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("secrets.id"), nullable=True)
    timeout_ms: Mapped[int] = mapped_column(Integer, nullable=False, default=30000)
    cached_tools: Mapped[list] = mapped_column(JSONType, nullable=False, default=list)
    last_synced_at: Mapped[datetime | None] = mapped_column(TZDateTime, nullable=True)
    sync_status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending")
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(Uuid, ForeignKey("users.id"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow, onupdate=utcnow)
