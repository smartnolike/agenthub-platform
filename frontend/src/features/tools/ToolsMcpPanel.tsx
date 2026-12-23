import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Play, Plus, RefreshCw, Server, ShieldAlert, Trash2, Wrench } from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch } from "../../lib/api";

interface ToolsMcpPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
}

export function ToolsMcpPanel({ tenantId, isPlatformAdmin }: ToolsMcpPanelProps) {
  const [tools, setTools] = useState<any[]>([]);
  const [mcps, setMcps] = useState<any[]>([]);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const [subTab, setSubTab] = useState<"tools" | "mcp">("tools");
  const [expandedMcpId, setExpandedMcpId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ kind: "tool" | "mcp"; item: any } | null>(null);
  const [showToolModal, setShowToolModal] = useState(false);
  const [showMcpModal, setShowMcpModal] = useState(false);
  const [testTool, setTestTool] = useState<any>(null);
  const [testArgs, setTestArgs] = useState("{}");
  const [testOutput, setTestOutput] = useState("");
  const [testing, setTesting] = useState(false);

  // Tool Form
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

  // MCP Form
  const [mScope, setMScope] = useState("tenant");
  const [mName, setMName] = useState("");
  const [mDesc, setMDesc] = useState("");
  const [mTransport, setMTransport] = useState("streamable_http");
  const [mEndpoint, setMEndpoint] = useState("");
  const [mAuthType, setMAuthType] = useState("none");
  const [mSecretId, setMSecretId] = useState("");

  async function loadAll() {
    setError("");
    try {
      const [tRes, mRes, sRes] = await Promise.all([
        apiFetch("/tools"),
        apiFetch("/mcp-servers"),
        apiFetch("/secrets"),
      ]);
      setTools(tRes.items || []);
      setMcps(mRes.items || []);
      setSecrets(sRes.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    if (tenantId) loadAll();
  }, [tenantId]);

  async function handleCreateTool(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const parsedSchema = JSON.parse(tSchema);
      const execution_config =
        tType === "http_api"
          ? { method: tMethod, url: tUrl.trim(), timeout_ms: 15000 }
          : tType === "sandbox_script"
          ? { language: "python", code: tCode, entrypoint: "run" }
          : {};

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
      setShowToolModal(false);
      setTName("");
      setTDisplay("");
      setTDesc("");
      setTUrl("");
      setNotice("自定义 Tool 创建成功");
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleCreateMcp(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiFetch("/mcp-servers", {
        method: "POST",
        body: JSON.stringify({
          scope: mScope,
          name: mName.trim(),
          description: mDesc.trim() || null,
          transport: mTransport,
          endpoint_url: mEndpoint.trim(),
          auth_type: mAuthType,
          secret_id: mSecretId || null,
        }),
      });
      setShowMcpModal(false);
      setMName("");
      setMDesc("");
      setMEndpoint("");
      setNotice("MCP Server 注册成功，点击「同步工具」可发现远端工具列表");
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function executeConfirmDelete() {
    if (!confirmDelete) return;
    const { kind, item } = confirmDelete;
    setConfirmDelete(null);
    setError("");
    try {
      if (kind === "tool") {
        await apiFetch(`/tools/${item.id}`, { method: "DELETE" });
        setNotice(`Tool「${item.display_name}」已删除`);
      } else {
        await apiFetch(`/mcp-servers/${item.id}`, { method: "DELETE" });
        setNotice(`MCP Server「${item.name}」已删除`);
      }
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleRunToolTest(e: React.FormEvent) {
    e.preventDefault();
    if (!testTool) return;
    setTesting(true);
    setTestOutput("");
    try {
      const parsed = JSON.parse(testArgs || "{}");
      const res = await apiFetch(`/tools/${testTool.id}/test`, {
        method: "POST",
        body: JSON.stringify({ arguments: parsed }),
      });
      setTestOutput(JSON.stringify(res, null, 2));
    } catch (err: any) {
      setTestOutput(`ERROR: ${err.message}`);
    } finally {
      setTesting(false);
    }
  }

  async function handleSyncMcp(id: string) {
    setSyncingId(id);
    setError("");
    try {
      const res = await apiFetch(`/mcp-servers/${id}/sync`, { method: "POST" });
      setNotice(`MCP 工具同步成功，发现 ${res.tool_count} 个工具`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSyncingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">统一工具中心与 MCP 管理</h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            支持自定义 HTTP API 工具、沙箱隔离 Python 脚本工具与远程 Streamable HTTP / SSE MCP Server
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowToolModal(true)}
            className="flex items-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium px-3 py-2 rounded-lg"
          >
            <Plus className="w-3.5 h-3.5 text-indigo-400" /> 新建自定义 Tool
          </button>
          <button
            onClick={() => setShowMcpModal(true)}
            className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg"
          >
            <Server className="w-3.5 h-3.5" /> 注册 MCP Server
          </button>
        </div>
      </div>

      <Toast message={notice} type="success" onClose={() => setNotice("")} />
      {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

      {/* Top Clean Dual Tabs */}
      <div className="flex gap-2 border-b border-zinc-800 pb-3">
        <button
          onClick={() => setSubTab("tools")}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium transition ${
            subTab === "tools"
              ? "bg-indigo-600/20 text-indigo-300 border border-indigo-500/40"
              : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
          }`}
        >
          <Wrench className="w-3.5 h-3.5" /> 自定义与内置 Tools ({tools.length})
        </button>
        <button
          onClick={() => setSubTab("mcp")}
          className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium transition ${
            subTab === "mcp"
              ? "bg-emerald-600/20 text-emerald-300 border border-emerald-500/40"
              : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
          }`}
        >
          <Server className="w-3.5 h-3.5" /> MCP Servers ({mcps.length})
        </button>
      </div>

      {/* Custom Tools */}
      {subTab === "tools" && (
      <div className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {tools.map((t) => (
            <div key={t.id} className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-sm text-white">{t.display_name}</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-800 text-indigo-300">{t.tool_type}</span>
                  <button
                    onClick={() => {
                      setTestTool(t);
                      setTestArgs("{}");
                      setTestOutput("");
                    }}
                    className="text-zinc-400 hover:text-emerald-400 p-1 rounded"
                    title="试运行 Tool"
                  >
                    <Play className="w-3.5 h-3.5" />
                  </button>
                  <button onClick={() => setConfirmDelete({ kind: "tool", item: t })} className="text-zinc-500 hover:text-rose-400 p-1 rounded" title="删除 Tool">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="text-[11px] font-mono text-zinc-500">{t.name} · {t.scope}</div>
              <p className="text-xs text-zinc-400 line-clamp-2">{t.description}</p>
              {t.require_approval && (
                <div className="inline-flex items-center gap-1 text-[10px] text-amber-300 bg-amber-950/50 border border-amber-800/50 px-2 py-0.5 rounded mt-1">
                  <ShieldAlert className="w-3 h-3" /> 需人工审批 (HITL)
                </div>
              )}
            </div>
          ))}
          {tools.length === 0 && (
            <div className="col-span-full text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-2xl p-8 text-center">
              暂无自定义 Tool，点击右上角「新建自定义 Tool」添加 HTTP 接口或沙箱脚本工具。
            </div>
          )}
        </div>
      </div>
      )}

      {/* MCP Servers */}
      {subTab === "mcp" && (
      <div className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {mcps.map((m) => {
            const expanded = expandedMcpId === m.id;
            const cachedList: any[] = m.cached_tools || [];
            return (
            <div key={m.id} className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-sm text-white">{m.name}</span>
                <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-800 text-emerald-300">{m.transport}</span>
              </div>
              <div className="text-[11px] font-mono text-zinc-400 truncate">{m.endpoint_url}</div>
              <div className="text-[11px] text-zinc-500">
                scope: {m.scope} · auth: {m.auth_type} · 已发现工具: {cachedList.length}
              </div>
              <div className="pt-2 border-t border-zinc-800/80 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <button onClick={() => setConfirmDelete({ kind: "mcp", item: m })} className="text-zinc-500 hover:text-rose-400 p-1 rounded" title="删除 MCP Server">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                  {cachedList.length > 0 && (
                    <button
                      onClick={() => setExpandedMcpId(expanded ? null : m.id)}
                      className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200"
                    >
                      {expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      {expanded ? "收起工具详情" : `展开 ${cachedList.length} 个工具 Schema`}
                    </button>
                  )}
                </div>
                <button
                  disabled={syncingId === m.id}
                  onClick={() => handleSyncMcp(m.id)}
                  className="flex items-center gap-1 text-[11px] bg-zinc-800 hover:bg-zinc-700 px-2.5 py-1 rounded-lg text-zinc-200"
                >
                  <RefreshCw className={`w-3 h-3 ${syncingId === m.id ? "animate-spin" : ""}`} /> 同步工具
                </button>
              </div>
              {expanded && cachedList.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-zinc-800/60 max-h-60 overflow-y-auto">
                  {cachedList.map((ct: any) => (
                    <div key={ct.name} className="bg-zinc-950 border border-zinc-800/80 rounded-xl p-2.5 text-[11px] space-y-1">
                      <div className="font-mono font-medium text-emerald-300">{ct.name}</div>
                      {ct.description && <div className="text-zinc-400">{ct.description}</div>}
                      {ct.inputSchema?.properties && (
                        <div className="text-[10px] font-mono text-zinc-500">
                          args: {Object.keys(ct.inputSchema.properties).join(", ")}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            );
          })}
          {mcps.length === 0 && (
            <div className="col-span-full text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-2xl p-8 text-center">
              暂无 MCP Server，点击右上角「注册 MCP Server」接入 Streamable HTTP 或 SSE 远程服务。
            </div>
          )}
        </div>
      </div>
      )}

      {/* Modal: Create Custom Tool */}
      <Modal open={showToolModal} title="新建自定义 Tool" subtitle="统一封装为标准工具，可直接挂载到任意 Agent" onClose={() => setShowToolModal(false)}>
        <form onSubmit={handleCreateTool} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">函数名 (snake_case)</label>
              <input required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono" placeholder="query_order_status" value={tName} onChange={(e) => setTName(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">展示名称</label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="查询订单状态" value={tDisplay} onChange={(e) => setTDisplay(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">工具类型</label>
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={tType} onChange={(e) => setTType(e.target.value)}>
                <option value="http_api">自定义 HTTP API (http_api)</option>
                <option value="sandbox_script">沙箱 Python 脚本 (sandbox_script)</option>
                <option value="builtin">内置平台工具 (builtin)</option>
              </select>
            </div>
            {isPlatformAdmin && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">作用域</label>
                <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={tScope} onChange={(e) => setTScope(e.target.value)}>
                  <option value="tenant">租户私有 (tenant)</option>
                  <option value="global">全局共享 (global)</option>
                </select>
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">工具描述（供 LLM 理解何时调用）</label>
            <input required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={tDesc} onChange={(e) => setTDesc(e.target.value)} />
          </div>
          {tType === "http_api" && (
            <div className="grid grid-cols-4 gap-2">
              <select className="bg-zinc-950 border border-zinc-700 rounded-lg px-2 py-2 text-xs" value={tMethod} onChange={(e) => setTMethod(e.target.value)}>
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
              </select>
              <input required className="col-span-3 bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs" placeholder="https://api.corp.com/orders/{order_id}" value={tUrl} onChange={(e) => setTUrl(e.target.value)} />
            </div>
          )}
          {tType === "sandbox_script" && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Python 脚本（强制在 Docker / GKE Sandbox 中执行）</label>
              <textarea rows={4} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono" value={tCode} onChange={(e) => setTCode(e.target.value)} />
            </div>
          )}
          <div>
            <label className="block text-xs text-zinc-400 mb-1">入参 JSON Schema</label>
            <textarea rows={2} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono" value={tSchema} onChange={(e) => setTSchema(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3 items-center">
            <select className="bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs" value={tSecretId} onChange={(e) => setTSecretId(e.target.value)}>
              <option value="">无需认证凭据</option>
              {secrets.map((s) => (
                <option key={s.id} value={s.id}>{s.name} ({s.scope})</option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input type="checkbox" checked={tApproval} onChange={(e) => setTApproval(e.target.checked)} />
              高危工具（标记需人工审批）
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowToolModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">取消</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">创建 Tool</button>
          </div>
        </form>
      </Modal>

      {/* Modal: Register MCP Server */}
      <Modal open={showMcpModal} title="注册 MCP Server" subtitle="支持 Streamable HTTP 与 SSE 远程协议" onClose={() => setShowMcpModal(false)}>
        <form onSubmit={handleCreateMcp} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">名称</label>
              <input required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="jira-mcp" value={mName} onChange={(e) => setMName(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">传输协议</label>
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={mTransport} onChange={(e) => setMTransport(e.target.value)}>
                <option value="streamable_http">Streamable HTTP</option>
                <option value="sse">SSE</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">Endpoint URL</label>
            <input required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="https://mcp.corp.internal/mcp" value={mEndpoint} onChange={(e) => setMEndpoint(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">认证方式</label>
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={mAuthType} onChange={(e) => setMAuthType(e.target.value)}>
                <option value="none">无认证 (none)</option>
                <option value="bearer">Bearer Token</option>
                <option value="api_key_header">API Key Header</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">关联 Vault 凭据</label>
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={mSecretId} onChange={(e) => setMSecretId(e.target.value)}>
                <option value="">不关联</option>
                {secrets.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.scope})</option>
                ))}
              </select>
            </div>
          </div>
          {isPlatformAdmin && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">作用域</label>
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={mScope} onChange={(e) => setMScope(e.target.value)}>
                <option value="tenant">租户私有 (tenant)</option>
                <option value="global">全局共享 (global)</option>
              </select>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowMcpModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">取消</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">注册 MCP</button>
          </div>
        </form>
      </Modal>
      {/* Modal: Test Custom Tool */}
      <Modal
        open={Boolean(testTool)}
        title={`试运行 Tool — ${testTool?.display_name || ""}`}
        subtitle="通过安全代理（带 SSRF 防护与凭据注入）直接测试单个工具调用"
        onClose={() => setTestTool(null)}
      >
        <form onSubmit={handleRunToolTest} className="space-y-3.5">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">输入参数 (JSON)</label>
            <textarea
              rows={4}
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs font-mono text-zinc-100"
              value={testArgs}
              onChange={(e) => setTestArgs(e.target.value)}
            />
          </div>
          {testOutput && (
            <pre className="bg-zinc-950 border border-zinc-800 rounded-xl p-3 text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-56">
              {testOutput}
            </pre>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setTestTool(null)} className="px-4 py-2 text-xs rounded-xl bg-zinc-800">关闭</button>
            <button disabled={testing} type="submit" className="px-4 py-2 text-xs font-medium rounded-xl bg-emerald-600 hover:bg-emerald-500">
              {testing ? "执行中..." : "执行测试"}
            </button>
          </div>
        </form>
      </Modal>
      <ConfirmModal
        open={Boolean(confirmDelete)}
        title={confirmDelete?.kind === "tool" ? "删除自定义 Tool" : "删除 MCP Server"}
        description={`确定要删除「${confirmDelete?.kind === "tool" ? confirmDelete?.item?.display_name : confirmDelete?.item?.name}」吗？`}
        onConfirm={executeConfirmDelete}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}
