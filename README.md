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
前端默认监听 `http://localhost:5173/` 与 `http://127.0.0.1:5173/`（已在 `vite.config.ts` 开启 `host: true`）。

### 4. 本地测试资源（可选）
- **本地 Docker 沙箱基础镜像**：建议提前拉取 `docker pull python:3.12-slim`，避免首次启用沙箱时等待拉镜。
- **示例 Skill 包**（可直接在「Skill 市场 → 上传 Skill 包」上传测试）：
  - `examples/skills/sql-audit-demo.zip`：渐进式 Skill（含 `SKILL.md` + `references/` + `scripts/`）
  - `examples/skills/meeting-minutes-pro.zip`：纯文档渐进式 Skill（无脚本，含 `SKILL.md` + `references/`）
