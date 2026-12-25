import React, { useEffect, useMemo, useState } from "react";
import { Pencil, Play, Plus, Search, ShieldAlert, Trash2, Wrench } from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { sortSecretsByPreferredCategory } from "../../lib/secrets";

interface ToolsPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
}

export function ToolsPanel({ tenantId, isPlatformAdmin }: ToolsPanelProps) {
  const { tr } = useI18n();
  const [tools, setTools] = useState<any[]>([]);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTool, setEditingTool] = useState<any | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<any | null>(null);

  // Test Modal
  const [testTool, setTestTool] = useState<any | null>(null);
  const [testArgs, setTestArgs] = useState("{}");
  const [testOutput, setTestOutput] = useState("");
  const [testing, setTesting] = useState(false);

  // Form
  const [tScope, setTScope] = useState("tenant");
  const [tName, setTName] = useState("");
  const [tDisplay, setTDisplay] = useState("");
  const [tDesc, setTDesc] = useState("");
  const [tType, setTType] = useState("http_api");
  const [tUrl, setTUrl] = useState("");
  const [tMethod, setTMethod] = useState("POST");
  const [tCode, setTCode] = useState("def run(**kwargs):\n    return {'ok': True, 'args': kwargs}\n");
  const [tSchema, setTSchema] = useState('{"type": "object", "properties": {"query": {"type": "string"}}}');
  const [tSecretId, setTSecretId] = useState("");
  const [tApproval, setTApproval] = useState(false);

  async function loadAll() {
    if (!tenantId) return;
    setError("");
    try {
      const [tRes, sRes] = await Promise.all([apiFetch("/tools"), apiFetch("/secrets")]);
      setTools(tRes.items || []);
      setSecrets(sRes.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    loadAll();
  }, [tenantId]);

  const filteredTools = useMemo(() => {
    const ql = query.trim().toLowerCase();
    return tools.filter((t) => {
      if (typeFilter && t.tool_type !== typeFilter) return false;
      if (!ql) return true;
      return (
        String(t.name || "").toLowerCase().includes(ql) ||
        String(t.display_name || "").toLowerCase().includes(ql) ||
        String(t.description || "").toLowerCase().includes(ql)
      );
    });
  }, [tools, query, typeFilter]);

  const { matched: toolSecrets, others: otherSecrets } = useMemo(
    () => sortSecretsByPreferredCategory(secrets, "tool_auth"),
    [secrets],
  );

  function openCreateModal() {
    setEditingTool(null);
    setTScope("tenant");
    setTName("");
    setTDisplay("");
    setTDesc("");
    setTType("http_api");
    setTUrl("");
    setTMethod("POST");
    setTCode("def run(**kwargs):\n    return {'ok': True, 'args': kwargs}\n");
    setTSchema('{"type": "object", "properties": {"query": {"type": "string"}}}');
    setTSecretId("");
    setTApproval(false);
    setError("");
    setModalOpen(true);
  }

  function openEditModal(tool: any) {
    setEditingTool(tool);
    setTScope(tool.scope || "tenant");
    setTName(tool.name || "");
    setTDisplay(tool.display_name || "");
    setTDesc(tool.description || "");
    setTType(tool.tool_type || "http_api");
    setTUrl(tool.execution_config?.url || "");
    setTMethod(tool.execution_config?.method || "POST");
    setTCode(tool.execution_config?.code || "def run(**kwargs):\n    return {'ok': True, 'args': kwargs}\n");
    setTSchema(JSON.stringify(tool.input_schema || { type: "object", properties: {} }, null, 2));
    setTSecretId(tool.secret_id || "");
    setTApproval(Boolean(tool.require_approval));
    setError("");
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const parsedSchema = JSON.parse(tSchema);
      const execution_config =
        tType === "http_api"
          ? { method: tMethod, url: tUrl.trim(), timeout_ms: 15000 }
          : tType === "sandbox_script"
            ? { language: "python", code: tCode, entrypoint: "run" }
            : {};

      if (editingTool) {
        await apiFetch(`/tools/${editingTool.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: tName.trim(),
            display_name: tDisplay.trim() || tName.trim(),
            description: tDesc.trim(),
            tool_type: tType,
            input_schema: parsedSchema,
            execution_config,
            secret_id: tSecretId || null,
            require_approval: tApproval,
          }),
        });
        setNotice(tr(`工具「${tDisplay.trim() || tName.trim()}」已更新`, `Tool "${tDisplay.trim() || tName.trim()}" updated`));
      } else {
        await apiFetch("/tools", {
          method: "POST",
          body: JSON.stringify({
            scope: tScope,
            name: tName.trim(),
            display_name: tDisplay.trim() || tName.trim(),
            description: tDesc.trim(),
            tool_type: tType,
            input_schema: parsedSchema,
            execution_config,
            secret_id: tSecretId || null,
            require_approval: tApproval,
          }),
        });
        setNotice(tr(`自定义 Tool「${tName.trim()}」创建成功`, `Custom Tool "${tName.trim()}" created`));
      }
      setModalOpen(false);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRunTest(e: React.FormEvent) {
    e.preventDefault();
    if (!testTool) return;
    setTesting(true);
    setTestOutput("");
    try {
      const args = JSON.parse(testArgs || "{}");
      const res = await apiFetch(`/tools/${testTool.id}/test`, {
        method: "POST",
        body: JSON.stringify({ arguments: args }),
      });
      setTestOutput(JSON.stringify(res, null, 2));
    } catch (err: any) {
      setTestOutput(`ERROR: ${err.message}`);
    } finally {
      setTesting(false);
    }
  }

  async function executeDelete() {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    setError("");
    try {
      await apiFetch(`/tools/${target.id}`, { method: "DELETE" });
      setNotice(tr(`工具「${target.display_name || target.name}」已删除`, `Tool "${target.display_name || target.name}" deleted`));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-amber-500/25 to-orange-500/25 border border-amber-500/30 flex items-center justify-center text-amber-300">
              <Wrench className="w-4 h-4" />
            </span>
            {tr("自定义 Tools", "Custom Tools")}
          </h2>
          <p className="text-xs text-zinc-400 mt-1">
            {tr(
              "定义租户或全局可复用的 HTTP API / 沙盒脚本工具，支持入参 Schema 校验、在线测试与默认人工审批拦截。",
              "Define reusable tenant or global HTTP API and sandbox script tools with JSON Schema validation, live testing, and HITL approval.",
            )}
          </p>
        </div>

        <button
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-medium px-3.5 py-2 rounded-xl transition shadow-md shadow-indigo-600/20"
        >
          <Plus className="w-3.5 h-3.5" /> {tr("新建自定义 Tool", "New Custom Tool")}
        </button>
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800/80 rounded-xl p-3">{error}</div>
      )}
      <Toast message={notice} onClose={() => setNotice("")} />

      {/* Search & Filter */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-xl pl-8 pr-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
            placeholder={tr("搜索工具名称、标识或说明...", "Search tool name, identifier, or description...")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select
          className="bg-zinc-900/90 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-zinc-200"
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
        >
          <option value="">{tr("全部类型", "All Types")}</option>
          <option value="http_api">HTTP API</option>
          <option value="sandbox_script">{tr("沙盒脚本 (sandbox_script)", "Sandbox Script (sandbox_script)")}</option>
        </select>
      </div>

      {/* Tools Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {filteredTools.map((t) => {
          const canMutate = t.scope === "tenant" || isPlatformAdmin;
          const propKeys = Object.keys(t.input_schema?.properties || {});
          return (
            <div
              key={t.id}
              className="bg-zinc-900/75 border border-zinc-800/90 hover:border-indigo-500/40 rounded-2xl p-4 flex flex-col justify-between gap-3 transition"
            >
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold text-white truncate">{t.display_name}</span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                        {t.tool_type}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-400">
                        {t.scope}
                      </span>
                      {t.require_approval && (
                        <span className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                          <ShieldAlert className="w-3 h-3" /> {tr("需人工审批", "HITL Approval")}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-zinc-500 mt-0.5">{t.name}</div>
                  </div>
                </div>

                <p className="text-xs text-zinc-400 line-clamp-2">{t.description}</p>

                {t.tool_type === "http_api" && t.execution_config?.url && (
                  <div className="text-[11px] font-mono bg-zinc-950/70 border border-zinc-800/80 rounded-lg px-2.5 py-1.5 text-zinc-400 truncate">
                    <span className="text-amber-400 mr-1.5">{t.execution_config.method || "POST"}</span>
                    {t.execution_config.url}
                  </div>
                )}

                {propKeys.length > 0 && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {propKeys.map((k) => (
                      <span
                        key={k}
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-400"
                      >
                        {k}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between gap-2">
                <button
                  onClick={() => {
                    setTestTool(t);
                    setTestArgs("{}");
                    setTestOutput("");
                  }}
                  className="inline-flex items-center gap-1 text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-200 px-3 py-1.5 rounded-lg transition"
                >
                  <Play className="w-3 h-3 text-emerald-400" /> {tr("在线测试", "Test Tool")}
                </button>

                {canMutate && (
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => openEditModal(t)}
                      className="inline-flex items-center gap-1 text-xs bg-zinc-800 hover:bg-indigo-600 text-zinc-200 hover:text-white px-2.5 py-1.5 rounded-lg transition"
                    >
                      <Pencil className="w-3 h-3" /> {tr("编辑", "Edit")}
                    </button>
                    <button
                      onClick={() => setConfirmDelete(t)}
                      className="text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg transition"
                      title={tr("删除工具", "Delete tool")}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {filteredTools.length === 0 && (
          <div className="col-span-full bg-zinc-900/40 border border-dashed border-zinc-800 rounded-2xl p-12 text-center space-y-2">
            <Wrench className="w-8 h-8 text-zinc-600 mx-auto" />
            <div className="text-sm text-zinc-300 font-medium">{tr("暂无匹配的自定义 Tool", "No matching custom tools")}</div>
            <div className="text-xs text-zinc-500">
              {tr("点击右上角创建 HTTP API 工具或沙盒 Python 脚本工具。", "Click New Custom Tool above to create an HTTP API or sandbox Python script tool.")}
            </div>
          </div>
        )}
      </div>

      {/* Create / Edit Tool Modal */}
      <Modal
        open={modalOpen}
        title={editingTool ? tr(`编辑 Tool — ${editingTool.display_name}`, `Edit Tool — ${editingTool.display_name}`) : tr("新建自定义 Tool", "New Custom Tool")}
        subtitle={tr(
          "支持 HTTP API 回调（带 SSRF 防护与 Vault 鉴权）及沙盒隔离脚本工具",
          "Supports HTTP API callbacks (with SSRF guard & Vault auth) and isolated sandbox scripts",
        )}
        maxWidth="max-w-2xl"
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setModalOpen(false);
        }}
      >
        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("函数名 (LLM 可见)", "Function Name (Visible to LLM)")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                placeholder="query_crm_customer"
                value={tName}
                onChange={(e) => setTName(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("展示名称", "Display Name")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                placeholder={tr("查询 CRM 客户信息", "Query CRM Customer")}
                value={tDisplay}
                onChange={(e) => setTDisplay(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">
              {tr("工具描述（供大模型理解何时调用）", "Tool Description (Guides LLM on when to invoke)")}
            </label>
            <input
              required
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
              placeholder={tr("根据客户编号查询 CRM 中的企业档案与合同状态", "Look up customer profile and contract status in CRM by customer ID")}
              value={tDesc}
              onChange={(e) => setTDesc(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("执行类型", "Execution Type")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                value={tType}
                onChange={(e) => setTType(e.target.value)}
              >
                <option value="http_api">HTTP API</option>
                <option value="sandbox_script">{tr("沙盒脚本 (sandbox_script)", "Sandbox Script (sandbox_script)")}</option>
              </select>
            </div>
            {!editingTool && isPlatformAdmin && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
                <select
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                  value={tScope}
                  onChange={(e) => setTScope(e.target.value)}
                >
                  <option value="tenant">{tr("租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                  <option value="global">{tr("全局共享 (global)", "Global Shared (global)")}</option>
                </select>
              </div>
            )}
          </div>

          {tType === "http_api" && (
            <>
              <div className="grid grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Method</label>
                  <select
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                    value={tMethod}
                    onChange={(e) => setTMethod(e.target.value)}
                  >
                    <option value="GET">GET</option>
                    <option value="POST">POST</option>
                    <option value="PUT">PUT</option>
                    <option value="DELETE">DELETE</option>
                  </select>
                </div>
                <div className="col-span-3">
                  <label className="block text-xs text-zinc-400 mb-1">
                    {tr('请求 URL（支持 {param} 路径模板）', 'Endpoint URL (Supports {param} path templates)')}
                  </label>
                  <input
                    required
                    type="url"
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                    placeholder="https://api.example.com/v1/customers/{customer_id}"
                    value={tUrl}
                    onChange={(e) => setTUrl(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  {tr("鉴权凭据（Vault，优先显示 Tool 鉴权类）", "Auth Secret (Vault, Tool Auth prioritized)")}
                </label>
                <select
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                  value={tSecretId}
                  onChange={(e) => setTSecretId(e.target.value)}
                >
                  <option value="">{tr("无需鉴权凭据", "No authentication secret")}</option>
                  {toolSecrets.length > 0 && (
                    <optgroup label={tr("推荐：Tool 鉴权凭据", "Recommended: Tool Auth")}>
                      {toolSecrets.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.scope})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {otherSecrets.length > 0 && (
                    <optgroup label={tr("其他分类凭据", "Other Categories")}>
                      {otherSecrets.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.scope} · {s.category})
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </div>
            </>
          )}

          {tType === "sandbox_script" && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {tr("Python 脚本（需定义 `run(**kwargs)`）", "Python Script (Must define `run(**kwargs)`)")}
              </label>
              <textarea
                rows={5}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono text-white"
                value={tCode}
                onChange={(e) => setTCode(e.target.value)}
              />
            </div>
          )}

          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("入参 JSON Schema", "Input JSON Schema")}</label>
            <textarea
              rows={4}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono text-white"
              value={tSchema}
              onChange={(e) => setTSchema(e.target.value)}
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-amber-300 cursor-pointer">
            <input
              type="checkbox"
              checked={tApproval}
              onChange={(e) => setTApproval(e.target.checked)}
              className="rounded border-zinc-600"
            />
            {tr(
              "默认高危操作：执行前触发人工审批拦截（HITL，可在 Agent 编排中按需覆盖）",
              "High-risk by default: require human approval (HITL) before execution (can be overridden per agent)",
            )}
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="px-4 py-2 text-xs rounded-lg bg-zinc-800 text-zinc-200"
            >
              {tr("取消", "Cancel")}
            </button>
            <button
              disabled={submitting}
              type="submit"
              className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50"
            >
              {submitting ? tr("保存中...", "Saving...") : editingTool ? tr("保存修改", "Save Changes") : tr("创建 Tool", "Create Tool")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Online Test Modal */}
      <Modal
        open={Boolean(testTool)}
        title={tr(`在线测试 — ${testTool?.display_name || ""}`, `Test Tool — ${testTool?.display_name || ""}`)}
        subtitle={`POST /api/v1/tools/${testTool?.id || ""}/test`}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setTestTool(null);
        }}
      >
        <form onSubmit={handleRunTest} className="space-y-3">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("测试入参 (JSON)", "Test Arguments (JSON)")}</label>
            <textarea
              rows={4}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono text-white"
              value={testArgs}
              onChange={(e) => setTestArgs(e.target.value)}
            />
          </div>
          <div className="flex justify-end">
            <button
              disabled={testing}
              type="submit"
              className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium px-4 py-2 rounded-lg"
            >
              <Play className="w-3.5 h-3.5" /> {testing ? tr("执行中...", "Running...") : tr("发起调用", "Execute")}
            </button>
          </div>
          {testOutput && (
            <pre className="bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-[11px] font-mono text-zinc-300 overflow-x-auto max-h-60 whitespace-pre-wrap">
              {testOutput}
            </pre>
          )}
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title={tr("确认删除自定义 Tool？", "Delete Custom Tool?")}
        description={tr(
          `将停用「${confirmDelete?.display_name || confirmDelete?.name}」，已挂载该工具的 Agent 将不再调用它。`,
          `This will disable "${confirmDelete?.display_name || confirmDelete?.name}". Bound agents will no longer invoke it.`,
        )}
        confirmText={tr("确认删除", "Delete")}
        onConfirm={executeDelete}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}
