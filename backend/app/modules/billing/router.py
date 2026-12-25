from decimal import Decimal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.modules.agents.models import Agent
from app.modules.billing.models import BillingMonthlyRollup, TenantQuota, UsageLedger
from app.modules.billing.service import current_billing_month
from app.modules.iam.deps import RequestContext, require_role

router = APIRouter(prefix="/billing", tags=["Quota & Billing"])


class QuotaUpdate(BaseModel):
    monthly_budget_usd: Decimal = Field(ge=0)
    soft_alert_ratio: Decimal = Field(default=Decimal("0.80"), ge=0, le=1)
    hard_limit_enabled: bool = True
    rpm_limit: int = Field(default=60, ge=1)
    max_concurrent_runs: int = Field(default=10, ge=1)
    max_sandboxes: int = Field(default=5, ge=1)


@router.get("/quota")
async def get_quota(
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    quota = await db.get(TenantQuota, ctx.tenant_id)
    if not quota:
        quota = TenantQuota(tenant_id=ctx.tenant_id)
        db.add(quota)
        await db.commit()
    return {
        "tenant_id": str(quota.tenant_id),
        "monthly_budget_usd": float(quota.monthly_budget_usd),
        "soft_alert_ratio": float(quota.soft_alert_ratio),
        "hard_limit_enabled": quota.hard_limit_enabled,
        "rpm_limit": quota.rpm_limit,
        "max_concurrent_runs": quota.max_concurrent_runs,
        "max_sandboxes": quota.max_sandboxes,
    }


@router.put("/quota")
async def update_quota(
    body: QuotaUpdate,
    ctx: RequestContext = Depends(require_role("platform_admin", allow_api_key=False)),
    db: AsyncSession = Depends(get_db),
):
    quota = await db.get(TenantQuota, ctx.tenant_id)
    if not quota:
        quota = TenantQuota(tenant_id=ctx.tenant_id)
        db.add(quota)
    quota.monthly_budget_usd = body.monthly_budget_usd
    quota.soft_alert_ratio = body.soft_alert_ratio
    quota.hard_limit_enabled = body.hard_limit_enabled
    quota.rpm_limit = body.rpm_limit
    quota.max_concurrent_runs = body.max_concurrent_runs
    quota.max_sandboxes = body.max_sandboxes
    await db.commit()
    return {"status": "updated"}


@router.get("/summary")
async def get_billing_summary(
    month: str | None = Query(default=None),
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    target_month = month or current_billing_month()
    quota = await db.get(TenantQuota, ctx.tenant_id)
    res = await db.execute(
        select(BillingMonthlyRollup).where(
            BillingMonthlyRollup.tenant_id == ctx.tenant_id,
            BillingMonthlyRollup.billing_month == target_month,
        )
    )
    rollup = res.scalar_one_or_none()
    spend = float(rollup.total_cost_usd) if rollup else 0.0
    budget = float(quota.monthly_budget_usd) if quota else 100.0
    return {
        "month": target_month,
        "total_requests": rollup.total_requests if rollup else 0,
        "total_input_tokens": rollup.total_input_tokens if rollup else 0,
        "total_output_tokens": rollup.total_output_tokens if rollup else 0,
        "total_cost_usd": spend,
        "monthly_budget_usd": budget,
        "utilization_ratio": round(spend / budget, 4) if budget > 0 else 0.0,
    }


@router.get("/breakdown")
async def get_billing_breakdown(
    group_by: str = Query(default="model", pattern="^(model|agent)$"),
    ctx: RequestContext = Depends(require_role("tenant_admin")),
    db: AsyncSession = Depends(get_db),
):
    col = UsageLedger.model_name if group_by == "model" else UsageLedger.agent_id
    q = (
        select(
            col.label("group_key"),
            func.count(UsageLedger.id).label("requests"),
            func.sum(UsageLedger.input_tokens).label("input_tokens"),
            func.sum(UsageLedger.output_tokens).label("output_tokens"),
            func.sum(UsageLedger.total_cost_usd).label("total_cost_usd"),
        )
        .where(UsageLedger.tenant_id == ctx.tenant_id)
        .group_by(col)
    )
    rows = (await db.execute(q)).all()

    agent_names: dict[str, str] = {}
    if group_by == "agent":
        agent_ids = [r.group_key for r in rows if r.group_key is not None]
        if agent_ids:
            a_rows = (await db.execute(select(Agent.id, Agent.name).where(Agent.id.in_(agent_ids)))).all()
            agent_names = {str(a.id): a.name for a in a_rows}

    return {
        "group_by": group_by,
        "items": [
            {
                "key": str(r.group_key) if r.group_key is not None else "unknown",
                "label": (
                    agent_names.get(str(r.group_key), str(r.group_key))
                    if group_by == "agent" and r.group_key is not None
                    else (str(r.group_key) if r.group_key is not None else "unknown")
                ),
                "requests": r.requests,
                "input_tokens": int(r.input_tokens or 0),
                "output_tokens": int(r.output_tokens or 0),
                "total_cost_usd": float(r.total_cost_usd or 0),
            }
            for r in rows
        ],
    }


@router.get("/ledger")
async def list_ledger(
    limit: int = Query(default=50, ge=1, le=200),
    ctx: RequestContext = Depends(require_role("tenant_admin")),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(UsageLedger)
        .where(UsageLedger.tenant_id == ctx.tenant_id)
        .order_by(UsageLedger.created_at.desc())
        .limit(limit)
    )
    return {
        "items": [
            {
                "id": str(x.id),
                "trace_id": str(x.trace_id),
                "model_name": x.model_name,
                "provider_type": x.provider_type,
                "input_tokens": x.input_tokens,
                "output_tokens": x.output_tokens,
                "total_cost_usd": float(x.total_cost_usd),
                "created_at": x.created_at,
            }
            for x in res.scalars()
        ]
    }
