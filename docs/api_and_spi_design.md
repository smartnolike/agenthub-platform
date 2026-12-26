# AgentHub Platform 核心 API 契约与 SPI 接口设计

> 本文档定义 **前后端通信契约（REST + SSE）** 与 **后端模块化单体内部插件扩展边界（Python SPI）**，可直接作为 FastAPI 路由、Pydantic Schema 与前端 TypeScript SDK 生成的单一事实来源。

---

## 1. API 全局规范

### 1.1 基础约定
* **Base Path**：`/api/v1`
* **认证与多租户上下文 Header**：
  * Web 用户：`Authorization: Bearer <access_token>` + `X-Tenant-ID: <tenant_uuid>`（平台管理员访问全局管理接口时可不传 `X-Tenant-ID`）
  * 外部系统 / SDK：`X-API-Key: aghub_sk_<...>`（自动解析绑定的 `tenant_id` 与 `scopes`）
  * 链路追踪：`X-Request-ID: <uuid>`（若客户端未传，网关自动生成并在响应头回传）
* **分页规范**：列表接口统一使用游标分页或标准分页 `{ "items": [...], "total": 120, "next_cursor": "..." }`。

### 1.2 统一错误响应与核心业务错误码
```json
{
  "error": {
    "code": "QUOTA_EXCEEDED",
    "message": "Monthly budget limit ($100.00) reached for tenant 'data-team'.",
    "details": { "current_spend_usd": 100.12, "limit_usd": 100.00 },
    "request_id": "01950a..."
  }
}
```

| HTTP Status | `error.code` | 含义 |
| :--- | :--- | :--- |
| `401` | `AUTH_UNAUTHORIZED` | Token 过期/无效或 API Key 无效 |
| `403` | `TENANT_FORBIDDEN` / `RBAC_DENIED` | 无权访问目标租户或缺少对应角色权限 |
| `404` | `RESOURCE_NOT_FOUND` | 资源不存在或不属于当前租户可见范围 |
| `409` | `CONFLICT` | 同作用域 `slug` / `alias` / `version_label` 冲突 |
| `422` | `SKILL_PARSE_ERROR` / `VALIDATION_ERROR` | Skill 包格式/`SKILL.md` Frontmatter 解析失败或参数校验失败 |
| `429` | `RATE_LIMITED` / `QUOTA_EXCEEDED` | 触发 RPM 限流、并发 Run 上限或月度费用硬熔断 |
| `502` | `MCP_CONNECT_FAILED` / `PROVIDER_ERROR` | 远端 MCP Server 或 LLM 提供商调用失败 |
| `503` | `SANDBOX_UNAVAILABLE` | Docker / GKE Agent Sandbox WarmPool 资源不足或创建超时 |

---

## 2. 核心 REST API 契约

### 2.1 IAM、租户与凭据保险箱（`iam`）
| Method | Endpoint | 说明 | 权限要求 |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/login` | 邮箱密码登录，返回 Access Token + 下发 HttpOnly Refresh Cookie | Public |
| `POST` | `/auth/refresh` | 使用 HttpOnly Refresh Cookie 换取新 Access Token（强校验 `type == "refresh"` 与 Redis `refresh:{jti}`；前端单飞自动静默续期并透明重放 JSON/SSE/下载请求） | Cookie |
| `POST` | `/auth/logout` | 吊销 Redis 中的 Refresh Token 并清除 Refresh Cookie（前端退出登录自动调用） | Cookie / Authenticated |
| `GET` | `/auth/me` | 获取当前用户信息及所属租户/角色列表 | Authenticated |
| `GET/POST` | `/tenants` | 租户列表（含 `member_count` / `agent_count` 统计）/ 创建租户（支持可选 `initial_admin_user_id`，不再自动把平台管理员塞入 `tenant_memberships`） | `platform_admin` |
| `PATCH` | `/tenants/{id}` | 修改租户显示名称或启停状态（`active` / `suspended`） | `platform_admin` |
| `GET/POST/PATCH/DELETE` | `/tenants/{id}/members` (`PATCH/DELETE /tenants/{id}/members/{uid}`) | 当前租户成员列表、添加已有/新建用户、修改成员 RBAC 角色与移除成员 | `tenant_admin` |
| `GET/POST` | `/users` | 平台全局用户列表（含各用户绑定的全部租户与角色）/ 创建全局用户并同步绑定多个租户 | `platform_admin` |
| `PATCH` | `/users/{uid}` | 编辑用户显示名称、启用/禁用状态、Platform Admin 标记或重置密码（带防自禁用/自降权保护） | `platform_admin` |
| `PUT` | `/users/{uid}/memberships` | 全量同步指定用户绑定的租户与各租户 RBAC 角色列表 | `platform_admin` |
| `GET/POST/DELETE` | `/api-keys` | 租户 API Key 列表 / 创建（仅创建时返回一次明文）/ 吊销 | `developer`+ |
| `GET/POST/PATCH/DELETE` | `/secrets` (`?category=...&q=...`) | 凭据保险箱管理（支持按用途分类、引用计数与原地密钥轮换 `key_version` 递增，查询永远脱敏） | `developer`+ |

> **全局资源（`scope = "global"`）写权限约定**：所有模块（`agents` / `skills` / `mcp` / `tools` / `models` / `secrets`）的 `global` 资源创建、编辑、编排绑定、发布、回滚、同步与删除均强制要求 `platform_admin`（否则返回 `403 RBAC_DENIED`）；普通租户角色对 `global` 资源只读可见，Agent 可通过 `POST /agents/{id}/fork` 克隆到本租户私有空间后定制。

### 2.2 配额与计费（`billing`）
| Method | Endpoint | 说明 | 权限要求 |
| :--- | :--- | :--- | :--- |
| `GET/PUT` | `/billing/quota` | 查看 / 修改租户月度预算、软告警比例、RPM、并发与沙箱上限 | `tenant_admin` / `platform_admin` |
| `GET` | `/billing/summary?month=2026-12` | 当前租户月度消耗概览（已用费用、预算占比、Token 汇总、请求数） | `member`+ |
| `GET` | `/billing/breakdown?from=...&to=...&group_by=agent\|model\|user` | 按 Agent / 模型 / 成员维度的成本分账聚合（`group_by=agent` 同时返回可读 Agent 名称；`group_by=model` 返回 `model_type`: `chat`/`embedding`/`rerank`） | `tenant_admin` |
| `GET` | `/billing/ledger?offset=0&limit=15` | 不可变账单流水明细分页查询（含 `total`、`model_type`、`has_trace`；全量覆盖 Chat、Embedding、Rerank 用量） | `tenant_admin` |

### 2.3 模型网关（`models`）
| Method | Endpoint | 说明 | 权限要求 |
| :--- | :--- | :--- | :--- |
| `GET/POST/PATCH/DELETE` | `/models/providers` | 模型提供商连接管理（支持 `global` / `tenant` 作用域，内置 `openai_compatible` / `rerank_http` / `anthropic` / `google_genai` / `vertex_ai`） | `tenant_admin` / `platform_admin` |
| `POST` | `/models/providers/{id}/test` | 连通性与凭据健康检查 | `developer`+ |
| `GET/POST/PATCH/DELETE` | `/models/configs` | 逻辑模型与定价配置（含 `alias`、能力标签 `chat`/`tools`/`vision`/`reasoning`/`embedding`/`rerank`、每百万 Token 单价） | `tenant_admin` / `platform_admin` |
| `GET` | `/models/resolved?capability=...` | 返回当前租户最终生效的模型目录（已自动合并 Global 与 Tenant 覆盖，支持按 `embedding`/`rerank`/`chat` 过滤） | `member`+ |

### 2.4 Skill 市场与版本管理（`skills`）
| Method | Endpoint | 说明 | 权限要求 |
| :--- | :--- | :--- | :--- |
| `GET` | `/skills?q=...&kind=inline\|progressive&scope=...` | Skill 市场检索（自动合并全局与当前租户可见 Skill） | `member`+ |
| `POST` | `/skills` | 创建纯指令型（`inline`）Skill 并生成 `v1` | `developer`+ |
| `POST` | `/skills/upload` | 上传 `.zip`/`.tar.gz` 解析渐进式（`progressive`）Skill 并生成 `v1` | `developer`+ |
| `GET` | `/skills/{id}` | Skill 详情页数据（含 GitHub 源路径与已绑定 Agents 列表） | `member`+ |
| `POST` | `/skills/import-github` | 从公网 GitHub 或企业内部 GitHub Enterprise Server（自动识别自定义域名 `/api/v3`）仓库/分支/子目录解析导入单个 Skill（支持私有库 PAT 与默认分支自动探测） | `developer`+ |
| `POST` | `/skills/github/discover` | 扫描 GitHub 仓库指定分支及根目录（如 `master/skills`）下所有含 `SKILL.md` 的子目录并标注 `new`/`update`/`up_to_date` 状态 | `developer`+ |
| `POST` | `/skills/github/batch-sync` | 一次拉取树批量创建或更新勾选的 GitHub Skills（Commit 未变自动幂等跳过） | `developer`+ |
| `POST` | `/skills/{id}/versions` | 基于纯指令编辑、新压缩包上传发布新版本 | `developer`+ |
| `POST` | `/skills/{id}/sync-github` | 检查 GitHub 最新 Commit，如有变更自动拉取并生成新版本 | `developer`+ |
| `GET` | `/skills/{id}/versions` | 查看 Skill 历史版本列表（含 `version_number`、`commit_sha`、`changelog`） | `member`+ |
| `GET` | `/skills/{id}/versions/{vid}/files` | 预览渐进式 Skill 包内文件清单与指定文件内容 | `member`+ |
| `DELETE` | `/skills/{id}` | 软删除 Skill | `developer`+ |
| `POST` | `/skills/{id}/rollback` | Body: `{ "version_id": "..." }`，将 `published_version_id` 一键切回历史版本 | `developer`+ |

### 2.5 统一工具中心与 MCP 管理（`tools` & `mcp`）
| Method | Endpoint | 说明 | 权限要求 |
| :--- | :--- | :--- | :--- |
| `GET/POST/PATCH/DELETE` | `/tools` | 自定义/内置工具管理（`builtin` / `http_api` / `python_plugin` / `sandbox_script`） | `developer`+ |
| `POST` | `/tools/import-openapi` | 导入 OpenAPI/Swagger JSON，批量解析生成 `http_api` 工具 | `developer`+ |
| `POST` | `/tools/{id}/test` | 传入模拟参数沙箱/代理试运行单个工具，返回结果与耗时 | `developer`+ |
| `GET/POST/PATCH/DELETE` | `/mcp-servers` (`?q=...&transport=...&sync_status=...`，`GET /mcp-servers/{id}` 含工具目录与 `bound_agents`) | MCP Hub 注册、编辑、搜索过滤与详情预览（支持 `streamable_http` / `sse`） | `developer`+ |
| `POST` | `/mcp-servers/{id}/sync` | 主动连接远端 MCP Server 拉取 `tools/list` 并刷新 `cached_tools` | `developer`+ |

> **MCP 协议与容错约定**：
> * 兼容新版 `mcp` SDK 的 `httpx2.Timeout` 以及 `Tool.input_schema` / `CallToolResult.is_error` 蛇形字段；
> * JSON Schema 转 Pydantic 参数模型支持 `anyOf` / `oneOf` 联合类型；
> * 远端 MCP 返回业务级 `is_error=True` 或工具执行异常时，统一以 `[MCP Tool Error]` / `[Tool Execution Error]` 文本回传给 LLM 自行修正重试，不中断整轮 Agent Loop，底层 `anyio.ExceptionGroup` 自动展开真实异常信息。

### 2.6 Agent Hub 与版本发布（`agents`）
| Method | Endpoint | 说明 | 权限要求 |
| :--- | :--- | :--- | :--- |
| `GET/POST/PATCH/DELETE` | `/agents` (`GET /agents/{id}` 含绑定回显，`DELETE` 软归档保护审计；`harness_config.recursion_limit` 可配置最大循环步数，默认 `40`，范围 `10~250`) | Agent 列表、详情、草稿编排与安全归档删除 | `developer`+ |
| `POST` | `/agents/{id}/fork` | 将全局模板或已有 Agent 一键克隆为当前租户私有 Agent | `developer`+ |
| `PUT` | `/agents/{id}/bindings/skills` | 更新草稿态 Skill 绑定列表（可锁定 `pinned_version_id`） | `developer`+ |
| `PUT` | `/agents/{id}/bindings/tools` | 更新草稿态自定义/内置工具绑定与审批覆盖 | `developer`+ |
| `PUT` | `/agents/{id}/bindings/mcp` | 更新草稿态 MCP Server 绑定（含 `allowed_tools` 白名单） | `developer`+ |
| `PUT` | `/agents/{id}/bindings/knowledge` | 更新草稿态企业知识库绑定（含 `top_k`、`retrieval_mode`、可选 `rerank_model_id` 与 `score_threshold`） | `developer`+ |
| `POST` | `/agents/{id}/publish` | Body: `{ "version_label": "v1.2", "changelog": "..." }`，固化不可变 `agent_versions` 快照（含 `knowledge_snapshot`）并设为当前生效版 | `developer`+ |
| `GET` | `/agents/{id}/versions` | 查看历史发布版本列表（含 `skills_count` / `tools_count` / `mcp_count` / `knowledge_count`） | `member`+ |
| `POST` | `/agents/{id}/rollback` | Body: `{ "version_id": "..." }`，一键切换 `published_version_id` | `developer`+ |

### 2.6.1 企业知识库（`knowledge` · RAG + Rerank）
| Method | Endpoint | 说明 | 权限要求 |
| :--- | :--- | :--- | :--- |
| `GET/POST` | `/knowledge-bases` (`?q=...&scope=...`) | 知识库列表（合并 `global` + 当前租户）/ 创建知识库（支持绑定可选 Embedding 与默认 Rerank 模型、切片参数） | `member`+ / `developer`+ (`global` 仅 `platform_admin`) |
| `GET/PATCH/DELETE` | `/knowledge-bases/{kb_id}` | 知识库详情（含已绑定 Agents、`outdated_document_count`、`processing_document_count`）/ 修改配置 / 软停用删除 | `member`+ / `developer`+ (`global` 仅 `platform_admin`) |
| `GET` | `/knowledge-bases/{kb_id}/documents` | 列出知识库下的全部文档及解析/向量化状态（`pending` / `processing` / `ready` / `failed`）与 `is_outdated` 过期标记 | `member`+ |
| `POST` | `/knowledge-bases/{kb_id}/documents/upload` (`?async_mode=true\|false`) | 上传文档（`multipart/form-data`，支持 PDF/DOCX/XLSX/MD/TXT ≤ 25 MB），支持同库 SHA-256 去重（409）、扫描/加密 PDF 友好提示，及 `async_mode=true` 后台异步入库 | `developer`+ (`global` 仅 `platform_admin`) |
| `GET` | `/knowledge-bases/{kb_id}/documents/{doc_id}/download` | 带租户鉴权的知识库原始文档下载（含 RFC 5987 文件名编码与 `nosniff`） | `member`+ |
| `POST` | `/knowledge-bases/{kb_id}/documents/{doc_id}/reindex` (`?async_mode=true\|false`) | 使用当前知识库切片与 Embedding 配置重新解析并重建该文档索引（支持后台异步模式） | `developer`+ (`global` 仅 `platform_admin`) |
| `POST` | `/knowledge-bases/{kb_id}/reindex` (`?async_mode=true\|false`) | 重建知识库内全部文档的切片与向量索引（支持后台异步模式） | `developer`+ (`global` 仅 `platform_admin`) |
| `DELETE` | `/knowledge-bases/{kb_id}/documents/{doc_id}` | 删除文档、全部切片与向量，同时清理对象存储原始文件并同步更新知识库计数 | `developer`+ (`global` 仅 `platform_admin`) |
| `GET` | `/knowledge-bases/{kb_id}/documents/{doc_id}/chunks?offset=0&limit=50&q=...` | 切片预览器（Chunk Inspector）：分页查看切片正文、Token 估算、向量维度与结构化元数据 | `member`+ |
| `POST` | `/knowledge-bases/{kb_id}/hit-test` | 召回测试：执行三段式检索（Hybrid RRF → 可选 Rerank → 阈值过滤 & Top-K），返回每条命中的 `score`/`vector_score`/`keyword_score`/`rrf_score`/`rerank_score` 与降级诊断统计 | `member`+ |

### 2.7 运行时会话与 SSE 流式执行（`runtime`）
| Method | Endpoint | 说明 |
| :--- | :--- | :--- |
| `GET/POST/DELETE` | `/threads` (`DELETE /threads/{id}` 软归档) | 会话线程列表 / 创建 / 归档 |
| `GET` | `/threads/{id}/messages` | 获取持久化多轮对话历史（含折叠步骤、`artifacts`、`trace_id`、用量与挂起中的 `pending_approval`） |
| `GET` | `/threads/{id}/artifacts` | 获取该会话中由沙箱 `publish_artifact` 归档的全部产物文档 |
| `POST` | `/attachments/upload` | 上传对话图片或文档附件（`multipart/form-data`，单文件 ≤ 20 MB，单条消息最多 5 个；存入对象存储并生成可空 `thread_id` 的 `Artifact` 记录，发送消息时绑定会话并支持双轨消费：图片走多模态 Vision，文本/代码/PDF/DOCX/XLSX 轻量提取前 32 KB 纯文本，若启用 Sandbox 同时无损同步到 `/workspace/uploads/`） |
| `GET` | `/artifacts/{id}/download` | 带租户鉴权的产物/附件文件下载与安全位图内联预览（含 `nosniff` 与 `CSP: default-src 'none'; sandbox`） |
| `POST` | `/agents/{id}/runs/stream` | **核心 SSE 流式执行接口**（详见 2.7.1） |
| `POST` | `/runs/{run_id}/cancel` | 中止正在运行的 Agent Loop |
| `POST` | `/runs/{run_id}/resume` | **HITL 人工审批恢复接口**：Body `{ "decisions": [{"type": "approve" | "edit" | "reject", ...}] }`，校验审批策略后以 `Command(resume=...)` 续跑并返回 SSE 流（支持链式多次审批） |

#### 2.7.1 SSE 流式执行请求与标准事件协议
**请求体示例**：
```json
{
  "thread_id": "01950a...",          // 可选，不传则自动新建 Thread
  "mode": "published",               // "published" (默认线上版) | "draft" (Studio 调试草稿)
  "agent_version_id": null,          // 可选，显式指定某个历史发布版本运行
  "input": {
    "message": "帮我审计这段 SQL 并跑一遍校验脚本",
    "attachments": []
  },
  "model_override": null,            // 可选，对话时临时覆盖逻辑模型 ID
  "reasoning_effort": "medium"       // 可选："off" | "low" | "medium" | "high"
}
```

**SSE 响应格式（`Content-Type: text/event-stream`）**：
每条事件均带有 `event` 类型与统一 `data` 结构（包含 `run_id`、`trace_id`、`span_id`、`seq`、`ts`）：
```text
event: run.started
data: {"seq":1,"run_id":"...","trace_id":"...","thread_id":"...","agent_version_id":"...","ts":"..."}

event: skill.loaded
data: {"seq":2,"span_id":"...","skill_slug":"sql-security-audit","version":"1.2.0","kind":"progressive"}

event: llm.delta
data: {"seq":3,"span_id":"...","delta":"我先加载 SQL 审计规范并检查表结构..."}

event: tool.started
data: {"seq":4,"span_id":"...","tool_name":"sandbox_exec","tool_type":"builtin","arguments":{"cmd":"python /skills/sql-security-audit/scripts/lint.py"}}

event: tool.completed
data: {"seq":5,"span_id":"...","tool_name":"sandbox_exec","status":"ok","latency_ms":420,"output_preview":"0 errors, 2 warnings"}

event: subagent.spawned
data: {"seq":6,"span_id":"...","parent_span_id":"...","subagent_name":"deep-reviewer","task":"复核索引建议"}

event: run.interrupted
data: {"seq":7,"run_id":"...","trace_id":"...","thread_id":"...","interrupt_id":"...","action_requests":[{"name":"delete_order","args":{"order_id":"ORD-100"}}],"review_configs":[{"action_name":"delete_order","allowed_decisions":["approve","edit","reject"]}]}

event: run.resumed
data: {"seq":1,"run_id":"...","trace_id":"...","thread_id":"...","decisions":[{"type":"approve"}],"ts":"..."}

event: run.completed
data: {"seq":28,"run_id":"...","trace_id":"...","usage":{"input_tokens":4210,"output_tokens":890,"total_cost_usd":0.0215},"latency_ms":6840}
```

> **对话区工具状态展示约定**：前端对话工作台按 `span_id` 合并 `tool.started` / `tool.completed` 事件，仅展示轻量级的工具/Skill 名称、执行态（加载中 / 成功 / 失败）与耗时，不在聊天气泡中渲染原始 JSON 入参或返回值；完整 Payload 透视统一由消息下方的「链式 Trace」入口承接。

### 2.8 类 Langfuse Trace 可观测与监控大盘（`observability`）
| Method | Endpoint | 说明 |
| :--- | :--- | :--- |
| `GET` | `/dashboard/overview?days=7\|14\|30` | 租户监控大盘全量实时聚合（KPI、每日调用/异常趋势、Top Agents、模型分布、活跃沙箱数、最近 Trace） |
| `GET` | `/traces?agent_id=...&agent_version_id=...&status=...&from=...&to=...` | 多维筛选 Trace 列表（`trace_end` 自动汇总子 Span 的 `cost_usd` 至 `traces.total_cost_usd`） |
| `GET` | `/traces/{trace_id}` | 获取 Trace 概览 + 完整 `spans` 树（用于前端 Loop 瀑布流渲染） |
| `GET` | `/traces/{trace_id}/spans/{span_id}/payload` | 按需读取卸载到对象存储的超大 Prompt / Tool Output（>64KB） |
| `GET` | `/traces/compare?agent_id=...&v1=...&v2=...` | 对比同一 Agent 两个发布版本的成功率、P50/P95 延迟与平均单次费用 |

---

## 3. 核心 Python SPI 接口契约（后端插件化边界）

所有可扩展能力均通过 `Protocol` + `Registry` 解耦，新增 Harness、Model Provider、Sandbox 或 Tool 类型时**零改动核心编排代码**。

### 3.1 `AgentHarness` SPI（`modules/runtime/spi.py`）
```python
from typing import Any, AsyncIterator, Protocol
from pydantic import BaseModel

class AgentEvent(BaseModel):
    event_type: str  # run.started | llm.delta | tool.started | tool.completed | skill.loaded | subagent.spawned | run.interrupted | run.completed | run.failed
    span_id: str | None = None
    parent_span_id: str | None = None
    payload: dict[str, Any] = {}
    usage: dict[str, int] | None = None  # input_tokens, output_tokens, cache_read_tokens

class RunContext(BaseModel):
    tenant_id: str
    user_id: str | None
    agent_id: str
    agent_version_id: str | None
    thread_id: str
    run_id: str
    trace_id: str
    root_trace_id: str
    system_prompt: str
    model_binding: Any                # 由 ModelGateway 解析出的模型句柄与定价元数据
    inline_skills: list[dict[str, Any]]
    progressive_skills: list[dict[str, Any]]  # 元数据 + 对象存储句柄
    resolved_tools: list["ExecutableTool"]    # 经 ToolResolver 统一封装的全部工具
    knowledge_bindings: list[dict[str, Any]]  # 已绑定知识库与召回/重排参数（自动暴露 search_knowledge 工具）
    sandbox_manager: "ThreadSandboxAccessor | None"  # 懒加载沙箱访问器

class AgentHarness(Protocol):
    harness_type: str  # e.g., "deepagents", "langgraph_raw", "google_adk"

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
```

### 3.2 `SandboxProvider` SPI（`modules/sandbox/spi.py`）
同时适配本地 **Docker** 与生产 **GKE Agent Sandbox (`kubernetes-sigs/agent-sandbox`)**：

```python
from typing import Protocol
from pydantic import BaseModel

class SandboxSpec(BaseModel):
    tenant_id: str
    thread_id: str
    image: str = "agenthub-sandbox-python:latest"
    warm_pool: str | None = "python-std"  # GKE Agent Sandbox WarmPool 名称
    cpu_limit: str = "1000m"
    memory_limit: str = "1Gi"
    ttl_seconds: int = 900
    network_egress: str = "restricted"    # none | restricted | allow

class SandboxHandle(BaseModel):
    session_id: str
    provider: str       # "docker" | "gke_agent_sandbox"
    external_ref: str   # Docker Container ID 或 GKE SandboxClaim 名称
    endpoint_url: str   # 沙箱执行代理地址

class ExecResult(BaseModel):
    exit_code: int
    stdout: str
    stderr: str
    duration_ms: int
    truncated: bool = False

class SandboxProvider(Protocol):
    provider_name: str

    async def acquire(self, spec: SandboxSpec) -> SandboxHandle: ...
    async def exec(self, handle: SandboxHandle, command: str, timeout_s: int = 60, cwd: str = "/workspace") -> ExecResult: ...
    async def write_file(self, handle: SandboxHandle, path: str, content: bytes) -> None: ...
    async def read_file(self, handle: SandboxHandle, path: str) -> bytes: ...
    async def release(self, handle: SandboxHandle) -> None: ...
```

* **`ThreadSandboxAccessor`（懒创建包装器）**：注入到 `RunContext` 中；只有当 Agent 第一次真正调用 `sandbox_exec`、渐进式 Skill 脚本或 `sandbox_script` 工具时，才检查 `sandbox_sessions` 表——若当前 `thread_id` 已有 `ready` 沙箱则直接复用并续期 `last_active_at`，否则调用 `SandboxProvider.acquire()` 创建并落库。后台 Worker 每分钟扫描过期会话调用 `release()` 回收。

### 3.3 `ToolResolver` & `ExecutableTool` SPI（`modules/tools/spi.py`）
统一屏蔽 `builtin`、`http_api`、`python_plugin`、`sandbox_script` 与 `mcp` 五种工具来源的差异：

```python
from typing import Any, Protocol
from pydantic import BaseModel

class ToolSpec(BaseModel):
    name: str
    description: str
    input_schema: dict[str, Any]      # JSON Schema
    tool_type: str                    # builtin | http_api | python_plugin | sandbox_script | mcp
    source_id: str | None = None      # custom_tool_id 或 mcp_server_id
    require_approval: bool = False

class ExecutableTool(Protocol):
    spec: ToolSpec

    async def invoke(self, arguments: dict[str, Any], ctx: RunContext) -> dict[str, Any] | str: ...
```

* **安全护栏内置在执行器中**：
  * `HttpApiTool`：强制校验 SSRF 黑名单（默认拦截 `169.254.169.254` 云元数据地址与非白名单内网段），自动从 Vault 注入认证 Header。
  * `SandboxScriptTool`：强制通过 `ctx.sandbox_manager` 在隔离沙箱中执行，禁止在 FastAPI 进程内执行用户代码。
  * `McpRemoteTool`：封装 `Streamable HTTP` / `SSE` Client，自动注入租户凭据与 `traceparent` Header，记录 `mcp_call` Span。

### 3.4 `ModelProviderAdapter` SPI（`modules/models/spi.py`）
```python
from typing import Any, Protocol

class ModelProviderAdapter(Protocol):
    provider_type: str  # openai_compatible | rerank_http | anthropic | google_genai | vertex_ai

    async def health_check(self, base_url: str | None, secret: dict[str, Any], extra_config: dict[str, Any]) -> bool: ...

    def build_langchain_model(
        self,
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        reasoning_effort: str | None = None,
    ) -> Any: ...  # 返回 LangChain BaseChatModel，供 DeepAgents / LangGraph 直接使用

    async def embed(
        self,
        texts: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        task_type: str | None = None,
    ) -> list[list[float]]: ...

    async def rerank(
        self,
        query: str,
        documents: list[str],
        model_id: str,
        base_url: str | None,
        secret: dict[str, Any],
        default_params: dict[str, Any],
        extra_headers: dict[str, str],
        extra_config: dict[str, Any],
        top_n: int | None = None,
        timeout_s: float = 15.0,
    ) -> list[dict[str, Any]]: ...  # 兼容标准 /rerank HTTP 与 GCP Vertex AI Ranking API
```

---

## 4. 前后端协作与类型安全保障

* FastAPI 自动生成标准 OpenAPI 3.1 Schema（`/openapi.json`）。
* 前端 `frontend/` 集成 **`openapi-typescript`** + **`openapi-fetch`**：后端接口一旦变更，一条命令即可自动生成全量 TypeScript 类型定义，前后端联调零手写 DTO、零字段拼写错漏。
