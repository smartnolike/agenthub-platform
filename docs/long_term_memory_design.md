# AgentHub Platform — Agent 长期记忆（Long-Term Memory）设计方案（RFC）

> **文档状态**：设计草案（未实施）。  
> **说明**：本文档用于沉淀 AgentHub Platform 长期记忆模块的架构、数据模型、双轨写入/召回机制、API 契约与前端交互方案；待正式立项实施后，再同步合并至 `architecture_design.md`、`database_schema_design.md` 与 `api_and_spi_design.md`。

---

## 1. 定位与边界：长期记忆 vs 短期会话 vs 企业知识库

| 维度 | 短期记忆（Thread History） | 企业知识库（RAG） | 长期记忆（Long-Term Memory） |
| :--- | :--- | :--- | :--- |
| **本质** | 当前会话的完整多轮消息（已有 `thread_messages` + Checkpointer） | 静态、结构化/非结构化的企业文档与制度（已有 `knowledge_bases`） | **动态、跨会话演化**的个人偏好、用户背景事实与 Agent 业务经验 |
| **生命周期** | 单次会话内有效 | 长期只读（版本化上传/重建） | 跨所有会话持续沉淀、更新、合并与遗忘 |
| **数据归属** | 绑定 `(tenant_id, thread_id)` | 绑定 `global` 或 `tenant_id` | 严格绑定 `tenant_id`，细分到 `user_id` 和/或 `agent_id` |
| **维护主体** | 系统自动持久化 | 管理员 / 开发者维护 | Agent 主动工具 + 后台异步提炼 + 用户随时查看/编辑/删除 |

---

## 2. 记忆作用域（Scope）与多租户隔离模型

在企业多租户场景下，长期记忆必须**绝对按 `tenant_id` 强隔离**（同一用户在租户 A 的记忆绝不可泄漏到租户 B），并按业务颗粒度分为三层：

1. **用户全局画像记忆（`scope = "user_global"`）**
   - 键：`(tenant_id, user_id, agent_id = NULL)`
   - 适用：跨所有 Agent 通用的个人背景与表达偏好（如 *“我是风控部 Java 架构师”*、*“结论优先用表格”*、*“回复尽量简明”*）。
2. **用户 × Agent 专属记忆（`scope = "user_agent"`，推荐默认）**
   - 键：`(tenant_id, user_id, agent_id)`
   - 适用：用户在某个特定业务 Agent 中的上下文与习惯（如在「代码审查助手」中偏好 Kotlin，在「周报助手」中固定汇报给某位主管），避免不同业务 Agent 之间记忆串扰。
3. **Agent 级公共经验记忆（`scope = "agent_shared"`，可选高阶能力）**
   - 键：`(tenant_id, agent_id, user_id = NULL)`
   - 适用：数字员工在服务团队过程中沉淀的公共避坑经验（如 *“ERP 报销接口每周五 18:00 维护，需提醒员工提前提交”*）。
   - **权限红线**：默认仅允许 `developer` / `tenant_admin` 审核或手动写入，避免普通成员的私人对话污染全团队共享记忆。

> **延伸能力（可选）— 会话滚动摘要（Session Summary）**：当单次会话超过 `N` 轮（如 20 轮）或上下文 Token 接近阈值时，后台将早期轮次压缩为摘要存入 `threads.summary`，控制单轮 Prompt 成本。

---

## 3. 核心数据模型设计（复用 PostgreSQL 16 + `pgvector`）

零新增外部中间件，直接复用现有 `VectorType()`（PostgreSQL `pgvector` + SQLite JSON 兜底）：

### 3.1 `agent_memories` 表
```sql
CREATE TABLE agent_memories (
    id                  UUID PRIMARY KEY,
    tenant_id           UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    scope               VARCHAR(24) NOT NULL,          -- 'user_global' | 'user_agent' | 'agent_shared'
    user_id             UUID NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id            UUID NULL REFERENCES agents(id) ON DELETE CASCADE,

    category            VARCHAR(32) NOT NULL DEFAULT 'fact',  -- 'preference' | 'fact' | 'profile' | 'episodic' | 'instruction'
    content             TEXT NOT NULL,                 -- 提炼后的原子记忆条目（简洁陈述句）
    embedding           VECTOR NULL,                   -- 复用 VectorType()，可选向量
    embedding_dim       INTEGER NULL,
    embedding_model_id  UUID NULL REFERENCES model_configs(id) ON DELETE SET NULL,

    importance          FLOAT NOT NULL DEFAULT 0.5,    -- 0.0 ~ 1.0，重要度权重
    access_count        INTEGER NOT NULL DEFAULT 0,    -- 被召回命中次数
    last_accessed_at    TIMESTAMPTZ NULL,              -- 最近一次召回时间（用于时间衰减与冷热清理）

    source              VARCHAR(24) NOT NULL DEFAULT 'auto',  -- 'auto' | 'tool' | 'manual'
    source_thread_id    UUID NULL REFERENCES threads(id) ON DELETE SET NULL,
    source_trace_id     UUID NULL,
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    enabled             BOOLEAN NOT NULL DEFAULT TRUE, -- 软删除 / 停用标记

    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT chk_agent_memories_scope CHECK (
        (scope = 'user_global'  AND user_id IS NOT NULL AND agent_id IS NULL) OR
        (scope = 'user_agent'   AND user_id IS NOT NULL AND agent_id IS NOT NULL) OR
        (scope = 'agent_shared' AND user_id IS NULL     AND agent_id IS NOT NULL)
    )
);

CREATE INDEX idx_memories_tenant_user_agent
    ON agent_memories (tenant_id, user_id, agent_id, enabled, updated_at DESC);
CREATE INDEX idx_memories_tenant_agent_shared
    ON agent_memories (tenant_id, agent_id, scope, enabled);
```

### 3.2 Agent 编排配置与版本快照扩展
在 `agents` 表（或 `agents.harness_config["memory"]`）以及 `agent_versions.memory_snapshot` 中记录配置：
```json
{
  "enabled": true,
  "mode": "hybrid",                     // "tool_only" | "auto_extract" | "hybrid"
  "read_scopes": ["user_agent", "user_global"],
  "write_scope": "user_agent",
  "embedding_model_id": "uuid-or-null", // 可选；为空时自动降级关键词 + 最近高频召回
  "extractor_model_id": "uuid-or-null", // 后台提炼专用轻量模型；为空时复用 Agent 主模型
  "recall_top_k": 6,                    // 每轮最多注入多少条记忆
  "max_memories_per_user": 200,         // 单用户单作用域条数上限（防膨胀）
  "auto_inject": true                   // 是否在每轮对话前自动注入 <user_memories>
}
```

---

## 4. 核心机制：双轨写入 + 冲突消解 + 自动召回

### 4.1 写入轨道 A：主动工具记忆（Agent-Driven，零额外 LLM 调用）
当 Agent 启用了长期记忆且 `mode ∈ {"tool_only", "hybrid"}`，`DeepAgentsHarness` 自动注入三个内置工具：
- `save_memory(content: str, category: str = "preference", importance: float = 0.7)`：当用户明确说“记住……”或 Agent 识别到关键偏好/事实时主动写入；写入前做简单近似去重。
- `search_memory(query: str, top_k: int = 5)`：按需深挖历史记忆细节。
- `forget_memory(memory_id_or_query: str)`：当用户说“忘掉我之前说的……”时删除/停用对应记忆。

### 4.2 写入轨道 B：后台异步提炼与冲突合并（Background Extraction，类 Mem0）
当 `mode ∈ {"auto_extract", "hybrid"}` 且一次 `run.completed` 成功结束时，通过独立后台任务（类似知识库的异步调度器 + 独立 DB Session）执行：

```mermaid
flowchart LR
    A["对话轮次结束<br/>(user_msg + assistant_msg)"] --> B["规则预过滤<br/>(过短/纯寒暄直接跳过)"]
    B --> C["轻量 LLM 抽取候选原子事实<br/>(JSON 数组)"]
    C --> D{"候选为空?"}
    D -- 是 --> E["NOOP 结束"]
    D -- 否 --> F["对每条候选做向量/关键词检索<br/>召回已有 Top-3 相似旧记忆"]
    F --> G["LLM 冲突消解决策<br/>ADD / UPDATE / DELETE / NOOP"]
    G --> H["写入 / 更新 agent_memories<br/>记录 UsageLedger 费用"]
```

- **去重与冲突消解（Consolidation）**：
  - `ADD`：全新事实，计算 Embedding 后入库。
  - `UPDATE`：与旧记忆冲突或补充（例如旧记忆“我在北京工作” → 新事实“我下个月调去深圳”），直接原地更新旧记忆 `content`、重算 Embedding 并刷新 `updated_at`，避免同时存在两条矛盾记忆。
  - `DELETE`：用户明确否定旧事实，软删除旧记忆。
  - `NOOP`：已存在等价记忆或无长期价值（如“谢谢”、“今天天气真好”），跳过写入。
- **成本控制**：
  - 优先使用低成本小模型（如 `gpt-4o-mini` / `gemini-2.5-flash` / 本地小模型）作为 `extractor_model_id`。
  - 前置规则过滤（消息过短、纯工具报错、dry-run 调试等直接跳过）。
  - 执行前校验租户月度配额 `check_and_enforce_quota`，抽取与 Embedding Token 全部记入 `UsageLedger`。

### 4.3 召回与注入（Pre-Run Hook）
每轮对话开始前，若 `auto_inject == true`：
1. **混合召回**：
   - 有 `embedding_model_id` 时：复用现有 `embed_texts_with_model` 计算 Query 向量，在 `agent_memories` 中按 `(tenant_id, scope, user_id, agent_id, enabled=True)` 做余弦相似度召回 + 关键词匹配，RRF 融合。
   - 无 `embedding_model_id` 时：自动降级为关键词匹配 + 按 `importance` 与 `updated_at` 排序的最近高优记忆。
2. **综合重排打分**：
   $$\text{final\_score} = 0.65 \cdot \text{relevance} + 0.20 \cdot \text{recency\_decay} + 0.15 \cdot \text{importance}$$
   其中 $\text{recency\_decay} = \exp(-\Delta t_{\text{days}} / 30)$，让近期高频记忆自然靠前。
3. **System Prompt 注入**：取 Top-K（默认 6 条，总字符预算 ≤ 2,000 chars）拼入 System Prompt：
   ```xml
   <user_memories>
   The following are persistent memories about the current user from previous conversations.
   Use them naturally when relevant without explicitly announcing "according to my memory" unless asked:
   - [preference] 输出方案时偏好先给结论表格，再展开细节
   - [profile] 所在部门为风险控制部，主力技术栈为 Java / PostgreSQL
   </user_memories>
   ```
4. **更新访问统计 & 写 Trace**：异步递增命中记忆的 `access_count` 与 `last_accessed_at`，并在当前 Trace 下写入一个 `memory_recall` Span（记录召回条数、模式、耗时与命中摘要）。

---

## 5. API 契约草案（`modules/memory`）

| Method | Endpoint | 说明 | 权限 |
| :--- | :--- | :--- | :--- |
| `GET` | `/memories?scope=...&agent_id=...&q=...&offset=0&limit=50` | 查询当前用户在当前租户下的长期记忆列表（支持搜索、按作用域/Agent 筛选与分页） | `member`+（仅限本人；`agent_shared` 仅 `developer`+ 可写） |
| `POST` | `/memories` | 手动新增一条记忆（自动可选计算 Embedding） | `member`+ |
| `PATCH` | `/memories/{memory_id}` | 手动编辑记忆内容、分类或重要度（内容变更自动重算 Embedding） | `member`+（仅本人） |
| `DELETE` | `/memories/{memory_id}` | 删除单条记忆（软删除或硬删除） | `member`+（仅本人） |
| `DELETE` | `/memories?scope=...&agent_id=...` | 一键清空当前用户在指定作用域/Agent 下的全部记忆 | `member`+（仅本人） |
| `POST` | `/memories/search` | 调试/测试记忆召回效果（返回得分拆解与耗时） | `member`+ |

---

## 6. 前端交互设计

1. **Agent 编排页（`AgentsPanel.tsx`）**：
   - 在编排表单中新增「长期记忆」配置区块：开关、模式选择（仅主动工具 / 主动 + 后台自动提炼）、作用域选择、Embedding 模型与可选提炼小模型下拉框、Top-K 滑块。
2. **对话工作台（`ChatPanel.tsx`）**：
   - 当当前 Agent 开启长期记忆时，聊天顶栏右侧显示「记忆（N）」按钮。
   - 点击打开右侧 **「记忆管理」抽屉**：支持查看已记住的所有条目（带分类标签与来源标注：自动提炼 / Agent 记录 / 手动添加）、关键字搜索、手动新增、原地编辑、单条删除、一键清空。
   - 聊天流中若 Agent 调用了 `save_memory` / `forget_memory`，在折叠步骤胶囊中轻量展示“已记住新偏好”提示。
3. **Trace 详情页（`TracesPanel.tsx`）**：
   - 支持渲染 `memory_recall` 与 `memory_write` Span，完整透视本轮注入了哪些记忆及其相关性分数。

---

## 7. 企业合规与安全护栏

- **隐私与可控权**：用户可随时查看、修改、清空自己的全部记忆；支持在对话页提供「本次对话不写入记忆（临时无痕模式）」开关。
- **防 Prompt 注入**：注入 `<user_memories>` 时明确限定其为“参考用户事实”，不得覆盖系统指令与安全策略；后台提炼 Prompt 显式忽略试图修改系统行为的指令类文本。
- **容量治理**：强制 `max_memories_per_user` 上限（如 200 条），超出后自动按最低 `importance × recency` 淘汰冷记忆。

---

## 8. 推荐分阶段落地路径 & 下次待拍板项

- **Phase 2.5-A（V1 精简高价值版）**：
  - `agent_memories` 数据表 + Alembic 幂等迁移
  - Agent 编排配置开关 + 主动工具（`save_memory` / `search_memory` / `forget_memory`）
  - Pre-Run 混合召回与 `<user_memories>` 注入 + `memory_recall` Trace Span
  - 对话工作台「记忆管理」抽屉（查看 / 新增 / 编辑 / 删除 / 清空）
- **Phase 2.5-B（V2 自动提炼与高级治理）**：
  - 对话结束后异步 LLM 提炼 + `ADD / UPDATE / DELETE / NOOP` 冲突合并
  - `agent_shared` 团队经验记忆审批流
  - 超长会话自动滚动摘要（Session Summary）

### 下次启动前需确认的 3 个决策点
1. **首期直接做 A + B（含后台自动提炼），还是先做 V1（主动工具 + 自动召回 + 管理抽屉）验证效果？**
2. **默认作用域选 `user_agent`（按 Agent 隔离）还是 `user_global`（跨 Agent 共享用户画像）？**
3. **是否需要同时开放 `agent_shared`（团队公共经验记忆），还是先只做个人用户级记忆？**
