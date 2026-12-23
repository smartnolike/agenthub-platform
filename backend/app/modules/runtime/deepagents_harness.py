import io
import tarfile
import time
from collections.abc import AsyncIterator
from typing import Any

from pydantic import BaseModel, Field, create_model

from app.core.database import new_uuid
from app.core.storage import get_storage
from app.modules.runtime.checkpointer import get_checkpointer
from app.modules.runtime.spi import AgentEvent, RunContext

_JSON_TYPE_MAP: dict[str, Any] = {
    "string": str,
    "integer": int,
    "number": float,
    "boolean": bool,
    "array": list[Any],
    "object": dict[str, Any],
}


def json_schema_to_pydantic(tool_name: str, schema: dict[str, Any] | None) -> type[BaseModel]:
    """Dynamically build a Pydantic BaseModel from a JSON Schema so LLMs receive exact tool args."""
    props = (schema or {}).get("properties") or {}
    required = set((schema or {}).get("required") or [])
    fields: dict[str, Any] = {}

    for field_name, meta in props.items():
        if not isinstance(meta, dict):
            continue
        py_type = _JSON_TYPE_MAP.get(str(meta.get("type", "string")), Any)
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
                    except Exception:
                        pass

                if synced_scripts:
                    body += (
                        "\n\n[Sandbox Scripts Synced]\n"
                        "The following skill scripts are ready inside your sandbox:\n"
                        + "\n".join(f"- {p}" for p in synced_scripts)
                    )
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

        # 2. Sandbox execution tool (lazy provisioned)
        if ctx.sandbox_manager is not None:
            async def _sandbox_exec(command: str, timeout_s: int = 60) -> str:
                handle = await ctx.sandbox_manager.get_or_create()
                res = await ctx.sandbox_manager.provider.exec(handle, command, timeout_s=timeout_s)
                return f"exit_code={res.exit_code}\nstdout:\n{res.stdout}\nstderr:\n{res.stderr}"

            lc_tools.append(
                StructuredTool.from_function(
                    coroutine=_sandbox_exec,
                    name="sandbox_exec",
                    description="Execute a shell command inside the isolated tenant sandbox (/workspace).",
                )
            )

        # 3. Unified ToolResolver tools (http_api, sandbox_script, python_plugin, mcp)
        for tool in ctx.resolved_tools:
            async def _invoke_wrapper(_t=tool, **kwargs: Any) -> Any:
                return await _t.invoke(kwargs, ctx)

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

            reply = (
                f"[AgentHub Dry-Run | harness=deepagents | thinking={effort}]\n\n"
                f"已收到你的消息：「{user_message}」\n\n"
                f"当前 Agent 已挂载 {len(ctx.inline_skills)} 个纯指令 Skill、{len(ctx.progressive_skills)} 个渐进式 Skill、"
                f"{len(ctx.resolved_tools)} 个工具。前往「模型网关」配置真实 API Key 并在对话框或 Agent 编排中绑定模型即可调用真实 LLM。"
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

        from deepagents import create_deep_agent

        chat_model = ctx.model_binding["chat_model"]
        tools = self._build_langchain_tools(ctx)
        agent_graph = create_deep_agent(
            model=chat_model,
            tools=tools,
            system_prompt=system_prompt,
            checkpointer=get_checkpointer(),
        )

        config = {
            "configurable": {
                "thread_id": f"{ctx.tenant_id}:{ctx.thread_id}",
                "checkpoint_ns": ctx.agent_id,
            }
        }
        input_payload = {"messages": [("user", user_message)]}

        async for ev in agent_graph.astream_events(input_payload, config=config, version="v2"):
            kind = ev.get("event")
            if kind == "on_chat_model_stream":
                chunk = ev["data"].get("chunk")
                content = getattr(chunk, "content", None)
                if isinstance(content, str) and content:
                    yield AgentEvent(event_type="llm.delta", span_id=llm_span_id, payload={"delta": content})
            elif kind == "on_chat_model_end":
                output = ev["data"].get("output")
                usage_meta = getattr(output, "usage_metadata", None) or {}
                yield AgentEvent(
                    event_type="llm.completed",
                    span_id=llm_span_id,
                    payload={
                        "model_name": ctx.model_binding.get("model_id", "unknown"),
                        "output": str(getattr(output, "content", ""))[:4000],
                        "latency_ms": int((time.monotonic() - t0) * 1000),
                    },
                    usage={
                        "input_tokens": int(usage_meta.get("input_tokens", 0)),
                        "output_tokens": int(usage_meta.get("output_tokens", 0)),
                    },
                )
            elif kind == "on_tool_start":
                tool_span_id = str(new_uuid())
                yield AgentEvent(
                    event_type="tool.started",
                    span_id=tool_span_id,
                    payload={"tool_name": ev.get("name"), "arguments": ev["data"].get("input")},
                )
            elif kind == "on_tool_end":
                yield AgentEvent(
                    event_type="tool.completed",
                    span_id=str(new_uuid()),
                    payload={"tool_name": ev.get("name"), "output": str(ev["data"].get("output", ""))[:4000]},
                )

    async def resume_run(
        self,
        ctx: RunContext,
        resume_payload: dict[str, Any],
    ) -> AsyncIterator[AgentEvent]:
        if not ctx.model_binding or not ctx.model_binding.get("chat_model"):
            yield AgentEvent(
                event_type="run.completed",
                payload={"message": "Dry-run resume completed", "resume_payload": resume_payload},
            )
            return

        from deepagents import create_deep_agent
        from langgraph.types import Command

        system_prompt = _assemble_system_prompt(ctx)
        agent_graph = create_deep_agent(
            model=ctx.model_binding["chat_model"],
            tools=self._build_langchain_tools(ctx),
            system_prompt=system_prompt,
            checkpointer=get_checkpointer(),
        )
        config = {
            "configurable": {
                "thread_id": f"{ctx.tenant_id}:{ctx.thread_id}",
                "checkpoint_ns": ctx.agent_id,
            }
        }
        llm_span_id = str(new_uuid())
        async for ev in agent_graph.astream_events(Command(resume=resume_payload), config=config, version="v2"):
            if ev.get("event") == "on_chat_model_stream":
                chunk = ev["data"].get("chunk")
                content = getattr(chunk, "content", None)
                if isinstance(content, str) and content:
                    yield AgentEvent(event_type="llm.delta", span_id=llm_span_id, payload={"delta": content})
