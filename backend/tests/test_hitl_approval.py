import asyncio
import json
from typing import Any

import httpx
import pytest
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult


class ScriptedToolChatModel(BaseChatModel):
    responses: list[AIMessage]
    idx: int = 0

    @property
    def _llm_type(self) -> str:
        return "scripted-hitl-test"

    def bind_tools(self, tools: Any, **kwargs: Any):
        return self

    def _generate(self, messages: list[BaseMessage], stop=None, run_manager=None, **kwargs):
        msg = self.responses[min(self.idx, len(self.responses) - 1)]
        self.idx += 1
        return ChatResult(generations=[ChatGeneration(message=msg)])


def _parse_sse(raw_text: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw_text.strip().split("\n\n"):
        if not block.strip():
            continue
        ev_type = ""
        data_lines: list[str] = []
        for line in block.split("\n"):
            if line.startswith("event:"):
                ev_type = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        if data_lines:
            events.append((ev_type, json.loads("\n".join(data_lines))))
    return events


async def _setup_test_app(tmp_path, monkeypatch):
    db_file = tmp_path / "test_hitl.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite+aiosqlite:///{db_file}")
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("LOCAL_STORAGE_PATH", str(tmp_path / "storage"))
    monkeypatch.setenv("APP_ENV", "development")

    from app.core import config, database, storage
    from app.modules.runtime import checkpointer

    config.get_settings.cache_clear()
    database._engine = None
    database._session_factory = None
    storage._storage = None
    checkpointer._checkpointer = None
    checkpointer._pool = None

    from app.main import create_app

    return create_app()


async def _login_headers(client: httpx.AsyncClient) -> dict[str, str]:
    login = await client.post(
        "/api/v1/auth/login",
        json={"email": "admin@agenthub.local", "password": "Admin123!ChangeMe"},
    )
    assert login.status_code == 200
    token = login.json()["access_token"]
    me = await client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    tenant_id = me.json()["tenants"][0]["id"]
    return {"Authorization": f"Bearer {token}", "X-Tenant-ID": tenant_id}


@pytest.mark.asyncio
async def test_hitl_approve_edit_and_reject_end_to_end(tmp_path, monkeypatch):
    """Verify LangGraph interrupt() + /runs/{run_id}/resume for approve, edit, and reject."""
    app = await _setup_test_app(tmp_path, monkeypatch)

    executed_calls: list[dict[str, Any]] = []

    async def fake_http_invoke(self, arguments: dict[str, Any], ctx: Any) -> Any:
        executed_calls.append({"tool": self.spec.name, "args": dict(arguments)})
        return {"ok": True, "executed_args": arguments}

    from app.modules.models.spi import provider_registry
    from app.modules.tools.spi import HttpApiTool

    monkeypatch.setattr(HttpApiTool, "invoke", fake_http_invoke)

    scripted_holder: dict[str, ScriptedToolChatModel] = {}

    class FakeAdapter:
        def build_langchain_model(self, **kwargs):
            return scripted_holder["model"]

    monkeypatch.setattr(provider_registry, "get", lambda _ptype: FakeAdapter())

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            headers = await _login_headers(client)

            # Create provider + model config so harness runs real DeepAgents graph
            prov = await client.post(
                "/api/v1/models/providers",
                headers=headers,
                json={"scope": "tenant", "name": "mock-prov", "provider_type": "openai_compatible"},
            )
            assert prov.status_code == 201
            mcfg = await client.post(
                "/api/v1/models/configs",
                headers=headers,
                json={
                    "scope": "tenant",
                    "provider_id": prov.json()["id"],
                    "alias": "mock-gpt",
                    "model_id": "mock-gpt-4o",
                    "display_name": "Mock GPT",
                },
            )
            assert mcfg.status_code == 201
            model_config_id = mcfg.json()["id"]

            # Create a Custom Tool with require_approval=True
            tool = await client.post(
                "/api/v1/tools",
                headers=headers,
                json={
                    "scope": "tenant",
                    "name": "delete_order",
                    "display_name": "Delete Order",
                    "description": "Delete an order by ID",
                    "tool_type": "http_api",
                    "input_schema": {
                        "type": "object",
                        "properties": {"order_id": {"type": "string"}},
                        "required": ["order_id"],
                    },
                    "execution_config": {"method": "DELETE", "url": "https://api.example.com/orders/{order_id}"},
                    "require_approval": True,
                },
            )
            assert tool.status_code == 201
            tool_id = tool.json()["id"]

            # Create Agent, bind model + tool, publish
            ag = await client.post(
                "/api/v1/agents",
                headers=headers,
                json={
                    "scope": "tenant",
                    "slug": "order-ops",
                    "name": "Order Ops",
                    "default_model_id": model_config_id,
                    "system_prompt": "You help manage orders.",
                },
            )
            assert ag.status_code == 201
            agent_id = ag.json()["id"]

            bind = await client.put(
                f"/api/v1/agents/{agent_id}/bindings/tools",
                headers=headers,
                json=[{"custom_tool_id": tool_id, "enabled": True}],
            )
            assert bind.status_code == 200
            pub = await client.post(f"/api/v1/agents/{agent_id}/publish", headers=headers, json={"version_label": "v1"})
            assert pub.status_code == 201

            # --- Scenario 1: APPROVE ---
            scripted_holder["model"] = ScriptedToolChatModel(
                responses=[
                    AIMessage(
                        content="准备删除订单 ORD-100",
                        tool_calls=[{"name": "delete_order", "args": {"order_id": "ORD-100"}, "id": "call_approve_1"}],
                    ),
                    AIMessage(content="订单 ORD-100 已成功删除。"),
                ]
            )
            r1 = await client.post(
                f"/api/v1/agents/{agent_id}/runs/stream",
                headers=headers,
                json={"mode": "published", "input": {"message": "帮我删除订单 ORD-100"}},
            )
            assert r1.status_code == 200
            evs1 = _parse_sse(r1.text)
            ev_names1 = [e[0] for e in evs1]
            assert "run.interrupted" in ev_names1
            assert "run.completed" not in ev_names1
            assert executed_calls == []  # MUST NOT execute before approval!

            intr_ev = next(p for name, p in evs1 if name == "run.interrupted")
            run_id = intr_ev["run_id"]
            thread_id = intr_ev["thread_id"]
            trace_id = intr_ev["trace_id"]
            assert intr_ev["action_requests"][0]["name"] == "delete_order"
            assert intr_ev["action_requests"][0]["args"] == {"order_id": "ORD-100"}

            # Verify GET /threads/{id}/messages restores pending_approval on refresh
            msg_res = await client.get(f"/api/v1/threads/{thread_id}/messages", headers=headers)
            assert msg_res.status_code == 200
            assert msg_res.json()["pending_approval"]["run_id"] == run_id

            # Resume with approve
            res1 = await client.post(
                f"/api/v1/runs/{run_id}/resume",
                headers=headers,
                json={"decisions": [{"type": "approve"}]},
            )
            assert res1.status_code == 200
            res_evs1 = _parse_sse(res1.text)
            res_names1 = [e[0] for e in res_evs1]
            assert "run.resumed" in res_names1
            assert "tool.completed" in res_names1
            assert "run.completed" in res_names1
            assert executed_calls == [{"tool": "delete_order", "args": {"order_id": "ORD-100"}}]

            # Verify pending_approval cleared and human_approval span recorded in Trace
            msg_res2 = await client.get(f"/api/v1/threads/{thread_id}/messages", headers=headers)
            assert msg_res2.json()["pending_approval"] is None
            assert "已成功删除" in msg_res2.json()["items"][-1]["content"]

            await asyncio.sleep(0.25)
            tr = await client.get(f"/api/v1/traces/{trace_id}", headers=headers)
            assert tr.status_code == 200
            span_types = [s["span_type"] for s in tr.json()["spans"]]
            assert "human_approval" in span_types

            # --- Scenario 2: EDIT ARGS ---
            executed_calls.clear()
            scripted_holder["model"] = ScriptedToolChatModel(
                responses=[
                    AIMessage(
                        content="准备删除订单 ORD-200",
                        tool_calls=[{"name": "delete_order", "args": {"order_id": "ORD-200"}, "id": "call_edit_1"}],
                    ),
                    AIMessage(content="已按修改后的订单号完成操作。"),
                ]
            )
            r2 = await client.post(
                f"/api/v1/agents/{agent_id}/runs/stream",
                headers=headers,
                json={"mode": "published", "input": {"message": "删除订单 ORD-200"}},
            )
            evs2 = _parse_sse(r2.text)
            intr2 = next(p for name, p in evs2 if name == "run.interrupted")
            res2 = await client.post(
                f"/api/v1/runs/{intr2['run_id']}/resume",
                headers=headers,
                json={
                    "decisions": [
                        {
                            "type": "edit",
                            "edited_action": {"name": "delete_order", "args": {"order_id": "ORD-SAFE-999"}},
                        }
                    ]
                },
            )
            assert res2.status_code == 200
            assert executed_calls == [{"tool": "delete_order", "args": {"order_id": "ORD-SAFE-999"}}]

            # --- Scenario 3: REJECT ---
            executed_calls.clear()
            scripted_holder["model"] = ScriptedToolChatModel(
                responses=[
                    AIMessage(
                        content="准备删除订单 ORD-300",
                        tool_calls=[{"name": "delete_order", "args": {"order_id": "ORD-300"}, "id": "call_reject_1"}],
                    ),
                    AIMessage(content="好的，已取消删除操作。"),
                ]
            )
            r3 = await client.post(
                f"/api/v1/agents/{agent_id}/runs/stream",
                headers=headers,
                json={"mode": "published", "input": {"message": "删除订单 ORD-300"}},
            )
            evs3 = _parse_sse(r3.text)
            intr3 = next(p for name, p in evs3 if name == "run.interrupted")
            res3 = await client.post(
                f"/api/v1/runs/{intr3['run_id']}/resume",
                headers=headers,
                json={"decisions": [{"type": "reject", "message": "测试环境禁止删除"}]},
            )
            assert res3.status_code == 200
            res_evs3 = _parse_sse(res3.text)
            assert "run.completed" in [e[0] for e in res_evs3]
            assert executed_calls == []  # Rejected tool MUST NOT execute!


@pytest.mark.asyncio
async def test_hitl_mcp_approval_required_tools(tmp_path, monkeypatch):
    """Verify MCP binding approval_required_tools triggers LangGraph interrupt()."""
    app = await _setup_test_app(tmp_path, monkeypatch)

    mcp_calls: list[str] = []

    async def fake_call_mcp_tool(**kwargs):
        mcp_calls.append(kwargs["tool_name"])
        return {"status": "deployed"}

    from app.modules.models.spi import provider_registry
    from app.modules.runtime import router as runtime_router

    monkeypatch.setattr(runtime_router, "call_mcp_tool", fake_call_mcp_tool)

    model = ScriptedToolChatModel(
        responses=[
            AIMessage(
                content="将调用 MCP 工具 deploy_prod",
                tool_calls=[{"name": "deploy_prod", "args": {"env": "prod"}, "id": "call_mcp_1"}],
            ),
            AIMessage(content="MCP 部署已完成。"),
        ]
    )

    class FakeAdapter:
        def build_langchain_model(self, **kwargs):
            return model

    monkeypatch.setattr(provider_registry, "get", lambda _ptype: FakeAdapter())

    async with app.router.lifespan_context(app):
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            headers = await _login_headers(client)

            prov = await client.post(
                "/api/v1/models/providers",
                headers=headers,
                json={"scope": "tenant", "name": "mock-prov2", "provider_type": "openai_compatible"},
            )
            mcfg = await client.post(
                "/api/v1/models/configs",
                headers=headers,
                json={
                    "scope": "tenant",
                    "provider_id": prov.json()["id"],
                    "alias": "mock-gpt2",
                    "model_id": "mock-gpt-4o",
                    "display_name": "Mock GPT",
                },
            )

            # Create MCP server and populate cached_tools directly in DB
            mcp_resp = await client.post(
                "/api/v1/mcp-servers",
                headers=headers,
                json={
                    "scope": "tenant",
                    "name": "deploy-mcp",
                    "transport": "streamable_http",
                    "endpoint_url": "https://mcp.example.com/deploy",
                },
            )
            assert mcp_resp.status_code == 201
            mcp_id = mcp_resp.json()["id"]

            import uuid

            from app.core.database import get_session_factory
            from app.modules.mcp.models import McpServer

            async with get_session_factory()() as db:
                srv = await db.get(McpServer, uuid.UUID(mcp_id))
                assert srv is not None
                srv.cached_tools = [
                    {
                        "name": "deploy_prod",
                        "description": "Deploy to production",
                        "inputSchema": {
                            "type": "object",
                            "properties": {"env": {"type": "string"}},
                            "required": ["env"],
                        },
                    }
                ]
                await db.commit()

            ag = await client.post(
                "/api/v1/agents",
                headers=headers,
                json={
                    "scope": "tenant",
                    "slug": "deploy-agent",
                    "name": "Deploy Agent",
                    "default_model_id": mcfg.json()["id"],
                },
            )
            agent_id = ag.json()["id"]

            bind = await client.put(
                f"/api/v1/agents/{agent_id}/bindings/mcp",
                headers=headers,
                json=[
                    {
                        "mcp_server_id": mcp_id,
                        "allowed_tools": ["deploy_prod"],
                        "approval_required_tools": ["deploy_prod"],
                        "enabled": True,
                    }
                ],
            )
            assert bind.status_code == 200

            # Run in draft mode
            r = await client.post(
                f"/api/v1/agents/{agent_id}/runs/stream",
                headers=headers,
                json={"mode": "draft", "input": {"message": "发布到生产"}},
            )
            assert r.status_code == 200
            evs = _parse_sse(r.text)
            assert "run.interrupted" in [e[0] for e in evs]
            assert mcp_calls == []

            intr = next(p for name, p in evs if name == "run.interrupted")
            res = await client.post(
                f"/api/v1/runs/{intr['run_id']}/resume",
                headers=headers,
                json={"decisions": [{"type": "approve"}]},
            )
            assert res.status_code == 200
            assert "run.completed" in [e[0] for e in _parse_sse(res.text)]
            assert mcp_calls == ["deploy_prod"]
