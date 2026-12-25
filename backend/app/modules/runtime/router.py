import asyncio
import json
import time
import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, File, UploadFile
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db, get_session_factory, new_uuid, utcnow
from app.core.exceptions import AppError
from app.core.storage import get_storage
from app.modules.agents.models import (
    Agent,
    AgentKnowledgeBinding,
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
from app.modules.knowledge.models import KnowledgeBase
from app.modules.mcp.client import call_mcp_tool
from app.modules.mcp.models import McpServer
from app.modules.models.models import ModelConfig, ModelProvider
from app.modules.models.spi import provider_registry
from app.modules.observability.collector import trace_collector
from app.modules.runtime.attachments import (
    MAX_ATTACHMENT_BYTES,
    MAX_ATTACHMENTS_PER_MESSAGE,
    guess_mime_type,
    sanitize_attachment_filename,
)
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


class ApprovalDecisionInput(BaseModel):
    type: str = Field(pattern="^(approve|edit|reject)$")
    edited_action: dict[str, Any] | None = None
    message: str | None = None


class RunResumeRequest(BaseModel):
    decisions: list[ApprovalDecisionInput] = Field(min_length=1)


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
            allow_internal=(self._server.scope == "global"),
        )


@dataclass
class _ResolvedBundle:
    agent: Agent
    version: AgentVersion | None
    harness_type: str
    effective_harness_config: dict[str, Any]
    system_prompt: str
    sandbox_policy: dict[str, Any]
    model_binding: dict[str, Any] | None
    inline_skills: list[dict[str, Any]]
    progressive_skills: list[dict[str, Any]]
    resolved_tools: list[Any]
    knowledge_bindings: list[dict[str, Any]]
    mode: str
    reasoning_effort: str


def _format_sse(event: str, data: dict[str, Any]) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False, default=str)}\n\n"


def _is_visible_to_tenant(obj: Any, tenant_id: uuid.UUID | None) -> bool:
    scope = getattr(obj, "scope", "tenant")
    if scope == "global":
        return True
    return getattr(obj, "tenant_id", None) == tenant_id


async def _resolve_agent_bundle(
    *,
    db: AsyncSession,
    ctx: RequestContext,
    agent: Agent,
    mode: str,
    agent_version_id: uuid.UUID | None,
    model_override: uuid.UUID | None,
    reasoning_effort: str,
) -> _ResolvedBundle:
    version: AgentVersion | None = None
    if agent_version_id:
        version = await db.get(AgentVersion, agent_version_id)
        if not version or version.agent_id != agent.id:
            raise AppError("RESOURCE_NOT_FOUND", "AgentVersion not found", 404)
    elif mode == "published" and agent.published_version_id:
        version = await db.get(AgentVersion, agent.published_version_id)

    harness_type = version.harness_type if version else agent.harness_type
    harness_config = version.harness_config if version else agent.harness_config
    system_prompt = version.system_prompt if version else agent.system_prompt
    sandbox_policy = version.sandbox_policy if version else agent.sandbox_policy
    model_id = model_override or (version.default_model_id if version else agent.default_model_id)
    effective_harness_config = {**(harness_config or {}), "reasoning_effort": reasoning_effort}

    # Resolve model binding (tenant-isolated & enabled check)
    model_binding: dict[str, Any] | None = None
    if model_id:
        m_cfg = await db.get(ModelConfig, model_id)
        if m_cfg and m_cfg.enabled and _is_visible_to_tenant(m_cfg, ctx.tenant_id):
            prov = await db.get(ModelProvider, m_cfg.provider_id)
            if prov and prov.enabled and _is_visible_to_tenant(prov, ctx.tenant_id):
                sec = (
                    await decrypt_secret(db, prov.secret_id, ctx.tenant_id, resource_scope=prov.scope)
                    if prov.secret_id
                    else {}
                )
                adapter = provider_registry.get(prov.provider_type)
                extra_cfg = dict(prov.extra_config or {})
                extra_cfg["_allow_adc"] = prov.scope == "global"
                chat_model = adapter.build_langchain_model(
                    model_id=m_cfg.model_id,
                    base_url=prov.base_url,
                    secret=sec,
                    default_params=m_cfg.default_params,
                    extra_headers=prov.extra_headers,
                    extra_config=extra_cfg,
                    reasoning_effort=reasoning_effort,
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
            skill_pairs.append(
                (uuid.UUID(s["skill_id"]), uuid.UUID(s["skill_version_id"]) if s.get("skill_version_id") else None)
            )
    else:
        sbs = (
            await db.execute(
                select(AgentSkillBinding).where(
                    AgentSkillBinding.agent_id == agent.id, AgentSkillBinding.enabled.is_(True)
                )
            )
        ).scalars().all()
        for sb in sbs:
            skill_pairs.append((sb.skill_id, sb.pinned_version_id))

    for sid, svid in skill_pairs:
        sk = await db.get(Skill, sid)
        if not sk or not sk.enabled or not _is_visible_to_tenant(sk, ctx.tenant_id):
            continue
        ver_id = svid or sk.published_version_id
        sv = await db.get(SkillVersion, ver_id) if ver_id else None
        if sv and sv.skill_id != sk.id:
            continue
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

    # Resolve unified tools (Custom Tools + MCP Tools) with HITL approval flags
    resolved_tools: list[Any] = []
    tool_entries: list[tuple[uuid.UUID, bool | None]] = []
    if version:
        for t in version.tools_snapshot:
            tool_entries.append((uuid.UUID(t["custom_tool_id"]), t.get("require_approval_override")))
    else:
        tbs = (
            await db.execute(
                select(AgentToolBinding).where(
                    AgentToolBinding.agent_id == agent.id, AgentToolBinding.enabled.is_(True)
                )
            )
        ).scalars().all()
        for tb in tbs:
            tool_entries.append((tb.custom_tool_id, tb.require_approval_override))

    for tid, approval_override in tool_entries:
        ct = await db.get(CustomTool, tid)
        if not ct or not ct.enabled or not _is_visible_to_tenant(ct, ctx.tenant_id):
            continue
        effective_require_approval = approval_override if approval_override is not None else ct.require_approval
        spec = ToolSpec(
            name=ct.name,
            description=ct.description,
            input_schema=ct.input_schema,
            tool_type=ct.tool_type,
            source_id=str(ct.id),
            require_approval=bool(effective_require_approval),
        )
        if ct.tool_type == "http_api":
            sec = (
                await decrypt_secret(db, ct.secret_id, ctx.tenant_id, resource_scope=ct.scope)
                if ct.secret_id
                else {}
            )
            resolved_tools.append(
                HttpApiTool(spec, ct.execution_config, sec, allow_internal_override=(ct.scope == "global"))
            )
        elif ct.tool_type == "sandbox_script":
            resolved_tools.append(SandboxScriptTool(spec, ct.execution_config))

    mcp_entries = (
        version.mcp_snapshot
        if version
        else [
            {
                "mcp_server_id": str(mb.mcp_server_id),
                "allowed_tools": mb.allowed_tools,
                "approval_required_tools": mb.approval_required_tools,
            }
            for mb in (
                await db.execute(
                    select(AgentMcpBinding).where(
                        AgentMcpBinding.agent_id == agent.id, AgentMcpBinding.enabled.is_(True)
                    )
                )
            ).scalars()
        ]
    )
    for me in mcp_entries:
        srv = await db.get(McpServer, uuid.UUID(me["mcp_server_id"]))
        if not srv or not srv.enabled or not _is_visible_to_tenant(srv, ctx.tenant_id):
            continue
        sec = (
            await decrypt_secret(db, srv.secret_id, ctx.tenant_id, resource_scope=srv.scope)
            if srv.secret_id
            else {}
        )
        allowed = set(me["allowed_tools"]) if me.get("allowed_tools") is not None else None
        approval_set = set(me.get("approval_required_tools") or [])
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
                require_approval=(tname in approval_set),
            )
            resolved_tools.append(_McpExecutableTool(spec, srv, sec))

    # Resolve Knowledge Base bindings (from published snapshot or draft bindings)
    kb_entries = (
        list(version.knowledge_snapshot or [])
        if version
        else [
            {
                "kb_id": str(kb_b.kb_id),
                "top_k": kb_b.top_k,
                "retrieval_mode": kb_b.retrieval_mode,
                "rerank_model_id": str(kb_b.rerank_model_id) if kb_b.rerank_model_id else None,
                "score_threshold": float(kb_b.score_threshold),
            }
            for kb_b in (
                await db.execute(
                    select(AgentKnowledgeBinding).where(
                        AgentKnowledgeBinding.agent_id == agent.id,
                        AgentKnowledgeBinding.enabled.is_(True),
                    )
                )
            ).scalars()
        ]
    )
    knowledge_bindings: list[dict[str, Any]] = []
    for ke in kb_entries:
        kb_obj = await db.get(KnowledgeBase, uuid.UUID(ke["kb_id"]))
        if not kb_obj or not kb_obj.enabled or not _is_visible_to_tenant(kb_obj, ctx.tenant_id):
            continue
        knowledge_bindings.append(
            {
                "kb_id": str(kb_obj.id),
                "slug": kb_obj.slug,
                "name": kb_obj.name,
                "description": kb_obj.description or "",
                "chunk_count": kb_obj.chunk_count,
                "document_count": kb_obj.document_count,
                "top_k": int(ke.get("top_k") or kb_obj.default_top_k or 5),
                "retrieval_mode": str(ke.get("retrieval_mode") or kb_obj.default_retrieval_mode or "hybrid"),
                "rerank_model_id": ke.get("rerank_model_id")
                or (str(kb_obj.default_rerank_model_id) if kb_obj.default_rerank_model_id else None),
                "score_threshold": float(
                    ke["score_threshold"]
                    if ke.get("score_threshold") is not None
                    else (kb_obj.default_score_threshold or 0.0)
                ),
            }
        )

    return _ResolvedBundle(
        agent=agent,
        version=version,
        harness_type=harness_type,
        effective_harness_config=effective_harness_config,
        system_prompt=system_prompt,
        sandbox_policy=sandbox_policy,
        model_binding=model_binding,
        inline_skills=inline_skills,
        progressive_skills=progressive_skills,
        resolved_tools=resolved_tools,
        knowledge_bindings=knowledge_bindings,
        mode=mode,
        reasoning_effort=reasoning_effort,
    )


def _emit_span_for_event(
    *,
    ev: Any,
    bundle: _ResolvedBundle,
    ctx: RequestContext,
    thread_id: uuid.UUID,
    run_id: uuid.UUID,
    trace_id: uuid.UUID,
) -> None:
    span_type_map = {
        "agent.loop": "agent_loop",
        "llm.completed": "llm_generation",
        "tool.completed": "tool_call",
        "skill.loaded": "skill_load",
        "subagent.completed": "subagent",
    }
    if ev.event_type not in span_type_map:
        return
    resolved_span_type = ev.payload.get("span_type") or span_type_map[ev.event_type]
    model_binding = bundle.model_binding
    base_attrs: dict[str, Any] = {
        "agent.name": bundle.agent.name,
        "agent.version": bundle.version.version_label if bundle.version else "draft",
        "run.mode": bundle.mode,
        "harness.type": bundle.harness_type,
        "reasoning_effort": bundle.reasoning_effort,
        "thread.id": str(thread_id),
        "run.id": str(run_id),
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
            "agent_id": str(bundle.agent.id),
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


async def _persist_run_outcome(
    *,
    run_id: uuid.UUID,
    tenant_id: uuid.UUID,
    thread_id: uuid.UUID,
    trace_id: uuid.UUID,
    status: str,
    full_output: str,
    recorded_steps: list[dict[str, Any]],
    recorded_artifacts: list[dict[str, Any]],
    total_in: int,
    total_out: int,
    latency_ms: int,
    error_message: str | None = None,
    pending_interrupt: dict[str, Any] | None = None,
    existing_message_id: uuid.UUID | None = None,
    approval_record: dict[str, Any] | None = None,
) -> tuple[str, int, int, int]:
    """Persist AgentRun final/paused status and create or update the assistant ThreadMessage."""
    accumulated_output = full_output
    accumulated_in = total_in
    accumulated_out = total_out
    accumulated_latency = latency_ms

    try:
        async with get_session_factory()() as msg_db:
            msg: ThreadMessage | None = None
            if existing_message_id:
                msg = await msg_db.get(ThreadMessage, existing_message_id)

            if msg is not None:
                prev_text = "" if msg.content == "(No text output)" else (msg.content or "")
                if full_output:
                    sep = "\n\n" if prev_text and not prev_text.endswith("\n") else ""
                    msg.content = f"{prev_text}{sep}{full_output}"
                elif not prev_text:
                    msg.content = "" if pending_interrupt else "(No text output)"
                msg.steps = [*(msg.steps or []), *recorded_steps]
                msg.artifacts = [*(msg.artifacts or []), *recorded_artifacts]
                prev_usage = msg.usage or {}
                accumulated_in = int(prev_usage.get("input_tokens", 0)) + total_in
                accumulated_out = int(prev_usage.get("output_tokens", 0)) + total_out
                accumulated_latency = int(msg.latency_ms or 0) + latency_ms
                msg.usage = {"input_tokens": accumulated_in, "output_tokens": accumulated_out}
                msg.latency_ms = accumulated_latency
                accumulated_output = msg.content
                msg_id = msg.id
            else:
                msg_id = new_uuid()
                initial_content = full_output if full_output else ("" if pending_interrupt else "(No text output)")
                msg = ThreadMessage(
                    id=msg_id,
                    tenant_id=tenant_id,
                    thread_id=thread_id,
                    role="assistant",
                    content=initial_content,
                    steps=recorded_steps,
                    artifacts=recorded_artifacts,
                    trace_id=trace_id,
                    usage={"input_tokens": total_in, "output_tokens": total_out},
                    latency_ms=latency_ms,
                )
                msg_db.add(msg)
                accumulated_output = initial_content

            run_row = await msg_db.get(AgentRun, run_id)
            if run_row is not None:
                meta = dict(run_row.metadata_ or {})
                meta["assistant_message_id"] = str(msg_id)
                if approval_record:
                    history = list(meta.get("approval_history") or [])
                    history.append(approval_record)
                    meta["approval_history"] = history
                if pending_interrupt:
                    meta["pending_interrupt"] = pending_interrupt
                    run_row.status = "waiting_approval"
                    run_row.completed_at = None
                else:
                    meta.pop("pending_interrupt", None)
                    run_row.status = "completed" if status == "ok" else status
                    run_row.completed_at = utcnow()
                run_row.error_message = error_message
                run_row.metadata_ = meta

            thread_row = await msg_db.get(Thread, thread_id)
            if thread_row is not None:
                thread_row.updated_at = utcnow()

            await msg_db.commit()
    except Exception:
        pass

    return accumulated_output, accumulated_in, accumulated_out, accumulated_latency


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

    # Check if there is an active HITL approval pause on this thread
    pending_run = (
        await db.execute(
            select(AgentRun)
            .where(
                AgentRun.thread_id == thread.id,
                AgentRun.tenant_id == ctx.tenant_id,
                AgentRun.status == "waiting_approval",
            )
            .order_by(AgentRun.started_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    pending_approval: dict[str, Any] | None = None
    if pending_run and (pending_run.metadata_ or {}).get("pending_interrupt"):
        intr = pending_run.metadata_["pending_interrupt"]
        pending_approval = {
            "run_id": str(pending_run.id),
            "trace_id": str(pending_run.trace_id),
            "thread_id": str(thread.id),
            "assistant_message_id": pending_run.metadata_.get("assistant_message_id"),
            "interrupt_id": intr.get("interrupt_id", ""),
            "action_requests": intr.get("action_requests") or [],
            "review_configs": intr.get("review_configs") or [],
        }

    return {
        "thread_id": str(thread.id),
        "agent_id": str(thread.agent_id),
        "title": thread.title,
        "pending_approval": pending_approval,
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


_SAFE_INLINE_IMAGE_MIMES = {"image/png", "image/jpeg", "image/gif", "image/webp"}


def _safe_disposition_filename(name: str) -> str:
    cleaned = "".join(ch for ch in (name or "artifact.bin") if ch not in '\r\n"\\/' and ord(ch) >= 32)
    return cleaned.strip() or "artifact.bin"


@router.post("/attachments/upload", status_code=201)
async def upload_chat_attachment(
    file: UploadFile = File(...),
    ctx: RequestContext = Depends(require_role("member", required_scope="agent:run")),
    db: AsyncSession = Depends(get_db),
):
    """Upload an image or document attachment for use in Chat Workspace runs."""
    assert ctx.tenant_id is not None
    raw = await file.read(MAX_ATTACHMENT_BYTES + 1)
    if not raw:
        raise AppError("VALIDATION_ERROR", "Uploaded file is empty", 422)
    if len(raw) > MAX_ATTACHMENT_BYTES:
        raise AppError("VALIDATION_ERROR", "Attachment exceeds 20 MB limit", 413)

    filename = sanitize_attachment_filename(file.filename)
    mime_type = guess_mime_type(filename, file.content_type)
    art_id = new_uuid()
    uri = await get_storage().put_bytes(f"uploads/{ctx.tenant_id}/{art_id}_{filename}", raw)

    art = Artifact(
        id=art_id,
        tenant_id=ctx.tenant_id,
        thread_id=None,
        filename=filename,
        mime_type=mime_type,
        size_bytes=len(raw),
        storage_uri=uri,
        description="user_upload",
    )
    db.add(art)
    await db.commit()

    return {
        "id": str(art.id),
        "filename": art.filename,
        "mime_type": art.mime_type,
        "size_bytes": art.size_bytes,
        "download_url": f"/api/v1/artifacts/{art.id}/download",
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
    mime = (art.mime_type or "application/octet-stream").split(";")[0].strip().lower()
    disposition = "inline" if mime in _SAFE_INLINE_IMAGE_MIMES else "attachment"
    safe_name = _safe_disposition_filename(art.filename)
    return Response(
        content=data,
        media_type=mime,
        headers={
            "Content-Disposition": f'{disposition}; filename="{safe_name}"',
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )


@router.post("/agents/{agent_id}/runs/stream")
async def stream_agent_run(
    agent_id: uuid.UUID,
    body: RunStreamRequest,
    ctx: RequestContext = Depends(require_role("member", required_scope="agent:run")),
    db: AsyncSession = Depends(get_db),
):
    assert ctx.tenant_id is not None
    await check_and_enforce_quota(db, ctx.tenant_id)

    agent = await db.get(Agent, agent_id)
    if not agent or agent.status == "archived" or (
        agent.scope == "tenant" and agent.tenant_id != ctx.tenant_id and not ctx.is_platform_admin
    ):
        raise AppError("RESOURCE_NOT_FOUND", "Agent not found", 404)

    bundle = await _resolve_agent_bundle(
        db=db,
        ctx=ctx,
        agent=agent,
        mode=body.mode,
        agent_version_id=body.agent_version_id,
        model_override=body.model_override,
        reasoning_effort=body.reasoning_effort,
    )
    harness = harness_registry.get(bundle.harness_type)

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

    await acquire_concurrent_run_slot(db, ctx.tenant_id)

    # Resolve and validate tenant-owned uploaded attachments (if any)
    resolved_attachments: list[dict[str, Any]] = []
    user_msg_artifacts: list[dict[str, Any]] = []
    if body.input.attachments:
        if len(body.input.attachments) > MAX_ATTACHMENTS_PER_MESSAGE:
            raise AppError(
                "VALIDATION_ERROR",
                f"At most {MAX_ATTACHMENTS_PER_MESSAGE} attachments allowed per message",
                422,
            )
        for item in body.input.attachments:
            raw_id = item.get("id")
            if not raw_id:
                continue
            try:
                att_uuid = uuid.UUID(str(raw_id))
            except ValueError as exc:
                raise AppError("VALIDATION_ERROR", f"Invalid attachment id: {raw_id}", 422) from exc
            art = await db.get(Artifact, att_uuid)
            if not art or art.tenant_id != ctx.tenant_id:
                raise AppError("RESOURCE_NOT_FOUND", f"Attachment '{raw_id}' not found", 404)
            if art.thread_id is None:
                art.thread_id = thread.id
            elif art.thread_id != thread.id:
                raise AppError("TENANT_FORBIDDEN", "Attachment belongs to another thread", 403)
            meta = {
                "id": str(art.id),
                "filename": art.filename,
                "mime_type": art.mime_type,
                "size_bytes": art.size_bytes,
                "download_url": f"/api/v1/artifacts/{art.id}/download",
            }
            user_msg_artifacts.append(meta)
            resolved_attachments.append({**meta, "storage_uri": art.storage_uri})

    # Create Run & Trace IDs
    trace_id = new_uuid()
    title_preview = body.input.message.strip() or (
        f"[{user_msg_artifacts[0]['filename']}]" if user_msg_artifacts else "New Chat"
    )
    if not thread.title:
        thread.title = title_preview[:80]
    run = AgentRun(
        tenant_id=ctx.tenant_id,
        thread_id=thread.id,
        agent_id=agent.id,
        agent_version_id=bundle.version.id if bundle.version else None,
        user_id=ctx.user_id,
        trace_id=trace_id,
        root_trace_id=trace_id,
        harness_type=bundle.harness_type,
        status="running",
        input_preview=title_preview[:500],
        metadata_={
            "mode": body.mode,
            "model_override": str(body.model_override) if body.model_override else None,
            "reasoning_effort": body.reasoning_effort,
            "attachment_count": len(user_msg_artifacts),
        },
    )
    db.add(run)
    db.add(
        ThreadMessage(
            tenant_id=ctx.tenant_id,
            thread_id=thread.id,
            role="user",
            content=body.input.message,
            artifacts=user_msg_artifacts,
        )
    )
    thread.updated_at = utcnow()
    await db.commit()

    sandbox_mgr = (
        ThreadSandboxAccessor(ctx.tenant_id, thread.id, bundle.sandbox_policy)
        if bundle.sandbox_policy.get("enabled")
        else None
    )

    run_ctx = RunContext(
        tenant_id=str(ctx.tenant_id),
        user_id=str(ctx.user_id),
        agent_id=str(agent.id),
        agent_version_id=str(bundle.version.id) if bundle.version else None,
        thread_id=str(thread.id),
        run_id=str(run.id),
        trace_id=str(trace_id),
        root_trace_id=str(trace_id),
        system_prompt=bundle.system_prompt,
        model_binding=bundle.model_binding,
        inline_skills=bundle.inline_skills,
        progressive_skills=bundle.progressive_skills,
        resolved_tools=bundle.resolved_tools,
        knowledge_bindings=bundle.knowledge_bindings,
        sandbox_manager=sandbox_mgr,
        harness_config=bundle.effective_harness_config,
    )

    async def event_generator():
        seq = 1
        t_start = time.monotonic()
        total_in = 0
        total_out = 0
        output_chunks: list[str] = []
        recorded_steps: list[dict[str, Any]] = []
        recorded_artifacts: list[dict[str, Any]] = []
        interrupted_event_payload: dict[str, Any] | None = None
        interrupted_span_id: str | None = None

        trace_collector.emit(
            {
                "kind": "trace_start",
                "trace_id": str(trace_id),
                "root_trace_id": str(trace_id),
                "tenant_id": str(ctx.tenant_id),
                "agent_id": str(agent.id),
                "agent_version_id": str(bundle.version.id) if bundle.version else None,
                "thread_id": str(thread.id),
                "run_id": str(run.id),
                "user_id": str(ctx.user_id),
                "harness_type": bundle.harness_type,
                "name": f"{agent.name} ({bundle.version.version_label if bundle.version else 'draft'})",
                "input_preview": body.input.message,
                "tags": [
                    bundle.harness_type,
                    body.mode,
                    bundle.model_binding["provider_type"] if bundle.model_binding else "dry-run",
                ],
                "metadata": {
                    "agent.name": agent.name,
                    "agent.version": bundle.version.version_label if bundle.version else "draft",
                    "run.mode": body.mode,
                    "reasoning_effort": body.reasoning_effort,
                    "model.id": bundle.model_binding["model_id"] if bundle.model_binding else "dry-run",
                    "model.provider": (
                        bundle.model_binding.get("provider_name") or bundle.model_binding["provider_type"]
                        if bundle.model_binding
                        else "dry-run"
                    ),
                    "skills.inline_count": len(bundle.inline_skills),
                    "skills.progressive_count": len(bundle.progressive_skills),
                    "tools.count": len(bundle.resolved_tools),
                    "knowledge.count": len(bundle.knowledge_bindings),
                    "sandbox.enabled": bool(bundle.sandbox_policy.get("enabled")),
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
                "agent_version_id": str(bundle.version.id) if bundle.version else None,
                "ts": utcnow().isoformat(),
            },
        )

        status = "ok"
        error_msg: str | None = None
        try:
            async for ev in harness.stream_run(
                run_ctx, body.input.message, resolved_attachments, bundle.effective_harness_config
            ):
                if ev.event_type == "run.interrupted":
                    interrupted_event_payload = ev.payload
                    interrupted_span_id = ev.span_id
                    status = "waiting_approval"
                    continue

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

                _emit_span_for_event(
                    ev=ev,
                    bundle=bundle,
                    ctx=ctx,
                    thread_id=thread.id,
                    run_id=run.id,
                    trace_id=trace_id,
                )

                yield _format_sse(
                    ev.event_type,
                    {"seq": seq, "span_id": ev.span_id, **ev.payload, **({"usage": ev.usage} if ev.usage else {})},
                )
        except asyncio.CancelledError:
            status = "cancelled"
            latency_ms = int((time.monotonic() - t_start) * 1000)
            full_output = "".join(output_chunks)
            await _persist_run_outcome(
                run_id=run.id,
                tenant_id=ctx.tenant_id,
                thread_id=thread.id,
                trace_id=trace_id,
                status=status,
                full_output=full_output,
                recorded_steps=recorded_steps,
                recorded_artifacts=recorded_artifacts,
                total_in=total_in,
                total_out=total_out,
                latency_ms=latency_ms,
                error_message="Client disconnected",
            )
            trace_collector.emit(
                {
                    "kind": "trace_end",
                    "trace_id": str(trace_id),
                    "status": "cancelled",
                    "output_preview": full_output[:1000],
                    "total_input_tokens": total_in,
                    "total_output_tokens": total_out,
                    "latency_ms": latency_ms,
                }
            )
            raise
        except Exception as exc:
            status = "error"
            error_msg = str(exc)
            latency_ms = int((time.monotonic() - t_start) * 1000)
            full_output = "".join(output_chunks)
            await _persist_run_outcome(
                run_id=run.id,
                tenant_id=ctx.tenant_id,
                thread_id=thread.id,
                trace_id=trace_id,
                status="failed",
                full_output=full_output,
                recorded_steps=recorded_steps,
                recorded_artifacts=recorded_artifacts,
                total_in=total_in,
                total_out=total_out,
                latency_ms=latency_ms,
                error_message=error_msg,
            )
            trace_collector.emit(
                {
                    "kind": "trace_end",
                    "trace_id": str(trace_id),
                    "status": "error",
                    "output_preview": full_output[:1000],
                    "total_input_tokens": total_in,
                    "total_output_tokens": total_out,
                    "latency_ms": latency_ms,
                }
            )
            seq += 1
            yield _format_sse("run.failed", {"seq": seq, "run_id": str(run.id), "error": error_msg})
        else:
            latency_ms = int((time.monotonic() - t_start) * 1000)
            full_output = "".join(output_chunks)
            pending_intr = (
                {
                    "interrupt_id": interrupted_event_payload.get("interrupt_id", ""),
                    "action_requests": interrupted_event_payload.get("action_requests") or [],
                    "review_configs": interrupted_event_payload.get("review_configs") or [],
                }
                if interrupted_event_payload
                else None
            )
            acc_output, acc_in, acc_out, acc_latency = await _persist_run_outcome(
                run_id=run.id,
                tenant_id=ctx.tenant_id,
                thread_id=thread.id,
                trace_id=trace_id,
                status=status,
                full_output=full_output,
                recorded_steps=recorded_steps,
                recorded_artifacts=recorded_artifacts,
                total_in=total_in,
                total_out=total_out,
                latency_ms=latency_ms,
                pending_interrupt=pending_intr,
            )
            trace_collector.emit(
                {
                    "kind": "trace_end",
                    "trace_id": str(trace_id),
                    "status": status,
                    "output_preview": acc_output[:1000],
                    "total_input_tokens": acc_in,
                    "total_output_tokens": acc_out,
                    "latency_ms": acc_latency,
                }
            )
            seq += 1
            if interrupted_event_payload:
                yield _format_sse(
                    "run.interrupted",
                    {
                        "seq": seq,
                        "span_id": interrupted_span_id,
                        **interrupted_event_payload,
                        "usage": {"input_tokens": acc_in, "output_tokens": acc_out},
                        "latency_ms": acc_latency,
                    },
                )
            else:
                yield _format_sse(
                    "run.completed",
                    {
                        "seq": seq,
                        "run_id": str(run.id),
                        "trace_id": str(trace_id),
                        "usage": {"input_tokens": acc_in, "output_tokens": acc_out},
                        "latency_ms": acc_latency,
                    },
                )
        finally:
            await release_concurrent_run_slot(ctx.tenant_id)

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@router.post("/runs/{run_id}/resume")
async def resume_agent_run(
    run_id: uuid.UUID,
    body: RunResumeRequest,
    ctx: RequestContext = Depends(require_role("member", required_scope="agent:run")),
    db: AsyncSession = Depends(get_db),
):
    """Submit human approval decisions (approve / edit / reject) and resume an interrupted LangGraph run."""
    assert ctx.tenant_id is not None
    await check_and_enforce_quota(db, ctx.tenant_id)

    run = await db.get(AgentRun, run_id)
    if not run or run.tenant_id != ctx.tenant_id:
        raise AppError("RESOURCE_NOT_FOUND", "Run not found", 404)
    if run.status != "waiting_approval":
        raise AppError("CONFLICT", f"Run is not waiting for approval (status={run.status})", 409)

    run_meta = dict(run.metadata_ or {})
    pending = run_meta.get("pending_interrupt")
    if not pending:
        raise AppError("CONFLICT", "No pending approval interrupt found for this run", 409)

    action_requests = pending.get("action_requests") or []
    review_configs = pending.get("review_configs") or []
    if action_requests and len(body.decisions) != len(action_requests):
        raise AppError(
            "VALIDATION_ERROR",
            f"Expected {len(action_requests)} decision(s), got {len(body.decisions)}",
            422,
        )

    normalized_decisions: list[dict[str, Any]] = []
    for idx, dec in enumerate(body.decisions):
        if idx < len(review_configs):
            allowed = review_configs[idx].get("allowed_decisions") or ["approve", "edit", "reject"]
            if dec.type not in allowed:
                raise AppError(
                    "VALIDATION_ERROR",
                    f"Decision '{dec.type}' not allowed for action #{idx} (allowed: {allowed})",
                    422,
                )
        if dec.type == "approve":
            normalized_decisions.append({"type": "approve"})
        elif dec.type == "reject":
            item: dict[str, Any] = {"type": "reject"}
            if dec.message:
                item["message"] = dec.message
            normalized_decisions.append(item)
        elif dec.type == "edit":
            if not dec.edited_action or not dec.edited_action.get("name"):
                raise AppError("VALIDATION_ERROR", "edited_action with name and args is required for 'edit'", 422)
            expected_name = action_requests[idx].get("name") if idx < len(action_requests) else None
            if expected_name and dec.edited_action.get("name") != expected_name:
                raise AppError("VALIDATION_ERROR", f"Cannot change tool name during edit (expected '{expected_name}')", 422)
            normalized_decisions.append(
                {
                    "type": "edit",
                    "edited_action": {
                        "name": dec.edited_action["name"],
                        "args": dec.edited_action.get("args") or {},
                    },
                }
            )

    agent = await db.get(Agent, run.agent_id)
    if not agent:
        raise AppError("RESOURCE_NOT_FOUND", "Agent not found", 404)
    thread = await db.get(Thread, run.thread_id)
    if not thread or thread.tenant_id != ctx.tenant_id:
        raise AppError("RESOURCE_NOT_FOUND", "Thread not found", 404)

    mode = str(run_meta.get("mode") or "published")
    model_override = uuid.UUID(run_meta["model_override"]) if run_meta.get("model_override") else None
    reasoning_effort = str(run_meta.get("reasoning_effort") or "medium")

    bundle = await _resolve_agent_bundle(
        db=db,
        ctx=ctx,
        agent=agent,
        mode=mode,
        agent_version_id=run.agent_version_id,
        model_override=model_override,
        reasoning_effort=reasoning_effort,
    )
    harness = harness_registry.get(bundle.harness_type)
    await acquire_concurrent_run_slot(db, ctx.tenant_id)

    # Mark run as running again before streaming
    run.status = "running"
    await db.commit()

    existing_message_id = (
        uuid.UUID(run_meta["assistant_message_id"]) if run_meta.get("assistant_message_id") else None
    )

    sandbox_mgr = (
        ThreadSandboxAccessor(ctx.tenant_id, thread.id, bundle.sandbox_policy)
        if bundle.sandbox_policy.get("enabled")
        else None
    )
    run_ctx = RunContext(
        tenant_id=str(ctx.tenant_id),
        user_id=str(ctx.user_id),
        agent_id=str(agent.id),
        agent_version_id=str(bundle.version.id) if bundle.version else None,
        thread_id=str(thread.id),
        run_id=str(run.id),
        trace_id=str(run.trace_id),
        root_trace_id=str(run.root_trace_id),
        system_prompt=bundle.system_prompt,
        model_binding=bundle.model_binding,
        inline_skills=bundle.inline_skills,
        progressive_skills=bundle.progressive_skills,
        resolved_tools=bundle.resolved_tools,
        knowledge_bindings=bundle.knowledge_bindings,
        sandbox_manager=sandbox_mgr,
        harness_config=bundle.effective_harness_config,
    )

    resume_payload = {"decisions": normalized_decisions}
    approval_record = {
        "interrupt_id": pending.get("interrupt_id", ""),
        "reviewer_user_id": str(ctx.user_id) if ctx.user_id else None,
        "action_requests": action_requests,
        "decisions": normalized_decisions,
        "decided_at": utcnow().isoformat(),
    }

    async def resume_event_generator():
        seq = 1
        t_start = time.monotonic()
        total_in = 0
        total_out = 0
        output_chunks: list[str] = []
        recorded_steps: list[dict[str, Any]] = [
            {
                "type": "approval.resolved",
                "decisions": normalized_decisions,
                "action_requests": action_requests,
            }
        ]
        recorded_artifacts: list[dict[str, Any]] = []
        interrupted_event_payload: dict[str, Any] | None = None
        interrupted_span_id: str | None = None

        # Record a human_approval span in Langfuse-style trace waterfall
        approval_span_id = str(new_uuid())
        action_names = [a.get("name", "tool") for a in action_requests]
        decision_types = [d.get("type", "approve") for d in normalized_decisions]
        trace_collector.emit(
            {
                "kind": "span",
                "span_id": approval_span_id,
                "trace_id": str(run.trace_id),
                "tenant_id": str(ctx.tenant_id),
                "user_id": str(ctx.user_id),
                "agent_id": str(agent.id),
                "parent_span_id": None,
                "span_type": "human_approval",
                "name": f"approval:{','.join(action_names) or 'tool'}",
                "status": "ok" if all(d != "reject" for d in decision_types) else "rejected",
                "input_payload": {"action_requests": action_requests},
                "output_payload": {"decisions": normalized_decisions},
                "latency_ms": 1,
                "attributes": {
                    "hitl.interrupt_id": pending.get("interrupt_id", ""),
                    "hitl.reviewer_user_id": str(ctx.user_id) if ctx.user_id else None,
                    "hitl.decisions": decision_types,
                    "hitl.tools": action_names,
                },
            }
        )

        yield _format_sse(
            "run.resumed",
            {
                "seq": seq,
                "run_id": str(run.id),
                "trace_id": str(run.trace_id),
                "thread_id": str(thread.id),
                "decisions": normalized_decisions,
                "ts": utcnow().isoformat(),
            },
        )

        status = "ok"
        error_msg: str | None = None
        try:
            async for ev in harness.resume_run(run_ctx, resume_payload):
                if ev.event_type == "run.interrupted":
                    interrupted_event_payload = ev.payload
                    interrupted_span_id = ev.span_id
                    status = "waiting_approval"
                    continue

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

                _emit_span_for_event(
                    ev=ev,
                    bundle=bundle,
                    ctx=ctx,
                    thread_id=thread.id,
                    run_id=run.id,
                    trace_id=run.trace_id,
                )

                yield _format_sse(
                    ev.event_type,
                    {"seq": seq, "span_id": ev.span_id, **ev.payload, **({"usage": ev.usage} if ev.usage else {})},
                )
        except asyncio.CancelledError:
            status = "cancelled"
            latency_ms = int((time.monotonic() - t_start) * 1000)
            full_output = "".join(output_chunks)
            acc_output, acc_in, acc_out, acc_latency = await _persist_run_outcome(
                run_id=run.id,
                tenant_id=ctx.tenant_id,
                thread_id=thread.id,
                trace_id=run.trace_id,
                status=status,
                full_output=full_output,
                recorded_steps=recorded_steps,
                recorded_artifacts=recorded_artifacts,
                total_in=total_in,
                total_out=total_out,
                latency_ms=latency_ms,
                error_message="Client disconnected",
                existing_message_id=existing_message_id,
                approval_record=approval_record,
            )
            trace_collector.emit(
                {
                    "kind": "trace_end",
                    "trace_id": str(run.trace_id),
                    "status": "cancelled",
                    "output_preview": acc_output[:1000],
                    "total_input_tokens": acc_in,
                    "total_output_tokens": acc_out,
                    "latency_ms": acc_latency,
                }
            )
            raise
        except Exception as exc:
            status = "error"
            error_msg = str(exc)
            latency_ms = int((time.monotonic() - t_start) * 1000)
            full_output = "".join(output_chunks)
            acc_output, acc_in, acc_out, acc_latency = await _persist_run_outcome(
                run_id=run.id,
                tenant_id=ctx.tenant_id,
                thread_id=thread.id,
                trace_id=run.trace_id,
                status="failed",
                full_output=full_output,
                recorded_steps=recorded_steps,
                recorded_artifacts=recorded_artifacts,
                total_in=total_in,
                total_out=total_out,
                latency_ms=latency_ms,
                error_message=error_msg,
                existing_message_id=existing_message_id,
                approval_record=approval_record,
            )
            trace_collector.emit(
                {
                    "kind": "trace_end",
                    "trace_id": str(run.trace_id),
                    "status": "error",
                    "output_preview": acc_output[:1000],
                    "total_input_tokens": acc_in,
                    "total_output_tokens": acc_out,
                    "latency_ms": acc_latency,
                }
            )
            seq += 1
            yield _format_sse("run.failed", {"seq": seq, "run_id": str(run.id), "error": error_msg})
        else:
            latency_ms = int((time.monotonic() - t_start) * 1000)
            full_output = "".join(output_chunks)
            pending_intr = (
                {
                    "interrupt_id": interrupted_event_payload.get("interrupt_id", ""),
                    "action_requests": interrupted_event_payload.get("action_requests") or [],
                    "review_configs": interrupted_event_payload.get("review_configs") or [],
                }
                if interrupted_event_payload
                else None
            )
            acc_output, acc_in, acc_out, acc_latency = await _persist_run_outcome(
                run_id=run.id,
                tenant_id=ctx.tenant_id,
                thread_id=thread.id,
                trace_id=run.trace_id,
                status=status,
                full_output=full_output,
                recorded_steps=recorded_steps,
                recorded_artifacts=recorded_artifacts,
                total_in=total_in,
                total_out=total_out,
                latency_ms=latency_ms,
                pending_interrupt=pending_intr,
                existing_message_id=existing_message_id,
                approval_record=approval_record,
            )
            trace_collector.emit(
                {
                    "kind": "trace_end",
                    "trace_id": str(run.trace_id),
                    "status": status,
                    "output_preview": acc_output[:1000],
                    "total_input_tokens": acc_in,
                    "total_output_tokens": acc_out,
                    "latency_ms": acc_latency,
                }
            )
            seq += 1
            if interrupted_event_payload:
                yield _format_sse(
                    "run.interrupted",
                    {
                        "seq": seq,
                        "span_id": interrupted_span_id,
                        **interrupted_event_payload,
                        "usage": {"input_tokens": acc_in, "output_tokens": acc_out},
                        "latency_ms": acc_latency,
                    },
                )
            else:
                yield _format_sse(
                    "run.completed",
                    {
                        "seq": seq,
                        "run_id": str(run.id),
                        "trace_id": str(run.trace_id),
                        "usage": {"input_tokens": acc_in, "output_tokens": acc_out},
                        "latency_ms": acc_latency,
                    },
                )
        finally:
            await release_concurrent_run_slot(ctx.tenant_id)

    return StreamingResponse(resume_event_generator(), media_type="text/event-stream")
