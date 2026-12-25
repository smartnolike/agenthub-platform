import asyncio
import json
import logging
import uuid
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select

from app.core.database import get_session_factory, utcnow
from app.core.storage import get_storage
from app.modules.billing.service import record_usage_and_cost
from app.modules.observability.models import Span, Trace

logger = logging.getLogger(__name__)
MAX_INLINE_PAYLOAD_BYTES = 64 * 1024


class AsyncTraceCollector:
    """Non-blocking background collector for OTel GenAI traces, spans, and billing ledger."""

    def __init__(self) -> None:
        self._queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=10000)
        self._task: asyncio.Task | None = None

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._queue = asyncio.Queue(maxsize=10000)
            self._task = asyncio.create_task(self._worker_loop())

    async def stop(self) -> None:
        if self._task and not self._task.done():
            try:
                await asyncio.wait_for(self._queue.join(), timeout=5.0)
            except TimeoutError:
                logger.warning("Trace collector shutdown timed out with %d pending items", self._queue.qsize())
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None

    def emit(self, item: dict[str, Any]) -> None:
        """Fire-and-forget enqueue; never blocks the agent streaming loop."""
        try:
            self._queue.put_nowait(item)
        except asyncio.QueueFull:
            logger.warning("Trace queue full, dropping observability event")

    async def _worker_loop(self) -> None:
        while True:
            item = await self._queue.get()
            try:
                await self._process_item(item)
            except Exception as exc:
                logger.exception("Failed to persist trace event: %s", exc)
            finally:
                self._queue.task_done()

    async def _process_item(self, item: dict[str, Any]) -> None:
        kind = item.get("kind")
        factory = get_session_factory()
        async with factory() as db:
            if kind == "trace_start":
                trace = Trace(
                    id=uuid.UUID(item["trace_id"]),
                    tenant_id=uuid.UUID(item["tenant_id"]),
                    root_trace_id=uuid.UUID(item["root_trace_id"]),
                    agent_id=uuid.UUID(item["agent_id"]) if item.get("agent_id") else None,
                    agent_version_id=uuid.UUID(item["agent_version_id"]) if item.get("agent_version_id") else None,
                    thread_id=uuid.UUID(item["thread_id"]) if item.get("thread_id") else None,
                    run_id=uuid.UUID(item["run_id"]) if item.get("run_id") else None,
                    user_id=uuid.UUID(item["user_id"]) if item.get("user_id") else None,
                    harness_type=item["harness_type"],
                    name=item["name"],
                    status="running",
                    input_preview=str(item.get("input_preview", ""))[:1000],
                    tags=item.get("tags") or [],
                    metadata_=item.get("metadata") or {},
                )
                db.add(trace)
                await db.commit()

            elif kind == "span":
                in_payload = item.get("input_payload")
                out_payload = item.get("output_payload")
                oss_uri = None

                raw_size = len(json.dumps({"in": in_payload, "out": out_payload}, default=str).encode("utf-8"))
                if raw_size > MAX_INLINE_PAYLOAD_BYTES:
                    try:
                        oss_uri = await get_storage().put_bytes(
                            f"traces/{item['trace_id']}/{item['span_id']}.json",
                            json.dumps({"input": in_payload, "output": out_payload}, ensure_ascii=False, default=str).encode("utf-8"),
                        )
                        in_payload = {"_offloaded": True, "size_bytes": raw_size}
                        out_payload = {"_offloaded": True, "size_bytes": raw_size}
                    except Exception as offload_exc:
                        logger.warning("Trace payload S3 offload failed, falling back to truncated inline: %s", offload_exc)
                        in_payload = {"_truncated": True, "size_bytes": raw_size}
                        out_payload = {"_truncated": True, "size_bytes": raw_size}

                input_tokens = int(item.get("input_tokens") or 0)
                output_tokens = int(item.get("output_tokens") or 0)
                cost = Decimal("0")

                if (
                    item.get("span_type") == "llm_generation"
                    and item.get("provider_type") != "dry-run"
                    and (input_tokens or output_tokens)
                ):
                    cost = await record_usage_and_cost(
                        db,
                        tenant_id=uuid.UUID(item["tenant_id"]),
                        user_id=uuid.UUID(item["user_id"]) if item.get("user_id") else None,
                        agent_id=uuid.UUID(item["agent_id"]) if item.get("agent_id") else None,
                        trace_id=uuid.UUID(item["trace_id"]),
                        span_id=uuid.UUID(item["span_id"]),
                        model_config_id=uuid.UUID(item["model_config_id"]) if item.get("model_config_id") else None,
                        provider_type=item.get("provider_type", "unknown"),
                        model_name=item.get("model_name", "unknown"),
                        input_tokens=input_tokens,
                        output_tokens=output_tokens,
                        input_price_per_1m=Decimal(str(item.get("input_price_per_1m", "0"))),
                        output_price_per_1m=Decimal(str(item.get("output_price_per_1m", "0"))),
                    )

                ended_at = utcnow()
                raw_started = item.get("started_at")
                if isinstance(raw_started, datetime):
                    started_at = raw_started
                elif isinstance(raw_started, str) and raw_started:
                    try:
                        started_at = datetime.fromisoformat(raw_started)
                    except ValueError:
                        started_at = ended_at
                elif item.get("latency_ms"):
                    started_at = ended_at - timedelta(milliseconds=int(item["latency_ms"]))
                else:
                    started_at = ended_at

                span = Span(
                    id=uuid.UUID(item["span_id"]),
                    trace_id=uuid.UUID(item["trace_id"]),
                    tenant_id=uuid.UUID(item["tenant_id"]),
                    parent_span_id=uuid.UUID(item["parent_span_id"]) if item.get("parent_span_id") else None,
                    span_type=item["span_type"],
                    name=item["name"],
                    status=item.get("status", "ok"),
                    model_name=item.get("model_name"),
                    input_payload=in_payload,
                    output_payload=out_payload,
                    payload_oss_uri=oss_uri,
                    input_tokens=input_tokens,
                    output_tokens=output_tokens,
                    cost_usd=cost,
                    latency_ms=item.get("latency_ms"),
                    error_detail=item.get("error_detail"),
                    attributes=item.get("attributes") or {},
                    started_at=started_at,
                    ended_at=ended_at,
                )
                db.add(span)
                await db.commit()

            elif kind == "trace_end":
                trace = await db.get(Trace, uuid.UUID(item["trace_id"]))
                if trace:
                    span_cost_sum = (
                        await db.execute(
                            select(func.coalesce(func.sum(Span.cost_usd), 0)).where(Span.trace_id == trace.id)
                        )
                    ).scalar_one()
                    explicit_cost = Decimal(str(item.get("total_cost_usd", "0")))
                    trace.status = item.get("status", "ok")
                    trace.output_preview = str(item.get("output_preview", ""))[:1000]
                    trace.total_input_tokens = int(item.get("total_input_tokens", 0))
                    trace.total_output_tokens = int(item.get("total_output_tokens", 0))
                    trace.total_cost_usd = max(explicit_cost, Decimal(str(span_cost_sum or "0")))
                    trace.latency_ms = item.get("latency_ms")
                    trace.ended_at = utcnow()
                    await db.commit()


trace_collector = AsyncTraceCollector()
