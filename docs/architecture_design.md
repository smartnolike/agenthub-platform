# AgentHub Platform 系统架构设计方案

> **定位**：面向企业内部与私有化部署的多租户 Agent 基础设施平台（Control Plane + Execution Plane）。
> **核心理念**：模块化单体起步（极简私有化交付）+ 清晰的插件化 SPI 边界（Harness、Model Provider、Sandbox、MCP、Channel 全面可扩展）+ 面向数字员工与自动任务的演进预留。

---

## 1. 架构设计原则

1. **模块化单体（Modular Monolith）**：单仓库、单核心 API 进程 + 后台异步 Worker 进程，内部按领域严格划分模块，模块间仅通过 Service 接口通信、禁止跨模块直接查表。部署极简，未来任意高负载模块（如 Agent Runner、MCP Proxy）均可无痛拆分为独立服务。
2. **作用域继承与强隔离（Global + Tenant Scope）**：Model、Skill、MCP 均支持 `global`（平台级共享）和 `tenant`（租户/团队私有）两级作用域；凭据（API Key / MCP Token）按租户加密存储，运行时动态注入。
3. **执行引擎解耦（Harness Agnostic）**：平台不绑定单一 Agent 框架。通过薄而统一的 `AgentHarness` 抽象层接入首个引擎 `deepagents`，并保留 `harness_config` 透传，未来可平滑接入原生 LangGraph、Claude Agent SDK、Google ADK 等。
4. **观测与主循环解耦（Non-blocking Observability）**：类 Langfuse 的 Trace 采集对齐 OpenTelemetry GenAI 语义规范，通过异步事件总线非阻塞落库，绝不拖慢 Agent 流式输出。
5. **底座与数字员工分层**：底座专注资产治理、执行调度与可观测；OpenClaw（常驻 IM + 心跳/定时/交接）与 Muse（云端沙箱 + 长任务 + 人工审批）形态作为上层扩展域，复用底座的 Checkpoint、Interrupt、Sandbox 与 Trigger 原语。

---

## 2. 总体分层架构

```mermaid
flowchart TD
    subgraph Client["前端与接入层 (Access Layer)"]
        WebUI["管理后台 & Agent Studio\n(Vite + React + TS + shadcn/ui)"]
        OpenAPI["企业开放 API / SDK\n(REST + SSE)"]
        ExtChannels["[Phase 2 扩展] IM 通道网关\n(飞书 / 企微 / Slack / Webhook)"]
    end

    subgraph Gateway["统一入口与网关 (FastAPI Core)"]
        AuthMW["认证鉴权 & 多租户上下文\n(JWT / SSO / API Key / RBAC)"]
        QuotaMW["配额检查与实时熔断\n(Redis 滑动窗口 / 预算预扣)"]
    end

    subgraph ControlPlane["控制面核心域 (Modular Monolith - Control Plane)"]
        IAM["IAM & Tenant\n租户 / 团队 / 角色 / 密钥保险箱"]
        Billing["Quota & Metering\n配额策略 / 用量计量 / 成本分账"]
        ModelHub["Model Gateway\n提供商适配 / 逻辑模型路由 / 价格目录"]
        SkillReg["Skill Registry\n纯指令 & 渐进式 Skill / 上传 & GitHub 解析"]
        ToolHub["Tool & MCP Hub\n内置工具 / HTTP API / 自定义脚本 / MCP"]
        AgentHub["Agent Hub\n租户 Agent / 全局模板 / 版本发布"]
    end

    subgraph ExecutionPlane["执行面与可观测 (Execution & Observability Plane)"]
        Orchestrator["Run Orchestrator\n会话状态 / Checkpointer / HITL 挂起恢复"]
        HarnessSPI["AgentHarness SPI\n(DeepAgents | LangGraph | ADK | Custom)"]
        SandboxSPI["SandboxProvider SPI\n(Local Docker | GCP Agent Sandbox)"]
        TraceBus["异步事件总线 (Redis Stream / Queue)"]
        ObsService["Observability Service\n(OTel GenAI Trace/Span 树 + 费用聚合)"]
    end

    subgraph AutomationExt["[Phase 2 扩展域] 数字员工与自动任务"]
        Scheduler["Trigger & Handoff\nCron 定时 / Heartbeat 心跳 / 任务交接"]
        Workspace["Persistent Workspace\nSOUL/USER 长期记忆 / 审批流"]
    end

    subgraph Infra["基础设施层 (Private Cloud / Local)"]
        PG["PostgreSQL 16\n(关系主库 + JSONB + FTS + pgvector 插件预装)"]
        Redis["Redis\n(缓存 / 实时配额 / 异步队列 / PubSub)"]
        OSS["对象存储 (RustFS / GCS / Local FS)\n(Skill 资源包 / 大体积 Trace Payload / 产物)"]
    end

    WebUI --> AuthMW
    OpenAPI --> AuthMW
    ExtChannels -.-> AuthMW
    AuthMW --> QuotaMW
    QuotaMW --> ControlPlane
    QuotaMW --> Orchestrator

    AgentHub --> Orchestrator
    ModelHub --> HarnessSPI
    SkillReg --> HarnessSPI
    ToolHub --> HarnessSPI

    Orchestrator --> HarnessSPI
    HarnessSPI --> SandboxSPI
    HarnessSPI --> TraceBus
    TraceBus --> ObsService
    ObsService --> Billing

    Scheduler -.-> Orchestrator
    Workspace -.-> Orchestrator

    ControlPlane --> PG
    ControlPlane --> Redis
    SkillReg --> OSS
    ObsService --> PG
    ObsService --> OSS
    Orchestrator --> PG
```

---

## 3. 六大核心机制详细设计

### 3.1 多租户、RBAC 与配额计费（IAM + Quota & Metering）

* **认证与鉴权（AuthN & AuthZ）**：
  * **一期双入口认证与无感续期**：Web 端采用邮箱/密码（Argon2id）+ 短效 JWT Access Token（30 分钟）+ 14 天 `HttpOnly` Refresh Cookie（Redis 托管 `refresh:{jti}`，校验 `type == "refresh"`，支持主动登出吊销与踢下线）。前端 `apiRawFetch` 封装了**单飞去重（Single-Flight）静默刷新机制**：在 Token 距离过期不足 2 分钟、后台每 60 秒轮询 / 标签页切回（`visibilitychange`）或遭遇 HTTP 401 时自动调用 `/auth/refresh` 并透明重放请求（覆盖 JSON API、SSE 流式对话、HITL 恢复与 Artifact 文件下载）；程序接入采用租户级 API Key（`aghub_sk_...`，SHA-256 哈希存储）。
  * **企业 SSO 扩展**：预留标准 OIDC（OpenID Connect）`IdentityProvider` 接口，可一键对接 Keycloak / Okta / Entra ID / 飞书 / 企微并支持 JIT 自动建号与群组角色映射。
  * **多租户上下文**：请求通过 `X-Tenant-ID`（或 API Key 隐式绑定）解析目标租户，由统一依赖层产出不可变 `RequestContext(user_id, tenant_id, role)`，Repository 层强制注入 `tenant_id` 隔离。

* **多租户账号与隔离模型（Global User + Isolated Tenant Workspace）**：
  * **用户（User）** 为平台级全局登录账号（一个邮箱唯一），**租户（Tenant）** 为资源隔离空间（Agent、Skill、MCP、Custom Tool、Model、Trace、计费账单、API Key 与租户凭据严格隔离），两者通过 **成员关系（`tenant_memberships` + `role`）** 多对多绑定。
  * 系统默认初始化平台级核心空间 **`Platform Core`**（`slug: default`）；平台管理员新建业务租户时**不自动将平台管理员写入 `tenant_memberships`**（平台管理员天生具备全部活跃租户的管理权限），但可在创建时可选指定一名初始 `tenant_admin` 并一键切换进入新工作空间。
  * 控制台提供「当前租户成员（含角色彩色徽章与弹窗改角色）」「平台用户管理（全局用户列表、多租户批量绑定与账号启停/改密）」「租户管理（一键切换工作空间、成员/Agent 计数与编辑）」与「API Keys」四视图闭环。

* **作用域解析与写权限规则（Scope Resolution & Global Write Guard）**：
  * Agent、Skill、MCP、Custom Tool、Model 与 Secret 均带有 `scope: "global" | "tenant"` 与 `tenant_id (nullable)`。
  * **读可见性**：租户可见资产 = `scope == 'global' AND enabled` $\cup$ `tenant_id == current_tenant`；若存在同名逻辑模型别名（如 `default-reasoning`），**租户级配置优先覆盖全局配置**。
  * **写权限红线**：所有 `scope == 'global'` 的全局共享资源**严格仅允许 `platform_admin` 创建、编辑、编排绑定、发布版本、回滚、GitHub 同步及删除**；普通租户管理员与开发者对全局资源只读可见，可通过 `Fork` 克隆为本租户私有副本后再行定制，前后端双重拦截。
* **敏感凭据安全（Credential Vault）与安全基线**：
  * 模型 Provider API Key、MCP Bearer Token/OAuth Secret、GitHub Private Token 均使用 **信封加密（Envelope Encryption：AES-256-GCM + Master Key）** 存储，API 响应永远脱敏，仅在执行面内存按需解密。
  * **严格的作用域隔离与出网防护**：非 `platform_admin` 不可列出或引用全局 Secret，租户资源严格禁止绑定或解密全局凭据；租户级 `vertex_ai` 必须提供独立 Service Account JSON Secret（禁止回退宿主机 ADC）；所有出网 HTTP（`HttpApiTool`、MCP、Model `/test`）统一经过 `core/net.py` 的 SSRF 校验（始终拦截云元数据与链路本地地址，非开发环境拦截内网/回环/CGNAT/IPv4-mapped IPv6）；API Key 强制按 `scopes` 映射最小角色并禁止调用 IAM/Secret 管理接口；Refresh Cookie 启用 `path=/api/v1/auth` + 非开发环境 `Secure` + 每次刷新轮换 `jti`；Artifact 下载仅对安全位图允许 `inline`（强制屏蔽 SVG 同源 XSS）并附加 `nosniff` + `CSP: default-src 'none'; sandbox`，`publish_artifact` 强制校验 `/workspace` 路径与软链边界及 25MB 体积上限；Skill 压缩包上传限制 10MB / 解压 25MB / 100 文件上限防 Zip Bomb；非开发环境启动时若检测到默认 `SECRET_KEY` / `VAULT_MASTER_KEY` 将直接拒绝启动，且 CORS 改为 `CORS_ORIGINS` 白名单配置。
* **配额与计费双层机制**：
  1. **事前硬防线（Redis 实时控制 + 沙箱配额）**：
     * 限流与并发：按租户限制 RPM、并发 Run 数（Redis 原子 `INCR`/`DECR` 槽位计数 + 防死锁 TTL）以及最大同时存活 Sandbox 数（`ThreadSandboxAccessor` 采用独立短会话 + `asyncio.Lock` 防并发共享请求 Session）；配额策略修改（`PUT /billing/quota`）严格限定 `platform_admin`。
     * 预算熔断：维护租户当月已用费用缓存（`quota:spend:{tenant_id}:{yyyy-mm}`），每次数据库账单落库后以权威总额 `SET ... EX 3600` 覆写并续期（杜绝缓存过期后熔断失效），且 Dry-run 模拟流量不污染真实账单；当 `已用费用 >= 硬上限` 时直接拒绝新 Run；达到 80% 软上限时触发告警事件。
  2. **事后精确核算（PostgreSQL 账单流水）**：
     * 每次 `llm.generation` Span 结束时，根据 `ModelPricing`（输入/输出/缓存 Token 单价）计算精确成本，异步写入 `usage_ledger`（不可变账单流水表），并原子更新租户累计消费。
     * 支持按**租户 / 部门 / Agent / 模型 / 时间维度**导出分账报表。

---

### 3.2 模型统一网关与可扩展 Provider（Model Gateway）

避免业务代码直接耦合具体 LLM SDK，所有模型调用通过内部 `ModelGateway` 统一解析。

* **两层抽象**：
  1. **`ModelProvider`（提供商连接）**：已内置 `openai_compatible`、`rerank_http`（标准 `/rerank` HTTP 协议，兼容 Cohere / Jina / SiliconFlow / vLLM / Xinference / TEI）、`anthropic`、`google_genai`、`vertex_ai`（支持 GKE Workload Identity ADC 免密、Service Account JSON、可选 `extra_config.proxy` 正向代理，以及 **Vertex AI Embeddings 与 Discovery Engine Ranking API**）五大适配器，通过注册 `ProviderAdapter` 插件类可扩展新提供商。
  2. **`ModelConfig`（逻辑模型）**：绑定某个 Provider 下的具体模型 ID（如 `claude-sonnet-4-6`、`gpt-5`、`gemini-2.5-pro`、`text-embedding-3-small`、`BAAI/bge-reranker-v2-m3`、`semantic-ranker-default@latest`），配置上下文窗口、能力标签（`chat`、`tools`、`vision`、`reasoning`、`embedding`、`rerank`）、默认参数以及**输入/输出 Token 单价**。支持 `GET /models/resolved?capability=embedding|rerank|chat` 按能力筛选。
* **与 Harness / RAG 对接**：`ModelGateway` 根据能力分别向执行面提供 LangChain `BaseChatModel`、批量向量化 `embed_texts_with_model()` 与重排 `rerank_documents_with_model()`，均统一复用 Vault 信封加密凭据、SSRF 出网护栏与租户级 ADC 防越权校验。

---

### 3.3 Skill 市场与双形态解析（Skill Registry）

全面支持 **纯指令型** 与 **渐进式（Progressive Disclosure）** 两种 Skill，并支持 **压缩包上传** 与 **GitHub URL 解析**。

| 形态 | `kind` | 存储结构 | 运行时注入方式 | 典型场景 |
| :--- | :--- | :--- | :--- | :--- |
| **纯指令型** | `inline` | 主体内容直接存于 PG（Markdown 文本 + 变量模板） | 直接拼接进 Agent System Prompt 的 `<skills_instructions>` 区块 | 代码规范、回复风格、审批 SOP、领域规则 |
| **渐进式** | `progressive` | `SKILL.md`（YAML Frontmatter 元数据 + 指令正文）+ `references/` + `scripts/` 打包存于对象存储 | **两阶段按需加载**：启动时仅注入极简目录（`name` + `description`）；运行时提供内置工具 `load_skill(name)` / `read_skill_file(name, path)`，由 Agent 按需读取正文与脚本 | 复杂工作流、带参考文档和可执行脚本的专业技能包 |

* **GitHub 解析与 Monorepo 批量同步管线（GitHub Importer）**：
  1. 同时支持**公网 GitHub（`github.com`）与企业内部 GitHub Enterprise Server（自动识别自定义域名并路由至 `<origin>/api/v3`）**；支持**单个 Skill 导入**以及**仓库目录批量同步（Monorepo Sync）**——调用 `POST /skills/github/discover` 一次性扫描指定分支（默认留空自动探测仓库默认分支）及根目录（如 `skills`）下所有含 `SKILL.md` 的子目录并标注 `new` / `update` / `up_to_date` 状态，勾选后通过 `POST /skills/github/batch-sync` 单次拉树批量创建或更新（Commit 未变自动幂等跳过）。公网下载优先走 `raw.githubusercontent.com` 以节省 REST API 配额，私有库与内网 GHES 自动走 REST Blobs API，并对 `401/403/404/422`（含限流与默认分支提示）提供可读报错。
  2. 校验 `SKILL.md` Frontmatter，扫描非法路径（防路径穿越 `../`），计算内容 SHA-256 生成不可变 `skill_versions` 快照并归档对象存储；控制台提供**类 GitHub 文件树 + Markdown 富文本 / 源码切换**详情预览页。
  3. 支持一键 **Sync（检查更新并发布新版本）** 与历史版本一键回滚，Agent 可锁定特定版本或跟随 `latest`。

---

### 3.4 统一工具中心与 MCP 管理（Tool Registry & MCP Hub）

在企业实际落地中，Agent 的工具来源不止 MCP 一种。平台设计统一的 **`ToolResolver`（工具解析层）**，将以下 **4 类工具** 统一封装为标准工具定义（`name`、`description`、`json_schema`、`require_approval`、`scope`），再挂载给任意 Harness：

| 工具类型 | `tool_type` | 作用域 | 运行位置 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **内置平台工具** | `builtin` | Global | 平台内核 / Sandbox | `load_skill`、`read_skill_file`、`sandbox_exec`、`web_search` 等开箱即用能力 |
| **自定义 HTTP / OpenAPI 工具** | `http_api` | Global / Tenant | 平台安全 HTTP 代理（防 SSRF） | 租户无需写代码，填表单或导入 Swagger/OpenAPI JSON 即可把企业内网接口变成 Tool，自动从 Vault 注入认证 Header |
| **自定义代码工具** | `python_plugin` / `sandbox_script` | Global / Tenant | 开发者静态插件跑在内核；租户在线脚本**强制跑在 Sandbox** | 复杂数据处理、私有 SDK 封装；租户自定义脚本绝不在 FastAPI 主进程 `exec()` |
| **MCP 工具** | `mcp` | Global / Tenant | 远程 MCP Server | 标准化外部生态工具接入 |

* **MCP 管理（一期聚焦远程协议）**：
  * 基于官方 `mcp` Python SDK（`streamable_http_client` / `sse_client` + `ClientSession` 完整 `initialize` 握手与会话管理），天然规避本地子进程隔离风险；架构上预留 `stdio_sandbox` 传输类型枚举。
  * **`MCPServer`**：包含 `scope (global/tenant)`、`transport`、`endpoint_url`、认证模式（`none` / `bearer` / `api_key_header` / `oauth2_client_credentials`）、超时与重试策略。
  * **工具发现与精细授权**：注册或刷新时主动拉取 `tools/list` Schema 并缓存；Agent 编排 UI 支持展开 MCP 下每个 Tool 单独勾选白名单（`allowed_tools`）与高危审批标记（`approval_required_tools`），同时运行期将所有 Tool 的 JSON Schema 动态转换为 Pydantic `args_schema` 精确透传给 LLM。
* **按 Agent 细粒度授权（HITL 审批拦截已落地）**：
  * Agent 可自由组合挂载任意来源的 Tool（Built-in + 自定义 HTTP/代码 Tool + MCP Tool），支持 **Tool 级白名单** 以及高危工具 **`require_approval=true`**（自定义 Tool 默认开关 + Agent 编排级 `require_approval_override` 覆盖 + MCP 逐工具 `approval_required_tools`）。
  * 运行时由 `DeepAgentsHarness` 自动聚合所有需审批工具构造 `interrupt_on` 传给 `create_deep_agent`（底层接入 `HumanInTheLoopMiddleware` 与 LangGraph `interrupt()`），工具执行前自动挂起并通过 `POST /api/v1/runs/{run_id}/resume`（`approve` / `edit` / `reject`）断点续跑，同时记录 `human_approval` Trace Span。

### 3.5 Agent 归属与作用域设计（Agent Hub）

* **默认强租户隔离（`scope = "tenant"`）**：绝大多数业务 Agent 归属于具体 `tenant_id`，绑定该租户的私有 Skill、自定义 Tool、MCP 与配额策略，其他租户完全不可见。
* **全局共享与模板机制（`scope = "global"` / `is_template`）**：平台管理员可发布通用官方 Agent（如“企业研发助手”、“通用数据分析师”）。租户可以：
  1. **直接调用全局 Agent**：运行产生的 Token 费用与 Trace **依然归属并计入调用方租户**；
  2. **一键克隆（Fork）为本租户私有 Agent**：复制配置（含 Skills / Tools / MCP / Knowledge Bases 绑定）到自己租户下，再追加专属资产。

### 3.5.1 企业知识库与三段式混合检索（Knowledge Base · RAG + Rerank）

平台原生内置多租户企业知识库（`modules/knowledge`），与 `AgentHub`、`ModelGateway`、`Observability` 深度打通：

* **多租户与作用域隔离**：知识库支持 `scope: "global" | "tenant"`（与 Agent/Skill/MCP 遵循完全一致的 RBAC 与全局写保护红线；`global` 知识库仅允许 `platform_admin` 增删改与上传重建索引，普通租户只读可见并可绑定到本租户 Agent）。
* **文档入库与切片管线（Ingestion Pipeline）**：
  * 支持 **PDF、DOCX、XLSX、Markdown（`.md`）、TXT**（单文件上限 25 MB），原始文件归档至对象存储（支持随时单文档/全库 Reindex）。
  * 结构感知递归切片器按标题、段落、换行、中英文句末边界切分并保留可配置 `chunk_size` / `chunk_overlap`，自动记录 `page` / `sheet` / `section` 元数据。
  * 向量列采用自适应 `VectorType`（PostgreSQL 启用 `pgvector` 无固定维度 `vector` 类型并记录 `embedding_dim` 防混维报错；SQLite 单测环境无缝降级为 JSON 存储 + Python 余弦计算）；未绑定 Embedding 模型时仍可完成切片并直接提供关键词检索。
* **三段式检索管线（Three-Stage Retrieval）**：
  1. **Stage 1 · 混合召回（Hybrid RRF）**：同时执行向量语义召回（按 KB 分组批量 Embedding，防重复调用）与中英双语 BM25 关键词召回（英文词元 + CJK 二元组与精确短语加权），使用 RRF（$k=60$）融合；若未配置 Embedding 模型或向量服务异常，自动无感降级为关键词检索并回传 `fallback_reason`。
  2. **Stage 2 · 可选 Cross-Encoder 重排（Rerank）**：复用 Model Gateway 调用标准 `/rerank` HTTP 协议（Cohere / Jina / SiliconFlow / vLLM / Xinference / TEI）或 **GCP Vertex AI Discovery Engine Ranking API**；若重排超时或报错，自动无感降级回 Stage 1 RRF 排序（标记 `rerank_fallback: true`），绝不中断问答。
  3. **Stage 3 · 阈值过滤与 Top-K 截断**：按 `score_threshold` 过滤低相关性切片并截断至 `top_k`。
* **Agentic RAG 运行时集成与可观测**：
  * Agent 可在编排中绑定多个知识库并按库配置 `top_k`、`retrieval_mode`、可选 `rerank_model_id` 与 `score_threshold`，发布时固化进 `agent_versions.knowledge_snapshot`。
  * `DeepAgentsHarness` 自动向 System Prompt 注入 `<bound_knowledge_bases>` 目录，并暴露内置 `search_knowledge(query, kb_slug=None, top_k=None)` 工具；调用结果携带结构化引用来源（`filename`、`chunk_index`、`page`/`sheet`/`section`、RRF 与 Rerank 分数）并自动记录专属 **`knowledge_retrieval`（RAG）** Trace Span。

---

### 3.6 可扩展 Agent Harness 与 Sandbox 抽象（Execution Plane）

#### A. `AgentHarness` 统一抽象（SPI）

通过定义清晰的抽象接口，把平台能力与底层 Agent 框架解耦：

```python
class AgentHarness(Protocol):
    name: str  # e.g., "deepagents", "langgraph_raw", "claude_sdk", "google_adk"

    async def stream_run(
        self,
        ctx: RunContext,          # tenant_id, user_id, trace_id, model, skills, resolved_tools, sandbox
        input_msg: RunInput,      # 用户消息、附件、thread_id
        config: dict[str, Any],   # 透传给具体框架的 harness_config
    ) -> AsyncIterator[AgentEvent]: ...

    async def resume_run(
        self,
        ctx: RunContext,
        thread_id: str,
        resume_payload: dict[str, Any],  # 人工审批结果或补充输入（HITL）
    ) -> AsyncIterator[AgentEvent]: ...
```

* **标准化事件流（`AgentEvent`）**：无论底层用什么框架，对外统一翻译为标准事件，前端 UI 和 Trace 采集器只消费这一套协议：
  * `run.started` / `run.completed` / `run.failed` / `run.interrupted`（等待人工审批）
  * `llm.started` / `llm.delta` / `llm.completed`（含 Token 用量）
  * `tool.started` / `tool.completed`（含 MCP 工具与内置工具）
  * `skill.loaded`（记录渐进式 Skill 加载）
  * `subagent.spawned` / `subagent.completed`（适配 `deepagents` 子 Agent 委派）
* **首个实现 `DeepAgentsHarness`**：
  * 底层调用 LangChain `deepagents`（`create_deep_agent`），通过全局 `AsyncConnectionPool` 挂载 **`AsyncPostgresSaver` Checkpointer**（独立隔离在 PostgreSQL `langgraph_cp` Schema，避免与 Alembic 业务迁移冲突；本地单测自动降级 `MemorySaver`）。
  * 使用复合键 `thread_id = "{tenant_id}:{agent_id}:{thread_id}"` 保证多租户、多 Agent、多会话的状态强隔离，并确保 `aget_state()` 与 `Command(resume=...)` 断点续跑稳定工作；挂起时在 `agent_runs.metadata` 持久化 `pending_interrupt` 与运行参数，刷新页面也能还原审批卡片；正常执行与 HITL 续跑均从 `harness_config.recursion_limit` 读取 LangGraph 最大循环步数（默认 **`40`**，允许范围 `10 ~ 250`，可在 Agent 编排工作台按 Agent 定制并随发布固化进版本快照）。
  * 支持对话级动态覆盖 `model_override` 与 `reasoning_effort`（`off | low | medium | high`，跨 OpenAI / Anthropic / Gemini / Vertex AI 自动映射推理预算，并开启 `stream_usage=True` 精确核算流式 Token 与费用）；渐进式 Skill 加载时自动将 `scripts/` 同步到已启用的沙箱 `/skills/<slug>/` 目录（同步异常记录日志并显式回报 `[Sandbox Script Sync Error]`）；所有事件通过 `astream_events` 映射为标准 `AgentEvent`。

#### B. `SandboxProvider` 可插拔沙箱抽象

当渐进式 Skill 需要执行脚本、或 Agent 需要执行代码/终端命令时，统一通过 `SandboxProvider` 调度隔离环境：

```python
class SandboxProvider(Protocol):
    async def create_session(self, spec: SandboxSpec) -> SandboxHandle: ...
    async def exec(self, handle: SandboxHandle, cmd: str, timeout_s: int) -> ExecResult: ...
    async def upload_file(self, handle: SandboxHandle, path: str, content: bytes) -> None: ...
    async def download_file(self, handle: SandboxHandle, path: str) -> bytes: ...
    async def destroy_session(self, handle: SandboxHandle) -> None: ...
```

* **内置双实现（本地开发 + GKE 生产）与 TTL 自动回收**：
  1. **`DockerSandboxProvider`（本地开发）**：通过线程池 `asyncio.to_thread(subprocess.run)` 调用本机 Docker CLI（原生兼容 Windows `SelectorEventLoop` / `uvicorn --reload` 与 macOS/Linux），启动受限容器（`--cap-drop=ALL`、`--security-opt=no-new-privileges`、内存/PID 限额、网络隔离策略、`--entrypoint ""` 屏蔽自定义镜像自带 ENTRYPOINT 以稳定保活），文件读写采用 `shlex.quote` + 原始二进制 stdin/stdout 流式传输（无 base64 截断限制），按 `thread_id` 复用并由后台 **`SandboxSweeper`** 每 60 秒自动回收超时空闲容器。
  2. **`GKEAgentSandboxProvider`（GKE 生产主力）**：直接对接 Google 开源的 **GKE Agent Sandbox**（`kubernetes-sigs/agent-sandbox`），通过 K8s `SandboxClaim` 从 **`WarmPool`** 亚秒级领取 gVisor 内核级隔离 Pod，由 **`SandboxSweeper`** 自动释放过期 `SandboxClaim`；并遵循**零宿主机凭据注入**红线。

---

### 3.7 类 Langfuse 的全链路 Trace 可观测（Observability）

```mermaid
sequenceDiagram
    participant Client as 前端 / API
    participant Orch as Run Orchestrator
    participant Harness as DeepAgentsHarness
    participant Bus as Redis Stream / 内存队列
    participant Worker as Trace Collector Worker
    participant Store as PostgreSQL + 对象存储

    Client->>Orch: POST /runs/stream (SSE)
    Orch->>Harness: stream_run(ctx, trace_id)
    loop Agent Loop (Planning / LLM / Tool / Subagent)
        Harness-->>Orch: AgentEvent (llm.delta / tool.call / ...)
        Orch-->>Client: SSE 实时推送
        Orch-)Bus: 非阻塞投递 Span 事件 (fire-and-forget)
    end
    Bus->>Worker: 批量消费 Span (Batch 50~100)
    Worker->>Store: 大 Payload(>64KB) 存 OSS，结构化 Span 批量入 PG
    Worker->>Store: 计算 Token/费用，写入 usage_ledger 并更新 Redis 配额
```

* **数据结构对齐 OTel GenAI 规范**：
  * **`Trace`**：对应一次完整的 Agent Run（记录 `tenant_id`、`agent_id`、`thread_id`、总耗时、总 Token、总费用、最终状态、`harness_name`）。
  * **`Span`**：树形结构（通过 `parent_span_id` 关联），`span_type` 分为：`agent_loop`、`llm_generation`、`tool_call`、`mcp_call`、`skill_load`、`knowledge_retrieval`、`human_approval`、`sandbox_exec`、`subagent`。
* **前端 Trace 查看器能力**：
  * 左侧 **Loop 执行树 + 时间轴瀑布流（Waterfall）**，清晰展示多轮思考、Subagent 嵌套、Skill 按需加载与 MCP 调用的先后与耗时。
  * 右侧 **详情面板**：Formatted Prompt / Messages、Tool 入参出参 JSON Diff、Token 分布、单步费用、错误堆栈。

---

## 4. 核心领域数据模型（ER 概览）

> 一期全部基于 **PostgreSQL 16**（部署镜像直接使用 `pgvector/pgvector:pg16`，一期不写向量逻辑，二期接 Memory & RAG 时直接 `CREATE EXTENSION vector;` 零迁移成本）。

```mermaid
erDiagram
    TENANTS ||--o{ USERS : "has"
    TENANTS ||--o{ TENANT_QUOTAS : "has"
    TENANTS ||--o{ MODEL_PROVIDERS : "owns (nullable for global)"
    TENANTS ||--o{ SKILLS : "owns (nullable for global)"
    TENANTS ||--o{ CUSTOM_TOOLS : "owns (nullable for global)"
    TENANTS ||--o{ MCP_SERVERS : "owns (nullable for global)"
    TENANTS ||--o{ AGENTS : "owns (nullable for global)"

    MODEL_PROVIDERS ||--o{ MODEL_CONFIGS : "exposes"
    SKILLS ||--o{ SKILL_VERSIONS : "has versions"

    AGENTS ||--o{ AGENT_SKILL_BINDINGS : "uses"
    AGENTS ||--o{ AGENT_TOOL_BINDINGS : "uses (custom/builtin)"
    AGENTS ||--o{ AGENT_MCP_BINDINGS : "uses"
    AGENTS ||--o{ THREADS : "runs in"

    THREADS ||--o{ TRACES : "generates"
    TRACES ||--o{ SPANS : "contains tree"
    TRACES ||--o{ USAGE_LEDGER : "bills"
```

**关键表设计亮点**：
* `tenants` / `users` / `memberships`：支持用户属于多个团队/租户，角色分为 `platform_admin`、`tenant_admin`、`developer`、`member`。
* `secrets`：统一加密凭据表（`tenant_id`, `encrypted_blob`, `key_version`），被 `model_providers`、`mcp_servers`、`skill_sources` 引用。
* `skills` & `skill_versions`：版本不可变设计，支持上传与 GitHub 同步来源追踪（`source_type: upload | github`, `repo_url`, `commit_sha`, `kind: inline | progressive`）。
* `agents`：记录 `harness_type`（默认 `deepagents`）、`harness_config` (JSONB)、`default_model_id`、`sandbox_policy`、`system_prompt`。
* `traces` & `spans`：按月分区（PostgreSQL Native Partitioning）管理大表，确保私有化长期运行查询不退化。
* `usage_ledger`：不可变用量与费用流水表，支持企业财务/部门级成本审计。

---

## 5. 上层扩展域预留：数字员工与自动任务（OpenClaw / Muse 形态）

为了保证后续可以平滑长出 **OpenClaw（常驻 IM + 定时/心跳/交接）** 和 **Muse（云端沙箱 + 长任务 + 人工审批）** 能力，一期底座将提前做好 3 个扩展位，二期作为独立模块接入：

1. **Trigger & Handoff Engine（自动任务与交接）**
   * `automation_jobs`：支持 `cron`（定时）、`heartbeat`（周期巡检，无异常静默、有异常唤醒）、`webhook`（外部事件触发）。
   * **任务交接（Handoff）**：支持定义上游 Agent 完成后的交接规则——将结构化产物（Artifact / Summary）作为下一棒 Agent 的输入触发新 Run，形成多数字员工流水线，全链路共享同一个 `root_trace_id`。
2. **HITL 人工审批闸门（类 Muse Sentinel / OpenClaw Standing Orders）**
   * 底座 `AgentHarness` 已经定义 `resume_run` 与 `run.interrupted` 事件；`MCPHub` 已经预留工具级 `require_approval` 标记。
   * 二期只需补上审批单表（`approval_requests`）与审批通知（Web UI / IM 卡片），即可实现“发邮件/写数据库前暂停 -> 人类点同意 -> 唤醒继续执行”。
3. **Channel Adapter & Persistent Workspace（数字员工常驻化）**
   * `ChannelAdapter` 统一把飞书/企微/Slack 消息转为平台标准 `RunInput`，把 `AgentEvent` 回推为 IM 卡片消息。
   * 利用预装的 `pgvector` + 租户对象存储，为数字员工提供跨 Thread 的持久化工作区（如 `SOUL.md` 人格边界、`USER.md` 偏好、长期语义记忆与企业 RAG 知识库）。

---

## 6. 仓库目录结构（Monorepo）与技术栈

### 技术栈总览
* **后端**：Python 3.12+、FastAPI、Pydantic v2、SQLAlchemy 2.0 (Async) + Alembic、`deepagents` + LangGraph、httpx、ARQ / Taskiq（基于 Redis 的轻量异步 Worker）。
* **前端**：Vite 5 + React 18 + TypeScript + Tailwind CSS 3（纯 SPA 静态打包，Nginx 托管，零多余 Node 进程）；内置三态外观主题（默认跟随系统 / 白天 / 暗黑，登录后侧边栏采用单图标循环切换，全站卡片/详情页/弹窗完整适配浅色与深色对比度）、全站中英双语（`zh` / `en`）Typed i18n 一键切换，以及基于 `HttpOnly` Refresh Cookie 的单飞自动静默续期客户端。
* **数据与部署**：PostgreSQL 16 (`pgvector` 镜像)、Redis 7、RustFS (S3 兼容对象存储) / GCS、Docker Compose（本地与轻量私有化）/ Helm Chart（K8s & GKE Agent Sandbox）。生产 Helm 模板内置：
  * **Cloud SQL Auth Proxy Native Sidecar + `--auto-iam-authn`**（带 `/startup` 与 `/readiness` 探针，零密码 IAM 连接 Cloud SQL）与独立的 `pre-install`/`pre-upgrade` Alembic 迁移 Job（避免多副本并发迁移竞态）；
  * **GKE Ingress TLS（`ManagedCertificate` + `FrontendConfig` HTTPS 重定向）与 `BackendConfig`（`timeoutSec: 600` 防止 LB 在 30s 切断 SSE 长连接）**；
  * **非 root 容器与安全上下文**：前端采用 `nginxinc/nginx-unprivileged:1.27-alpine`（监听 `8080`、`client_max_body_size 50m` 防 Skill 压缩包 413、安全响应头），后端提供 `/healthz` + `/readyz`（检测 DB 与 Redis 连通性）、`terminationGracePeriodSeconds: 120` 优雅排空 SSE、`python -m app.cli bootstrap-admin` 幂等生产初始化 CLI，以及 HPA / PDB 模板；
  * **GKE Sandbox NetworkPolicy**：默认拒绝非 `sandbox-router`/`agenthub-backend` 的 Ingress，并将 `kube-system` DNS（UDP/TCP 53）与阻断 `169.254.169.254`/RFC1918/CGNAT 的公网 HTTPS Egress 拆分为独立规则，确保沙盒域名解析正常且隔离严密；
  * **CI 护栏**：`.github/workflows/ci.yml` 自动执行后端 `ruff` + `pytest`（含多租户隔离与安全回归测试）、前端 `tsc -b && vite build` 以及 `helm lint`。

### 推荐目录结构

```text
agenthub-platform/
├── backend/
│   ├── app/
│   │   ├── main.py                     # FastAPI 入口 & 路由装配
│   │   ├── worker.py                   # 异步 Worker 入口 (Trace落库/GitHub解析/定时任务)
│   │   ├── core/                       # 配置、DB会话、Redis、加密Vault、异常、日志
│   │   ├── modules/                    # 【模块化单体核心业务域】
│   │   │   ├── iam/                    # 租户、用户、RBAC、API Key
│   │   │   ├── billing/                # 配额策略、Redis实时熔断、账单流水
│   │   │   ├── models/                 # Model Gateway & Provider Adapters (Chat / Embedding / Rerank)
│   │   │   ├── knowledge/              # 企业知识库 (PDF/DOCX/XLSX/MD/TXT 切片、pgvector 混合检索 + Rerank)
│   │   │   ├── skills/                 # Skill 市场、双形态解析、GitHub Importer
│   │   │   ├── tools/                  # 统一 Tool Registry (内置 / HTTP API / 自定义脚本 / 插件)
│   │   │   ├── mcp/                    # MCP Server 管理、Streamable HTTP/SSE 客户端
│   │   │   ├── agents/                 # Agent Hub 定义、绑定关系、版本管理
│   │   │   ├── runtime/                # Run Orchestrator、AgentHarness SPI、DeepAgents 实现
│   │   │   ├── sandbox/                # SandboxProvider SPI (Docker / GCP Agent Sandbox)
│   │   │   ├── observability/          # Trace/Span 采集、OTel 模型、查询服务
│   │   │   └── automation/             # [Phase 2 预留] Cron/Heartbeat/Handoff/HITL
│   │   └── migrations/                 # Alembic 数据库迁移
│   └── pyproject.toml
├── frontend/
│   ├── src/
│   │   ├── App.tsx                     # 全局 Layout、登录页、租户切换器与紧凑底部栏（单图标主题循环 / 中英切换 / 登出）
│   │   ├── lib/                        # api.ts (单飞无感 Token 续期)、i18n.tsx (中英双语)、theme.tsx (三态主题)、secrets.ts
│   │   ├── locales/                    # zh.ts / en.ts 公共词典
│   │   ├── features/
│   │   │   ├── dashboard/              # 租户监控大盘 (KPI / 每日趋势柱图 / Top Agents / 知识库资产统计 / Chat·Embedding·Rerank 模型分布 / 沙箱状态 / 实时 Trace 动态)
│   │   │   ├── chat/                   # 沉浸式对话工作台 (Markdown/GFM/代码复制 / 停止生成 / 文件与图片附件上传·拖拽·粘贴截图 / HITL 审批卡片 / 沙箱产物卡片与预览下载)
│   │   │   ├── agents/                 # Agent Hub、全宽只读详情页（展开全部生效 Tools / Knowledge Bases 与 HITL 标识）、双 Tab 编排、模板 Fork 与版本发布/回滚
│   │   │   ├── knowledge/              # 独立知识库工作台 (KB CRUD / 多格式文档上传与重索引 / 左右分栏 Chunk Inspector 切片预览 / Hit Testing 召回与 Rerank 对比)
│   │   │   ├── skills/                 # Skill 市场 (纯指令 / 压缩包上传 / GitHub 单目录导入与 Monorepo 批量同步 / 类 GitHub 文件树预览 / 版本回滚)
│   │   │   ├── mcp/                    # 独立 MCP Hub (Streamable HTTP/SSE 注册/编辑/搜索过滤 / 工具目录与结构化入参 Schema 详情页 / 绑定审计)
│   │   │   ├── tools/                  # 独立自定义 Tools (HTTP API / 沙盒脚本创建编辑 / 在线试运行 / 默认 HITL 开关)
│   │   │   ├── models/                 # 模型网关 (双 Tab：逻辑模型目录与提供商连接 / Chat·Embedding 含自定义维度 Dimensions·Rerank 分类筛选与联动配置 / 连通测试与 Vault 凭据)
│   │   │   ├── traces/                 # Langfuse 风格三栏链式瀑布流 Trace、格式化 Inspector、APPROVAL 节点与版本对比 (v1 vs v2)
│   │   │   ├── billing/                # 租户配额策略编辑、预算进度条、按模型/Agent 成本分账与账单流水
│   │   │   ├── vault/                  # 独立凭据保险箱 (按用途分类筛选 / 引用计数 / 原地密钥轮换)
│   │   │   └── iam/                    # 多租户管理 (创建自动绑定管理员)、RBAC 成员与 API Key
│   │   └── components/                 # Modal / ConfirmModal / Toast 通用组件
│   └── package.json
├── deploy/
│   ├── docker-compose.yml              # 本地开发 & 轻量私有化一键启动
│   └── helm/                           # K8s / GKE Agent Sandbox 部署模板
└── docs/                               # 架构与接口规范文档
```

---

## 7. 分期演进路线图

* **Phase 1：核心底座 MVP（先跑通闭环）**
  * 多租户 IAM + 凭据加密 + 基础配额熔断与费用记录。
  * Model Gateway（OpenAI 兼容 / Anthropic / Gemini 可扩展 Adapter）。
  * Skill 市场（纯指令 + 渐进式 `SKILL.md`；支持压缩包上传与 GitHub URL 解析）。
  * MCP 管理（Streamable HTTP / SSE 注册、工具发现与 Agent 绑定）。
  * `AgentHarness` SPI + `DeepAgentsHarness` 落地 + `DockerSandboxProvider` 接入。
  * 类 Langfuse 异步 Trace 采集与前端 Loop 瀑布流查看器。
* **Phase 2：生产强化与云端沙箱**
  * 接入 `GCPAgentSandboxProvider`（GKE Agent Sandbox WarmPool / Cloud Run Sandbox）。
  * 企业 SSO（OIDC / LDAP）集成、细粒度分账报表导出。
  * 接入第二个 Harness（验证 Harness 抽象的通用性，例如原生 LangGraph 或 Google ADK）。
  * 启用 `pgvector`，上线 Agent 长期记忆（Memory）与企业知识库（RAG）。
* **Phase 3：数字员工与自动任务（OpenClaw / Muse 形态）**
  * 上线 `automation` 模块：Cron 定时、Heartbeat 心跳巡检、多 Agent 任务交接（Handoff）。
  * 上线 HITL 人工审批闸门与企业 IM 通道（飞书/企微/Slack）接入。
