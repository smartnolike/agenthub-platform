import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  Bot,
  CheckCircle2,
  Clock,
  Eye,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Server,
  Shield,
  Trash2,
  Wrench,
} from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { sortSecretsByPreferredCategory } from "../../lib/secrets";

interface McpPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
}

function renderSchemaType(meta: any): string {
  if (!meta) return "any";
  if (Array.isArray(meta.type)) return meta.type.join(" | ");
  if (meta.enum) return `enum(${meta.enum.slice(0, 4).join(", ")}${meta.enum.length > 4 ? ", ..." : ""})`;
  if (meta.anyOf) {
    return meta.anyOf
      .map((v: any) => v?.type || "any")
      .filter(Boolean)
      .join(" | ");
  }
  if (meta.type === "array") {
    const itemType = meta.items?.type || "any";
    return `array<${itemType}>`;
  }
  return String(meta.type || "any");
}

export function McpPanel({ tenantId, isPlatformAdmin }: McpPanelProps) {
  const { tr } = useI18n();
  const [mcps, setMcps] = useState<any[]>([]);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [query, setQuery] = useState("");
  const [transportFilter, setTransportFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Full-width Detail View
  const [detailMcp, setDetailMcp] = useState<any | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [toolSearch, setToolSearch] = useState("");
  const [selectedToolName, setSelectedToolName] = useState<string | null>(null);

  // Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingMcp, setEditingMcp] = useState<any | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<any | null>(null);

  // Form fields
  const [mScope, setMScope] = useState("tenant");
  const [mName, setMName] = useState("");
  const [mDesc, setMDesc] = useState("");
  const [mTransport, setMTransport] = useState("streamable_http");
  const [mEndpoint, setMEndpoint] = useState("");
  const [mAuthType, setMAuthType] = useState("none");
  const [mHeaderName, setMHeaderName] = useState("X-API-Key");
  const [mSecretId, setMSecretId] = useState("");
  const [mTimeoutMs, setMTimeoutMs] = useState(30000);

  async function loadAll() {
    if (!tenantId) return;
    setError("");
    try {
      const [mRes, sRes] = await Promise.all([apiFetch("/mcp-servers"), apiFetch("/secrets")]);
      setMcps(mRes.items || []);
      setSecrets(sRes.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    loadAll();
  }, [tenantId]);

  const secretNameById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const s of secrets) map[s.id] = s.name;
    return map;
  }, [secrets]);

  const filteredMcps = useMemo(() => {
    const ql = query.trim().toLowerCase();
    return mcps.filter((m) => {
      if (transportFilter && m.transport !== transportFilter) return false;
      if (statusFilter && m.sync_status !== statusFilter) return false;
      if (!ql) return true;
      const inTools = (m.cached_tools || []).some(
        (t: any) =>
          String(t.name || "").toLowerCase().includes(ql) ||
          String(t.description || "").toLowerCase().includes(ql),
      );
      return (
        String(m.name || "").toLowerCase().includes(ql) ||
        String(m.description || "").toLowerCase().includes(ql) ||
        String(m.endpoint_url || "").toLowerCase().includes(ql) ||
        inTools
      );
    });
  }, [mcps, query, transportFilter, statusFilter]);

  async function openDetail(mcp: any) {
    setLoadingDetail(true);
    setError("");
    setToolSearch("");
    try {
      const data = await apiFetch(`/mcp-servers/${mcp.id}`);
      setDetailMcp(data);
      const tools = data.cached_tools || [];
      setSelectedToolName(tools[0]?.name || null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoadingDetail(false);
    }
  }

  function openCreateModal() {
    setEditingMcp(null);
    setMScope("tenant");
    setMName("");
    setMDesc("");
    setMTransport("streamable_http");
    setMEndpoint("");
    setMAuthType("none");
    setMHeaderName("X-API-Key");
    setMSecretId("");
    setMTimeoutMs(30000);
    setError("");
    setModalOpen(true);
  }

  function openEditModal(mcp: any) {
    setEditingMcp(mcp);
    setMScope(mcp.scope || "tenant");
    setMName(mcp.name || "");
    setMDesc(mcp.description || "");
    setMTransport(mcp.transport || "streamable_http");
    setMEndpoint(mcp.endpoint_url || "");
    setMAuthType(mcp.auth_type || "none");
    setMHeaderName(mcp.auth_config?.header_name || "X-API-Key");
    setMSecretId(mcp.secret_id || "");
    setMTimeoutMs(mcp.timeout_ms || 30000);
    setError("");
    setModalOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const auth_config = mAuthType === "api_key_header" ? { header_name: mHeaderName.trim() || "X-API-Key" } : {};
      if (editingMcp) {
        await apiFetch(`/mcp-servers/${editingMcp.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: mName.trim(),
            description: mDesc.trim() || null,
            transport: mTransport,
            endpoint_url: mEndpoint.trim(),
            auth_type: mAuthType,
            auth_config,
            secret_id: mAuthType === "none" ? null : mSecretId || null,
            timeout_ms: Number(mTimeoutMs) || 30000,
          }),
        });
        setNotice(tr(`MCP Server「${mName.trim()}」配置已更新`, `MCP Server "${mName.trim()}" updated`));
        setModalOpen(false);
        await loadAll();
        if (detailMcp?.id === editingMcp.id) {
          await openDetail({ id: editingMcp.id });
        }
      } else {
        await apiFetch("/mcp-servers", {
          method: "POST",
          body: JSON.stringify({
            scope: mScope,
            name: mName.trim(),
            description: mDesc.trim() || null,
            transport: mTransport,
            endpoint_url: mEndpoint.trim(),
            auth_type: mAuthType,
            auth_config,
            secret_id: mAuthType === "none" ? null : mSecretId || null,
            timeout_ms: Number(mTimeoutMs) || 30000,
          }),
        });
        setNotice(
          tr(
            "MCP Server 注册成功，请点击「同步工具」拉取可用工具列表",
            "MCP Server registered. Click Sync to discover available tools.",
          ),
        );
        setModalOpen(false);
        await loadAll();
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSyncMcp(serverId: string) {
    setSyncingId(serverId);
    setError("");
    try {
      const res = await apiFetch(`/mcp-servers/${serverId}/sync`, { method: "POST" });
      setNotice(tr(`同步成功：共发现 ${res.tool_count} 个 MCP Tools`, `Sync succeeded: discovered ${res.tool_count} MCP tools`));
      await loadAll();
      if (detailMcp?.id === serverId) {
        await openDetail({ id: serverId });
      }
    } catch (err: any) {
      setError(tr(`同步失败：${err.message}`, `Sync failed: ${err.message}`));
    } finally {
      setSyncingId(null);
    }
  }

  async function executeDelete() {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    setError("");
    try {
      await apiFetch(`/mcp-servers/${target.id}`, { method: "DELETE" });
      setNotice(tr(`MCP Server「${target.name}」已删除`, `MCP Server "${target.name}" deleted`));
      if (detailMcp?.id === target.id) setDetailMcp(null);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  const { matched: mcpSecrets, others: otherSecrets } = useMemo(
    () => sortSecretsByPreferredCategory(secrets, "mcp_auth"),
    [secrets],
  );

  // Full-width Detail View
  if (detailMcp) {
    const allTools: any[] = detailMcp.cached_tools || [];
    const filteredTools = allTools.filter((t) => {
      const ql = toolSearch.trim().toLowerCase();
      if (!ql) return true;
      return (
        String(t.name || "").toLowerCase().includes(ql) ||
        String(t.description || "").toLowerCase().includes(ql)
      );
    });
    const activeTool =
      filteredTools.find((t) => t.name === selectedToolName) || filteredTools[0] || null;
    const schemaProps = activeTool?.inputSchema?.properties || {};
    const requiredSet = new Set<string>(activeTool?.inputSchema?.required || []);
    const propEntries = Object.entries(schemaProps);
    const canMutate = detailMcp.scope === "tenant" || isPlatformAdmin;

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setDetailMcp(null)}
              className="inline-flex items-center gap-1.5 text-xs bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 px-3 py-1.5 rounded-xl transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> {tr("返回 MCP Hub", "Back to MCP Hub")}
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg font-semibold text-white truncate">{detailMcp.name}</h2>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono">
                  {detailMcp.transport}
                </span>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full border ${
                    detailMcp.sync_status === "ok"
                      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                      : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                  }`}
                >
                  {detailMcp.sync_status === "ok" ? tr("已同步", "Synced") : detailMcp.sync_status || tr("待同步", "Pending")}
                </span>
              </div>
              <p className="text-xs text-zinc-400 mt-0.5 truncate">{detailMcp.description || detailMcp.endpoint_url}</p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {canMutate && (
              <>
                <button
                  onClick={() => handleSyncMcp(detailMcp.id)}
                  disabled={syncingId === detailMcp.id}
                  className="inline-flex items-center gap-1.5 text-xs bg-emerald-600 hover:bg-emerald-500 text-white font-medium px-3 py-1.5 rounded-xl transition disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingId === detailMcp.id ? "animate-spin" : ""}`} />
                  {syncingId === detailMcp.id ? tr("同步中...", "Syncing...") : tr("立即同步 Tools", "Sync Tools Now")}
                </button>
                <button
                  onClick={() => openEditModal(detailMcp)}
                  className="inline-flex items-center gap-1.5 text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-3 py-1.5 rounded-xl transition"
                >
                  <Pencil className="w-3.5 h-3.5" /> {tr("编辑配置", "Edit Config")}
                </button>
              </>
            )}
          </div>
        </div>

        {error && (
          <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800/80 rounded-xl p-3">{error}</div>
        )}
        <Toast message={notice} onClose={() => setNotice("")} />

        {/* Connection Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
          <div className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-3.5 md:col-span-2">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">Endpoint URL</div>
            <div className="text-xs font-mono text-zinc-200 break-all">{detailMcp.endpoint_url}</div>
          </div>
          <div className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-3.5">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">{tr("认证方式", "Authentication")}</div>
            <div className="text-xs text-zinc-200 flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-emerald-400" />
              <span className="font-mono">{detailMcp.auth_type}</span>
              {detailMcp.secret_id && (
                <span className="text-[10px] text-zinc-400 truncate">
                  ({secretNameById[detailMcp.secret_id] || "Vault Secret"})
                </span>
              )}
            </div>
          </div>
          <div className="bg-zinc-900/75 border border-zinc-800 rounded-xl p-3.5">
            <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-1">{tr("超时 / 工具数", "Timeout / Tools")}</div>
            <div className="text-xs text-zinc-200 flex items-center gap-2 font-mono">
              <Clock className="w-3.5 h-3.5 text-indigo-400" />
              {detailMcp.timeout_ms}ms · {allTools.length} tools
            </div>
          </div>
        </div>

        {/* Two-column Tool Catalog + Parameter Schema Viewer */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-4 bg-zinc-900/75 border border-zinc-800 rounded-2xl p-3.5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <Wrench className="w-3.5 h-3.5 text-emerald-400" /> {tr("工具目录", "Tool Catalog")} ({filteredTools.length}/{allTools.length})
              </span>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                className="w-full bg-zinc-950 border border-zinc-800 focus:border-emerald-500 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
                placeholder={tr("过滤工具名或描述...", "Filter tool name or description...")}
                value={toolSearch}
                onChange={(e) => setToolSearch(e.target.value)}
              />
            </div>
            <div className="space-y-1 max-h-[420px] overflow-y-auto pr-1">
              {filteredTools.map((t) => {
                const isSelected = activeTool?.name === t.name;
                return (
                  <button
                    key={t.name}
                    type="button"
                    onClick={() => setSelectedToolName(t.name)}
                    className={`w-full text-left p-2.5 rounded-xl border transition ${
                      isSelected
                        ? "bg-emerald-500/15 border-emerald-500/40 text-white"
                        : "bg-zinc-950/60 border-zinc-800/80 text-zinc-300 hover:border-zinc-700"
                    }`}
                  >
                    <div className="font-mono text-xs font-medium truncate">{t.name}</div>
                    {t.description && (
                      <div className="text-[11px] text-zinc-400 line-clamp-2 mt-0.5">{t.description}</div>
                    )}
                  </button>
                );
              })}
              {filteredTools.length === 0 && (
                <div className="text-xs text-zinc-500 text-center py-8">
                  {allTools.length === 0
                    ? tr("尚未同步工具，请点击右上角「立即同步 Tools」", "No tools synced yet. Click Sync Tools Now above.")
                    : tr("无匹配工具", "No matching tools")}
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-8 bg-zinc-900/75 border border-zinc-800 rounded-2xl p-4 space-y-4">
            {activeTool ? (
              <>
                <div className="border-b border-zinc-800 pb-3">
                  <div className="text-sm font-mono font-semibold text-emerald-300">{activeTool.name}</div>
                  <p className="text-xs text-zinc-300 mt-1 leading-relaxed">
                    {activeTool.description || tr("该 MCP 工具未提供描述。", "No description provided by this MCP tool.")}
                  </p>
                </div>

                <div>
                  <div className="text-xs font-semibold text-zinc-200 mb-2">
                    {tr(`入参 Schema（${propEntries.length} 个参数）`, `Input Schema (${propEntries.length} parameters)`)}
                  </div>
                  {propEntries.length > 0 ? (
                    <div className="overflow-x-auto rounded-xl border border-zinc-800">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-zinc-950 text-zinc-400 border-b border-zinc-800">
                          <tr>
                            <th className="px-3 py-2">{tr("参数名", "Parameter")}</th>
                            <th className="px-3 py-2">{tr("类型", "Type")}</th>
                            <th className="px-3 py-2">{tr("必填", "Required")}</th>
                            <th className="px-3 py-2">{tr("说明", "Description")}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/70">
                          {propEntries.map(([pname, pmeta]: [string, any]) => (
                            <tr key={pname} className="bg-zinc-950/40">
                              <td className="px-3 py-2 font-mono text-indigo-300">{pname}</td>
                              <td className="px-3 py-2 font-mono text-zinc-300">{renderSchemaType(pmeta)}</td>
                              <td className="px-3 py-2">
                                {requiredSet.has(pname) ? (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                    {tr("必填", "Required")}
                                  </span>
                                ) : (
                                  <span className="text-[10px] text-zinc-500">{tr("可选", "Optional")}</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-zinc-400">
                                {pmeta?.description || "—"}
                                {pmeta?.default !== undefined && (
                                  <span className="ml-1.5 text-[10px] font-mono text-zinc-500">
                                    (default: {JSON.stringify(pmeta.default)})
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="text-xs text-zinc-500 bg-zinc-950/60 border border-zinc-800 rounded-xl p-4">
                      {tr("该工具无需参数或未声明 properties。", "This tool takes no parameters or declares no properties.")}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="text-xs text-zinc-500 text-center py-12">
                {tr("选择左侧工具查看完整入参定义", "Select a tool on the left to inspect its parameter schema")}
              </div>
            )}
          </div>
        </div>

        {/* Bound Agents */}
        <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-4 space-y-3">
          <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
            <Bot className="w-4 h-4 text-indigo-400" />{" "}
            {tr("已挂载该 MCP 的 Agents", "Bound Agents")} ({detailMcp.bound_agents?.length || 0})
          </div>
          {(detailMcp.bound_agents || []).length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {detailMcp.bound_agents.map((ag: any) => (
                <div
                  key={ag.agent_id}
                  className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-3 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs font-semibold text-white">{ag.name}</div>
                    <div className="text-[10px] font-mono text-zinc-500">
                      {ag.slug} · {ag.scope}
                    </div>
                    <div className="flex flex-wrap gap-1 pt-1">
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-300">
                        {ag.allowed_tools === null
                          ? tr("白名单：全部工具", "Allowlist: All tools")
                          : tr(`白名单：${ag.allowed_tools.length} 个工具`, `Allowlist: ${ag.allowed_tools.length} tools`)}
                      </span>
                      {(ag.approval_required_tools || []).length > 0 && (
                        <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300">
                          <Shield className="w-2.5 h-2.5" />{" "}
                          {tr(`需审批 ${ag.approval_required_tools.length} 项`, `${ag.approval_required_tools.length} HITL`)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-xs text-zinc-500">{tr("当前暂无 Agent 绑定此 MCP Server。", "No agents are currently bound to this MCP server.")}</div>
          )}
        </div>

        {/* Shared Modal for editing while in Detail View */}
        {renderMcpModal()}
      </div>
    );
  }

  function renderMcpModal() {
    return (
      <Modal
        open={modalOpen}
        title={editingMcp ? tr(`编辑 MCP Server — ${editingMcp.name}`, `Edit MCP Server — ${editingMcp.name}`) : tr("注册远程 MCP Server", "Register Remote MCP Server")}
        subtitle={tr(
          "支持 Streamable HTTP / SSE 协议，保存后点击同步即可自动发现所有工具 Schema",
          "Supports Streamable HTTP & SSE transports; sync after saving to auto-discover tool schemas",
        )}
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
              <label className="block text-xs text-zinc-400 mb-1">{tr("服务名称", "Server Name")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                placeholder="GitHub MCP"
                value={mName}
                onChange={(e) => setMName(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("传输协议", "Transport")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                value={mTransport}
                onChange={(e) => setMTransport(e.target.value)}
              >
                <option value="streamable_http">{tr("Streamable HTTP（推荐）", "Streamable HTTP (Recommended)")}</option>
                <option value="sse">SSE (Server-Sent Events)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">Endpoint URL</label>
            <input
              required
              type="url"
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
              placeholder="https://mcp.internal.company/mcp"
              value={mEndpoint}
              onChange={(e) => setMEndpoint(e.target.value)}
            />
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("说明（可选）", "Description (Optional)")}</label>
            <input
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
              placeholder={tr("例如：代码仓库检索、PR 审计与 Issue 管理", "e.g. Repository search, PR auditing, and issue tracking")}
              value={mDesc}
              onChange={(e) => setMDesc(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("认证方式", "Auth Type")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                value={mAuthType}
                onChange={(e) => setMAuthType(e.target.value)}
              >
                <option value="none">{tr("无认证 (none)", "None (none)")}</option>
                <option value="bearer">Bearer Token</option>
                <option value="api_key_header">{tr("自定义 API Key Header", "Custom API Key Header")}</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("调用超时 (ms)", "Timeout (ms)")}</label>
              <input
                type="number"
                min={1000}
                max={300000}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                value={mTimeoutMs}
                onChange={(e) => setMTimeoutMs(Number(e.target.value))}
              />
            </div>
          </div>

          {mAuthType === "api_key_header" && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("认证 Header 名称", "Auth Header Name")}</label>
              <input
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                placeholder="X-API-Key"
                value={mHeaderName}
                onChange={(e) => setMHeaderName(e.target.value)}
              />
            </div>
          )}

          {mAuthType !== "none" && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {tr("认证凭据（Vault，优先显示 MCP 鉴权类）", "Auth Secret (Vault, MCP Auth prioritized)")}
              </label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                value={mSecretId}
                onChange={(e) => setMSecretId(e.target.value)}
              >
                <option value="">{tr("请选择加密凭据...", "Select an encrypted secret...")}</option>
                {mcpSecrets.length > 0 && (
                  <optgroup label={tr("推荐：MCP 鉴权凭据", "Recommended: MCP Auth")}>
                    {mcpSecrets.map((s) => (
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
          )}

          {!editingMcp && isPlatformAdmin && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                value={mScope}
                onChange={(e) => setMScope(e.target.value)}
              >
                <option value="tenant">{tr("租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                <option value="global">{tr("全局共享 (global)", "Global Shared (global)")}</option>
              </select>
            </div>
          )}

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
              className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50"
            >
              {submitting ? tr("保存中...", "Saving...") : editingMcp ? tr("保存修改", "Save Changes") : tr("注册 MCP", "Register MCP")}
            </button>
          </div>
        </form>
      </Modal>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500/25 to-cyan-500/25 border border-emerald-500/30 flex items-center justify-center text-emerald-300">
              <Server className="w-4 h-4" />
            </span>
            MCP Hub
          </h2>
          <p className="text-xs text-zinc-400 mt-1">
            {tr(
              "统一管理远程 MCP Server 连接器（Streamable HTTP / SSE）、认证凭据、工具目录发现与 Agent 挂载审计。",
              "Manage remote MCP servers (Streamable HTTP / SSE), Vault credentials, tool catalog discovery, and bound agent audits.",
            )}
          </p>
        </div>

        <button
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-medium px-3.5 py-2 rounded-xl transition shadow-md shadow-emerald-600/20"
        >
          <Plus className="w-3.5 h-3.5" /> {tr("注册 MCP Server", "Register MCP Server")}
        </button>
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800/80 rounded-xl p-3">{error}</div>
      )}
      <Toast message={notice} onClose={() => setNotice("")} />

      {/* Search & Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[240px] max-w-md">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-emerald-500 rounded-xl pl-8 pr-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
            placeholder={tr("搜索 MCP 名称、Endpoint 或包含的工具名...", "Search MCP name, endpoint, or tool name...")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <select
          className="bg-zinc-900/90 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-zinc-200"
          value={transportFilter}
          onChange={(e) => setTransportFilter(e.target.value)}
        >
          <option value="">{tr("全部协议", "All Transports")}</option>
          <option value="streamable_http">Streamable HTTP</option>
          <option value="sse">SSE</option>
        </select>
        <select
          className="bg-zinc-900/90 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-zinc-200"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
        >
          <option value="">{tr("全部同步状态", "All Sync Statuses")}</option>
          <option value="ok">{tr("已同步 (ok)", "Synced (ok)")}</option>
          <option value="pending">{tr("待同步 (pending)", "Pending (pending)")}</option>
        </select>
      </div>

      {/* MCP Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {filteredMcps.map((m) => {
          const tools: any[] = m.cached_tools || [];
          const canMutate = m.scope === "tenant" || isPlatformAdmin;
          return (
            <div
              key={m.id}
              className="bg-zinc-900/75 border border-zinc-800/90 hover:border-emerald-500/40 rounded-2xl p-4 flex flex-col justify-between gap-3.5 transition"
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => openDetail(m)}
                        className="text-sm font-semibold text-white hover:text-emerald-300 transition truncate"
                      >
                        {m.name}
                      </button>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-950 border border-zinc-800 text-zinc-400">
                        {m.scope}
                      </span>
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono">
                        {m.transport}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-zinc-500 truncate mt-1">{m.endpoint_url}</div>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full border shrink-0 ${
                      m.sync_status === "ok"
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                        : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                    }`}
                  >
                    {m.sync_status === "ok" && <CheckCircle2 className="w-3 h-3" />}
                    {tools.length} tools
                  </span>
                </div>

                {m.description && <p className="text-xs text-zinc-400 line-clamp-2">{m.description}</p>}

                {tools.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {tools.slice(0, 6).map((t) => (
                      <span
                        key={t.name}
                        className="text-[10px] font-mono px-2 py-0.5 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-300"
                      >
                        {t.name}
                      </span>
                    ))}
                    {tools.length > 6 && (
                      <span className="text-[10px] text-zinc-500 px-1.5 py-0.5">
                        {tr(`+${tools.length - 6} 更多`, `+${tools.length - 6} more`)}
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between gap-2">
                <button
                  onClick={() => openDetail(m)}
                  disabled={loadingDetail}
                  className="inline-flex items-center gap-1.5 text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-3 py-1.5 rounded-lg transition"
                >
                  <Eye className="w-3.5 h-3.5 text-emerald-400" /> {tr("详情与工具目录", "Details & Catalog")}
                </button>

                {canMutate && (
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => handleSyncMcp(m.id)}
                      disabled={syncingId === m.id}
                      className="inline-flex items-center gap-1 text-xs bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/30 text-emerald-300 px-2.5 py-1.5 rounded-lg transition"
                      title={tr("同步 MCP Tools", "Sync MCP tools")}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingId === m.id ? "animate-spin" : ""}`} /> {tr("同步", "Sync")}
                    </button>
                    <button
                      onClick={() => openEditModal(m)}
                      className="text-zinc-400 hover:text-indigo-300 hover:bg-indigo-500/10 p-1.5 rounded-lg transition"
                      title={tr("编辑 MCP 配置", "Edit MCP config")}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => setConfirmDelete(m)}
                      className="text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg transition"
                      title={tr("删除 MCP Server", "Delete MCP Server")}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {filteredMcps.length === 0 && (
          <div className="col-span-full bg-zinc-900/40 border border-dashed border-zinc-800 rounded-2xl p-12 text-center space-y-2">
            <Server className="w-8 h-8 text-zinc-600 mx-auto" />
            <div className="text-sm text-zinc-300 font-medium">{tr("暂无匹配的 MCP Server", "No matching MCP servers")}</div>
            <div className="text-xs text-zinc-500">
              {tr("支持接入任意远程 Streamable HTTP / SSE MCP 服务。", "Connect any remote Streamable HTTP or SSE MCP server.")}
            </div>
          </div>
        )}
      </div>

      {renderMcpModal()}

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title={tr("确认删除 MCP Server？", "Delete MCP Server?")}
        description={tr(
          `将停用「${confirmDelete?.name}」，已绑定它的 Agent 将不再加载该服务提供的工具。`,
          `This will disable "${confirmDelete?.name}". Bound agents will no longer load its tools.`,
        )}
        confirmText={tr("确认删除", "Delete")}
        onConfirm={executeDelete}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}
