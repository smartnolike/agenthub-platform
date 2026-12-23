import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import BigInteger, Boolean, ForeignKey, Index, Integer, Numeric, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base, TZDateTime, new_uuid, utcnow


class TenantQuota(Base):
    __tablename__ = "tenant_quotas"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    monthly_budget_usd: Mapped[Decimal] = mapped_column(Numeric(12, 4), nullable=False, default=Decimal("100.0000"))
    soft_alert_ratio: Mapped[Decimal] = mapped_column(Numeric(3, 2), nullable=False, default=Decimal("0.80"))
    hard_limit_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    rpm_limit: Mapped[int] = mapped_column(Integer, nullable=False, default=60)
    max_concurrent_runs: Mapped[int] = mapped_column(Integer, nullable=False, default=10)
    max_sandboxes: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    updated_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow, onupdate=utcnow)


class UsageLedger(Base):
    __tablename__ = "usage_ledger"
    __table_args__ = (
        Index("idx_ledger_tenant_time", "tenant_id", "created_at"),
        Index("idx_ledger_trace", "trace_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=new_uuid)
    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    agent_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    trace_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    span_id: Mapped[uuid.UUID] = mapped_column(Uuid, nullable=False)
    model_config_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    provider_type: Mapped[str] = mapped_column(String(32), nullable=False)
    model_name: Mapped[str] = mapped_column(String(128), nullable=False)
    input_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    output_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cache_read_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    cache_write_tokens: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    input_cost_usd: Mapped[Decimal] = mapped_column(Numeric(14, 8), nullable=False, default=Decimal("0"))
    output_cost_usd: Mapped[Decimal] = mapped_column(Numeric(14, 8), nullable=False, default=Decimal("0"))
    total_cost_usd: Mapped[Decimal] = mapped_column(Numeric(14, 8), nullable=False, default=Decimal("0"))
    created_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow)


class BillingMonthlyRollup(Base):
    __tablename__ = "billing_monthly_rollups"

    tenant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("tenants.id", ondelete="CASCADE"), primary_key=True
    )
    billing_month: Mapped[str] = mapped_column(String(7), primary_key=True)  # YYYY-MM
    total_requests: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    total_input_tokens: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    total_output_tokens: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    total_cost_usd: Mapped[Decimal] = mapped_column(Numeric(14, 6), nullable=False, default=Decimal("0"))
    updated_at: Mapped[datetime] = mapped_column(TZDateTime, nullable=False, default=utcnow, onupdate=utcnow)
