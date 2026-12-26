import json
import uuid
from datetime import timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db, utcnow
from app.core.exceptions import AppError
from app.core.storage import get_storage
from app.modules.agents.models import Agent
from app.modules.billing.models import BillingMonthlyRollup, TenantQuota, UsageLedger
from app.modules.billing.router import classify_model_type
from app.modules.billing.service import current_billing_month
from app.modules.iam.deps import RequestContext, require_role
from app.modules.knowledge.models import KnowledgeBase
from app.modules.mcp.models import McpServer
from app.modules.models.models import ModelConfig
from app.modules.observability.models import Span, Trace
from app.modules.runtime.models import SandboxSession
from app.modules.skills.models import Skill
from app.modules.tools.models import CustomTool

router = APIRouter(tags=["Observability & Dashboard"])


@router.get("/dashboard/overview")
async def get_dashboard_overview(
    days: int = Query(default=7, ge=1, le=90),
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    assert ctx.tenant_id is not None
    now = utcnow()
    since = now - timedelta(days=days)

    # 1. Traces in window
    t_rows = (
        await db.execute(
            select(Trace)
            .where(Trace.tenant_id == ctx.tenant_id, Trace.started_at >= since)
            .order_by(Trace.started_at.desc())
        )
    ).scalars().all()

    total_runs = len(t_rows)
    ok_runs = sum(1 for t in t_rows if t.status == "ok")
    err_runs = sum(1 for t in t_rows if t.status == "error")
    latencies = sorted(t.latency_ms for t in t_rows if t.latency_ms is not None)
    avg_latency_ms = round(sum(latencies) / len(latencies), 1) if latencies else 0.0
    p95_latency_ms = latencies[int(len(latencies) * 0.95)] if latencies else 0
    window_tokens = sum((t.total_input_tokens or 0) + (t.total_output_tokens or 0) for t in t_rows)

    # Daily trend buckets
    daily_map: dict[str, dict] = {}
    for i in range(days - 1, -1, -1):
        day_str = (now - timedelta(days=i)).strftime("%Y-%m-%d")
        daily_map[day_str] = {"date": day_str, "runs": 0, "errors": 0, "tokens": 0, "cost_usd": 0.0}

    agent_agg: dict[str, dict] = {}
    for t in t_rows:
        dkey = t.started_at.strftime("%Y-%m-%d")
        if dkey in daily_map:
            daily_map[dkey]["runs"] += 1
            if t.status == "error":
                daily_map[dkey]["errors"] += 1

        aid = str(t.agent_id) if t.agent_id else "unknown"
        if aid not in agent_agg:
            agent_agg[aid] = {"agent_id": aid, "name": t.name.split(" (")[0], "runs": 0, "errors": 0, "tokens": 0, "cost_usd": 0.0, "lat_sum": 0}
        agent_agg[aid]["runs"] += 1
        if t.status == "error":
            agent_agg[aid]["errors"] += 1
        agent_agg[aid]["tokens"] += (t.total_input_tokens or 0) + (t.total_output_tokens or 0)
        agent_agg[aid]["cost_usd"] += float(t.total_cost_usd or 0)
        agent_agg[aid]["lat_sum"] += t.latency_ms or 0

    # Aggregate authoritative tokens & spend from UsageLedger (covers Chat LLM + Embedding + Rerank)
    ledger_rows = (
        await db.execute(
            select(
                UsageLedger.created_at,
                UsageLedger.model_config_id,
                UsageLedger.provider_type,
                UsageLedger.model_name,
                UsageLedger.input_tokens,
                UsageLedger.output_tokens,
                UsageLedger.total_cost_usd,
            ).where(UsageLedger.tenant_id == ctx.tenant_id, UsageLedger.created_at >= since)
        )
    ).all()

    mc_ids = {r.model_config_id for r in ledger_rows if r.model_config_id}
    caps_by_mc: dict[object, list[str]] = {}
    if mc_ids:
        mc_rows = (
            await db.execute(select(ModelConfig.id, ModelConfig.capabilities).where(ModelConfig.id.in_(mc_ids)))
        ).all()
        caps_by_mc = {mid: list(caps or []) for mid, caps in mc_rows}

    ledger_window_tokens = 0
    model_agg: dict[str, dict] = {}
    for r in ledger_rows:
        tok = int((r.input_tokens or 0) + (r.output_tokens or 0))
        cost = float(r.total_cost_usd or 0)
        ledger_window_tokens += tok
        dkey = r.created_at.strftime("%Y-%m-%d")
        if dkey in daily_map:
            daily_map[dkey]["tokens"] += tok
            daily_map[dkey]["cost_usd"] += cost
        mname = r.model_name
        if mname not in model_agg:
            model_agg[mname] = {
                "model_name": mname,
                "model_type": classify_model_type(caps_by_mc.get(r.model_config_id), r.provider_type, mname),
                "requests": 0,
                "tokens": 0,
                "cost_usd": 0.0,
            }
        model_agg[mname]["requests"] += 1
        model_agg[mname]["tokens"] += tok
        model_agg[mname]["cost_usd"] += cost

    window_tokens = max(window_tokens, ledger_window_tokens)

    top_agents = sorted(
        [
            {
                "agent_id": v["agent_id"],
                "name": v["name"],
                "runs": v["runs"],
                "errors": v["errors"],
                "tokens": v["tokens"],
                "cost_usd": round(v["cost_usd"], 6),
                "avg_latency_ms": round(v["lat_sum"] / v["runs"], 1) if v["runs"] else 0.0,
            }
            for v in agent_agg.values()
        ],
        key=lambda x: x["runs"],
        reverse=True,
    )[:6]

    # 2. Monthly Billing & Quota
    month = current_billing_month()
    quota = await db.get(TenantQuota, ctx.tenant_id)
    rollup = (
        await db.execute(
            select(BillingMonthlyRollup).where(
                BillingMonthlyRollup.tenant_id == ctx.tenant_id,
                BillingMonthlyRollup.billing_month == month,
            )
        )
    ).scalar_one_or_none()
    month_spend = float(rollup.total_cost_usd) if rollup else 0.0
    month_budget = float(quota.monthly_budget_usd) if quota else 100.0

    # 3. Model usage breakdown from ledger (Chat / Embedding / Rerank)
    model_usage = sorted(
        [
            {
                "model_name": v["model_name"],
                "model_type": v["model_type"],
                "requests": v["requests"],
                "tokens": v["tokens"],
                "cost_usd": round(v["cost_usd"], 6),
            }
            for v in model_agg.values()
        ],
        key=lambda x: x["requests"],
        reverse=True,
    )

    # 4. Asset & Active Sandbox counts
    agents_all = (
        await db.execute(
            select(Agent).where(Agent.status != "archived", or_(Agent.scope == "global", Agent.tenant_id == ctx.tenant_id))
        )
    ).scalars().all()
    kbs_all = (
        await db.execute(
            select(KnowledgeBase.document_count, KnowledgeBase.chunk_count).where(
                KnowledgeBase.enabled.is_(True),
                or_(KnowledgeBase.scope == "global", KnowledgeBase.tenant_id == ctx.tenant_id),
            )
        )
    ).all()
    kb_count = len(kbs_all)
    kb_docs_count = sum(int(r[0] or 0) for r in kbs_all)
    kb_chunks_count = sum(int(r[1] or 0) for r in kbs_all)
    skills_count = (
        await db.execute(
            select(func.count(Skill.id)).where(Skill.enabled.is_(True), or_(Skill.scope == "global", Skill.tenant_id == ctx.tenant_id))
        )
    ).scalar_one()
    tools_count = (
        await db.execute(
            select(func.count(CustomTool.id)).where(CustomTool.enabled.is_(True), or_(CustomTool.scope == "global", CustomTool.tenant_id == ctx.tenant_id))
        )
    ).scalar_one()
    mcp_count = (
        await db.execute(
            select(func.count(McpServer.id)).where(McpServer.enabled.is_(True), or_(McpServer.scope == "global", McpServer.tenant_id == ctx.tenant_id))
        )
    ).scalar_one()
    active_sandboxes = (
        await db.execute(
            select(func.count(SandboxSession.id)).where(
                SandboxSession.tenant_id == ctx.tenant_id,
                SandboxSession.status.in_(["creating", "ready"]),
            )
        )
    ).scalar_one()

    return {
        "days": days,
        "kpis": {
            "total_runs": total_runs,
            "ok_runs": ok_runs,
            "error_runs": err_runs,
            "success_rate": round((ok_runs / total_runs) * 100, 1) if total_runs else 100.0,
            "avg_latency_ms": avg_latency_ms,
            "p95_latency_ms": p95_latency_ms,
            "window_tokens": window_tokens,
            "month": month,
            "month_spend_usd": round(month_spend, 6),
            "month_budget_usd": month_budget,
            "budget_utilization": round(month_spend / month_budget, 4) if month_budget > 0 else 0.0,
        },
        "assets": {
            "total_agents": len(agents_all),
            "published_agents": sum(1 for a in agents_all if a.status == "published"),
            "knowledge_bases": kb_count,
            "knowledge_documents": kb_docs_count,
            "knowledge_chunks": kb_chunks_count,
            "skills": skills_count,
            "tools": tools_count,
            "mcp_servers": mcp_count,
            "active_sandboxes": active_sandboxes,
            "max_sandboxes": quota.max_sandboxes if quota else 5,
        },
        "daily_trend": list(daily_map.values()),
        "top_agents": top_agents,
        "model_usage": model_usage,
        "recent_traces": [
            {
                "id": str(t.id),
                "name": t.name,
                "status": t.status,
                "harness_type": t.harness_type,
                "input_preview": t.input_preview,
                "tokens": (t.total_input_tokens or 0) + (t.total_output_tokens or 0),
                "cost_usd": float(t.total_cost_usd or 0),
                "latency_ms": t.latency_ms,
                "started_at": t.started_at,
            }
            for t in t_rows[:8]
        ],
    }


@router.get("/traces")
async def list_traces(
    agent_id: uuid.UUID | None = Query(default=None),
    agent_version_id: uuid.UUID | None = Query(default=None),
    status: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(Trace).where(Trace.tenant_id == ctx.tenant_id)
    if agent_id:
        stmt = stmt.where(Trace.agent_id == agent_id)
    if agent_version_id:
        stmt = stmt.where(Trace.agent_version_id == agent_version_id)
    if status:
        stmt = stmt.where(Trace.status == status)
    stmt = stmt.order_by(Trace.started_at.desc()).limit(limit)

    return {
        "items": [
            {
                "id": str(t.id),
                "root_trace_id": str(t.root_trace_id),
                "agent_id": str(t.agent_id) if t.agent_id else None,
                "agent_version_id": str(t.agent_version_id) if t.agent_version_id else None,
                "thread_id": str(t.thread_id) if t.thread_id else None,
                "harness_type": t.harness_type,
                "name": t.name,
                "status": t.status,
                "input_preview": t.input_preview,
                "output_preview": t.output_preview,
                "total_input_tokens": t.total_input_tokens,
                "total_output_tokens": t.total_output_tokens,
                "total_cost_usd": float(t.total_cost_usd),
                "latency_ms": t.latency_ms,
                "started_at": t.started_at,
                "ended_at": t.ended_at,
            }
            for t in (await db.execute(stmt)).scalars()
        ]
    }


@router.get("/traces/compare")
async def compare_agent_versions(
    agent_id: uuid.UUID = Query(...),
    v1: uuid.UUID = Query(...),
    v2: uuid.UUID = Query(...),
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    async def _stats(ver_id: uuid.UUID) -> dict:
        q = select(
            func.count(Trace.id).label("runs"),
            func.avg(Trace.latency_ms).label("avg_latency_ms"),
            func.avg(Trace.total_cost_usd).label("avg_cost_usd"),
            func.sum(Trace.total_input_tokens).label("input_tokens"),
            func.sum(Trace.total_output_tokens).label("output_tokens"),
        ).where(
            Trace.tenant_id == ctx.tenant_id,
            Trace.agent_id == agent_id,
            Trace.agent_version_id == ver_id,
        )
        row = (await db.execute(q)).one()
        return {
            "agent_version_id": str(ver_id),
            "runs": row.runs or 0,
            "avg_latency_ms": round(float(row.avg_latency_ms or 0), 2),
            "avg_cost_usd": round(float(row.avg_cost_usd or 0), 6),
            "total_input_tokens": int(row.input_tokens or 0),
            "total_output_tokens": int(row.output_tokens or 0),
        }

    return {"agent_id": str(agent_id), "v1": await _stats(v1), "v2": await _stats(v2)}


@router.get("/traces/{trace_id}")
async def get_trace_detail(
    trace_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    trace = await db.get(Trace, trace_id)
    if not trace or trace.tenant_id != ctx.tenant_id:
        raise AppError("RESOURCE_NOT_FOUND", "Trace not found", 404)

    spans = (
        await db.execute(select(Span).where(Span.trace_id == trace.id).order_by(Span.started_at.asc()))
    ).scalars().all()

    return {
        "trace": {
            "id": str(trace.id),
            "root_trace_id": str(trace.root_trace_id),
            "agent_id": str(trace.agent_id) if trace.agent_id else None,
            "agent_version_id": str(trace.agent_version_id) if trace.agent_version_id else None,
            "thread_id": str(trace.thread_id) if trace.thread_id else None,
            "run_id": str(trace.run_id) if trace.run_id else None,
            "harness_type": trace.harness_type,
            "name": trace.name,
            "status": trace.status,
            "input_preview": trace.input_preview,
            "output_preview": trace.output_preview,
            "total_input_tokens": trace.total_input_tokens,
            "total_output_tokens": trace.total_output_tokens,
            "total_cost_usd": float(trace.total_cost_usd),
            "latency_ms": trace.latency_ms,
            "tags": trace.tags or [],
            "metadata": trace.metadata_ or {},
            "started_at": trace.started_at,
            "ended_at": trace.ended_at,
        },
        "spans": [
            {
                "id": str(s.id),
                "parent_span_id": str(s.parent_span_id) if s.parent_span_id else None,
                "span_type": s.span_type,
                "name": s.name,
                "status": s.status,
                "model_name": s.model_name,
                "input_payload": s.input_payload,
                "output_payload": s.output_payload,
                "has_offloaded_payload": bool(s.payload_oss_uri),
                "input_tokens": s.input_tokens,
                "output_tokens": s.output_tokens,
                "cost_usd": float(s.cost_usd),
                "latency_ms": s.latency_ms,
                "error_detail": s.error_detail,
                "attributes": s.attributes,
                "started_at": s.started_at,
                "ended_at": s.ended_at,
            }
            for s in spans
        ],
    }


@router.get("/traces/{trace_id}/spans/{span_id}/payload")
async def get_offloaded_span_payload(
    trace_id: uuid.UUID,
    span_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    span = await db.get(Span, span_id)
    if not span or span.trace_id != trace_id or span.tenant_id != ctx.tenant_id:
        raise AppError("RESOURCE_NOT_FOUND", "Span not found", 404)
    if not span.payload_oss_uri:
        return {"input": span.input_payload, "output": span.output_payload}
    raw = await get_storage().get_bytes(span.payload_oss_uri)
    return json.loads(raw.decode("utf-8"))
