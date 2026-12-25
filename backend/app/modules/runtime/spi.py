from collections.abc import AsyncIterator
from typing import Any, Protocol

from pydantic import BaseModel, ConfigDict

from app.core.exceptions import AppError


class AgentEvent(BaseModel):
    event_type: str
    span_id: str | None = None
    parent_span_id: str | None = None
    payload: dict[str, Any] = {}
    usage: dict[str, int] | None = None


class RunContext(BaseModel):
    model_config = ConfigDict(arbitrary_types_allowed=True)

    tenant_id: str
    user_id: str | None
    agent_id: str
    agent_version_id: str | None
    thread_id: str
    run_id: str
    trace_id: str
    root_trace_id: str
    system_prompt: str
    model_binding: dict[str, Any] | None = None
    inline_skills: list[dict[str, Any]] = []
    progressive_skills: list[dict[str, Any]] = []
    resolved_tools: list[Any] = []
    knowledge_bindings: list[dict[str, Any]] = []
    rag_retrievals: list[dict[str, Any]] = []
    sandbox_manager: Any = None
    harness_config: dict[str, Any] = {}
    published_artifacts: list[dict[str, Any]] = []


class AgentHarness(Protocol):
    harness_type: str

    async def stream_run(
        self,
        ctx: RunContext,
        user_message: str,
        attachments: list[dict[str, Any]],
        harness_config: dict[str, Any],
    ) -> AsyncIterator[AgentEvent]: ...

    async def resume_run(
        self,
        ctx: RunContext,
        resume_payload: dict[str, Any],
    ) -> AsyncIterator[AgentEvent]: ...


class HarnessRegistry:
    def __init__(self) -> None:
        self._harnesses: dict[str, AgentHarness] = {}

    def register(self, harness: AgentHarness) -> None:
        self._harnesses[harness.harness_type] = harness

    def get(self, harness_type: str) -> AgentHarness:
        h = self._harnesses.get(harness_type)
        if not h:
            raise AppError("VALIDATION_ERROR", f"Unknown harness_type: '{harness_type}'", 400)
        return h

    def list_types(self) -> list[str]:
        return sorted(self._harnesses.keys())


harness_registry = HarnessRegistry()
