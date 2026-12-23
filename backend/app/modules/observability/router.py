import json
import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.core.exceptions import AppError
from app.core.storage import get_storage
from app.modules.iam.deps import RequestContext, require_role
from app.modules.observability.models import Span, Trace

router = APIRouter(prefix="/traces", tags=["Observability (Traces)"])


@router.get("")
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


@router.get("/compare")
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


@router.get("/{trace_id}")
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
            "agent_id": str(trace.agent_id) if trace.agent_id else None,
            "agent_version_id": str(trace.agent_version_id) if trace.agent_version_id else None,
            "harness_type": trace.harness_type,
            "name": trace.name,
            "status": trace.status,
            "total_input_tokens": trace.total_input_tokens,
            "total_output_tokens": trace.total_output_tokens,
            "total_cost_usd": float(trace.total_cost_usd),
            "latency_ms": trace.latency_ms,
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


@router.get("/{trace_id}/spans/{span_id}/payload")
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
