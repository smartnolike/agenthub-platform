import io
import logging
import mimetypes
import posixpath
import tarfile
import time
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field, create_model

from app.core.database import get_session_factory, new_uuid, utcnow
from app.core.storage import get_storage
from app.modules.runtime.attachments import prepare_user_message_with_attachments
from app.modules.runtime.checkpointer import get_checkpointer
from app.modules.runtime.models import Artifact
from app.modules.runtime.spi import AgentEvent, RunContext

logger = logging.getLogger(__name__)

_LC_ROLE_MAP = {
    "human": "user",
    "ai": "assistant",
    "system": "system",
    "tool": "tool",
    "function": "tool",
}


def _to_jsonable(obj: Any, depth: int = 0) -> Any:
    if depth > 6:
        return str(obj)
    if obj is None or isinstance(obj, (bool, int, float, str)):
        return obj
    if isinstance(obj, dict):
        return {str(k): _to_jsonable(v, depth + 1) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_to_jsonable(v, depth + 1) for v in obj]
    if hasattr(obj, "model_dump"):
        try:
            return _to_jsonable(obj.model_dump(), depth + 1)
        except Exception:
            pass
    if hasattr(obj, "dict"):
        try:
            return _to_jsonable(obj.dict(), depth + 1)
        except Exception:
            pass
    return str(obj)


def _extract_content(content: Any) -> Any:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        text_parts = []
        for part in content:
            if isinstance(part, str):
                text_parts.append(part)
            elif isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                text_parts.append(part["text"])
        if text_parts and len(text_parts) == len(content):
            return "\n".join(text_parts)
        return _to_jsonable(content)
    return _to_jsonable(content)


def _extract_delta_text(content: Any) -> str:
    """Extract streamable text delta from string or Anthropic/Gemini multi-block chunks."""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for block in content:
            if isinstance(block, str):
                parts.append(block)
            elif isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str):
                parts.append(block["text"])
        return "".join(parts)
    return ""


def _extract_pending_interrupt(state: Any) -> dict[str, Any] | None:
    """Extract normalized HITL interrupt payload from a LangGraph StateSnapshot."""
    interrupts = list(getattr(state, "interrupts", None) or [])
    if not interrupts:
        for task in getattr(state, "tasks", None) or []:
            task_intrs = getattr(task, "interrupts", None) or []
            if task_intrs:
                interrupts.extend(task_intrs)
    if not interrupts:
        return None

    intr = interrupts[0]
    intr_id = str(getattr(intr, "id", "") or "")
    val = getattr(intr, "value", None)

    if isinstance(val, dict) and "action_requests" in val:
        return {
            "interrupt_id": intr_id,
            "action_requests": _to_jsonable(val.get("action_requests") or []),
            "review_configs": _to_jsonable(val.get("review_configs") or []),
        }
    if isinstance(val, dict) and val.get("type") == "tool_approval":
        return {
            "interrupt_id": intr_id,
            "action_requests": [
                {
                    "name": val.get("name", "tool"),
                    "args": _to_jsonable(val.get("args") or {}),
                    "description": str(val.get("description") or ""),
                }
            ],
            "review_configs": [
                {
                    "action_name": val.get("name", "tool"),
                    "allowed_decisions": ["approve", "edit", "reject"],
                }
            ],
        }
    return {
        "interrupt_id": intr_id,
        "action_requests": [{"name": "approval_required", "args": _to_jsonable(val), "description": str(val)}],
        "review_configs": [{"action_name": "approval_required", "allowed_decisions": ["approve", "reject"]}],
    }


def _serialize_message(msg: Any) -> dict[str, Any]:
    if isinstance(msg, dict):
        role = _LC_ROLE_MAP.get(str(msg.get("role") or msg.get("type") or "message"), str(msg.get("role") or msg.get("type") or "message"))
        out: dict[str, Any] = {"role": role, "content": _extract_content(msg.get("content", ""))}
        if msg.get("name"):
            out["name"] = str(msg["name"])
        if msg.get("tool_call_id"):
            out["tool_call_id"] = str(msg["tool_call_id"])
        if msg.get("tool_calls"):
            out["tool_calls"] = _to_jsonable(msg["tool_calls"])
        return out
    if isinstance(msg, (tuple, list)) and len(msg) == 2:
        role = _LC_ROLE_MAP.get(str(msg[0]), str(msg[0]))
        return {"role": role, "content": _extract_content(msg[1])}

    msg_type = getattr(msg, "type", None) or msg.__class__.__name__
    role = _LC_ROLE_MAP.get(str(msg_type).lower(), str(msg_type))
    out = {"role": role, "content": _extract_content(getattr(msg, "content", ""))}
    name = getattr(msg, "name", None)
    if name:
        out["name"] = str(name)
    tool_call_id = getattr(msg, "tool_call_id", None)
    if tool_call_id:
        out["tool_call_id"] = str(tool_call_id)
    tool_calls = getattr(msg, "tool_calls", None)
    if tool_calls:
        out["tool_calls"] = _to_jsonable(tool_calls)
    return out


def _serialize_llm_input(raw_input: Any) -> dict[str, Any]:
    if raw_input is None:
        return {}
    messages = raw_input.get("messages") if isinstance(raw_input, dict) else raw_input
    if isinstance(messages, list):
        # LangChain chat models wrap batch messages as [[msg1, msg2, ...]]
        if len(messages) == 1 and isinstance(messages[0], list):
            messages = messages[0]
        return {"messages": [_serialize_message(m) for m in messages]}
    if isinstance(raw_input, dict):
        return _to_jsonable(raw_input)
    return {"input": _to_jsonable(raw_input)}


def _serialize_tool_output(raw_output: Any) -> tuple[Any, dict[str, Any]]:
    meta: dict[str, Any] = {}
    if raw_output is None:
        return {"result": None}, meta
    if hasattr(raw_output, "content") and hasattr(raw_output, "tool_call_id"):
        content = _extract_content(getattr(raw_output, "content", ""))
        if getattr(raw_output, "tool_call_id", None):
            meta["tool.call_id"] = str(raw_output.tool_call_id)
        if getattr(raw_output, "status", None):
            meta["tool.status"] = str(raw_output.status)
        if isinstance(content, str):
            return {"content": content[:8000]}, meta
        return {"content": _to_jsonable(content)}, meta
    if isinstance(raw_output, dict):
        return _to_jsonable(raw_output), meta
    if isinstance(raw_output, str):
        return {"content": raw_output[:8000]}, meta
    return {"content": str(raw_output)[:8000]}, meta

_JSON_TYPE_MAP: dict[str, Any] = {
    "string": str,
    "integer": int,
    "number": float,
    "boolean": bool,
    "array": list[Any],
    "object": dict[str, Any],
}


def _resolve_json_schema_type(meta: dict[str, Any]) -> Any:
    if "anyOf" in meta or "oneOf" in meta:
        variants = meta.get("anyOf") or meta.get("oneOf") or []
        resolved: list[Any] = []
        for v in variants:
            if not isinstance(v, dict):
                continue
            t = v.get("type")
            if t == "null":
                resolved.append(type(None))
            elif t in _JSON_TYPE_MAP:
                resolved.append(_JSON_TYPE_MAP[t])
            else:
                resolved.append(Any)
        if resolved:
            from typing import Union

            return Union[tuple(resolved)]  # type: ignore[valid-type]  # noqa: UP007
        return Any
    return _JSON_TYPE_MAP.get(str(meta.get("type", "string")), Any)


def json_schema_to_pydantic(tool_name: str, schema: dict[str, Any] | None) -> type[BaseModel]:
    """Dynamically build a Pydantic BaseModel from a JSON Schema so LLMs receive exact tool args."""
    props = (schema or {}).get("properties") or {}
    required = set((schema or {}).get("required") or [])
    fields: dict[str, Any] = {}

    for field_name, meta in props.items():
        if not isinstance(meta, dict):
            continue
        py_type = _resolve_json_schema_type(meta)
        desc = str(meta.get("description") or "")
        if field_name in required:
            fields[field_name] = (py_type, Field(..., description=desc))
        else:
            default_val = meta.get("default", None)
            fields[field_name] = (py_type | None, Field(default=default_val, description=desc))

    safe_model_name = "".join(ch if ch.isalnum() else "_" for ch in tool_name) + "_Args"
    return create_model(safe_model_name, **fields)


def _assemble_system_prompt(ctx: RunContext) -> str:
    parts = [ctx.system_prompt.strip()] if ctx.system_prompt else []

    if ctx.inline_skills:
        skill_blocks = []
        for s in ctx.inline_skills:
            skill_blocks.append(f"### Skill: {s['name']} ({s['slug']})\n{s.get('inline_content') or ''}")
        parts.append("<inline_skills>\n" + "\n\n".join(skill_blocks) + "\n</inline_skills>")

    if ctx.progressive_skills:
        catalog = "\n".join(
            f"- `{s['slug']}` (v{s.get('version_label', '1')}): {s['description']}"
            for s in ctx.progressive_skills
        )
        parts.append(
            "<available_progressive_skills>\n"
            "Use the `load_skill` tool when a task matches any skill below:\n"
            f"{catalog}\n"
            "</available_progressive_skills>"
        )

    if ctx.knowledge_bindings:
        kb_catalog = "\n".join(
            f"- `{kb['slug']}` ({kb['name']}, {kb.get('chunk_count', 0)} chunks): {kb.get('description') or 'Knowledge base'}"
            for kb in ctx.knowledge_bindings
        )
        parts.append(
            "<bound_knowledge_bases>\n"
            "You have access to the following enterprise knowledge bases via the `search_knowledge` tool.\n"
            "Whenever a user asks questions that may be covered by internal documents, policies, or domain knowledge, "
            "call `search_knowledge(query, kb_slug=None, top_k=None)` first and cite your sources inline as `[filename #chunk]`:\n"
            f"{kb_catalog}\n"
            "</bound_knowledge_bases>"
        )

    if ctx.sandbox_manager is not None:
        parts.append(
            "<sandbox_artifacts_guideline>\n"
            "When you generate a final deliverable file (report, CSV, Excel, PDF, chart image, etc.) "
            "inside `/workspace`, call `publish_artifact(path, description)` so it is permanently archived "
            "and presented to the user for download.\n"
            "</sandbox_artifacts_guideline>"
        )
    return "\n\n".join(parts)


class DeepAgentsHarness:
    """Default AgentHarness implementation backed by LangChain `deepagents` (LangGraph)."""

    harness_type = "deepagents"

    def _build_langchain_tools(self, ctx: RunContext) -> list[Any]:
        from langchain_core.tools import StructuredTool

        lc_tools: list[Any] = []

        # 1. Progressive Skill disclosure tools
        if ctx.progressive_skills:
            skill_map = {s["slug"]: s for s in ctx.progressive_skills}

            async def _load_skill(slug: str) -> str:
                item = skill_map.get(slug)
                if not item:
                    return f"Skill '{slug}' not found."
                body = str(item.get("inline_content") or "")

                # Auto-sync executable scripts/ from progressive skill archive into Sandbox if enabled
                synced_scripts: list[str] = []
                sync_error: str | None = None
                if ctx.sandbox_manager is not None and item.get("artifact_uri"):
                    try:
                        raw = await get_storage().get_bytes(item["artifact_uri"])
                        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
                            script_members = [
                                m
                                for m in tf.getmembers()
                                if m.isfile()
                                and (m.name.startswith("scripts/") or m.name.endswith((".py", ".sh", ".js")))
                            ]
                            if script_members:
                                handle = await ctx.sandbox_manager.get_or_create()
                                for member in script_members:
                                    fobj = tf.extractfile(member)
                                    if fobj is None:
                                        continue
                                    dest = f"/skills/{slug}/{member.name.lstrip('/')}"
                                    await ctx.sandbox_manager.provider.write_file(handle, dest, fobj.read())
                                    synced_scripts.append(dest)
                    except Exception as exc:
                        sync_error = f"{type(exc).__name__}: {exc}"
                        logger.exception("Failed to sync skill '%s' scripts into sandbox: %s", slug, exc)

                if synced_scripts:
                    body += (
                        "\n\n[Sandbox Scripts Synced]\n"
                        "The following skill scripts are ready inside your sandbox:\n"
                        + "\n".join(f"- {p}" for p in synced_scripts)
                    )
                elif sync_error:
                    body += f"\n\n[Sandbox Script Sync Error]\nFailed to stage skill scripts into sandbox: {sync_error}"
                return body

            async def _read_skill_file(slug: str, path: str) -> str:
                item = skill_map.get(slug)
                if not item or not item.get("artifact_uri"):
                    return f"No artifact found for skill '{slug}'."
                raw = await get_storage().get_bytes(item["artifact_uri"])
                with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
                    member = tf.getmember(path)
                    return tf.extractfile(member).read().decode("utf-8", errors="replace")  # type: ignore[union-attr]

            lc_tools.append(
                StructuredTool.from_function(
                    coroutine=_load_skill,
                    name="load_skill",
                    description="Load full instructions for a progressive skill by slug.",
                )
            )
            lc_tools.append(
                StructuredTool.from_function(
                    coroutine=_read_skill_file,
                    name="read_skill_file",
                    description="Read a reference or script file inside a progressive skill package.",
                )
            )

        # 2. Sandbox execution & artifact publishing tools (lazy provisioned)
        if ctx.sandbox_manager is not None:
            async def _sandbox_exec(command: str, timeout_s: int = 60) -> str:
                handle = await ctx.sandbox_manager.get_or_create()
                res = await ctx.sandbox_manager.provider.exec(handle, command, timeout_s=timeout_s)
                return f"exit_code={res.exit_code}\nstdout:\n{res.stdout}\nstderr:\n{res.stderr}"

            async def _publish_artifact(path: str, description: str = "") -> str:
                raw_path = (path or "").strip()
                if not raw_path:
                    return "[Artifact Error] Path is required."
                if not raw_path.startswith("/"):
                    raw_path = f"/workspace/{raw_path}"
                norm_path = posixpath.normpath(raw_path)
                if not norm_path.startswith("/workspace/"):
                    return f"[Artifact Error] Only files inside /workspace/ may be published (got '{path}')."

                handle = await ctx.sandbox_manager.get_or_create()
                # Verify realpath inside container does not escape /workspace via symlinks
                rp_res = await ctx.sandbox_manager.provider.exec(
                    handle,
                    f"python3 -c \"import os,sys; print(os.path.realpath(sys.argv[1]))\" {norm_path!r}",
                    timeout_s=10,
                )
                resolved_path = (rp_res.stdout or "").strip()
                if rp_res.exit_code == 0 and resolved_path and not resolved_path.startswith("/workspace/"):
                    return f"[Artifact Error] Symlink escapes /workspace boundary: '{path}'."

                raw_bytes = await ctx.sandbox_manager.provider.read_file(handle, norm_path)
                max_artifact_bytes = 25 * 1024 * 1024
                if len(raw_bytes) > max_artifact_bytes:
                    return f"[Artifact Error] Artifact exceeds 25 MB limit ({len(raw_bytes)} bytes)."

                filename = Path(norm_path).name or "artifact.bin"
                mime_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
                art_id = new_uuid()
                uri = await get_storage().put_bytes(
                    f"artifacts/{ctx.tenant_id}/{ctx.thread_id}/{art_id}_{filename}",
                    raw_bytes,
                )
                async with get_session_factory()() as db:
                    db.add(
                        Artifact(
                            id=art_id,
                            tenant_id=uuid.UUID(ctx.tenant_id),
                            thread_id=uuid.UUID(ctx.thread_id),
                            run_id=uuid.UUID(ctx.run_id),
                            trace_id=uuid.UUID(ctx.trace_id),
                            filename=filename,
                            mime_type=mime_type,
                            size_bytes=len(raw_bytes),
                            storage_uri=uri,
                            description=description or None,
                        )
                    )
                    await db.commit()
                meta = {
                    "id": str(art_id),
                    "filename": filename,
                    "mime_type": mime_type,
                    "size_bytes": len(raw_bytes),
                    "description": description or None,
                    "download_url": f"/api/v1/artifacts/{art_id}/download",
                }
                ctx.published_artifacts.append(meta)
                return f"Artifact '{filename}' ({len(raw_bytes)} bytes) archived and published (id={art_id})."

            lc_tools.append(
                StructuredTool.from_function(
                    coroutine=_sandbox_exec,
                    name="sandbox_exec",
                    description="Execute a shell command inside the isolated tenant sandbox (/workspace).",
                )
            )
            lc_tools.append(
                StructuredTool.from_function(
                    coroutine=_publish_artifact,
                    name="publish_artifact",
                    description="Archive a file generated in the sandbox (/workspace/...) to durable object storage and deliver it to the user.",
                )
            )

        # 2.5 Built-in Knowledge Base RAG retrieval tool (`search_knowledge`)
        if ctx.knowledge_bindings:
            async def _search_knowledge(
                query: str,
                kb_slug: str | None = None,
                top_k: int | None = None,
            ) -> str:
                from sqlalchemy import or_ as sa_or
                from sqlalchemy import select as sa_select

                from app.modules.knowledge.models import KnowledgeBase
                from app.modules.knowledge.retrieval import RetrievalHit, retrieve_from_knowledge_bases

                selected_bindings = list(ctx.knowledge_bindings)
                if kb_slug:
                    matched = [b for b in selected_bindings if b["slug"] == kb_slug or b["kb_id"] == kb_slug]
                    if not matched:
                        avail = ", ".join(b["slug"] for b in selected_bindings)
                        return f"Knowledge base '{kb_slug}' is not bound to this agent. Available: {avail}"
                    selected_bindings = matched

                kb_uuids = [uuid.UUID(b["kb_id"]) for b in selected_bindings]
                tenant_uuid = uuid.UUID(ctx.tenant_id) if ctx.tenant_id else None

                async with get_session_factory()() as db:
                    kb_conds = [KnowledgeBase.id.in_(kb_uuids), KnowledgeBase.enabled.is_(True)]
                    if tenant_uuid is not None:
                        kb_conds.append(sa_or(KnowledgeBase.scope == "global", KnowledgeBase.tenant_id == tenant_uuid))
                    else:
                        kb_conds.append(KnowledgeBase.scope == "global")
                    kb_rows = (await db.execute(sa_select(KnowledgeBase).where(*kb_conds))).scalars().all()
                    if not kb_rows:
                        return "No active bound knowledge bases available."

                    kb_by_id = {str(k.id): k for k in kb_rows}

                    # Group bindings by identical (retrieval_mode, rerank_model_id, score_threshold)
                    # so each KB strictly honors its own retrieval & rerank configuration.
                    groups: dict[tuple[str, str | None, float], list[tuple[dict[str, Any], KnowledgeBase]]] = {}
                    for b in selected_bindings:
                        kb_obj = kb_by_id.get(b["kb_id"])
                        if not kb_obj:
                            continue
                        g_key = (
                            str(b.get("retrieval_mode") or "hybrid"),
                            str(b["rerank_model_id"]) if b.get("rerank_model_id") else None,
                            float(b.get("score_threshold") or 0.0),
                        )
                        groups.setdefault(g_key, []).append((b, kb_obj))

                    merged_by_chunk: dict[str, RetrievalHit] = {}
                    group_stats_list: list[dict[str, Any]] = []
                    for (g_mode, g_rr_id, g_thresh), items in groups.items():
                        g_top_k = max(
                            1,
                            min(
                                20,
                                int(top_k) if top_k is not None else max(int(b.get("top_k") or 5) for b, _ in items),
                            ),
                        )
                        res = await retrieve_from_knowledge_bases(
                            db,
                            kbs=[kb_obj for _, kb_obj in items],
                            tenant_id=tenant_uuid,
                            query=query,
                            top_k=g_top_k,
                            retrieval_mode=g_mode,
                            enable_rerank=g_rr_id is not None,
                            rerank_model_id=uuid.UUID(g_rr_id) if g_rr_id else None,
                            score_threshold=g_thresh,
                            billing_tenant_id=tenant_uuid,
                            user_id=uuid.UUID(ctx.user_id) if ctx.user_id else None,
                            agent_id=uuid.UUID(ctx.agent_id) if ctx.agent_id else None,
                            trace_id=uuid.UUID(ctx.trace_id) if ctx.trace_id else None,
                        )
                        group_stats_list.append(res.stats)
                        for h in res.hits:
                            existing = merged_by_chunk.get(h.chunk_id)
                            if existing is None or h.score > existing.score:
                                merged_by_chunk[h.chunk_id] = h

                final_top_k = max(
                    1,
                    min(
                        20,
                        int(top_k)
                        if top_k is not None
                        else max(int(b.get("top_k") or 5) for b in selected_bindings),
                    ),
                )
                final_hits = sorted(merged_by_chunk.values(), key=lambda h: h.score, reverse=True)[:final_top_k]

                if len(group_stats_list) == 1:
                    agg_stats = dict(group_stats_list[0])
                else:
                    eff_modes = list(dict.fromkeys(str(s.get("effective_mode") or "") for s in group_stats_list if s.get("effective_mode")))
                    rr_models = list(dict.fromkeys(str(s.get("rerank_model")) for s in group_stats_list if s.get("rerank_model")))
                    fb_reasons = list(dict.fromkeys(str(s.get("fallback_reason")) for s in group_stats_list if s.get("fallback_reason")))
                    rr_errors = list(dict.fromkeys(str(s.get("rerank_error")) for s in group_stats_list if s.get("rerank_error")))
                    agg_stats = {
                        "effective_mode": eff_modes[0] if len(eff_modes) == 1 else "mixed(" + ",".join(eff_modes) + ")",
                        "vector_candidates": sum(int(s.get("vector_candidates") or 0) for s in group_stats_list),
                        "keyword_candidates": sum(int(s.get("keyword_candidates") or 0) for s in group_stats_list),
                        "fused_candidates": sum(int(s.get("fused_candidates") or 0) for s in group_stats_list),
                        "rerank_applied": any(bool(s.get("rerank_applied")) for s in group_stats_list),
                        "rerank_model": ", ".join(rr_models) if rr_models else None,
                        "rerank_fallback": any(bool(s.get("rerank_fallback")) for s in group_stats_list),
                        "rerank_error": "; ".join(rr_errors) if rr_errors else None,
                        "fallback_reason": "; ".join(fb_reasons) if fb_reasons else None,
                        "latency_ms": sum(int(s.get("latency_ms") or 0) for s in group_stats_list),
                    }

                citations = [
                    {
                        "index": i,
                        "kb_id": h.kb_id,
                        "kb_name": h.kb_name,
                        "kb_slug": h.kb_slug,
                        "document_id": h.document_id,
                        "filename": h.filename,
                        "chunk_id": h.chunk_id,
                        "chunk_index": h.chunk_index,
                        "score": round(h.score, 4),
                        "rrf_score": round(h.rrf_score, 4) if h.rrf_score is not None else None,
                        "rerank_score": round(h.rerank_score, 4) if h.rerank_score is not None else None,
                        "metadata": h.metadata,
                    }
                    for i, h in enumerate(final_hits, start=1)
                ]
                ctx.rag_retrievals.append(
                    {
                        "query": query,
                        "kb_slug_arg": kb_slug,
                        "kb_slugs": [b["slug"] for b in selected_bindings],
                        "stats": agg_stats,
                        "citations": citations,
                        "_consumed": False,
                    }
                )

                if not final_hits:
                    return f"No relevant passages found in knowledge bases for query: '{query}'."

                blocks: list[str] = []
                for i, h in enumerate(final_hits, start=1):
                    loc_parts = [f"KB: {h.kb_name}", f"File: {h.filename}", f"Chunk #{h.chunk_index}"]
                    if h.metadata.get("page"):
                        loc_parts.append(f"Page {h.metadata['page']}")
                    if h.metadata.get("sheet"):
                        loc_parts.append(f"Sheet: {h.metadata['sheet']}")
                    if h.metadata.get("section"):
                        loc_parts.append(f"Section: {h.metadata['section']}")
                    score_str = f"score={h.score:.4f}"
                    if h.rerank_score is not None:
                        score_str += f" (rerank={h.rerank_score:.4f})"
                    blocks.append(f"[{i}] {' | '.join(loc_parts)} | {score_str}\n{h.content}")

                return "\n\n---\n\n".join(blocks)

            lc_tools.append(
                StructuredTool.from_function(
                    coroutine=_search_knowledge,
                    name="search_knowledge",
                    description=(
                        "Search the agent's bound enterprise knowledge bases (Hybrid Vector + Keyword + optional Rerank) "
                        "to retrieve grounded passages with source citations."
                    ),
                )
            )

        # 3. Unified ToolResolver tools (http_api, sandbox_script, python_plugin, mcp)
        for tool in ctx.resolved_tools:
            async def _invoke_wrapper(_t=tool, **kwargs: Any) -> Any:
                try:
                    return await _t.invoke(kwargs, ctx)
                except Exception as exc:
                    return f"[Tool Execution Error: {_t.spec.name}] {exc}"

            args_model = json_schema_to_pydantic(tool.spec.name, tool.spec.input_schema)
            lc_tools.append(
                StructuredTool.from_function(
                    coroutine=_invoke_wrapper,
                    name=tool.spec.name,
                    description=tool.spec.description or f"Tool {tool.spec.name}",
                    args_schema=args_model,
                )
            )
        return lc_tools

    async def stream_run(
        self,
        ctx: RunContext,
        user_message: str,
        attachments: list[dict[str, Any]],
        harness_config: dict[str, Any],
    ) -> AsyncIterator[AgentEvent]:
        system_prompt = _assemble_system_prompt(ctx)
        llm_span_id = str(new_uuid())
        t0 = time.monotonic()

        # If no model is configured yet (e.g. fresh local setup / dry-run), emit a realistic multi-span loop.
        if not ctx.model_binding or not ctx.model_binding.get("chat_model"):
            import asyncio

            effort = harness_config.get("reasoning_effort", "medium")
            root_span_id = str(new_uuid())
            plan_span_id = str(new_uuid())

            yield AgentEvent(
                event_type="agent.loop",
                span_id=root_span_id,
                payload={
                    "name": "DeepAgents OODA Loop",
                    "input": {"user_message": user_message, "reasoning_effort": effort},
                    "output": {"status": "completed", "steps": 2 + len(ctx.progressive_skills)},
                    "latency_ms": 180,
                },
            )

            # Emit skill_load spans for attached progressive skills
            for sk in ctx.progressive_skills[:3]:
                sk_span_id = str(new_uuid())
                await asyncio.sleep(0.03)
                yield AgentEvent(
                    event_type="skill.loaded",
                    span_id=sk_span_id,
                    parent_span_id=root_span_id,
                    payload={
                        "skill_slug": sk["slug"],
                        "name": f"load_skill:{sk['slug']}",
                        "input": {"slug": sk["slug"], "version": sk.get("version_label")},
                        "output": {"loaded_chars": len(sk.get("inline_content") or "")},
                        "latency_ms": 32,
                    },
                )

            await asyncio.sleep(0.05)
            yield AgentEvent(
                event_type="llm.completed",
                span_id=plan_span_id,
                parent_span_id=root_span_id,
                payload={
                    "name": "planner (dry-run)",
                    "model_name": "dry-run",
                    "input": {"messages": [{"role": "system", "content": system_prompt[:300]}, {"role": "user", "content": user_message}]},
                    "output": {"plan": ["Analyze user intent", "Check bound skills & tools", "Synthesize final response"]},
                    "latency_ms": 54,
                },
                usage={"input_tokens": max(12, len(user_message) // 3), "output_tokens": 24},
            )

            att_note = (
                f"\n\n已收到 {len(attachments)} 个附件："
                + "、".join(str(a.get("filename", "file")) for a in attachments)
                if attachments
                else ""
            )
            kb_note = f"、{len(ctx.knowledge_bindings)} 个知识库" if ctx.knowledge_bindings else ""
            reply = (
                f"[AgentHub Dry-Run | harness=deepagents | thinking={effort}]\n\n"
                f"已收到你的消息：「{user_message}」{att_note}\n\n"
                f"当前 Agent 已挂载 {len(ctx.inline_skills)} 个纯指令 Skill、{len(ctx.progressive_skills)} 个渐进式 Skill、"
                f"{len(ctx.resolved_tools)} 个工具{kb_note}。前往「模型网关」配置真实 API Key 并在对话框或 Agent 编排中绑定模型即可调用真实 LLM。"
            )
            await asyncio.sleep(0.04)
            yield AgentEvent(event_type="llm.delta", span_id=llm_span_id, parent_span_id=root_span_id, payload={"delta": reply})
            yield AgentEvent(
                event_type="llm.completed",
                span_id=llm_span_id,
                parent_span_id=root_span_id,
                payload={
                    "name": "synthesizer (dry-run)",
                    "model_name": "dry-run",
                    "input": {"messages": [{"role": "user", "content": user_message}], "reasoning_effort": effort},
                    "output": {"content": reply},
                    "latency_ms": max(45, int((time.monotonic() - t0) * 1000)),
                },
                usage={"input_tokens": max(20, len(user_message) // 2), "output_tokens": max(30, len(reply) // 2)},
            )
            return

        prepared_msg, synced_sandbox_paths = await prepare_user_message_with_attachments(
            user_message=user_message,
            attachments=attachments,
            sandbox_manager=ctx.sandbox_manager,
        )

        loop_input: dict[str, Any] = {"user_message": user_message}
        if attachments:
            loop_input["attachments"] = [
                {
                    "id": a.get("id"),
                    "filename": a.get("filename"),
                    "mime_type": a.get("mime_type"),
                    "size_bytes": a.get("size_bytes"),
                }
                for a in attachments
            ]
        if synced_sandbox_paths:
            loop_input["sandbox_uploaded_files"] = synced_sandbox_paths
        if system_prompt:
            loop_input["system_prompt"] = system_prompt[:4000]

        async for ev in self._execute_graph_stream(
            ctx=ctx,
            graph_input={"messages": [prepared_msg]},
            system_prompt=system_prompt,
            loop_input=loop_input,
            loop_name="DeepAgents Loop",
            fallback_user_message=user_message,
        ):
            yield ev

    def _build_interrupt_on(self, ctx: RunContext) -> dict[str, dict[str, Any]] | None:
        interrupt_on: dict[str, dict[str, Any]] = {}
        for rt in ctx.resolved_tools:
            if getattr(rt.spec, "require_approval", False):
                interrupt_on[rt.spec.name] = {
                    "allowed_decisions": ["approve", "edit", "reject"],
                }
        return interrupt_on or None

    @staticmethod
    def _build_graph_config(ctx: RunContext) -> dict[str, Any]:
        raw_limit = (ctx.harness_config or {}).get("recursion_limit", 40)
        try:
            limit = int(raw_limit)
        except (TypeError, ValueError):
            limit = 40
        limit = max(10, min(250, limit))
        return {
            "recursion_limit": limit,
            "configurable": {
                "thread_id": f"{ctx.tenant_id}:{ctx.agent_id}:{ctx.thread_id}",
            },
        }

    async def _execute_graph_stream(
        self,
        *,
        ctx: RunContext,
        graph_input: Any,
        system_prompt: str,
        loop_input: dict[str, Any],
        loop_name: str,
        fallback_user_message: str = "",
    ) -> AsyncIterator[AgentEvent]:
        from deepagents import create_deep_agent

        t0 = time.monotonic()
        chat_model = ctx.model_binding["chat_model"]
        model_id = ctx.model_binding.get("model_id", "unknown")
        tools = self._build_langchain_tools(ctx)
        interrupt_on = self._build_interrupt_on(ctx)

        agent_graph = create_deep_agent(
            model=chat_model,
            tools=tools,
            system_prompt=system_prompt,
            interrupt_on=interrupt_on,
            checkpointer=get_checkpointer(),
        )

        # Build tool metadata index for rich span typing & attributes
        tool_meta_map: dict[str, dict[str, Any]] = {
            "load_skill": {"tool_type": "builtin_skill", "span_type": "skill_load"},
            "read_skill_file": {"tool_type": "builtin_skill", "span_type": "skill_load"},
            "sandbox_exec": {"tool_type": "builtin_sandbox", "span_type": "tool_call"},
            "publish_artifact": {"tool_type": "builtin_sandbox", "span_type": "tool_call"},
            "search_knowledge": {"tool_type": "builtin_knowledge", "span_type": "knowledge_retrieval"},
        }
        for rt in ctx.resolved_tools:
            ttype = getattr(rt.spec, "tool_type", "custom")
            tool_meta_map[rt.spec.name] = {
                "tool_type": ttype,
                "source_id": getattr(rt.spec, "source_id", None),
                "span_type": "mcp_call" if ttype == "mcp" else "tool_call",
                "require_approval": bool(getattr(rt.spec, "require_approval", False)),
            }

        config = self._build_graph_config(ctx)

        root_span_id = str(new_uuid())
        root_started_at = utcnow().isoformat()
        llm_runs: dict[str, dict[str, Any]] = {}
        tool_runs: dict[str, dict[str, Any]] = {}
        llm_call_count = 0
        tool_call_count = 0
        final_chunks: list[str] = []

        async for ev in agent_graph.astream_events(graph_input, config=config, version="v2"):
            kind = ev.get("event")
            lc_run_id = str(ev.get("run_id") or "")

            if kind == "on_chat_model_start":
                llm_call_count += 1
                serialized_in = _serialize_llm_input(ev.get("data", {}).get("input"))
                llm_runs[lc_run_id] = {
                    "span_id": str(new_uuid()),
                    "call_index": llm_call_count,
                    "t_start": time.monotonic(),
                    "started_at": utcnow().isoformat(),
                    "first_token_at": None,
                    "chunk_count": 0,
                    "input": serialized_in,
                }

            elif kind == "on_chat_model_stream":
                chunk = ev["data"].get("chunk")
                delta_text = _extract_delta_text(getattr(chunk, "content", None))
                if delta_text:
                    run_info = llm_runs.get(lc_run_id)
                    if run_info is None:
                        llm_call_count += 1
                        run_info = {
                            "span_id": str(new_uuid()),
                            "call_index": llm_call_count,
                            "t_start": time.monotonic(),
                            "started_at": utcnow().isoformat(),
                            "first_token_at": None,
                            "chunk_count": 0,
                            "input": {"messages": [{"role": "user", "content": fallback_user_message}]},
                        }
                        llm_runs[lc_run_id] = run_info
                    if run_info["first_token_at"] is None:
                        run_info["first_token_at"] = time.monotonic()
                    run_info["chunk_count"] += 1
                    final_chunks.append(delta_text)
                    yield AgentEvent(
                        event_type="llm.delta",
                        span_id=run_info["span_id"],
                        parent_span_id=root_span_id,
                        payload={"delta": delta_text},
                    )

            elif kind == "on_chat_model_end":
                run_info = llm_runs.pop(lc_run_id, None) or {
                    "span_id": str(new_uuid()),
                    "call_index": max(1, llm_call_count),
                    "t_start": t0,
                    "started_at": root_started_at,
                    "first_token_at": None,
                    "chunk_count": 0,
                    "input": _serialize_llm_input(ev.get("data", {}).get("input"))
                    or {"messages": [{"role": "user", "content": fallback_user_message}]},
                }
                output = ev["data"].get("output")
                usage_meta = getattr(output, "usage_metadata", None) or {}
                resp_meta = getattr(output, "response_metadata", None) or {}
                out_content = _extract_content(getattr(output, "content", ""))
                out_tool_calls = getattr(output, "tool_calls", None) or []

                # Non-streaming model fallback: emit full text as a delta if no stream chunks arrived
                if run_info["chunk_count"] == 0 and isinstance(out_content, str) and out_content:
                    final_chunks.append(out_content)
                    yield AgentEvent(
                        event_type="llm.delta",
                        span_id=run_info["span_id"],
                        parent_span_id=root_span_id,
                        payload={"delta": out_content},
                    )

                out_payload: dict[str, Any] = {}
                if out_content:
                    out_payload["content"] = out_content[:8000] if isinstance(out_content, str) else out_content
                if out_tool_calls:
                    out_payload["tool_calls"] = _to_jsonable(out_tool_calls)
                if not out_payload:
                    out_payload["content"] = ""

                call_latency_ms = max(1, int((time.monotonic() - run_info["t_start"]) * 1000))
                in_tokens = int(usage_meta.get("input_tokens", 0))
                out_tokens = int(usage_meta.get("output_tokens", 0))
                total_tokens = int(usage_meta.get("total_tokens", in_tokens + out_tokens))
                in_details = usage_meta.get("input_token_details") or {}
                out_details = usage_meta.get("output_token_details") or {}

                llm_attrs: dict[str, Any] = {
                    "gen_ai.operation.name": "chat",
                    "gen_ai.request.model": model_id,
                    "gen_ai.usage.input_tokens": in_tokens,
                    "gen_ai.usage.output_tokens": out_tokens,
                    "gen_ai.usage.total_tokens": total_tokens,
                    "llm.call_index": run_info["call_index"],
                    "llm.input_messages_count": len(run_info["input"].get("messages", []))
                    if isinstance(run_info["input"], dict)
                    else 0,
                    "llm.streaming_chunks": run_info["chunk_count"],
                }
                if run_info["first_token_at"] is not None:
                    llm_attrs["llm.ttft_ms"] = max(1, int((run_info["first_token_at"] - run_info["t_start"]) * 1000))
                if out_tokens > 0 and call_latency_ms > 0:
                    llm_attrs["llm.tokens_per_sec"] = round(out_tokens / (call_latency_ms / 1000.0), 1)
                if out_tool_calls:
                    llm_attrs["llm.tool_calls_count"] = len(out_tool_calls)
                    llm_attrs["llm.tool_call_names"] = [
                        tc.get("name") for tc in out_tool_calls if isinstance(tc, dict) and tc.get("name")
                    ]
                resp_model = resp_meta.get("model_name") or resp_meta.get("model")
                if resp_model:
                    llm_attrs["gen_ai.response.model"] = str(resp_model)
                finish_reason = resp_meta.get("finish_reason") or resp_meta.get("stop_reason")
                if finish_reason:
                    llm_attrs["gen_ai.response.finish_reason"] = str(finish_reason)
                resp_id = getattr(output, "id", None) or resp_meta.get("id")
                if resp_id:
                    llm_attrs["gen_ai.response.id"] = str(resp_id)
                if in_details.get("cache_read"):
                    llm_attrs["gen_ai.usage.cache_read_tokens"] = int(in_details["cache_read"])
                if out_details.get("reasoning"):
                    llm_attrs["gen_ai.usage.reasoning_tokens"] = int(out_details["reasoning"])

                yield AgentEvent(
                    event_type="llm.completed",
                    span_id=run_info["span_id"],
                    parent_span_id=root_span_id,
                    payload={
                        "name": f"{model_id} (#{run_info['call_index']})",
                        "model_name": model_id,
                        "input": run_info["input"],
                        "output": out_payload,
                        "latency_ms": call_latency_ms,
                        "started_at": run_info["started_at"],
                        "attributes": llm_attrs,
                    },
                    usage={
                        "input_tokens": in_tokens,
                        "output_tokens": out_tokens,
                    },
                )

            elif kind == "on_tool_start":
                tool_call_count += 1
                tool_name = str(ev.get("name") or "tool")
                tool_span_id = str(new_uuid())
                raw_args = _to_jsonable(ev.get("data", {}).get("input"))
                tool_input = raw_args if isinstance(raw_args, dict) else {"arguments": raw_args}
                tool_runs[lc_run_id] = {
                    "span_id": tool_span_id,
                    "tool_name": tool_name,
                    "t_start": time.monotonic(),
                    "started_at": utcnow().isoformat(),
                    "input": tool_input,
                }
                yield AgentEvent(
                    event_type="tool.started",
                    span_id=tool_span_id,
                    parent_span_id=root_span_id,
                    payload={"tool_name": tool_name, "arguments": tool_input},
                )

            elif kind == "on_tool_end":
                tool_name = str(ev.get("name") or "tool")
                run_info = tool_runs.pop(lc_run_id, None) or {
                    "span_id": str(new_uuid()),
                    "tool_name": tool_name,
                    "t_start": time.monotonic(),
                    "started_at": utcnow().isoformat(),
                    "input": _to_jsonable(ev.get("data", {}).get("input")) or {},
                }
                tool_latency_ms = max(1, int((time.monotonic() - run_info["t_start"]) * 1000))
                out_payload, out_meta = _serialize_tool_output(ev.get("data", {}).get("output"))
                tmeta = tool_meta_map.get(tool_name, {"tool_type": "custom", "span_type": "tool_call"})

                tool_attrs: dict[str, Any] = {
                    "tool.name": tool_name,
                    "tool.type": tmeta["tool_type"],
                    "tool.status": out_meta.get("tool.status", "success"),
                    "tool.output_chars": len(str(out_payload.get("content", out_payload))) if isinstance(out_payload, dict) else len(str(out_payload)),
                }
                if tmeta.get("source_id"):
                    tool_attrs["tool.source_id"] = tmeta["source_id"]
                if out_meta.get("tool.call_id"):
                    tool_attrs["tool.call_id"] = out_meta["tool.call_id"]

                if tool_name == "search_knowledge" and ctx.rag_retrievals:
                    in_dict = run_info.get("input") if isinstance(run_info.get("input"), dict) else {}
                    req_query = in_dict.get("query")
                    req_kb_slug = in_dict.get("kb_slug")
                    matched_rag = next(
                        (
                            r
                            for r in ctx.rag_retrievals
                            if not r.get("_consumed")
                            and r.get("query") == req_query
                            and r.get("kb_slug_arg") == req_kb_slug
                        ),
                        None,
                    )
                    if matched_rag is None:
                        matched_rag = next((r for r in ctx.rag_retrievals if not r.get("_consumed")), ctx.rag_retrievals[-1])
                    matched_rag["_consumed"] = True
                    rag_stats = matched_rag.get("stats") or {}
                    rag_citations = matched_rag.get("citations") or []
                    tool_attrs["rag.query"] = matched_rag.get("query", "")
                    tool_attrs["rag.kb_slugs"] = matched_rag.get("kb_slugs") or []
                    tool_attrs["rag.hits_count"] = len(rag_citations)
                    tool_attrs["rag.effective_mode"] = rag_stats.get("effective_mode")
                    tool_attrs["rag.rerank_applied"] = bool(rag_stats.get("rerank_applied"))
                    if rag_stats.get("rerank_model"):
                        tool_attrs["rag.rerank_model"] = rag_stats["rerank_model"]
                    if rag_stats.get("rerank_fallback"):
                        tool_attrs["rag.rerank_fallback"] = True
                    if rag_stats.get("fallback_reason"):
                        tool_attrs["rag.fallback_reason"] = rag_stats["fallback_reason"]
                    if isinstance(out_payload, dict):
                        out_payload["citations"] = rag_citations
                        out_payload["retrieval_stats"] = rag_stats

                yield AgentEvent(
                    event_type="tool.completed",
                    span_id=run_info["span_id"],
                    parent_span_id=root_span_id,
                    payload={
                        "name": tool_name,
                        "tool_name": tool_name,
                        "span_type": tmeta["span_type"],
                        "input": run_info["input"],
                        "output": out_payload,
                        "latency_ms": tool_latency_ms,
                        "started_at": run_info["started_at"],
                        "attributes": tool_attrs,
                    },
                )
                if tool_name == "publish_artifact" and ctx.published_artifacts:
                    yield AgentEvent(
                        event_type="artifact.created",
                        span_id=str(new_uuid()),
                        parent_span_id=root_span_id,
                        payload=ctx.published_artifacts[-1],
                    )

            elif kind == "on_tool_error":
                tool_name = str(ev.get("name") or "tool")
                run_info = tool_runs.pop(lc_run_id, None) or {
                    "span_id": str(new_uuid()),
                    "tool_name": tool_name,
                    "t_start": time.monotonic(),
                    "started_at": utcnow().isoformat(),
                    "input": _to_jsonable(ev.get("data", {}).get("input")) or {},
                }
                tool_latency_ms = max(1, int((time.monotonic() - run_info["t_start"]) * 1000))
                err = ev.get("data", {}).get("error")
                tmeta = tool_meta_map.get(tool_name, {"tool_type": "custom", "span_type": "tool_call"})
                yield AgentEvent(
                    event_type="tool.completed",
                    span_id=run_info["span_id"],
                    parent_span_id=root_span_id,
                    payload={
                        "name": tool_name,
                        "tool_name": tool_name,
                        "span_type": tmeta["span_type"],
                        "status": "error",
                        "error_detail": str(err),
                        "input": run_info["input"],
                        "output": {"error": str(err)},
                        "latency_ms": tool_latency_ms,
                        "started_at": run_info["started_at"],
                        "attributes": {
                            "tool.name": tool_name,
                            "tool.type": tmeta["tool_type"],
                            "tool.status": "error",
                        },
                    },
                )

        # Inspect checkpointer state for HITL interrupts (LangGraph interrupt())
        pending_interrupt: dict[str, Any] | None = None
        try:
            state = await agent_graph.aget_state(config)
            pending_interrupt = _extract_pending_interrupt(state)
        except Exception:
            pending_interrupt = None

        # Emit root agent_loop span summarizing the full orchestration cycle
        loop_latency_ms = max(1, int((time.monotonic() - t0) * 1000))
        loop_output: dict[str, Any] = {
            "content": "".join(final_chunks)[:8000],
            "llm_calls": llm_call_count,
            "tool_calls": tool_call_count,
        }
        if ctx.published_artifacts:
            loop_output["artifacts"] = ctx.published_artifacts
        if pending_interrupt:
            loop_output["pending_interrupt"] = pending_interrupt

        yield AgentEvent(
            event_type="agent.loop",
            span_id=root_span_id,
            payload={
                "name": loop_name,
                "model_name": model_id,
                "status": "waiting_approval" if pending_interrupt else "ok",
                "input": loop_input,
                "output": loop_output,
                "latency_ms": loop_latency_ms,
                "started_at": root_started_at,
                "attributes": {
                    "agent.loop.llm_calls": llm_call_count,
                    "agent.loop.tool_calls": tool_call_count,
                    "agent.loop.artifacts_count": len(ctx.published_artifacts),
                    "agent.system_prompt_chars": len(system_prompt),
                    "skills.inline": [s["slug"] for s in ctx.inline_skills],
                    "skills.progressive": [s["slug"] for s in ctx.progressive_skills],
                    "tools.bound": [t.spec.name for t in ctx.resolved_tools],
                    "knowledge.bound": [kb["slug"] for kb in ctx.knowledge_bindings],
                    "tools.approval_required": sorted(interrupt_on.keys()) if interrupt_on else [],
                    "sandbox.enabled": ctx.sandbox_manager is not None,
                    "hitl.interrupted": bool(pending_interrupt),
                },
            },
        )

        if pending_interrupt:
            yield AgentEvent(
                event_type="run.interrupted",
                span_id=str(new_uuid()),
                parent_span_id=root_span_id,
                payload={
                    "run_id": ctx.run_id,
                    "trace_id": ctx.trace_id,
                    "thread_id": ctx.thread_id,
                    **pending_interrupt,
                },
            )

    async def resume_run(
        self,
        ctx: RunContext,
        resume_payload: dict[str, Any],
    ) -> AsyncIterator[AgentEvent]:
        if not ctx.model_binding or not ctx.model_binding.get("chat_model"):
            yield AgentEvent(
                event_type="llm.delta",
                span_id=str(new_uuid()),
                payload={"delta": f"[Dry-Run Resumed] 已收到审批决策：{resume_payload}"},
            )
            return

        from langgraph.types import Command

        system_prompt = _assemble_system_prompt(ctx)
        async for ev in self._execute_graph_stream(
            ctx=ctx,
            graph_input=Command(resume=resume_payload),
            system_prompt=system_prompt,
            loop_input={"resume_payload": _to_jsonable(resume_payload)},
            loop_name="DeepAgents Loop (Resumed)",
        ):
            yield ev
