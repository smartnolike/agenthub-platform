import uuid
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import utcnow
from app.core.exceptions import AppError
from app.core.redis import get_redis
from app.modules.billing.models import BillingMonthlyRollup, TenantQuota, UsageLedger


def current_billing_month() -> str:
    return utcnow().strftime("%Y-%m")


async def check_and_enforce_quota(db: AsyncSession, tenant_id: uuid.UUID) -> None:
    """Fast pre-flight RPM rate limit + monthly budget hard-limit enforcement."""
    quota = await db.get(TenantQuota, tenant_id)
    if not quota:
        return

    redis = await get_redis()
    minute_bucket = utcnow().strftime("%Y%m%d%H%M")
    rpm_key = f"quota:rpm:{tenant_id}:{minute_bucket}"
    cur_rpm = await redis.incr(rpm_key)
    if cur_rpm == 1:
        await redis.expire(rpm_key, 90)
    if cur_rpm > quota.rpm_limit:
        raise AppError(
            "RATE_LIMITED",
            f"RPM limit ({quota.rpm_limit}/min) exceeded for tenant",
            429,
            {"rpm_limit": quota.rpm_limit, "current": cur_rpm},
        )

    if quota.hard_limit_enabled:
        month = current_billing_month()
        spend_key = f"quota:spend:{tenant_id}:{month}"
        cached = await redis.get(spend_key)
        if cached is not None:
            current_spend = Decimal(cached)
        else:
            res = await db.execute(
                select(BillingMonthlyRollup).where(
                    BillingMonthlyRollup.tenant_id == tenant_id,
                    BillingMonthlyRollup.billing_month == month,
                )
            )
            rollup = res.scalar_one_or_none()
            current_spend = rollup.total_cost_usd if rollup else Decimal("0")
            await redis.set(spend_key, str(current_spend), ex=3600)

        if current_spend >= quota.monthly_budget_usd:
            raise AppError(
                "QUOTA_EXCEEDED",
                f"Monthly budget limit (${quota.monthly_budget_usd}) reached",
                429,
                {
                    "current_spend_usd": float(current_spend),
                    "limit_usd": float(quota.monthly_budget_usd),
                },
            )


async def acquire_concurrent_run_slot(db: AsyncSession, tenant_id: uuid.UUID) -> bool:
    """Acquire a tenant concurrent-run slot in Redis; raises 429 if limit exceeded."""
    quota = await db.get(TenantQuota, tenant_id)
    max_runs = quota.max_concurrent_runs if quota else 10
    redis = await get_redis()
    key = f"quota:concurrent_runs:{tenant_id}"
    cur = await redis.incr(key)
    await redis.expire(key, 600)  # Safety TTL against crashed workers
    if cur > max_runs:
        await release_concurrent_run_slot(tenant_id)
        raise AppError(
            "RATE_LIMITED",
            f"Max concurrent runs ({max_runs}) reached for tenant",
            429,
            {"max_concurrent_runs": max_runs},
        )
    return True


async def release_concurrent_run_slot(tenant_id: uuid.UUID) -> None:
    redis = await get_redis()
    key = f"quota:concurrent_runs:{tenant_id}"
    try:
        remaining = await redis.decr(key)
        if remaining <= 0:
            await redis.delete(key)
    except Exception:
        pass


async def record_usage_and_cost(
    db: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    user_id: uuid.UUID | None,
    agent_id: uuid.UUID | None,
    trace_id: uuid.UUID,
    span_id: uuid.UUID,
    model_config_id: uuid.UUID | None,
    provider_type: str,
    model_name: str,
    input_tokens: int,
    output_tokens: int,
    input_price_per_1m: Decimal = Decimal("0"),
    output_price_per_1m: Decimal = Decimal("0"),
) -> Decimal:
    million = Decimal("1000000")
    input_cost = (Decimal(input_tokens) * input_price_per_1m) / million
    output_cost = (Decimal(output_tokens) * output_price_per_1m) / million
    total_cost = input_cost + output_cost

    ledger = UsageLedger(
        tenant_id=tenant_id,
        user_id=user_id,
        agent_id=agent_id,
        trace_id=trace_id,
        span_id=span_id,
        model_config_id=model_config_id,
        provider_type=provider_type,
        model_name=model_name,
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        input_cost_usd=input_cost,
        output_cost_usd=output_cost,
        total_cost_usd=total_cost,
    )
    db.add(ledger)

    month = current_billing_month()
    res = await db.execute(
        select(BillingMonthlyRollup).where(
            BillingMonthlyRollup.tenant_id == tenant_id,
            BillingMonthlyRollup.billing_month == month,
        )
    )
    rollup = res.scalar_one_or_none()
    if not rollup:
        rollup = BillingMonthlyRollup(
            tenant_id=tenant_id,
            billing_month=month,
            total_requests=1,
            total_input_tokens=input_tokens,
            total_output_tokens=output_tokens,
            total_cost_usd=total_cost,
        )
        db.add(rollup)
    else:
        rollup.total_requests += 1
        rollup.total_input_tokens += input_tokens
        rollup.total_output_tokens += output_tokens
        rollup.total_cost_usd += total_cost

    await db.commit()

    # Overwrite cached monthly spend with authoritative DB total and refresh TTL
    # (avoids INCRBYFLOAT recreating an expired key from 0 without expiry)
    redis = await get_redis()
    await redis.set(f"quota:spend:{tenant_id}:{month}", str(rollup.total_cost_usd), ex=3600)
    return total_cost
