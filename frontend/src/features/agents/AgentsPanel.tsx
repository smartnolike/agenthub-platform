import React, { useEffect, useState } from "react";
import {
  Bot,
  History,
  Play,
  Plus,
  Rocket,
  RotateCcw,
  Settings2,
  Trash2,
} from "lucide-react";
import { Modal } from "../../components/Modal";
import { apiFetch, getAuth } from "../../lib/api";

interface AgentsPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
}

export function AgentsPanel({ tenantId, isPlatformAdmin }: AgentsPanelProps) {
  const [agents, setAgents] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [skills, setSkills] = useState<any[]>([]);
  const [tools, setTools] = useState<any[]>([]);
  const [mcps, setMcps] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Create Agent Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [cScope, setCScope] = useState("tenant");
  const [cSlug, setCSlug] = useState("");
  const [cName, setCName] = useState("");
  const [cDesc, setCDesc] = useState("");
  const [cModelId, setCModelId] = useState("");
  const [cPrompt, setCPrompt] = useState("You are a helpful enterprise AI agent.");
  const [cSandboxEnabled, setCSandboxEnabled] = useState(false);
  const [cSandboxProvider, setCSandboxProvider] = useState("gke_agent_sandbox");

  // Orchestrate & Bindings Modal
  const [editAgent, setEditAgent] = useState<any>(null);
  const [ePrompt, setEPrompt] = useState("");
  const [eModelId, setEModelId] = useState("");
  const [eSandboxEnabled, setESandboxEnabled] = useState(false);
  const [eSandboxProvider, setESandboxProvider] = useState("gke_agent_sandbox");
  const [eWarmPool, setEWarmPool] = useState("python-std");
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [selectedMcps, setSelectedMcps] = useState<string[]>([]);
  const [savingConfig, setSavingConfig] = useState(false);

  // Versions & Publish Modal
  const [versionAgent, setVersionAgent] = useState<any>(null);
  const [versionsData, setVersionsData] = useState<{ published_version_id: string | null; items: any[] }>({
    published_version_id: null,
    items: [],
  });
  const [pubLabel, setPubLabel] = useState("");
  const [pubLog, setPubLog] = useState("");
  const [publishing, setPublishing] = useState(false);

  // Playground
  const [activeAgent, setActiveAgent] = useState<any>(null);
  const [runMode, setRunMode] = useState<"draft" | "published">("published");
  const [prompt, setPrompt] = useState("");
  const [streamLog, setStreamLog] = useState("");
  const [running, setRunning] = useState(false);

  async function loadAll() {
    setError("");
    try {
      const [aRes, mRes, sRes, tRes, mcpRes] = await Promise.all([
        apiFetch("/agents"),
        apiFetch("/models/resolved"),
        apiFetch("/skills"),
        apiFetch("/tools"),
        apiFetch("/mcp-servers"),
      ]);
      setAgents(aRes.items || []);
      setModels(mRes.items || []);
      setSkills(sRes.items || []);
      setTools(tRes.items || []);
      setMcps(mcpRes.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    if (tenantId) loadAll();
  }, [tenantId]);

  async function handleCreateAgent(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiFetch("/agents", {
        method: "POST",
        body: JSON.stringify({
          scope: cScope,
          slug: cSlug.trim(),
          name: cName.trim(),
          description: cDesc.trim() || null,
          harness_type: "deepagents",
          default_model_id: cModelId || null,
          system_prompt: cPrompt,
          sandbox_policy: {
            enabled: cSandboxEnabled,
            provider: cSandboxProvider,
            warm_pool: "python-std",
          },
        }),
      });
      setShowCreateModal(false);
      setCSlug("");
      setCName("");
      setCDesc("");
      setNotice("Agent 创建成功，点击「编排绑定」可挂载 Skills、Tools 与 MCP");
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function openOrchestrate(agent: any) {
    setError("");
    try {
      const detail = await apiFetch(`/agents/${agent.id}`);
      setEditAgent(detail);
      setEPrompt(detail.system_prompt || "");
      setEModelId(detail.default_model_id || "");
      setESandboxEnabled(Boolean(detail.sandbox_policy?.enabled));
      setESandboxProvider(detail.sandbox_policy?.provider || "gke_agent_sandbox");
      setEWarmPool(detail.sandbox_policy?.warm_pool || "python-std");
      setSelectedSkills((detail.skill_bindings || []).filter((x: any) => x.enabled).map((x: any) => x.skill_id));
      setSelectedTools((detail.tool_bindings || []).filter((x: any) => x.enabled).map((x: any) => x.custom_tool_id));
      setSelectedMcps((detail.mcp_bindings || []).filter((x: any) => x.enabled).map((x: any) => x.mcp_server_id));
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function handleSaveOrchestration(e: React.FormEvent) {
    e.preventDefault();
    if (!editAgent) return;
    setSavingConfig(true);
    setError("");
    try {
      await Promise.all([
        apiFetch(`/agents/${editAgent.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            default_model_id: eModelId || null,
            system_prompt: ePrompt,
            sandbox_policy: {
              enabled: eSandboxEnabled,
              provider: eSandboxProvider,
              warm_pool: eWarmPool,
            },
          }),
        }),
        apiFetch(`/agents/${editAgent.id}/bindings/skills`, {
          method: "PUT",
          body: JSON.stringify(selectedSkills.map((id, idx) => ({ skill_id: id, priority: (idx + 1) * 10, enabled: true }))),
        }),
        apiFetch(`/agents/${editAgent.id}/bindings/tools`, {
          method: "PUT",
          body: JSON.stringify(selectedTools.map((id) => ({ custom_tool_id: id, enabled: true }))),
        }),
        apiFetch(`/agents/${editAgent.id}/bindings/mcp`, {
          method: "PUT",
          body: JSON.stringify(selectedMcps.map((id) => ({ mcp_server_id: id, enabled: true }))),
        }),
      ]);
      setEditAgent(null);
      setNotice("Agent 草稿配置与 Skill / Tool / MCP 绑定已保存（如需线上生效请点击发布版本）");
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSavingConfig(false);
    }
  }

  async function openVersions(agent: any) {
    setVersionAgent(agent);
    setError("");
    try {
      const data = await apiFetch(`/agents/${agent.id}/versions`);
      setVersionsData(data);
      setPubLabel(`v${(agent.latest_version_number || 0) + 1}.0`);
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function handlePublishVersion(e: React.FormEvent) {
    e.preventDefault();
    if (!versionAgent) return;
    setPublishing(true);
    setError("");
    try {
      const res = await apiFetch(`/agents/${versionAgent.id}/publish`, {
        method: "POST",
        body: JSON.stringify({ version_label: pubLabel.trim() || null, changelog: pubLog.trim() || null }),
      });
      setPubLog("");
      setNotice(`已发布不可变快照 ${res.version_label} 并设为线上生效版`);
      await loadAll();
      await openVersions({ ...versionAgent, latest_version_number: res.version_number });
    } catch (err: any) {
      setError(err.message);
    } finally {
      setPublishing(false);
    }
  }

  async function handleRollback(versionId: string) {
    if (!versionAgent) return;
    setError("");
    try {
      const res = await apiFetch(`/agents/${versionAgent.id}/rollback`, {
        method: "POST",
        body: JSON.stringify({ version_id: versionId }),
      });
      setNotice(`Agent 线上版本已回滚至 ${res.version_label}`);
      await openVersions(versionAgent);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleDeleteAgent(agent: any) {
    if (!window.confirm(`确定要删除 Agent「${agent.name}」吗？（历史 Trace 与计费记录将保留归档）`)) {
      return;
    }
    setError("");
    try {
      await apiFetch(`/agents/${agent.id}`, { method: "DELETE" });
      if (activeAgent?.id === agent.id) setActiveAgent(null);
      setNotice(`Agent「${agent.name}」已删除`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  function toggleId(list: string[], setList: React.Dispatch<React.SetStateAction<string[]>>, id: string) {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }

  async function runAgentStream() {
    if (!activeAgent || !prompt.trim()) return;
    setRunning(true);
    setStreamLog("");
    const { token, tenantId: tid } = getAuth();
    try {
      const resp = await fetch(`/api/v1/agents/${activeAgent.id}/runs/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Tenant-ID": tid,
        },
        body: JSON.stringify({ mode: runMode, input: { message: prompt } }),
      });
      const reader = resp.body?.getReader();
      const decoder = new TextDecoder();
      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        setStreamLog((prev) => prev + decoder.decode(value, { stream: true }));
      }
    } catch (e: any) {
      setStreamLog((prev) => prev + `\nERROR: ${e.message}`);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">Agent Hub（编排、版本发布与调试）</h2>
          <p className="text-xs text-slate-400 mt-0.5">
            默认基于 DeepAgents Harness，支持挂载双形态 Skills、自定义 Tools、MCP 与 Docker / GKE Agent Sandbox
          </p>
        </div>
        <button
          onClick={() => setShowCreateModal(true)}
          className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg"
        >
          <Plus className="w-4 h-4" /> 新建 Agent
        </button>
      </div>

      {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-lg p-3">{error}</div>}
      {notice && <div className="text-xs text-emerald-300 bg-emerald-950/50 border border-emerald-800 rounded-lg p-3">{notice}</div>}

      {/* Agent Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {agents.map((a) => (
          <div
            key={a.id}
            onClick={() => setActiveAgent(a)}
            className={`cursor-pointer p-4 rounded-xl border transition flex flex-col justify-between space-y-3 ${
              activeAgent?.id === a.id
                ? "bg-indigo-950/30 border-indigo-500"
                : "bg-slate-900 border-slate-800 hover:border-slate-700"
            }`}
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-medium text-sm text-white">
                  <Bot className="w-4 h-4 text-indigo-400" />
                  <span>{a.name}</span>
                </div>
                <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-indigo-300">{a.harness_type}</span>
                  <button
                    onClick={() => handleDeleteAgent(a)}
                    className="text-slate-500 hover:text-rose-400 p-1 rounded hover:bg-slate-800 transition"
                    title="删除 Agent"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-0.5">{a.slug}</div>
              <div className="text-xs text-slate-400 mt-1.5">
                {a.scope} · {a.status} · 已发布 {a.latest_version_number} 版
              </div>
            </div>
            <div className="pt-2.5 border-t border-slate-800/80 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
              <button
                onClick={() => openOrchestrate(a)}
                className="flex-1 flex items-center justify-center gap-1 text-[11px] bg-slate-800 hover:bg-slate-700 text-slate-200 py-1.5 rounded-lg"
              >
                <Settings2 className="w-3.5 h-3.5" /> 编排绑定
              </button>
              <button
                onClick={() => openVersions(a)}
                className="flex-1 flex items-center justify-center gap-1 text-[11px] bg-indigo-950/60 hover:bg-indigo-600 text-indigo-200 py-1.5 rounded-lg transition"
              >
                <History className="w-3.5 h-3.5" /> 发布 / 回滚
              </button>
            </div>
          </div>
        ))}
        {agents.length === 0 && (
          <div className="col-span-full text-xs text-slate-500 bg-slate-900/50 border border-dashed border-slate-800 rounded-xl p-8 text-center">
            暂无 Agent，点击右上角「新建 Agent」创建你的第一个 DeepAgent。
          </div>
        )}
      </div>

      {/* SSE Playground */}
      {activeAgent && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-medium text-indigo-300">SSE Playground — {activeAgent.name}</div>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-400">运行模式:</span>
              <select
                className="bg-slate-950 border border-slate-700 rounded-md px-2 py-1 text-xs"
                value={runMode}
                onChange={(e) => setRunMode(e.target.value as "draft" | "published")}
              >
                <option value="published">线上发布版 (published)</option>
                <option value="draft">草稿调试态 (draft)</option>
              </select>
            </div>
          </div>
          <div className="flex gap-2">
            <input
              className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm"
              placeholder="输入测试消息，观察 SSE 流式事件并自动生成异步 Trace..."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && runAgentStream()}
            />
            <button
              disabled={running}
              onClick={runAgentStream}
              className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2 rounded-lg text-sm font-medium"
            >
              <Play className="w-4 h-4" /> {running ? "运行中..." : "运行"}
            </button>
          </div>
          {streamLog && (
            <pre className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-xs text-emerald-300 overflow-x-auto max-h-72">
              {streamLog}
            </pre>
          )}
        </div>
      )}

      {/* Modal 1: Create Agent */}
      <Modal open={showCreateModal} title="新建 Agent" subtitle="配置基础属性与默认执行引擎，创建后可随时编排绑定" onClose={() => setShowCreateModal(false)}>
        <form onSubmit={handleCreateAgent} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Slug（唯一标识）</label>
              <input required className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono" placeholder="sre-oncall-agent" value={cSlug} onChange={(e) => setCSlug(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Agent 名称</label>
              <input required className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" placeholder="SRE 告警排障助手" value={cName} onChange={(e) => setCName(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">默认逻辑模型</label>
              <select className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={cModelId} onChange={(e) => setCModelId(e.target.value)}>
                <option value="">暂不绑定（Dry-Run 模拟模式）</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>{m.display_name} ({m.alias})</option>
                ))}
              </select>
            </div>
            {isPlatformAdmin && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">作用域</label>
                <select className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={cScope} onChange={(e) => setCScope(e.target.value)}>
                  <option value="tenant">租户私有 (tenant)</option>
                  <option value="global">全局共享 / 模板 (global)</option>
                </select>
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">描述（可选）</label>
            <input className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={cDesc} onChange={(e) => setCDesc(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">System Prompt</label>
            <textarea rows={4} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono" value={cPrompt} onChange={(e) => setCPrompt(e.target.value)} />
          </div>
          <div className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-lg p-3">
            <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
              <input type="checkbox" checked={cSandboxEnabled} onChange={(e) => setCSandboxEnabled(e.target.checked)} />
              启用代码执行沙箱 (Sandbox)
            </label>
            {cSandboxEnabled && (
              <select className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs" value={cSandboxProvider} onChange={(e) => setCSandboxProvider(e.target.value)}>
                <option value="gke_agent_sandbox">GKE Agent Sandbox (生产)</option>
                <option value="docker">Local Docker (开发)</option>
              </select>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowCreateModal(false)} className="px-4 py-2 text-xs rounded-lg bg-slate-800">取消</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">创建 Agent</button>
          </div>
        </form>
      </Modal>

      {/* Modal 2: Orchestration & Bindings */}
      <Modal
        open={Boolean(editAgent)}
        title={`Agent 编排绑定 — ${editAgent?.name || ""}`}
        subtitle="配置草稿态模型、提示词、沙箱策略，并勾选挂载 Skills / 自定义 Tools / MCP Servers"
        maxWidth="max-w-3xl"
        onClose={() => setEditAgent(null)}
      >
        <form onSubmit={handleSaveOrchestration} className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-slate-400 mb-1">绑定逻辑模型</label>
              <select className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs" value={eModelId} onChange={(e) => setEModelId(e.target.value)}>
                <option value="">未绑定（Dry-Run 模式）</option>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>{m.display_name} ({m.alias})</option>
                ))}
              </select>
            </div>
            <div className="bg-slate-950 border border-slate-800 rounded-lg p-2.5 flex items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input type="checkbox" checked={eSandboxEnabled} onChange={(e) => setESandboxEnabled(e.target.checked)} />
                启用沙箱
              </label>
              {eSandboxEnabled && (
                <div className="flex gap-1.5">
                  <select className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px]" value={eSandboxProvider} onChange={(e) => setESandboxProvider(e.target.value)}>
                    <option value="gke_agent_sandbox">GKE Sandbox</option>
                    <option value="docker">Docker</option>
                  </select>
                  {eSandboxProvider === "gke_agent_sandbox" && (
                    <input className="w-24 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px]" value={eWarmPool} onChange={(e) => setEWarmPool(e.target.value)} placeholder="WarmPool" />
                  )}
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">System Prompt</label>
            <textarea rows={4} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono" value={ePrompt} onChange={(e) => setEPrompt(e.target.value)} />
          </div>

          {/* 3-Column Bindings Picker */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Skills */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2">
              <div className="text-xs font-medium text-amber-300">挂载 Skills ({selectedSkills.length})</div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {skills.map((s) => (
                  <label key={s.id} className="flex items-start gap-2 text-xs cursor-pointer p-1.5 rounded hover:bg-slate-900">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={selectedSkills.includes(s.id)}
                      onChange={() => toggleId(selectedSkills, setSelectedSkills, s.id)}
                    />
                    <div>
                      <div className="text-slate-200">{s.name}</div>
                      <div className="text-[10px] text-slate-500">{s.kind} · {s.scope}</div>
                    </div>
                  </label>
                ))}
                {skills.length === 0 && <div className="text-[11px] text-slate-600">暂无可用 Skill</div>}
              </div>
            </div>

            {/* Custom Tools */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2">
              <div className="text-xs font-medium text-indigo-300">挂载自定义 Tools ({selectedTools.length})</div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {tools.map((t) => (
                  <label key={t.id} className="flex items-start gap-2 text-xs cursor-pointer p-1.5 rounded hover:bg-slate-900">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={selectedTools.includes(t.id)}
                      onChange={() => toggleId(selectedTools, setSelectedTools, t.id)}
                    />
                    <div>
                      <div className="text-slate-200">{t.display_name}</div>
                      <div className="text-[10px] text-slate-500">{t.tool_type} · {t.name}</div>
                    </div>
                  </label>
                ))}
                {tools.length === 0 && <div className="text-[11px] text-slate-600">暂无可用 Tool</div>}
              </div>
            </div>

            {/* MCP Servers */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2">
              <div className="text-xs font-medium text-emerald-300">挂载 MCP Servers ({selectedMcps.length})</div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {mcps.map((m) => (
                  <label key={m.id} className="flex items-start gap-2 text-xs cursor-pointer p-1.5 rounded hover:bg-slate-900">
                    <input
                      type="checkbox"
                      className="mt-0.5"
                      checked={selectedMcps.includes(m.id)}
                      onChange={() => toggleId(selectedMcps, setSelectedMcps, m.id)}
                    />
                    <div>
                      <div className="text-slate-200">{m.name}</div>
                      <div className="text-[10px] text-slate-500">{m.transport} · {m.cached_tools?.length || 0} tools</div>
                    </div>
                  </label>
                ))}
                {mcps.length === 0 && <div className="text-[11px] text-slate-600">暂无可用 MCP</div>}
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
            <button type="button" onClick={() => setEditAgent(null)} className="px-4 py-2 text-xs rounded-lg bg-slate-800">取消</button>
            <button disabled={savingConfig} type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">
              {savingConfig ? "保存中..." : "保存草稿编排"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 3: Publish & Version Rollback */}
      <Modal
        open={Boolean(versionAgent)}
        title={`Agent 版本发布与回滚 — ${versionAgent?.name || ""}`}
        subtitle="每次发布固化完整不可变快照（含 Prompt、Model、Skills/Tools/MCP 绑定），并关联 Trace 便于版本对比"
        maxWidth="max-w-2xl"
        onClose={() => setVersionAgent(null)}
      >
        <div className="space-y-5">
          {/* Publish Form */}
          <form onSubmit={handlePublishVersion} className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-3">
            <div className="text-xs font-medium text-indigo-300 flex items-center gap-1.5">
              <Rocket className="w-3.5 h-3.5" /> 将当前草稿发布为新不可变版本
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input required className="bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs" placeholder="版本标签如 v1.0" value={pubLabel} onChange={(e) => setPubLabel(e.target.value)} />
              <input className="col-span-2 bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs" placeholder="发布说明 (Changelog)" value={pubLog} onChange={(e) => setPubLog(e.target.value)} />
            </div>
            <div className="flex justify-end">
              <button disabled={publishing} type="submit" className="bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-1.5 rounded-lg">
                {publishing ? "发布中..." : "立即发布快照"}
              </button>
            </div>
          </form>

          {/* History List */}
          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-400">历史发布快照 ({versionsData.items.length})</div>
            {versionsData.items.map((v) => {
              const isActive = v.id === versionsData.published_version_id;
              return (
                <div
                  key={v.id}
                  className={`p-3 rounded-xl border flex items-center justify-between gap-3 ${
                    isActive ? "bg-indigo-950/30 border-indigo-500/60" : "bg-slate-950 border-slate-800"
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 text-xs font-medium">
                      <span className="text-white">#{v.version_number} ({v.version_label})</span>
                      {isActive && (
                        <span className="text-[10px] bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 px-1.5 py-0.5 rounded">
                          当前线上生效
                        </span>
                      )}
                      <span className="text-[10px] text-slate-500">{v.harness_type}</span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Skills: {v.skills_count} · Tools: {v.tools_count} · MCP: {v.mcp_count}
                      {v.changelog ? ` · ${v.changelog}` : ""}
                    </div>
                  </div>
                  {!isActive && (
                    <button
                      onClick={() => handleRollback(v.id)}
                      className="flex items-center gap-1 text-xs bg-slate-800 hover:bg-indigo-600 px-2.5 py-1.5 rounded-lg shrink-0 transition"
                    >
                      <RotateCcw className="w-3 h-3" /> 回滚此版
                    </button>
                  )}
                </div>
              );
            })}
            {versionsData.items.length === 0 && (
              <div className="text-xs text-slate-500 text-center py-4">尚未发布过任何版本，可在上方发布第一个快照。</div>
            )}
          </div>
        </div>
      </Modal>
    </div>
  );
}
