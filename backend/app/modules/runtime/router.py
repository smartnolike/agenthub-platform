import json
import time
import uuid
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db, get_session_factory, new_uuid, utcnow
from app.core.exceptions import AppError
from app.core.storage import get_storage
from app.modules.agents.models import (
    Agent,
    AgentMcpBinding,
    AgentSkillBinding,
    AgentToolBinding,
    AgentVersion,
)
from app.modules.billing.service import (
    acquire_concurrent_run_slot,
    check_and_enforce_quota,
    release_concurrent_run_slot,
)
from app.modules.iam.deps import RequestContext, decrypt_secret, require_role
from app.modules.mcp.client import call_mcp_tool
from app.modules.mcp.models import McpServer
from app.modules.models.models import ModelConfig, ModelProvider
from app.modules.models.spi import provider_registry
from app.modules.observability.collector import trace_collector
from app.modules.runtime.models import AgentRun, Artifact, Thread, ThreadMessage
from app.modules.runtime.spi import RunContext, harness_registry
from app.modules.sandbox.manager import ThreadSandboxAccessor
from app.modules.skills.models import Skill, SkillVersion
from app.modules.tools.models import CustomTool
from app.modules.tools.spi import HttpApiTool, SandboxScriptTool, ToolSpec

router = APIRouter(tags=["Runtime & Execution"])


class RunStreamInput(BaseModel):
    message: str
    attachments: list[dict[str, Any]] = Field(default_factory=list)


class RunStreamRequest(BaseModel):
    thread_id: uuid.UUID | None = None
    mode: str = Field(default="published", pattern="^(published|draft)$")
    agent_version_id: uuid.UUID | None = None
    model_override: uuid.UUID | None = None
    reasoning_effort: str = Field(default="medium", pattern="^(off|low|medium|high)$")
    input: RunStreamInput


class _McpExecutableTool:
    def __init__(self, spec: ToolSpec, server: McpServer, secret: dict[str, Any]):
        self.spec = spec
        self._server = server
        self._secret = secret

    async def invoke(self, arguments: dict[str, Any], ctx: Any) -> Any:
        return await call_mcp_tool(
            endpoint_url=self._server.endpoint_url or "",
            auth_type=self._server.auth_type,
            auth_config=self._server.auth_config,
            secret=self._secret,
            tool_name=self.spec.name,
            arguments=arguments,
            timeout_ms=self._server.timeout_ms,
            transport=self._server.transport,
        )


def _format_sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"


@router.get("/threads")
async def list_threads(
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(Thread)
        .where(Thread.tenant_id == ctx.tenant_id, Thread.status == "active")
        .order_by(Thread.updated_at.desc())
        .limit(50)
    )
    return {
        "items": [
            {
                "id": str(t.id),
                "agent_id": str(t.agent_id),
                "title": t.title,
                "channel_type": t.channel_type,
                "updated_at": t.updated_at,
            }
            for t in res.scalars()
        ]
    }


@router.get("/threads/{thread_id}/messages")
async def list_thread_messages(
    thread_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    thread = await db.get(Thread, thread_id)
    if not thread or thread.tenant_id != ctx.tenant_id:
        raise AppError("RESOURCE_NOT_FOUND", "Thread not found", 404)
    res = await db.execute(
        select(ThreadMessage)
        .where(ThreadMessage.thread_id == thread.id)
        .order_by(ThreadMessage.created_at.asc())
    )
    return {
        "thread_id": str(thread.id),
        "agent_id": str(thread.agent_id),
        "title": thread.title,
        "items": [
            {
                "id": str(m.id),
                "role": m.role,
                "content": m.content,
                "steps": m.steps,
                "artifacts": m.artifacts,
                "trace_id": str(m.trace_id) if m.trace_id else None,
                "usage": m.usage,
                "latency_ms": m.latency_ms,
                "created_at": m.created_at,
            }
            for m in res.scalars()
        ],
    }


@router.delete("/threads/{thread_id}")
async def delete_thread(
    thread_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    thread = await db.get(Thread, thread_id)
    if not thread or thread.tenant_id != ctx.tenant_id:
        raise AppError("RESOURCE_NOT_FOUND", "Thread not found", 404)
    thread.status = "archived"
    await db.commit()
    return {"status": "archived"}


@router.get("/threads/{thread_id}/artifacts")
async def list_thread_artifacts(
    thread_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    thread = await db.get(Thread, thread_id)
    if not thread or thread.tenant_id != ctx.tenant_id:
        raise AppError("RESOURCE_NOT_FOUND", "Thread not found", 404)
    rows = (
        await db.execute(select(Artifact).where(Artifact.thread_id == thread.id).order_by(Artifact.created_at.desc()))
    ).scalars().all()
    return {
        "items": [
            {
                "id": str(a.id),
                "filename": a.filename,
                "mime_type": a.mime_type,
                "size_bytes": a.size_bytes,
                "description": a.description,
                "download_url": f"/api/v1/artifacts/{a.id}/download",
                "created_at": a.created_at,
            }
            for a in rows
        ]
    }


@router.get("/artifacts/{artifact_id}/download")
async def download_artifact(
    artifact_id: uuid.UUID,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    art = await db.get(Artifact, artifact_id)
    if not art or art.tenant_id != ctx.tenant_id:
        raise AppError("RESOURCE_NOT_FOUND", "Artifact not found", 404)
    data = await get_storage().get_bytes(art.storage_uri)
    disposition = "inline" if art.mime_type.startswith("image/") else "attachment"
    return Response(
        content=data,
        media_type=art.mime_type,
        headers={"Content-Disposition": f'{disposition}; filename="{art.filename}"'},
    )


@router.post("/agents/{agent_id}/runs/stream")
async def stream_agent_run(
    agent_id: uuid.UUID,
    body: RunStreamRequest,
    ctx: RequestContext = Depends(require_role("member")),
    db: AsyncSession = Depends(get_db),
):
    assert ctx.tenant_id is not None
    await check_and_enforce_quota(db, ctx.tenant_id)

    agent = await db.get(Agent, agent_id)
    if not agent or (agent.scope == "tenant" and agent.tenant_id != ctx.tenant_id and not ctx.is_platform_admin):
        raise AppError("RESOURCE_NOT_FOUND", "Agent not found", 404)

    # Resolve target snapshot (published version vs draft)
    version: AgentVersion | None = None
    if body.agent_version_id:
        version = await db.get(AgentVersion, body.agent_version_id)
        if not version or version.agent_id != agent.id:
            raise AppError("RESOURCE_NOT_FOUND", "AgentVersion not found", 404)
    elif body.mode == "published" and agent.published_version_id:
        version = await db.get(AgentVersion, agent.published_version_id)

    harness_type = version.harness_type if version else agent.harness_type
    harness_config = version.harness_config if version else agent.harness_config
    system_prompt = version.system_prompt if version else agent.system_prompt
    sandbox_policy = version.sandbox_policy if version else agent.sandbox_policy
    model_id = body.model_override or (version.default_model_id if version else agent.default_model_id)
    effective_harness_config = {**(harness_config or {}), "reasoning_effort": body.reasoning_effort}

    # Thread management
    if body.thread_id:
        thread = await db.get(Thread, body.thread_id)
        if not thread or thread.tenant_id != ctx.tenant_id:
            raise AppError("RESOURCE_NOT_FOUND", "Thread not found", 404)
    else:
        thread = Thread(
            tenant_id=ctx.tenant_id,
            user_id=ctx.user_id,
            agent_id=agent.id,
            title=body.input.message[:80],
        )
        db.add(thread)
        await db.flush()

    # Resolve model binding
    model_binding: dict[str, Any] | None = None
    if model_id:
        m_cfg = await db.get(ModelConfig, model_id)
        if m_cfg:
            prov = await db.get(ModelProvider, m_cfg.provider_id)
            if prov:
                sec = await decrypt_secret(db, prov.secret_id, ctx.tenant_id) if prov.secret_id else {}
                adapter = provider_registry.get(prov.provider_type)
                chat_model = adapter.build_langchain_model(
                    model_id=m_cfg.model_id,
                    base_url=prov.base_url,
                    secret=sec,
                    default_params=m_cfg.default_params,
                    extra_headers=prov.extra_headers,
                    extra_config=prov.extra_config,
                    reasoning_effort=body.reasoning_effort,
                )
                model_binding = {
                    "model_config_id": str(m_cfg.id),
                    "provider_type": prov.provider_type,
                    "provider_name": prov.name,
                    "model_id": m_cfg.model_id,
                    "default_params": m_cfg.default_params or {},
                    "input_price_per_1m": m_cfg.input_price_per_1m,
                    "output_price_per_1m": m_cfg.output_price_per_1m,
                    "chat_model": chat_model,
                }

    # Resolve Skills (inline & progressive)
    inline_skills: list[dict[str, Any]] = []
    progressive_skills: list[dict[str, Any]] = []
    skill_pairs: list[tuple[uuid.UUID, uuid.UUID | None]] = []
    if version:
        for s in version.skills_snapshot:
            skill_pairs.append((uuid.UUID(s["skill_id"]), uuid.UUID(s["skill_version_id"]) if s.get("skill_version_id") else None))
    else:
        sbs = (await db.execute(select(AgentSkillBinding).where(AgentSkillBinding.agent_id == agent.id, AgentSkillBinding.enabled.is_(True)))).scalars().all()
        for sb in sbs:
            skill_pairs.append((sb.skill_id, sb.pinned_version_id))

    for sid, svid in skill_pairs:
        sk = await db.get(Skill, sid)
        if not sk:
            continue
        ver_id = svid or sk.published_version_id
        sv = await db.get(SkillVersion, ver_id) if ver_id else None
        item = {
            "slug": sk.slug,
            "name": sk.name,
            "description": sk.description,
            "kind": sk.kind,
            "version_label": sv.version_label if sv else "draft",
            "inline_content": sv.inline_content if sv else "",
            "artifact_uri": sv.artifact_uri if sv else None,
        }
        if sk.kind == "inline":
            inline_skills.append(item)
        else:
            progressive_skills.append(item)

    # Resolve unified tools (Custom Tools + MCP Tools)
    resolved_tools: list[Any] = []
    tool_ids = (
        [uuid.UUID(t["custom_tool_id"]) for t in version.tools_snapshot]
        if version
        else [tb.custom_tool_id for tb in (await db.execute(select(AgentToolBinding).where(AgentToolBinding.agent_id == agent.id, AgentToolBinding.enabled.is_(True)))).scalars()]
    )
    for tid in tool_ids:
        ct = await db.get(CustomTool, tid)
        if not ct or not ct.enabled:
            continue
        spec = ToolSpec(
            name=ct.name,
            description=ct.description,
            input_schema=ct.input_schema,
            tool_type=ct.tool_type,
            source_id=str(ct.id),
            require_approval=ct.require_approval,
        )
        if ct.tool_type == "http_api":
            sec = await decrypt_secret(db, ct.secret_id, ctx.tenant_id) if ct.secret_id else {}
            resolved_tools.append(HttpApiTool(spec, ct.execution_config, sec))
        elif ct.tool_type == "sandbox_script":
            resolved_tools.append(SandboxScriptTool(spec, ct.execution_config))

    mcp_entries = (
        version.mcp_snapshot
        if version
        else [
            {"mcp_server_id": str(mb.mcp_server_id), "allowed_tools": mb.allowed_tools}
            for mb in (await db.execute(select(AgentMcpBinding).where(AgentMcpBinding.agent_id == agent.id, AgentMcpBinding.enabled.is_(True)))).scalars()
        ]
    )
    for me in mcp_entries:
        srv = await db.get(McpServer, uuid.UUID(me["mcp_server_id"]))
        if not srv or not srv.enabled:
            continue
        sec = await decrypt_secret(db, srv.secret_id, ctx.tenant_id) if srv.secret_id else {}
        allowed = set(me["allowed_tools"]) if me.get("allowed_tools") else None
        for tmeta in srv.cached_tools or []:
            tname = tmeta.get("name")
            if not tname or (allowed is not None and tname not in allowed):
                continue
            spec = ToolSpec(
                name=tname,
                description=tmeta.get("description", ""),
                input_schema=tmeta.get("inputSchema") or {"type": "object", "properties": {}},
                tool_type="mcp",
                source_id=str(srv.id),
            )
            resolved_tools.append(_McpExecutableTool(spec, srv, sec))

    # Create Run & Trace IDs
    trace_id = new_uuid()
    run = AgentRun(
        tenant_id=ctx.tenant_id,
        thread_id=thread.id,
        agent_id=agent.id,
        agent_version_id=version.id if version else None,
        user_id=ctx.user_id,
        trace_id=trace_id,
        root_trace_id=trace_id,
        harness_type=harness_type,
        status="running",
        input_preview=body.input.message[:500],
    )
    db.add(run)
    db.add(
        ThreadMessage(
            tenant_id=ctx.tenant_id,
            thread_id=thread.id,
            role="user",
            content=body.input.message,
        )
    )
    thread.updated_at = utcnow()
    await db.commit()

    sandbox_mgr = (
        ThreadSandboxAccessor(db, ctx.tenant_id, thread.id, sandbox_policy)
        if sandbox_policy.get("enabled")
        else None
    )

    run_ctx = RunContext(
        tenant_id=str(ctx.tenant_id),
        user_id=str(ctx.user_id),
        agent_id=str(agent.id),
        agent_version_id=str(version.id) if version else None,
        thread_id=str(thread.id),
        run_id=str(run.id),
        trace_id=str(trace_id),
        root_trace_id=str(trace_id),
        system_prompt=system_prompt,
        model_binding=model_binding,
        inline_skills=inline_skills,
        progressive_skills=progressive_skills,
        resolved_tools=resolved_tools,
        sandbox_manager=sandbox_mgr,
    )

    harness = harness_registry.get(harness_type)
    await acquire_concurrent_run_slot(db, ctx.tenant_id)

    async def event_generator():
        seq = 1
        t_start = time.monotonic()
        total_in = 0
        total_out = 0
        output_chunks: list[str] = []
        recorded_steps: list[dict[str, Any]] = []
        recorded_artifacts: list[dict[str, Any]] = []

        trace_collector.emit(
            {
                "kind": "trace_start",
                "trace_id": str(trace_id),
                "root_trace_id": str(trace_id),
                "tenant_id": str(ctx.tenant_id),
                "agent_id": str(agent.id),
                "agent_version_id": str(version.id) if version else None,
                "thread_id": str(thread.id),
                "run_id": str(run.id),
                "user_id": str(ctx.user_id),
                "harness_type": harness_type,
                "name": f"{agent.name} ({version.version_label if version else 'draft'})",
                "input_preview": body.input.message,
                "tags": [harness_type, body.mode, model_binding["provider_type"] if model_binding else "dry-run"],
                "metadata": {
                    "agent.name": agent.name,
                    "agent.version": version.version_label if version else "draft",
                    "run.mode": body.mode,
                    "reasoning_effort": body.reasoning_effort,
                    "model.id": model_binding["model_id"] if model_binding else "dry-run",
                    "model.provider": model_binding.get("provider_name") or model_binding["provider_type"] if model_binding else "dry-run",
                    "skills.inline_count": len(inline_skills),
                    "skills.progressive_count": len(progressive_skills),
                    "tools.count": len(resolved_tools),
                    "sandbox.enabled": bool(sandbox_policy.get("enabled")),
                },
            }
        )

        yield _format_sse(
            "run.started",
            {
                "seq": seq,
                "run_id": str(run.id),
                "trace_id": str(trace_id),
                "thread_id": str(thread.id),
                "agent_version_id": str(version.id) if version else None,
                "ts": utcnow().isoformat(),
            },
        )

        status = "ok"
        try:
            async for ev in harness.stream_run(run_ctx, body.input.message, body.input.attachments, effective_harness_config):
                seq += 1
                if ev.event_type == "llm.delta" and ev.payload.get("delta"):
                    output_chunks.append(str(ev.payload["delta"]))
                elif ev.event_type == "artifact.created":
                    recorded_artifacts.append(ev.payload)
                elif ev.event_type in ("tool.started", "tool.completed", "skill.loaded", "subagent.spawned"):
                    recorded_steps.append({"type": ev.event_type, **ev.payload})
                if ev.usage:
                    total_in += int(ev.usage.get("input_tokens", 0))
                    total_out += int(ev.usage.get("output_tokens", 0))

                span_type_map = {
                    "agent.loop": "agent_loop",
                    "llm.completed": "llm_generation",
                    "tool.completed": "tool_call",
                    "skill.loaded": "skill_load",
                    "subagent.completed": "subagent",
                }
                if ev.event_type in span_type_map:
                    resolved_span_type = ev.payload.get("span_type") or span_type_map[ev.event_type]
                    base_attrs: dict[str, Any] = {
                        "agent.name": agent.name,
                        "agent.version": version.version_label if version else "draft",
                        "run.mode": body.mode,
                        "harness.type": harness_type,
                        "reasoning_effort": body.reasoning_effort,
                        "thread.id": str(thread.id),
                        "run.id": str(run.id),
                        "gen_ai.system": model_binding["provider_type"] if model_binding else "dry-run",
                    }
                    if model_binding and resolved_span_type == "llm_generation":
                        if model_binding.get("provider_name"):
                            base_attrs["model.provider_name"] = model_binding["provider_name"]
                        base_attrs["pricing.input_per_1m_usd"] = float(model_binding["input_price_per_1m"])
                        base_attrs["pricing.output_per_1m_usd"] = float(model_binding["output_price_per_1m"])
                        for pk, pv in (model_binding.get("default_params") or {}).items():
                            if pv is not None:
                                base_attrs[f"gen_ai.request.{pk}"] = pv
                    merged_attrs = {**base_attrs, **(ev.payload.get("attributes") or {})}

                    trace_collector.emit(
                        {
                            "kind": "span",
                            "span_id": ev.span_id or str(new_uuid()),
                            "trace_id": str(trace_id),
                            "tenant_id": str(ctx.tenant_id),
                            "user_id": str(ctx.user_id),
                            "agent_id": str(agent.id),
                            "parent_span_id": ev.parent_span_id,
                            "span_type": resolved_span_type,
                            "name": ev.payload.get("name")
                            or ev.payload.get("model_name")
                            or ev.payload.get("tool_name")
                            or ev.payload.get("skill_slug")
                            or ev.event_type,
                            "status": ev.payload.get("status", "ok"),
                            "model_name": ev.payload.get("model_name"),
                            "model_config_id": model_binding["model_config_id"] if model_binding else None,
                            "provider_type": model_binding["provider_type"] if model_binding else "dry-run",
                            "input_price_per_1m": model_binding["input_price_per_1m"] if model_binding else Decimal("0"),
                            "output_price_per_1m": model_binding["output_price_per_1m"] if model_binding else Decimal("0"),
                            "input_tokens": ev.usage.get("input_tokens", 0) if ev.usage else 0,
                            "output_tokens": ev.usage.get("output_tokens", 0) if ev.usage else 0,
                            "input_payload": ev.payload.get("input"),
                            "output_payload": ev.payload.get("output", ev.payload),
                            "latency_ms": ev.payload.get("latency_ms"),
                            "started_at": ev.payload.get("started_at"),
                            "error_detail": ev.payload.get("error_detail"),
                            "attributes": merged_attrs,
                        }
                    )

                yield _format_sse(
                    ev.event_type,
                    {"seq": seq, "span_id": ev.span_id, **ev.payload, **({"usage": ev.usage} if ev.usage else {})},
                )
        except Exception as exc:
            status = "error"
            seq += 1
            yield _format_sse("run.failed", {"seq": seq, "error": str(exc)})
        finally:
            latency_ms = int((time.monotonic() - t_start) * 1000)
            full_output = "".join(output_chunks)
            try:
                async with get_session_factory()() as msg_db:
                    msg_db.add(
                        ThreadMessage(
                            tenant_id=ctx.tenant_id,
                            thread_id=thread.id,
                            role="assistant",
                            content=full_output or "(No text output)",
                            steps=recorded_steps,
                            artifacts=recorded_artifacts,
                            trace_id=trace_id,
                            usage={"input_tokens": total_in, "output_tokens": total_out},
                            latency_ms=latency_ms,
                        )
                    )
                    await msg_db.commit()
            except Exception:
                pass

            trace_collector.emit(
                {
                    "kind": "trace_end",
                    "trace_id": str(trace_id),
                    "status": status,
                    "output_preview": full_output[:1000],
                    "total_input_tokens": total_in,
                    "total_output_tokens": total_out,
                    "latency_ms": latency_ms,
                }
            )
            seq += 1
            yield _format_sse(
                "run.completed",
                {
                    "seq": seq,
                    "run_id": str(run.id),
                    "trace_id": str(trace_id),
                    "usage": {"input_tokens": total_in, "output_tokens": total_out},
                    "latency_ms": latency_ms,
                },
            )
            await release_concurrent_run_slot(ctx.tenant_id)

    return StreamingResponse(event_generator(), media_type="text/event-stream")
