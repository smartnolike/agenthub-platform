# AgentHub Platform 数据库详细设计（PostgreSQL 16）

> **数据库选型**：PostgreSQL 16（部署使用 `pgvector/pgvector:pg16` 镜像，已通过 Alembic 迁移 `f3a8c1d7e902` 启用 `CREATE EXTENSION IF NOT EXISTS vector;` 支撑企业知识库向量检索；SQLite 单测环境自动降级为 JSON 存储）。
> **Schema 隔离策略**：
> * `public`（或 `app`）：存放平台所有核心业务表。
> * `langgraph_cp`：独立 Schema，专门存放 `deepagents` / LangGraph 的持久化 Checkpointer 表，避免与业务迁移冲突。

---

## 1. 全局设计规范

1. **主键规范**：统一使用 `UUID`（应用层生成 **UUIDv7**，兼具全局唯一与时间递增特性，大幅降低 B-Tree 索引碎片）。
2. **时间规范**：统一使用 `TIMESTAMPTZ NOT NULL DEFAULT now()`（UTC 存储，前端按用户时区展示）。
3. **双作用域强约束（Global / Tenant）**：所有支持“全局共享 + 租户私有”的资源表（`secrets`、`model_providers`、`model_configs`、`skills`、`custom_tools`、`mcp_servers`、`agents`）统一强制以下约束，从数据库层面杜绝脏数据：
   ```sql
   scope VARCHAR(16) NOT NULL CHECK (scope IN ('global', 'tenant')),
   tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
   CONSTRAINT chk_scope_tenant CHECK (
       (scope = 'global' AND tenant_id IS NULL) OR
       (scope = 'tenant' AND tenant_id IS NOT NULL)
   )
   ```
4. **费用与精度**：Token 计费金额统一使用 `NUMERIC(14, 8)`（支持极小单价的精确累加，绝不用 `FLOAT`）。
5. **大表分区**：`traces`、`spans`、`usage_ledger` 三张高频追加表采用 **PostgreSQL 原生按月 RANGE 分区**（按 `created_at` / `started_at`），方便企业按合规策略归档或清理历史数据。

---

## 2. 域 1：IAM、多租户与凭据保险箱（`iam`）

```sql
-- 1. 租户 / 团队表
CREATE TABLE tenants (
    id          UUID PRIMARY KEY,
    slug        VARCHAR(64) NOT NULL UNIQUE,      -- URL 友好标识，如 'data-team'
    name        VARCHAR(128) NOT NULL,
    status      VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
    settings    JSONB NOT NULL DEFAULT '{}'::jsonb, -- 如默认沙箱策略、允许的模型白名单等
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. 用户表（支持内置密码 + 预留企业 OIDC/SSO）
CREATE TABLE users (
    id                UUID PRIMARY KEY,
    email             VARCHAR(255) NOT NULL UNIQUE,
    password_hash     TEXT,                        -- Argon2id，OIDC 用户可为空
    display_name      VARCHAR(128) NOT NULL,
    is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,
    auth_provider     VARCHAR(32) NOT NULL DEFAULT 'local', -- 'local' | 'oidc:<slug>'
    external_subject  VARCHAR(255),                -- OIDC sub 标识
    status            VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    last_login_at     TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (auth_provider, external_subject)
);

-- 3. 租户成员与 RBAC 角色表
CREATE TABLE tenant_memberships (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role        VARCHAR(24) NOT NULL CHECK (role IN ('tenant_admin', 'developer', 'member')),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, user_id)
);
CREATE INDEX idx_memberships_user ON tenant_memberships (user_id);

-- 4. 租户级 API Key（用于外部系统 / SDK 调用）
CREATE TABLE api_keys (
    id           UUID PRIMARY KEY,
    tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    created_by   UUID NOT NULL REFERENCES users(id),
    name         VARCHAR(128) NOT NULL,
    key_prefix   VARCHAR(24) NOT NULL,             -- 明文前缀如 'aghub_sk_live_ab12'，用于展示
    key_hash     CHAR(64) NOT NULL UNIQUE,         -- SHA-256 哈希
    scopes       JSONB NOT NULL DEFAULT '["agent:run"]'::jsonb,
    expires_at   TIMESTAMPTZ,
    revoked_at   TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_api_keys_tenant ON api_keys (tenant_id) WHERE revoked_at IS NULL;

-- 5. 预留：企业 OIDC / SSO 配置表
CREATE TABLE oidc_providers (
    id               UUID PRIMARY KEY,
    slug             VARCHAR(64) NOT NULL UNIQUE,  -- 如 'feishu', 'keycloak', 'okta'
    display_name     VARCHAR(128) NOT NULL,
    issuer_url       TEXT NOT NULL,
    client_id        VARCHAR(255) NOT NULL,
    client_secret_id UUID,                         -- 关联 secrets.id
    group_mapping    JSONB NOT NULL DEFAULT '{}'::jsonb, -- 外部群组 -> 租户/角色自动映射
    enabled          BOOLEAN NOT NULL DEFAULT FALSE,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 6. 统一加密凭据保险箱（Envelope Encryption: AES-256-GCM）
CREATE TABLE secrets (
    id            UUID PRIMARY KEY,
    scope         VARCHAR(16) NOT NULL CHECK (scope IN ('global', 'tenant')),
    tenant_id     UUID REFERENCES tenants(id) ON DELETE CASCADE,
    name          VARCHAR(128) NOT NULL,
    category      VARCHAR(32) NOT NULL DEFAULT 'general' CHECK (category IN ('llm_api_key', 'mcp_auth', 'tool_auth', 'github_pat', 'general')),
    description   TEXT,
    encrypted_dek BYTEA NOT NULL,                  -- 用 Master Key 加密的数据密钥
    ciphertext    BYTEA NOT NULL,                  -- 用 DEK 加密的真实凭据 JSON
    nonce         BYTEA NOT NULL,
    key_version   INT NOT NULL DEFAULT 1,          -- 支持未来 Master Key 轮换
    created_by    UUID REFERENCES users(id),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_secrets_scope CHECK (
        (scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)
    )
);
CREATE UNIQUE INDEX uq_secrets_scope_name ON secrets (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), name);
```

---

## 3. 域 2：配额与计费（`billing`）

```sql
-- 1. 租户配额与熔断策略表
CREATE TABLE tenant_quotas (
    tenant_id           UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
    monthly_budget_usd  NUMERIC(12, 4) NOT NULL DEFAULT 100.0000, -- 月度费用硬上限
    soft_alert_ratio    NUMERIC(3, 2) NOT NULL DEFAULT 0.80,      -- 80% 软告警阈值
    hard_limit_enabled  BOOLEAN NOT NULL DEFAULT TRUE,            -- 超额是否熔断
    rpm_limit           INT NOT NULL DEFAULT 60,                  -- 每分钟请求上限
    max_concurrent_runs INT NOT NULL DEFAULT 10,                  -- 最大并发 Run 数
    max_sandboxes       INT NOT NULL DEFAULT 5,                   -- 最大同时存活沙箱数
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. 不可变账单流水表（按月分区，精确审计与部门分账）
CREATE TABLE usage_ledger (
    id                 UUID NOT NULL,
    tenant_id          UUID NOT NULL,              -- 计费归属租户（即使调用全局 Agent 也计入调用方）
    user_id            UUID,
    agent_id           UUID,
    trace_id           UUID NOT NULL,
    span_id            UUID NOT NULL,
    model_config_id    UUID,
    provider_type      VARCHAR(32) NOT NULL,
    model_name         VARCHAR(128) NOT NULL,
    input_tokens       INT NOT NULL DEFAULT 0,
    output_tokens      INT NOT NULL DEFAULT 0,
    cache_read_tokens  INT NOT NULL DEFAULT 0,
    cache_write_tokens INT NOT NULL DEFAULT 0,
    input_cost_usd     NUMERIC(14, 8) NOT NULL DEFAULT 0,
    output_cost_usd    NUMERIC(14, 8) NOT NULL DEFAULT 0,
    total_cost_usd     NUMERIC(14, 8) NOT NULL DEFAULT 0,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE INDEX idx_ledger_tenant_time ON usage_ledger (tenant_id, created_at DESC);
CREATE INDEX idx_ledger_agent_time ON usage_ledger (tenant_id, agent_id, created_at DESC);
CREATE INDEX idx_ledger_trace ON usage_ledger (trace_id);

-- 3. 月度汇总加速表（供计费看板秒级查询与 Redis 缓存重建）
CREATE TABLE billing_monthly_rollups (
    tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    billing_month       CHAR(7) NOT NULL,          -- 格式 'YYYY-MM'
    total_requests      BIGINT NOT NULL DEFAULT 0,
    total_input_tokens  BIGINT NOT NULL DEFAULT 0,
    total_output_tokens BIGINT NOT NULL DEFAULT 0,
    total_cost_usd      NUMERIC(14, 6) NOT NULL DEFAULT 0,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, billing_month)
);
```

---

## 4. 域 3：模型网关与提供商连接（`models`）

```sql
-- 1. 模型提供商连接（可扩展 ProviderAdapter）
CREATE TABLE model_providers (
    id            UUID PRIMARY KEY,
    scope         VARCHAR(16) NOT NULL CHECK (scope IN ('global', 'tenant')),
    tenant_id     UUID REFERENCES tenants(id) ON DELETE CASCADE,
    name          VARCHAR(128) NOT NULL,
    provider_type VARCHAR(32) NOT NULL,            -- 'openai_compatible' | 'anthropic' | 'google_genai' | 'vertex_ai' | 'azure_openai' | 'bedrock' | 'ollama'
    base_url      TEXT,                            -- 自定义代理或私有部署地址
    secret_id     UUID REFERENCES secrets(id),     -- API Key / Service Account JSON
    extra_headers JSONB NOT NULL DEFAULT '{}'::jsonb,
    extra_config  JSONB NOT NULL DEFAULT '{}'::jsonb, -- 如 region, api_version, project_id
    enabled       BOOLEAN NOT NULL DEFAULT TRUE,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_providers_scope CHECK (
        (scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)
    )
);

-- 2. 逻辑模型配置与定价目录
CREATE TABLE model_configs (
    id                       UUID PRIMARY KEY,
    scope                    VARCHAR(16) NOT NULL CHECK (scope IN ('global', 'tenant')),
    tenant_id                UUID REFERENCES tenants(id) ON DELETE CASCADE,
    provider_id              UUID NOT NULL REFERENCES model_providers(id) ON DELETE RESTRICT,
    alias                    VARCHAR(128) NOT NULL, -- 逻辑别名，如 'claude-sonnet', 'default-fast'
    model_id                 VARCHAR(128) NOT NULL, -- 提供商真实模型名，如 'claude-sonnet-4-6'
    display_name             VARCHAR(128) NOT NULL,
    context_window           INT NOT NULL DEFAULT 128000,
    capabilities             JSONB NOT NULL DEFAULT '["tools"]'::jsonb, -- tools, vision, reasoning, structured_output
    default_params           JSONB NOT NULL DEFAULT '{}'::jsonb,        -- temperature, max_tokens 等
    input_price_per_1m       NUMERIC(10, 6) NOT NULL DEFAULT 0,         -- USD / 1M input tokens
    output_price_per_1m      NUMERIC(10, 6) NOT NULL DEFAULT 0,         -- USD / 1M output tokens
    cache_read_price_per_1m  NUMERIC(10, 6) NOT NULL DEFAULT 0,
    enabled                  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_models_scope CHECK (
        (scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)
    )
);
-- 同一作用域内 alias 唯一（租户级 alias 运行时可覆盖同名全局 alias）
CREATE UNIQUE INDEX uq_model_alias ON model_configs (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), alias);
```

---

## 5. 域 4：Skill 市场（纯指令型 + 渐进式 + GitHub 解析）（`skills`）

```sql
-- 1. Skill 主表
CREATE TABLE skills (
    id                    UUID PRIMARY KEY,
    scope                 VARCHAR(16) NOT NULL CHECK (scope IN ('global', 'tenant')),
    tenant_id             UUID REFERENCES tenants(id) ON DELETE CASCADE,
    slug                  VARCHAR(128) NOT NULL,       -- Skill 唯一标识，如 'sql-security-audit'
    name                  VARCHAR(128) NOT NULL,
    description           TEXT NOT NULL,               -- 渐进式 Skill 暴露给 LLM 的触发描述
    kind                  VARCHAR(16) NOT NULL CHECK (kind IN ('inline', 'progressive')),
    source_type           VARCHAR(16) NOT NULL CHECK (source_type IN ('manual', 'upload', 'github')),
    github_repo_url       TEXT,                        -- 如 https://github.com/org/repo
    github_branch         VARCHAR(128),                -- 如 main
    github_subpath        TEXT,                        -- 子目录，如 skills/sql-audit
    github_secret_id      UUID REFERENCES secrets(id), -- 私有仓库 PAT
    published_version_id  UUID,                        -- 当前生效发布版本指针（一键回滚只需切换此指针）
    latest_version_number INT NOT NULL DEFAULT 0,      -- 历史最大版本号（单调递增）
    tags                  JSONB NOT NULL DEFAULT '[]'::jsonb,
    enabled               BOOLEAN NOT NULL DEFAULT TRUE,
    created_by            UUID REFERENCES users(id),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_skills_scope CHECK (
        (scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)
    )
);
CREATE UNIQUE INDEX uq_skills_scope_slug ON skills (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), slug);
-- 支持市场关键词全文检索
CREATE INDEX idx_skills_fts ON skills USING GIN (to_tsvector('simple', name || ' ' || description));

-- 2. Skill 不可变版本快照表（支持发布、废弃、对比与一键回滚）
CREATE TABLE skill_versions (
    id             UUID PRIMARY KEY,
    skill_id       UUID NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    version_number INT NOT NULL,                       -- 单调递增序号 1, 2, 3...
    version_label  VARCHAR(32) NOT NULL,               -- 展示标签，如 '1.0.0' 或 'v1'
    status         VARCHAR(16) NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'deprecated')),
    content_sha256 CHAR(64) NOT NULL,
    inline_content TEXT,                               -- kind='inline' 时存正文；kind='progressive' 时存 SKILL.md 正文缓存
    frontmatter    JSONB NOT NULL DEFAULT '{}'::jsonb, -- 解析出的 YAML Frontmatter
    artifact_uri   TEXT,                               -- 对象存储路径 (s3://.../skills/{id}/{version_number}.tar.gz)
    file_manifest  JSONB NOT NULL DEFAULT '[]'::jsonb, -- 包内文件清单 [{path, size, is_script}]
    commit_sha     VARCHAR(64),                        -- GitHub 导入时的 Commit Hash
    changelog      TEXT,
    published_by   UUID REFERENCES users(id),
    published_at   TIMESTAMPTZ,
    created_by     UUID REFERENCES users(id),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (skill_id, version_number),
    UNIQUE (skill_id, version_label)
);
CREATE INDEX idx_skill_versions_lookup ON skill_versions (skill_id, version_number DESC);
```

---

## 6. 域 5：统一工具中心与 MCP 管理（`tools` & `mcp`）

```sql
-- 1. 自定义与内置工具注册表（除 MCP 外的统一工具抽象）
CREATE TABLE custom_tools (
    id               UUID PRIMARY KEY,
    scope            VARCHAR(16) NOT NULL CHECK (scope IN ('global', 'tenant')),
    tenant_id        UUID REFERENCES tenants(id) ON DELETE CASCADE,
    name             VARCHAR(128) NOT NULL,        -- 提供给 LLM 的函数名（建议 snake_case）
    display_name     VARCHAR(128) NOT NULL,
    description      TEXT NOT NULL,
    tool_type        VARCHAR(24) NOT NULL CHECK (tool_type IN ('builtin', 'http_api', 'python_plugin', 'sandbox_script')),
    input_schema     JSONB NOT NULL,               -- 标准 JSON Schema
    execution_config JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- execution_config 按类型存不同结构：
    --   http_api:       {method, url, headers_template, timeout_ms, allow_internal_hosts}
    --   python_plugin:  {plugin_key, default_kwargs}
    --   sandbox_script: {language: "python", code: "...", entrypoint: "run", packages: []}
    secret_id        UUID REFERENCES secrets(id),  -- 如 http_api 所需的认证凭据
    require_approval BOOLEAN NOT NULL DEFAULT FALSE, -- 是否默认需要 HITL 人工审批
    enabled          BOOLEAN NOT NULL DEFAULT TRUE,
    created_by       UUID REFERENCES users(id),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_tools_scope CHECK (
        (scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)
    )
);
CREATE UNIQUE INDEX uq_custom_tools_scope_name ON custom_tools (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), name);

-- 2. MCP Server 注册表（一期聚焦 Streamable HTTP / SSE，预留 stdio_sandbox）
CREATE TABLE mcp_servers (
    id             UUID PRIMARY KEY,
    scope          VARCHAR(16) NOT NULL CHECK (scope IN ('global', 'tenant')),
    tenant_id      UUID REFERENCES tenants(id) ON DELETE CASCADE,
    name           VARCHAR(128) NOT NULL,
    description    TEXT,
    transport      VARCHAR(24) NOT NULL CHECK (transport IN ('streamable_http', 'sse', 'stdio_sandbox')),
    endpoint_url   TEXT,                           -- HTTP/SSE 地址
    auth_type      VARCHAR(24) NOT NULL DEFAULT 'none' CHECK (auth_type IN ('none', 'bearer', 'api_key_header', 'oauth2')),
    auth_config    JSONB NOT NULL DEFAULT '{}'::jsonb, -- 如 {header_name: "X-API-Key"} 或 OAuth token_url
    secret_id      UUID REFERENCES secrets(id),
    timeout_ms     INT NOT NULL DEFAULT 30000,
    cached_tools   JSONB NOT NULL DEFAULT '[]'::jsonb, -- tools/list 发现缓存 [{name, description, inputSchema}]
    last_synced_at TIMESTAMPTZ,
    sync_status    VARCHAR(16) NOT NULL DEFAULT 'pending',
    enabled        BOOLEAN NOT NULL DEFAULT TRUE,
    created_by     UUID REFERENCES users(id),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_mcp_scope CHECK (
        (scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)
    )
);
CREATE UNIQUE INDEX uq_mcp_scope_name ON mcp_servers (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), name);
```

---

## 7. 域 6：Agent Hub（`agents`）

```sql
-- 1. Agent 定义主表（保存当前草稿/工作区配置；默认租户私有，支持全局共享与模板 Fork）
CREATE TABLE agents (
    id                    UUID PRIMARY KEY,
    scope                 VARCHAR(16) NOT NULL DEFAULT 'tenant' CHECK (scope IN ('global', 'tenant')),
    tenant_id             UUID REFERENCES tenants(id) ON DELETE CASCADE,
    slug                  VARCHAR(128) NOT NULL,
    name                  VARCHAR(128) NOT NULL,
    description           TEXT,
    is_template           BOOLEAN NOT NULL DEFAULT FALSE,
    forked_from_agent_id  UUID REFERENCES agents(id) ON DELETE SET NULL,
    harness_type          VARCHAR(32) NOT NULL DEFAULT 'deepagents', -- 'deepagents' | 'langgraph_raw' | 'google_adk' ...
    harness_config        JSONB NOT NULL DEFAULT '{}'::jsonb,        -- 透传给具体 Harness 的参数（如 max_iterations, subagents）
    default_model_id      UUID REFERENCES model_configs(id),
    system_prompt         TEXT NOT NULL DEFAULT '',
    sandbox_policy        JSONB NOT NULL DEFAULT '{"enabled": false}'::jsonb,
    -- sandbox_policy 示例: {enabled: true, provider: "gke_agent_sandbox", warm_pool: "python-std", timeout_s: 300, network_egress: "restricted"}
    status                VARCHAR(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
    published_version_id  UUID,                        -- 当前线上生效版本指针（一键回滚只需切换此指针）
    latest_version_number INT NOT NULL DEFAULT 0,      -- 历史最大发布版本号（单调递增）
    created_by            UUID REFERENCES users(id),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_agents_scope CHECK (
        (scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)
    )
);
CREATE UNIQUE INDEX uq_agents_scope_slug ON agents (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), slug);

-- 2. Agent 不可变发布快照表（每次 Publish 固化完整配置，支持回滚与版本级 Trace 对比）
CREATE TABLE agent_versions (
    id               UUID PRIMARY KEY,
    agent_id         UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    version_number   INT NOT NULL,                     -- 单调递增 1, 2, 3...
    version_label    VARCHAR(32) NOT NULL,             -- 如 'v1', '1.2.0'
    status           VARCHAR(16) NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'deprecated')),
    harness_type     VARCHAR(32) NOT NULL,
    harness_config   JSONB NOT NULL DEFAULT '{}'::jsonb,
    default_model_id UUID REFERENCES model_configs(id),
    system_prompt    TEXT NOT NULL DEFAULT '',
    sandbox_policy   JSONB NOT NULL DEFAULT '{}'::jsonb,
    -- 发布时刻的完整绑定快照（确保回滚或追溯历史版本时行为 100% 可复现）
    skills_snapshot    JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{skill_id, skill_version_id, priority}]
    tools_snapshot     JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{custom_tool_id, require_approval_override}]
    mcp_snapshot       JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{mcp_server_id, allowed_tools, approval_required_tools}]
    knowledge_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{kb_id, top_k, retrieval_mode, rerank_model_id, score_threshold}]
    changelog          TEXT,
    published_by     UUID REFERENCES users(id),
    published_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (agent_id, version_number),
    UNIQUE (agent_id, version_label)
);
CREATE INDEX idx_agent_versions_lookup ON agent_versions (agent_id, version_number DESC);

-- 3. Agent 草稿态 <-> Skill 绑定表
CREATE TABLE agent_skill_bindings (
    agent_id          UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    skill_id          UUID NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    pinned_version_id UUID REFERENCES skill_versions(id), -- NULL 表示自动跟随 skill.published_version_id
    priority          INT NOT NULL DEFAULT 100,
    enabled           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (agent_id, skill_id)
);

-- 4. Agent 草稿态 <-> 自定义/内置 Tool 绑定表
CREATE TABLE agent_tool_bindings (
    agent_id                  UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    custom_tool_id            UUID NOT NULL REFERENCES custom_tools(id) ON DELETE CASCADE,
    require_approval_override BOOLEAN,             -- NULL 沿用工具默认设置，否则按 Agent 覆盖
    enabled                   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (agent_id, custom_tool_id)
);

-- 5. Agent 草稿态 <-> MCP Server 绑定表（支持 Tool 级白名单与高危审批标记）
CREATE TABLE agent_mcp_bindings (
    agent_id                UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    mcp_server_id           UUID NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
    allowed_tools           JSONB,                 -- NULL 表示允许该 Server 全部工具；数组如 ["search_docs"] 为白名单
    approval_required_tools JSONB NOT NULL DEFAULT '[]'::jsonb, -- 需 HITL 审批的工具名列表
    enabled                 BOOLEAN NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (agent_id, mcp_server_id)
);

-- 6. Agent 草稿态 <-> 企业知识库绑定表（支持按库覆盖 top_k、检索模式、Rerank 模型与阈值）
CREATE TABLE agent_knowledge_bindings (
    agent_id        UUID NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    kb_id           UUID NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
    top_k           INT NOT NULL DEFAULT 5,
    retrieval_mode  VARCHAR(16) NOT NULL DEFAULT 'hybrid', -- 'hybrid' | 'vector' | 'keyword'
    rerank_model_id UUID REFERENCES model_configs(id) ON DELETE SET NULL,
    score_threshold FLOAT NOT NULL DEFAULT 0.0,
    enabled         BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (agent_id, kb_id)
);
```

---

## 7.5 域 6.5：企业知识库与向量切片（`knowledge` · pgvector）

```sql
CREATE EXTENSION IF NOT EXISTS vector;

-- 1. 知识库主表（支持 global / tenant 双作用域隔离）
CREATE TABLE knowledge_bases (
    id                      UUID PRIMARY KEY,
    scope                   VARCHAR(16) NOT NULL DEFAULT 'tenant' CHECK (scope IN ('global', 'tenant')),
    tenant_id               UUID REFERENCES tenants(id) ON DELETE CASCADE,
    slug                    VARCHAR(128) NOT NULL,
    name                    VARCHAR(128) NOT NULL,
    description             TEXT,
    embedding_model_id      UUID REFERENCES model_configs(id) ON DELETE SET NULL,
    default_rerank_model_id UUID REFERENCES model_configs(id) ON DELETE SET NULL,
    chunk_size              INT NOT NULL DEFAULT 800,
    chunk_overlap           INT NOT NULL DEFAULT 120,
    default_top_k           INT NOT NULL DEFAULT 5,
    default_retrieval_mode  VARCHAR(16) NOT NULL DEFAULT 'hybrid',
    default_score_threshold FLOAT NOT NULL DEFAULT 0.0,
    document_count          INT NOT NULL DEFAULT 0,
    chunk_count             INT NOT NULL DEFAULT 0,
    enabled                 BOOLEAN NOT NULL DEFAULT TRUE,
    created_by              UUID REFERENCES users(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_knowledge_bases_scope CHECK (
        (scope = 'global' AND tenant_id IS NULL) OR (scope = 'tenant' AND tenant_id IS NOT NULL)
    )
);

-- 2. 知识库文档记录表（原件存对象存储，支持随时重新切片与重建向量）
CREATE TABLE knowledge_documents (
    id                 UUID PRIMARY KEY,
    kb_id              UUID NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
    tenant_id          UUID REFERENCES tenants(id) ON DELETE CASCADE,
    filename           VARCHAR(255) NOT NULL,
    file_type          VARCHAR(32) NOT NULL,               -- 'pdf' | 'docx' | 'xlsx' | 'md' | 'txt'
    mime_type          VARCHAR(128) NOT NULL DEFAULT 'application/octet-stream',
    size_bytes         INT NOT NULL DEFAULT 0,
    storage_uri        TEXT NOT NULL,
    content_sha256     VARCHAR(64) NOT NULL,
    status             VARCHAR(24) NOT NULL DEFAULT 'pending', -- 'pending' | 'processing' | 'ready' | 'failed'
    error_message      TEXT,
    chunk_count        INT NOT NULL DEFAULT 0,
    char_count         INT NOT NULL DEFAULT 0,
    embedding_model_id UUID,
    metadata           JSONB NOT NULL DEFAULT '{}'::jsonb, -- {pages, sheets, vector_indexed, embedding_dim, embedding_model}
    created_by         UUID REFERENCES users(id),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_kb_docs_kb_time ON knowledge_documents (kb_id, created_at);

-- 3. 文档切片与 pgvector 向量表（支持多维度异构模型，按 embedding_dim 过滤防混维）
CREATE TABLE knowledge_chunks (
    id             UUID PRIMARY KEY,
    kb_id          UUID NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
    document_id    UUID NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
    chunk_index    INT NOT NULL,
    content        TEXT NOT NULL,
    char_count     INT NOT NULL DEFAULT 0,
    token_estimate INT NOT NULL DEFAULT 0,
    embedding      vector,                                 -- PostgreSQL pgvector (SQLite 测试降级为 JSON)
    embedding_dim  INT,
    metadata       JSONB NOT NULL DEFAULT '{}'::jsonb,     -- {filename, file_type, page, sheet, section, start_char, end_char}
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_kb_chunks_kb_doc_idx ON knowledge_chunks (kb_id, document_id, chunk_index);
```

---

## 8. 域 7：运行时会话与沙箱生命周期（`runtime` & `sandbox`）

```sql
-- 1. 会话线程表
CREATE TABLE threads (
    id           UUID PRIMARY KEY,
    tenant_id    UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id      UUID REFERENCES users(id),
    agent_id     UUID NOT NULL REFERENCES agents(id),
    title        VARCHAR(255),
    channel_type VARCHAR(24) NOT NULL DEFAULT 'web', -- 'web' | 'api' | 'cron' | 'handoff' | 'im'
    metadata     JSONB NOT NULL DEFAULT '{}'::jsonb,
    status       VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_threads_tenant_user ON threads (tenant_id, user_id, updated_at DESC);

-- 2. 会话消息持久化表（支撑对话工作台多轮历史还原、折叠工具步骤与一键跳 Trace）
CREATE TABLE thread_messages (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    thread_id   UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    role        VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant')),
    content     TEXT NOT NULL DEFAULT '',
    steps       JSONB NOT NULL DEFAULT '[]'::jsonb, -- 记录 tool / skill / subagent / approval 折叠过程事件
    artifacts   JSONB NOT NULL DEFAULT '[]'::jsonb, -- 记录本轮回复通过 publish_artifact 归档的产物元数据
    trace_id    UUID,                               -- 关联本次回复对应的 Trace ID
    usage       JSONB NOT NULL DEFAULT '{}'::jsonb, -- {input_tokens, output_tokens}
    latency_ms  INT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_thread_messages_thread_time ON thread_messages (thread_id, created_at ASC);

-- 2.1 沙箱产物归档表（Agent 调用 publish_artifact 持久化到对象存储，脱离沙箱 TTL 限制）
CREATE TABLE artifacts (
    id          UUID PRIMARY KEY,
    tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    thread_id   UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    run_id      UUID,
    trace_id    UUID,
    filename    VARCHAR(255) NOT NULL,
    mime_type   VARCHAR(128) NOT NULL DEFAULT 'application/octet-stream',
    size_bytes  INT NOT NULL DEFAULT 0,
    storage_uri TEXT NOT NULL,
    description TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_artifacts_thread_time ON artifacts (thread_id, created_at ASC);

-- 3. 单次 Agent 执行记录（支持追踪版本、多 Agent Handoff 与 HITL 挂起）
CREATE TABLE agent_runs (
    id               UUID PRIMARY KEY,
    tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    thread_id        UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    agent_id         UUID NOT NULL REFERENCES agents(id),
    agent_version_id UUID REFERENCES agent_versions(id), -- NULL 表示在 Studio 调试草稿；非空表示执行已发布快照
    user_id          UUID REFERENCES users(id),
    trace_id         UUID NOT NULL,                      -- 本次 Run 对应的 Trace ID
    root_trace_id    UUID NOT NULL,                      -- 多 Agent Handoff 串联时的根 Trace ID
    trigger_type     VARCHAR(24) NOT NULL DEFAULT 'user', -- 'user' | 'api' | 'cron' | 'heartbeat' | 'handoff'
    harness_type     VARCHAR(32) NOT NULL,
    status           VARCHAR(24) NOT NULL CHECK (status IN ('queued', 'running', 'waiting_approval', 'completed', 'failed', 'cancelled')),
    input_preview    TEXT,
    error_message    TEXT,
    metadata         JSONB NOT NULL DEFAULT '{}'::jsonb, -- 存储运行覆盖参数、assistant_message_id、pending_interrupt 与 approval_history
    started_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at     TIMESTAMPTZ
);
CREATE INDEX idx_runs_tenant_time ON agent_runs (tenant_id, started_at DESC);
CREATE INDEX idx_runs_thread ON agent_runs (thread_id, started_at DESC);

-- 3. Sandbox 会话追踪表（同时适配本地 Docker 与 GKE Agent Sandbox）
CREATE TABLE sandbox_sessions (
    id             UUID PRIMARY KEY,
    tenant_id      UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    thread_id      UUID NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    provider       VARCHAR(32) NOT NULL CHECK (provider IN ('docker', 'gke_agent_sandbox')),
    external_ref   VARCHAR(255) NOT NULL,          -- Docker Container ID 或 GKE SandboxClaim 名称
    k8s_namespace  VARCHAR(128),                   -- GKE 场景下的命名空间
    endpoint_url   TEXT,                           -- 沙箱内部执行代理地址
    status         VARCHAR(16) NOT NULL CHECK (status IN ('creating', 'ready', 'destroying', 'destroyed', 'failed')),
    ttl_seconds    INT NOT NULL DEFAULT 900,       -- 空闲自动回收 TTL
    last_active_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    destroyed_at   TIMESTAMPTZ
);
CREATE INDEX idx_sandbox_active ON sandbox_sessions (status, last_active_at) WHERE status IN ('creating', 'ready');
CREATE INDEX idx_sandbox_thread ON sandbox_sessions (thread_id) WHERE status = 'ready';
```

---

## 9. 域 8：类 Langfuse 全链路可观测（`observability`）

> 采用 **按月分区 + 大 Payload 卸载至对象存储**（超过 64KB 的 Prompt 或 Tool 输出存 MinIO/GCS，表内保留预览与 `payload_oss_uri`），确保 PostgreSQL 长期高速查询。

```sql
-- 1. Trace 主表（按月分区）
CREATE TABLE traces (
    id                  UUID NOT NULL,
    tenant_id           UUID NOT NULL,
    root_trace_id       UUID NOT NULL,
    agent_id            UUID,
    agent_version_id    UUID,                          -- 关联具体发布版本，支持 v1 vs v2 效果/耗时/成本对比
    thread_id           UUID,
    run_id              UUID,
    user_id             UUID,
    harness_type        VARCHAR(32) NOT NULL,
    name                VARCHAR(255) NOT NULL,
    status              VARCHAR(16) NOT NULL CHECK (status IN ('running', 'ok', 'error', 'interrupted')),
    input_preview       TEXT,
    output_preview      TEXT,
    total_input_tokens  INT NOT NULL DEFAULT 0,
    total_output_tokens INT NOT NULL DEFAULT 0,
    total_cost_usd      NUMERIC(14, 8) NOT NULL DEFAULT 0,
    latency_ms          INT,
    tags                JSONB NOT NULL DEFAULT '[]'::jsonb,
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    started_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at            TIMESTAMPTZ,
    PRIMARY KEY (id, started_at)
) PARTITION BY RANGE (started_at);

CREATE INDEX idx_traces_tenant_time ON traces (tenant_id, started_at DESC);
CREATE INDEX idx_traces_agent_time ON traces (tenant_id, agent_id, started_at DESC);
CREATE INDEX idx_traces_root ON traces (root_trace_id);

-- 2. Span 树明细表（对齐 OTel GenAI 语义，按月分区）
CREATE TABLE spans (
    id              UUID NOT NULL,
    trace_id        UUID NOT NULL,
    tenant_id       UUID NOT NULL,
    parent_span_id  UUID,                          -- 构建 Loop 树形结构与瀑布流
    span_type       VARCHAR(24) NOT NULL CHECK (span_type IN (
                        'agent_loop', 'llm_generation', 'tool_call',
                        'mcp_call', 'skill_load', 'sandbox_exec', 'subagent'
                    )),
    name            VARCHAR(255) NOT NULL,         -- 如模型名、工具名、Skill名、Subagent名
    status          VARCHAR(16) NOT NULL CHECK (status IN ('running', 'ok', 'error', 'interrupted')),
    model_name      VARCHAR(128),
    input_payload   JSONB,                         -- <= 64KB 直接存内联 JSONB
    output_payload  JSONB,
    payload_oss_uri TEXT,                          -- > 64KB 时卸载到对象存储
    input_tokens    INT DEFAULT 0,
    output_tokens   INT DEFAULT 0,
    cost_usd        NUMERIC(14, 8) DEFAULT 0,
    latency_ms      INT,
    error_detail    JSONB,
    attributes      JSONB NOT NULL DEFAULT '{}'::jsonb, -- OTel 扩展属性（如 mcp_server, tool_type, sandbox_id）
    started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at        TIMESTAMPTZ,
    PRIMARY KEY (id, started_at)
) PARTITION BY RANGE (started_at);

CREATE INDEX idx_spans_trace ON spans (trace_id, started_at ASC);
CREATE INDEX idx_spans_tenant_type ON spans (tenant_id, span_type, started_at DESC);
```

---

## 10. Phase 2 / Phase 3 扩展表预留（暂不建表，接口已对齐）

以下能力均可通过**增量表外挂**实现，无需修改上述一期任何核心表结构：

* **数字员工自动任务与交接（`automation`）**：
  * `automation_jobs`：`tenant_id`, `agent_id`, `trigger_type ('cron' | 'heartbeat' | 'webhook')`, `cron_expr`, `handoff_target_agent_id`, `handoff_condition JSONB`, `enabled`。
  * 触发时直接创建 `agent_runs` 记录，复用相同的 `root_trace_id` 串联整条交接链路。
* **人工审批闸门（HITL）**：
  * `approval_requests`：`tenant_id`, `run_id`, `thread_id`, `tool_name`, `tool_args JSONB`, `status ('pending' | 'approved' | 'rejected')`, `reviewer_id`, `reviewed_at`。
  * 审批通过后调用 `AgentHarness.resume_run(thread_id, decision)` 唤醒 LangGraph Checkpointer 继续执行。
* **长期记忆与知识库（`memory` & `rag`，启用 `pgvector`）**：
  * `memory_items`：`tenant_id`, `agent_id`, `user_id`, `scope ('agent' | 'user' | 'tenant')`, `content TEXT`, `embedding VECTOR(1536)`（HNSW 索引）。
  * `knowledge_bases` / `knowledge_chunks`：企业文档分片与向量检索。
