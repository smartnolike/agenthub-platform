# AgentHub Platform

企业级多租户 Agent 基础设施平台（Control Plane + Execution Plane），采用模块化单体架构，面向企业内部与私有化部署（本地 Docker 开发 / GKE Agent Sandbox 生产）。

## 核心特性

- **多租户 IAM & 配额计费**：强 `tenant_id` 隔离、RBAC、信封加密凭据 Vault、Redis 实时限流/预算熔断 + PostgreSQL 不可变账单流水。
- **Model Gateway**：可扩展 ProviderAdapter，逻辑模型别名路由（Global + Tenant 覆盖）与按 Token 定价目录。
- **Skill 市场**：支持纯指令型（`inline`）与渐进式（`progressive`，`SKILL.md` + 资源包），支持压缩包上传、GitHub 仓库/子目录解析与版本回滚。
- **统一 Tool & MCP Hub**：统一 `ToolResolver` 抽象内置工具、自定义 HTTP/OpenAPI 工具、自定义沙箱脚本与远端 MCP（Streamable HTTP / SSE）。
- **Agent Hub**：租户私有 Agent 与全局模板 Fork、不可变 `agent_versions` 发布快照与一键回滚。
- **可扩展 Harness & Sandbox**：默认集成 LangChain `deepagents`，通过 `AgentHarness` SPI 可扩展多框架；通过 `SandboxProvider` SPI 同时支持本地 Docker 与生产 GKE Agent Sandbox。
- **类 Langfuse 可观测**：对齐 OTel GenAI 语义的异步 Trace/Span 树采集与 Loop 瀑布流查看器。

## 快速启动（本地开发）

### 1. 启动基础设施（PostgreSQL pgvector + Redis + MinIO）
```bash
cp .env.example .env
docker compose -f deploy/docker-compose.yml up -d
```

### 2. 启动后端（FastAPI）
```bash
cd backend
uv sync
uv run alembic upgrade head
uv run uvicorn app.main:app --reload --port 8000
```

### 3. 启动前端（Vite + React）
```bash
cd frontend
npm install
npm run dev
```
