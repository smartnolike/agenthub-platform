import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  BookOpen,
  Bot,
  Box,
  Check,
  Copy,
  Cpu,
  Eye,
  Globe,
  History,
  Layers,
  MessageSquare,
  Play,
  Plus,
  Rocket,
  RotateCcw,
  Search,
  Server,
  Settings2,
  Shield,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch, apiRawFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";

interface AgentsPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
  onChatWithAgent?: (agentId: string) => void;
  onOpenTraces?: () => void;
}

interface SandboxPolicyState {
  enabled: boolean;
  provider: string;
  warm_pool: string;
  image: string;
  network_egress: string;
}

function SandboxConfigCard({
  value,
  onChange,
}: {
  value: SandboxPolicyState;
  onChange: (next: SandboxPolicyState) => void;
}) {
  const { tr } = useI18n();
  return (
    <div
      className={`rounded-2xl border transition-all ${
        value.enabled
          ? "bg-indigo-950/20 border-indigo-500/40"
          : "bg-zinc-950/70 border-zinc-800/90"
      }`}
    >
      {/* Header Row with Modern Toggle Switch */}
      <div className="flex items-center justify-between gap-4 px-4 py-3.5">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
              value.enabled
                ? "bg-indigo-500/20 border-indigo-500/40 text-indigo-300"
                : "bg-zinc-900 border-zinc-800 text-zinc-500"
            }`}
          >
            <Terminal className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-100">
              {tr("代码执行沙箱（Agent Sandbox）", "Code Execution Sandbox")}
            </div>
            <div className="text-[11px] text-zinc-400 mt-0.5 truncate">
              {tr(
                "按需懒创建 · 按会话复用工作区 · 零宿主机凭据注入",
                "Lazy on-demand provisioning · Per-thread workspace reuse · Zero host credential injection",
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={value.enabled}
          onClick={() => onChange({ ...value, enabled: !value.enabled })}
          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
            value.enabled ? "bg-indigo-600" : "bg-zinc-700"
          }`}
        >
          <span
            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition ${
              value.enabled ? "translate-x-5" : "translate-x-0"
            }`}
          />
        </button>
      </div>

      {/* Expanded Clean 3-Column Config */}
      {value.enabled && (
        <div className="px-4 pb-4 pt-3 border-t border-indigo-500/20 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
              {tr("沙箱运行引擎", "Sandbox Runtime")}
            </label>
            <select
              className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3 py-2 text-xs text-zinc-100 focus:outline-none"
              value={value.provider}
              onChange={(e) => onChange({ ...value, provider: e.target.value })}
            >
              <option value="gke_agent_sandbox">{tr("GKE Agent Sandbox (生产)", "GKE Agent Sandbox (Prod)")}</option>
              <option value="docker">{tr("Local Docker (本地开发)", "Local Docker (Dev)")}</option>
            </select>
          </div>

          {value.provider === "gke_agent_sandbox" ? (
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                {tr("GKE WarmPool 名称", "GKE WarmPool Name")}
              </label>
              <input
                className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3 py-2 text-xs font-mono text-zinc-100 focus:outline-none"
                placeholder="python-std"
                value={value.warm_pool}
                onChange={(e) => onChange({ ...value, warm_pool: e.target.value })}
              />
            </div>
          ) : (
            <div>
              <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
                {tr("Docker 镜像", "Docker Image")}
              </label>
              <input
                className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3 py-2 text-xs font-mono text-zinc-100 focus:outline-none"
                placeholder="python:3.12-slim"
                value={value.image}
                onChange={(e) => onChange({ ...value, image: e.target.value })}
              />
            </div>
          )}

          <div>
            <label className="block text-[11px] font-medium text-zinc-400 mb-1.5">
              {tr("出网安全策略", "Network Egress Policy")}
            </label>
            <select
              className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3 py-2 text-xs text-zinc-100 focus:outline-none"
              value={value.network_egress}
              onChange={(e) => onChange({ ...value, network_egress: e.target.value })}
            >
              <option value="restricted">{tr("受控出网 (restricted)", "Restricted (restricted)")}</option>
              <option value="none">{tr("完全断网 (none)", "Air-gapped (none)")}</option>
              <option value="allow">{tr("允许出网 (allow)", "Allowed (allow)")}</option>
            </select>
          </div>
        </div>
      )}
    </div>
  );
}

const DEFAULT_SANDBOX: SandboxPolicyState = {
  enabled: false,
  provider: "gke_agent_sandbox",
  warm_pool: "python-std",
  image: "python:3.12-slim",
  network_egress: "restricted",
};

export function AgentsPanel({ tenantId, isPlatformAdmin, onChatWithAgent, onOpenTraces }: AgentsPanelProps) {
  const { tr } = useI18n();
  const [agents, setAgents] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [skills, setSkills] = useState<any[]>([]);
  const [tools, setTools] = useState<any[]>([]);
  const [mcps, setMcps] = useState<any[]>([]);
  const [knowledgeBases, setKnowledgeBases] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [scopeFilter, setScopeFilter] = useState<"" | "tenant" | "global">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmDeleteAgent, setConfirmDeleteAgent] = useState<any>(null);
  const [confirmForkAgent, setConfirmForkAgent] = useState<any>(null);

  // Full-width Agent Detail Preview
  const [detailAgent, setDetailAgent] = useState<any | null>(null);
  const [detailVersions, setDetailVersions] = useState<any[]>([]);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [expandedDetailMcps, setExpandedDetailMcps] = useState<Record<string, boolean>>({});

  // Create Agent Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [cScope, setCScope] = useState("tenant");
  const [cSlug, setCSlug] = useState("");
  const [cName, setCName] = useState("");
  const [cDesc, setCDesc] = useState("");
  const [cModelId, setCModelId] = useState("");
  const [cPrompt, setCPrompt] = useState("You are a helpful enterprise AI agent.");
  const [cSandbox, setCSandbox] = useState<SandboxPolicyState>(DEFAULT_SANDBOX);

  // Orchestrate & Bindings Modal
  const [editAgent, setEditAgent] = useState<any>(null);
  const [editTab, setEditTab] = useState<"base" | "bindings">("base");
  const [ePrompt, setEPrompt] = useState("");
  const [eModelId, setEModelId] = useState("");
  const [eRecursionLimit, setERecursionLimit] = useState<number>(40);
  const [eSandbox, setESandbox] = useState<SandboxPolicyState>(DEFAULT_SANDBOX);
  const [skillConfigs, setSkillConfigs] = useState<Record<string, { pinned_version_id: string | null }>>({});
  const [skillVersionsMap, setSkillVersionsMap] = useState<Record<string, any[]>>({});
  const [toolConfigs, setToolConfigs] = useState<Record<string, { require_approval_override: boolean | null }>>({});
  const [mcpConfigs, setMcpConfigs] = useState<
    Record<string, { allowed_tools: string[] | null; approval_required_tools: string[] }>
  >({});
  const [kbConfigs, setKbConfigs] = useState<
    Record<string, { top_k: number; retrieval_mode: string; rerank_model_id: string | null; score_threshold: number }>
  >({});
  const [bindSkillQuery, setBindSkillQuery] = useState("");
  const [bindToolQuery, setBindToolQuery] = useState("");
  const [bindMcpQuery, setBindMcpQuery] = useState("");
  const [bindKbQuery, setBindKbQuery] = useState("");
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

  // Quick Debug Playground
  const [activeAgent, setActiveAgent] = useState<any>(null);
  const [runMode, setRunMode] = useState<"draft" | "published">("published");
  const [prompt, setPrompt] = useState("");
  const [streamLog, setStreamLog] = useState("");
  const [running, setRunning] = useState(false);

  async function loadAll() {
    setError("");
    try {
      const [aRes, mRes, sRes, tRes, mcpRes, kbRes] = await Promise.all([
        apiFetch("/agents"),
        apiFetch("/models/resolved"),
        apiFetch("/skills"),
        apiFetch("/tools"),
        apiFetch("/mcp-servers"),
        apiFetch("/knowledge-bases"),
      ]);
      setAgents(aRes.items || []);
      setModels(mRes.items || []);
      setSkills(sRes.items || []);
      setTools(tRes.items || []);
      setMcps(mcpRes.items || []);
      setKnowledgeBases(kbRes.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    if (tenantId) loadAll();
  }, [tenantId]);

  const filteredAgents = useMemo(() => {
    return agents.filter((a) => {
      if (scopeFilter && a.scope !== scopeFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          a.name?.toLowerCase().includes(q) ||
          a.slug?.toLowerCase().includes(q) ||
          (a.description || "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [agents, search, scopeFilter]);

  const publishedCount = agents.filter((a) => a.status === "published").length;
  const globalCount = agents.filter((a) => a.scope === "global").length;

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
          sandbox_policy: cSandbox,
        }),
      });
      setShowCreateModal(false);
      setCSlug("");
      setCName("");
      setCDesc("");
      setCSandbox(DEFAULT_SANDBOX);
      setNotice(
        tr(
          "Agent 创建成功，点击「编排绑定」可挂载 Skills、Tools 与 MCP",
          "Agent created. Click Orchestrate to bind Skills, Tools, and MCP servers.",
        ),
      );
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function openAgentDetail(agent: any) {
    setError("");
    try {
      const [detail, vData] = await Promise.all([
        apiFetch(`/agents/${agent.id}`),
        apiFetch(`/agents/${agent.id}/versions`),
      ]);
      setDetailAgent(detail);
      setDetailVersions(vData.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function openOrchestrate(agent: any) {
    setError("");
    try {
      const detail = await apiFetch(`/agents/${agent.id}`);
      setEditAgent(detail);
      setEditTab("base");
      setBindSkillQuery("");
      setBindToolQuery("");
      setBindMcpQuery("");
      setBindKbQuery("");
      setEPrompt(detail.system_prompt || "");
      setEModelId(detail.default_model_id || "");
      setERecursionLimit(Number(detail.harness_config?.recursion_limit) || 40);
      setESandbox({
        enabled: Boolean(detail.sandbox_policy?.enabled),
        provider: detail.sandbox_policy?.provider || "gke_agent_sandbox",
        warm_pool: detail.sandbox_policy?.warm_pool || "python-std",
        image: detail.sandbox_policy?.image || "python:3.12-slim",
        network_egress: detail.sandbox_policy?.network_egress || "restricted",
      });
      const nextSkillCfg: Record<string, { pinned_version_id: string | null }> = {};
      for (const x of (detail.skill_bindings || []).filter((b: any) => b.enabled)) {
        nextSkillCfg[x.skill_id] = { pinned_version_id: x.pinned_version_id || null };
        ensureSkillVersionsLoaded(x.skill_id);
      }
      setSkillConfigs(nextSkillCfg);
      const nextToolCfg: Record<string, { require_approval_override: boolean | null }> = {};
      for (const x of (detail.tool_bindings || []).filter((b: any) => b.enabled)) {
        nextToolCfg[x.custom_tool_id] = {
          require_approval_override:
            typeof x.require_approval_override === "boolean" ? x.require_approval_override : null,
        };
      }
      setToolConfigs(nextToolCfg);

      const nextMcpCfg: Record<string, { allowed_tools: string[] | null; approval_required_tools: string[] }> = {};
      for (const x of (detail.mcp_bindings || []).filter((b: any) => b.enabled)) {
        nextMcpCfg[x.mcp_server_id] = {
          allowed_tools: Array.isArray(x.allowed_tools) ? x.allowed_tools : null,
          approval_required_tools: Array.isArray(x.approval_required_tools) ? x.approval_required_tools : [],
        };
      }
      setMcpConfigs(nextMcpCfg);

      const nextKbCfg: Record<
        string,
        { top_k: number; retrieval_mode: string; rerank_model_id: string | null; score_threshold: number }
      > = {};
      for (const x of (detail.knowledge_bindings || []).filter((b: any) => b.enabled)) {
        nextKbCfg[x.kb_id] = {
          top_k: Number(x.top_k || 5),
          retrieval_mode: x.retrieval_mode || "hybrid",
          rerank_model_id: x.rerank_model_id || null,
          score_threshold: Number(x.score_threshold || 0),
        };
      }
      setKbConfigs(nextKbCfg);
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function ensureSkillVersionsLoaded(skillId: string) {
    if (skillVersionsMap[skillId]) return;
    try {
      const res = await apiFetch(`/skills/${skillId}/versions`);
      setSkillVersionsMap((prev) => ({ ...prev, [skillId]: res.items || [] }));
    } catch {
      // ignore
    }
  }

  function toggleSkillSelection(skillId: string) {
    setSkillConfigs((prev) => {
      if (prev[skillId]) {
        const copy = { ...prev };
        delete copy[skillId];
        return copy;
      }
      ensureSkillVersionsLoaded(skillId);
      return { ...prev, [skillId]: { pinned_version_id: null } };
    });
  }

  function toggleToolSelection(toolId: string) {
    setToolConfigs((prev) => {
      if (prev[toolId]) {
        const copy = { ...prev };
        delete copy[toolId];
        return copy;
      }
      return { ...prev, [toolId]: { require_approval_override: null } };
    });
  }

  function toggleToolApprovalOverride(toolId: string, toolDefaultApproval: boolean) {
    setToolConfigs((prev) => {
      const cur = prev[toolId];
      if (!cur) return prev;
      const effective = cur.require_approval_override ?? toolDefaultApproval;
      return { ...prev, [toolId]: { require_approval_override: !effective } };
    });
  }

  function toggleMcpSelection(mcpId: string) {
    setMcpConfigs((prev) => {
      if (prev[mcpId]) {
        const copy = { ...prev };
        delete copy[mcpId];
        return copy;
      }
      return { ...prev, [mcpId]: { allowed_tools: null, approval_required_tools: [] } };
    });
  }

  function toggleMcpToolWhitelist(mcpId: string, toolName: string, allToolNames: string[]) {
    setMcpConfigs((prev) => {
      const cur = prev[mcpId];
      if (!cur) return prev;
      const base = cur.allowed_tools === null ? [...allToolNames] : [...cur.allowed_tools];
      const next = base.includes(toolName) ? base.filter((n) => n !== toolName) : [...base, toolName];
      return { ...prev, [mcpId]: { ...cur, allowed_tools: next } };
    });
  }

  function toggleMcpToolApproval(mcpId: string, toolName: string) {
    setMcpConfigs((prev) => {
      const cur = prev[mcpId];
      if (!cur) return prev;
      const list = cur.approval_required_tools;
      const next = list.includes(toolName) ? list.filter((n) => n !== toolName) : [...list, toolName];
      return { ...prev, [mcpId]: { ...cur, approval_required_tools: next } };
    });
  }

  function toggleKbSelection(kb: any) {
    setKbConfigs((prev) => {
      if (prev[kb.id]) {
        const copy = { ...prev };
        delete copy[kb.id];
        return copy;
      }
      return {
        ...prev,
        [kb.id]: {
          top_k: Number(kb.default_top_k || 5),
          retrieval_mode: kb.default_retrieval_mode || "hybrid",
          rerank_model_id: kb.default_rerank_model_id || null,
          score_threshold: Number(kb.default_score_threshold || 0),
        },
      };
    });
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
            sandbox_policy: eSandbox,
            harness_config: {
              ...(editAgent.harness_config || {}),
              recursion_limit: Math.max(10, Math.min(250, Number(eRecursionLimit) || 40)),
            },
          }),
        }),
        apiFetch(`/agents/${editAgent.id}/bindings/skills`, {
          method: "PUT",
          body: JSON.stringify(
            Object.entries(skillConfigs).map(([skill_id, cfg], idx) => ({
              skill_id,
              pinned_version_id: cfg.pinned_version_id,
              priority: (idx + 1) * 10,
              enabled: true,
            })),
          ),
        }),
        apiFetch(`/agents/${editAgent.id}/bindings/tools`, {
          method: "PUT",
          body: JSON.stringify(
            Object.entries(toolConfigs).map(([custom_tool_id, cfg]) => ({
              custom_tool_id,
              require_approval_override: cfg.require_approval_override,
              enabled: true,
            })),
          ),
        }),
        apiFetch(`/agents/${editAgent.id}/bindings/mcp`, {
          method: "PUT",
          body: JSON.stringify(
            Object.entries(mcpConfigs).map(([mcp_server_id, cfg]) => ({
              mcp_server_id,
              allowed_tools: cfg.allowed_tools,
              approval_required_tools: cfg.approval_required_tools,
              enabled: true,
            })),
          ),
        }),
        apiFetch(`/agents/${editAgent.id}/bindings/knowledge`, {
          method: "PUT",
          body: JSON.stringify(
            Object.entries(kbConfigs).map(([kb_id, cfg]) => ({
              kb_id,
              top_k: Number(cfg.top_k || 5),
              retrieval_mode: cfg.retrieval_mode || "hybrid",
              rerank_model_id: cfg.rerank_model_id || null,
              score_threshold: Number(cfg.score_threshold || 0),
              enabled: true,
            })),
          ),
        }),
      ]);
      const savedAgentId = editAgent.id;
      setEditAgent(null);
      setNotice(
        tr(
          "Agent 草稿配置与能力绑定已保存（如需线上生效请点击发布版本）",
          "Agent draft & capability bindings saved (publish a version to go live).",
        ),
      );
      await loadAll();
      if (detailAgent?.id === savedAgentId) {
        await openAgentDetail({ id: savedAgentId });
      }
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
      setNotice(
        tr(
          `已发布不可变快照 ${res.version_label} 并设为线上生效版`,
          `Published immutable snapshot ${res.version_label} as active live version`,
        ),
      );
      await loadAll();
      await openVersions({ ...versionAgent, latest_version_number: res.version_number });
      if (detailAgent?.id === versionAgent.id) {
        await openAgentDetail(versionAgent);
      }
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
      setNotice(tr(`Agent 线上版本已回滚至 ${res.version_label}`, `Rolled back live version to ${res.version_label}`));
      await openVersions(versionAgent);
      await loadAll();
      if (detailAgent?.id === versionAgent.id) {
        await openAgentDetail(versionAgent);
      }
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function executeForkAgent() {
    if (!confirmForkAgent) return;
    const agent = confirmForkAgent;
    setConfirmForkAgent(null);
    const newSlug = `${agent.slug}-copy-${Date.now().toString().slice(-4)}`;
    setError("");
    try {
      await apiFetch(`/agents/${agent.id}/fork`, {
        method: "POST",
        body: JSON.stringify({ slug: newSlug, name: `${agent.name} (Copy)` }),
      });
      setNotice(tr(`已克隆 Agent 为「${agent.name} (Copy)」`, `Forked agent as "${agent.name} (Copy)"`));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function executeDeleteAgent() {
    if (!confirmDeleteAgent) return;
    const agent = confirmDeleteAgent;
    setConfirmDeleteAgent(null);
    setError("");
    try {
      await apiFetch(`/agents/${agent.id}`, { method: "DELETE" });
      if (activeAgent?.id === agent.id) setActiveAgent(null);
      if (detailAgent?.id === agent.id) setDetailAgent(null);
      setNotice(tr(`Agent「${agent.name}」已归档删除`, `Agent "${agent.name}" archived`));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function runAgentStream() {
    if (!activeAgent || !prompt.trim()) return;
    setRunning(true);
    setStreamLog("");
    try {
      const resp = await apiRawFetch(`/api/v1/agents/${activeAgent.id}/runs/stream`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ mode: runMode, input: { message: prompt } }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: { message: resp.statusText } }));
        throw new Error(err?.error?.message || `HTTP ${resp.status}`);
      }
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

  const modelById = useMemo(() => Object.fromEntries(models.map((m) => [m.id, m])), [models]);
  const chatModels = useMemo(
    () =>
      models.filter((m) => {
        const caps = (m.capabilities || []).map((c: string) => c.toLowerCase());
        return caps.length === 0 || caps.includes("chat") || !caps.every((c: string) => c === "embedding" || c === "rerank");
      }),
    [models],
  );
  const rerankModels = useMemo(
    () =>
      models.filter(
        (m) =>
          (m.capabilities || []).some((c: string) => c.toLowerCase() === "rerank") &&
          (editAgent?.scope !== "global" || m.scope === "global"),
      ),
    [models, editAgent?.scope],
  );
  const skillById = useMemo(() => Object.fromEntries(skills.map((s) => [s.id, s])), [skills]);
  const toolById = useMemo(() => Object.fromEntries(tools.map((t) => [t.id, t])), [tools]);
  const mcpById = useMemo(() => Object.fromEntries(mcps.map((m) => [m.id, m])), [mcps]);
  const kbById = useMemo(() => Object.fromEntries(knowledgeBases.map((k) => [k.id, k])), [knowledgeBases]);

  const filteredBindKbs = useMemo(() => {
    const q = bindKbQuery.trim().toLowerCase();
    return knowledgeBases.filter((k) => {
      if (editAgent?.scope === "global" && k.scope !== "global") return false;
      if (!q) return true;
      return (
        k.name?.toLowerCase().includes(q) ||
        k.slug?.toLowerCase().includes(q) ||
        (k.description || "").toLowerCase().includes(q)
      );
    });
  }, [knowledgeBases, bindKbQuery, editAgent?.scope]);

  const filteredBindSkills = useMemo(() => {
    const q = bindSkillQuery.trim().toLowerCase();
    if (!q) return skills;
    return skills.filter(
      (s) =>
        s.name?.toLowerCase().includes(q) ||
        s.slug?.toLowerCase().includes(q) ||
        s.kind?.toLowerCase().includes(q) ||
        s.description?.toLowerCase().includes(q),
    );
  }, [skills, bindSkillQuery]);

  const filteredBindTools = useMemo(() => {
    const q = bindToolQuery.trim().toLowerCase();
    if (!q) return tools;
    return tools.filter(
      (t) =>
        t.display_name?.toLowerCase().includes(q) ||
        t.name?.toLowerCase().includes(q) ||
        t.tool_type?.toLowerCase().includes(q) ||
        t.description?.toLowerCase().includes(q),
    );
  }, [tools, bindToolQuery]);

  const filteredBindMcps = useMemo(() => {
    const q = bindMcpQuery.trim().toLowerCase();
    if (!q) return mcps;
    return mcps.filter((m) => {
      if (
        m.name?.toLowerCase().includes(q) ||
        m.slug?.toLowerCase().includes(q) ||
        m.transport?.toLowerCase().includes(q)
      ) {
        return true;
      }
      const cached: any[] = m.cached_tools || [];
      return cached.some(
        (ct) => ct.name?.toLowerCase().includes(q) || ct.description?.toLowerCase().includes(q),
      );
    });
  }, [mcps, bindMcpQuery]);

  return (
    <div className="space-y-6">
      {detailAgent ? (
        /* ==================== Full-Width Agent Detail View ==================== */
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                onClick={() => setDetailAgent(null)}
                className="inline-flex items-center gap-1.5 text-xs bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 px-3 py-1.5 rounded-xl transition shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> {tr("返回 Agent Hub", "Back to Agent Hub")}
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-lg font-semibold text-white truncate">{detailAgent.name}</h2>
                  <span className="text-[11px] font-mono text-zinc-400 bg-zinc-900 border border-zinc-800 px-2 py-0.5 rounded-full">
                    {detailAgent.slug}
                  </span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full border font-medium ${
                      detailAgent.status === "published"
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                        : "bg-zinc-800 text-zinc-400 border-zinc-700"
                    }`}
                  >
                    {detailAgent.status === "published"
                      ? tr(`已发布 v${detailAgent.latest_version_number}`, `Published v${detailAgent.latest_version_number}`)
                      : tr("草稿态", "Draft")}
                  </span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-mono">
                    {detailAgent.harness_type}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">{detailAgent.description || tr("无描述", "No description")}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {onChatWithAgent && (
                <button
                  onClick={() => onChatWithAgent(detailAgent.id)}
                  className="inline-flex items-center gap-1.5 text-xs bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-medium px-3.5 py-1.5 rounded-xl transition shadow-md shadow-indigo-600/20"
                >
                  <MessageSquare className="w-3.5 h-3.5" /> {tr("去对话测试", "Test in Chat")}
                </button>
              )}
              {(detailAgent.scope === "tenant" || isPlatformAdmin) && (
                <>
                  <button
                    onClick={() => openOrchestrate(detailAgent)}
                    className="inline-flex items-center gap-1.5 text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-3 py-1.5 rounded-xl transition"
                  >
                    <Settings2 className="w-3.5 h-3.5 text-indigo-400" /> {tr("编排绑定", "Orchestrate")}
                  </button>
                  <button
                    onClick={() => openVersions(detailAgent)}
                    className="inline-flex items-center gap-1.5 text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-3 py-1.5 rounded-xl transition"
                  >
                    <History className="w-3.5 h-3.5 text-emerald-400" /> {tr("发布 / 回滚", "Publish / Rollback")}
                  </button>
                </>
              )}
              {onOpenTraces && (
                <button
                  onClick={onOpenTraces}
                  className="inline-flex items-center gap-1.5 text-xs bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 px-3 py-1.5 rounded-xl transition"
                >
                  <Activity className="w-3.5 h-3.5 text-amber-400" /> {tr("查看 Trace", "View Traces")}
                </button>
              )}
            </div>
          </div>

          <Toast message={notice} type="success" onClose={() => setNotice("")} />
          {error && <div className="text-xs text-rose-300 bg-rose-950/50 border border-rose-800/80 rounded-xl p-3">{error}</div>}

          {/* Summary Row: Model + Sandbox + Counts */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
            <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-4 space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-indigo-400" /> {tr("默认逻辑模型", "Default Model")}
              </div>
              {detailAgent.default_model_id && modelById[detailAgent.default_model_id] ? (
                <>
                  <div className="text-sm font-semibold text-white">{modelById[detailAgent.default_model_id].display_name}</div>
                  <div className="text-[11px] font-mono text-indigo-300">
                    {modelById[detailAgent.default_model_id].alias} → {modelById[detailAgent.default_model_id].model_id}
                  </div>
                </>
              ) : (
                <div className="text-xs text-zinc-400">
                  {tr("未绑定（使用 Dry-Run 或对话页临时覆盖）", "Unbound (Dry-Run or Chat model override)")}
                </div>
              )}
            </div>

            <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-4 space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                <Terminal className="w-3.5 h-3.5 text-emerald-400" /> {tr("沙盒执行策略", "Sandbox Policy")}
              </div>
              {detailAgent.sandbox_policy?.enabled ? (
                <>
                  <div className="text-sm font-semibold text-emerald-300">
                    {tr("已启用", "Enabled")} · {detailAgent.sandbox_policy.provider || "gke_agent_sandbox"}
                  </div>
                  <div className="text-[11px] font-mono text-zinc-400 truncate">
                    {detailAgent.sandbox_policy.provider === "docker"
                      ? detailAgent.sandbox_policy.image || "python:3.12-slim"
                      : `WarmPool: ${detailAgent.sandbox_policy.warm_pool || "python-std"}`}{" "}
                    · egress: {detailAgent.sandbox_policy.network_egress || "restricted"}
                  </div>
                </>
              ) : (
                <div className="text-xs text-zinc-400">
                  {tr("未启用代码沙盒（纯对话与工具调用模式）", "Sandbox disabled (chat & tool calling only)")}
                </div>
              )}
            </div>

            {(() => {
              const enabledToolBindings = (detailAgent.tool_bindings || []).filter((x: any) => x.enabled);
              const enabledMcpBindings = (detailAgent.mcp_bindings || []).filter((x: any) => x.enabled);
              let totalEffectiveTools = enabledToolBindings.length;
              let hitlToolsCount = 0;

              for (const tb of enabledToolBindings) {
                const t = toolById[tb.custom_tool_id];
                const isHitl =
                  tb.require_approval_override !== null && tb.require_approval_override !== undefined
                    ? Boolean(tb.require_approval_override)
                    : Boolean(t?.require_approval);
                if (isHitl) hitlToolsCount += 1;
              }
              for (const mb of enabledMcpBindings) {
                const srv = mcpById[mb.mcp_server_id];
                const cached: any[] = srv?.cached_tools || [];
                const allowedSet = Array.isArray(mb.allowed_tools) ? new Set(mb.allowed_tools) : null;
                const effectiveNames =
                  cached.length > 0
                    ? cached.map((ct) => ct.name).filter((n) => n && (allowedSet === null || allowedSet.has(n)))
                    : Array.isArray(mb.allowed_tools)
                      ? mb.allowed_tools
                      : [];
                const approvalSet = new Set<string>(mb.approval_required_tools || []);
                totalEffectiveTools += effectiveNames.length;
                for (const tn of effectiveNames) {
                  if (approvalSet.has(tn)) hitlToolsCount += 1;
                }
              }

              return (
                <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-4 space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                    <Box className="w-3.5 h-3.5 text-amber-400" /> {tr("已挂载能力与安全态势", "Capabilities & Security Posture")}
                  </div>
                  <div className="text-sm font-semibold text-white font-mono">
                    {(detailAgent.skill_bindings || []).filter((x: any) => x.enabled).length} Skills ·{" "}
                    {totalEffectiveTools} {tr("生效 Tools", "Active Tools")} · {enabledMcpBindings.length} MCP ·{" "}
                    {(detailAgent.knowledge_bindings || []).filter((x: any) => x.enabled).length} KB
                  </div>
                  <div className="flex items-center gap-2 text-[11px] flex-wrap">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${
                        hitlToolsCount > 0
                          ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                          : "bg-zinc-950 text-zinc-400 border-zinc-800"
                      }`}
                    >
                      <Shield className="w-3 h-3" />{" "}
                      {tr(`${hitlToolsCount} 个开启 HITL 审批`, `${hitlToolsCount} HITL Guarded`)}
                    </span>
                    <span className="text-zinc-500">
                      · {tr(`${detailVersions.length} 个发布快照`, `${detailVersions.length} snapshots`)}
                    </span>
                  </div>
                </div>
              );
            })()}
          </div>

          {/* System Prompt Preview */}
          <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl overflow-hidden">
            <div className="px-4 py-2.5 bg-zinc-950/70 border-b border-zinc-800 flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-200">
                {tr("System Prompt（系统人设与指令）", "System Prompt")}
              </span>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(detailAgent.system_prompt || "").catch(() => {});
                  setCopiedPrompt(true);
                  setTimeout(() => setCopiedPrompt(false), 1500);
                }}
                className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-white bg-zinc-900 border border-zinc-800 px-2.5 py-1 rounded-lg transition"
              >
                {copiedPrompt ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                {copiedPrompt ? tr("已复制", "Copied") : tr("复制", "Copy")}
              </button>
            </div>
            <pre className="p-4 text-xs font-mono text-zinc-300 whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
              {detailAgent.system_prompt || tr("（未设置 System Prompt）", "(No System Prompt configured)")}
            </pre>
          </div>

          {/* Mounted Capabilities Matrix (3 Columns) */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-4 space-y-2.5">
              <div className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5" /> {tr("已绑定 Skills", "Bound Skills")}
              </div>
              <div className="space-y-2">
                {(detailAgent.skill_bindings || []).filter((x: any) => x.enabled).map((sb: any) => {
                  const sk = skillById[sb.skill_id];
                  return (
                    <div key={sb.skill_id} className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-white truncate">{sk?.name || sb.skill_id}</span>
                        {sk?.kind && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400 font-mono">
                            {sk.kind}
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-zinc-500 font-mono">
                        {sb.pinned_version_id
                          ? tr("已锁定指定版本", "Pinned to specific version")
                          : tr("跟随 Skill 最新生效版", "Follows latest active version")}
                      </div>
                    </div>
                  );
                })}
                {(detailAgent.skill_bindings || []).filter((x: any) => x.enabled).length === 0 && (
                  <div className="text-xs text-zinc-500 py-4 text-center">{tr("未挂载任何 Skill", "No skills bound")}</div>
                )}
              </div>
            </div>

            <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-4 space-y-2.5">
              <div className="text-xs font-semibold text-indigo-300 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5" /> {tr("已绑定自定义 Tools", "Bound Custom Tools")}
                </span>
                <span className="text-[10px] font-mono text-zinc-500">
                  {(detailAgent.tool_bindings || []).filter((x: any) => x.enabled).length} {tr("项", "items")}
                </span>
              </div>
              <div className="space-y-2">
                {(detailAgent.tool_bindings || []).filter((x: any) => x.enabled).map((tb: any) => {
                  const t = toolById[tb.custom_tool_id];
                  const isOverridden =
                    tb.require_approval_override !== null && tb.require_approval_override !== undefined;
                  const effectiveApproval = isOverridden
                    ? Boolean(tb.require_approval_override)
                    : Boolean(t?.require_approval);
                  return (
                    <div key={tb.custom_tool_id} className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-white truncate" title={t?.description || ""}>
                          {t?.display_name || tb.custom_tool_id}
                        </span>
                        {effectiveApproval ? (
                          <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0 font-medium">
                            <Shield className="w-2.5 h-2.5" /> {tr("HITL 需审批", "HITL Approval")}
                          </span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-900 text-zinc-400 border border-zinc-800 shrink-0">
                            {tr("自动执行", "Auto-run")}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-500 font-mono">
                        <span className="truncate">{t ? `${t.tool_type} · ${t.name}` : tb.custom_tool_id}</span>
                        <span className="shrink-0">{isOverridden ? tr("编排覆盖", "Overridden") : tr("工具默认", "Tool default")}</span>
                      </div>
                    </div>
                  );
                })}
                {(detailAgent.tool_bindings || []).filter((x: any) => x.enabled).length === 0 && (
                  <div className="text-xs text-zinc-500 py-4 text-center">{tr("未挂载自定义 Tool", "No custom tools bound")}</div>
                )}
              </div>
            </div>

            <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-4 space-y-2.5">
              <div className="text-xs font-semibold text-emerald-300 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Server className="w-3.5 h-3.5" /> {tr("已绑定 MCP Servers", "Bound MCP Servers")}
                </span>
                <span className="text-[10px] font-mono text-zinc-500">
                  {(detailAgent.mcp_bindings || []).filter((x: any) => x.enabled).length} {tr("个服务", "servers")}
                </span>
              </div>
              <div className="space-y-2.5">
                {(detailAgent.mcp_bindings || []).filter((x: any) => x.enabled).map((mb: any) => {
                  const srv = mcpById[mb.mcp_server_id];
                  const cached: any[] = srv?.cached_tools || [];
                  const allowedSet = Array.isArray(mb.allowed_tools) ? new Set<string>(mb.allowed_tools) : null;
                  const approvalSet = new Set<string>(mb.approval_required_tools || []);

                  const effectiveTools: { name: string; description: string; hitl: boolean }[] =
                    cached.length > 0
                      ? cached
                          .filter((ct) => ct.name && (allowedSet === null || allowedSet.has(ct.name)))
                          .map((ct) => ({
                            name: ct.name,
                            description: ct.description || "",
                            hitl: approvalSet.has(ct.name),
                          }))
                      : Array.isArray(mb.allowed_tools)
                        ? mb.allowed_tools.map((tn: string) => ({
                            name: tn,
                            description: "",
                            hitl: approvalSet.has(tn),
                          }))
                        : [];

                  // Sort HITL-required tools first for immediate security visibility
                  effectiveTools.sort((a, b) => Number(b.hitl) - Number(a.hitl) || a.name.localeCompare(b.name));
                  const isExpanded = Boolean(expandedDetailMcps[mb.mcp_server_id]);
                  const visibleTools = isExpanded ? effectiveTools : effectiveTools.slice(0, 3);
                  const hiddenCount = effectiveTools.length - visibleTools.length;

                  return (
                    <div key={mb.mcp_server_id} className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-white truncate">{srv?.name || mb.mcp_server_id}</span>
                        <span className="text-[10px] font-mono text-zinc-400 shrink-0">
                          {mb.allowed_tools === null
                            ? tr(`全量 ${effectiveTools.length} 项`, `All ${effectiveTools.length}`)
                            : tr(
                                `白名单 ${effectiveTools.length}/${cached.length || effectiveTools.length}`,
                                `Allowlist ${effectiveTools.length}/${cached.length || effectiveTools.length}`,
                              )}
                        </span>
                      </div>

                      {visibleTools.length > 0 ? (
                        <div className="space-y-1 pt-1 border-t border-zinc-800/80">
                          {visibleTools.map((et) => (
                            <div
                              key={et.name}
                              title={et.description || et.name}
                              className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-zinc-900/70 border border-zinc-800/70 text-[11px]"
                            >
                              <span className="font-mono text-zinc-200 truncate">{et.name}</span>
                              {et.hitl ? (
                                <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0 font-medium">
                                  <Shield className="w-2.5 h-2.5" /> {tr("HITL 需审批", "HITL Approval")}
                                </span>
                              ) : (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-950 text-zinc-500 border border-zinc-800 shrink-0">
                                  {tr("自动执行", "Auto-run")}
                                </span>
                              )}
                            </div>
                          ))}
                          {effectiveTools.length > 3 && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedDetailMcps((prev) => ({
                                  ...prev,
                                  [mb.mcp_server_id]: !prev[mb.mcp_server_id],
                                }))
                              }
                              className="w-full text-center text-[11px] text-emerald-300 hover:underline pt-1"
                            >
                              {isExpanded
                                ? tr("收起工具列表", "Collapse tools")
                                : tr(
                                    `展开其余 ${hiddenCount} 个工具（共 ${effectiveTools.length} 个）`,
                                    `Show ${hiddenCount} more tools (${effectiveTools.length} total)`,
                                  )}
                            </button>
                          )}
                        </div>
                      ) : (
                        <div className="text-[11px] text-zinc-500 italic pt-1 border-t border-zinc-800/80">
                          {cached.length === 0
                            ? tr("尚未同步工具（前往 MCP Hub 同步后展示）", "No tools synced yet (sync in MCP Hub)")
                            : tr("白名单为空，当前未暴露任何工具", "Empty allowlist — no tools exposed")}
                        </div>
                      )}
                    </div>
                  );
                })}
                {(detailAgent.mcp_bindings || []).filter((x: any) => x.enabled).length === 0 && (
                  <div className="text-xs text-zinc-500 py-4 text-center">{tr("未挂载 MCP Server", "No MCP servers bound")}</div>
                )}
              </div>
            </div>
          </div>

          {/* Mounted Knowledge Bases (Agentic RAG) */}
          <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-4 space-y-2.5">
            <div className="text-xs font-semibold text-sky-300 flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <BookOpen className="w-3.5 h-3.5" /> {tr("已绑定企业知识库（Agentic RAG · search_knowledge）", "Bound Knowledge Bases (Agentic RAG · search_knowledge)")}
              </span>
              <span className="text-[10px] font-mono text-zinc-500">
                {(detailAgent.knowledge_bindings || []).filter((x: any) => x.enabled).length} {tr("个知识库", "KBs")}
              </span>
            </div>
            {(detailAgent.knowledge_bindings || []).filter((x: any) => x.enabled).length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {(detailAgent.knowledge_bindings || []).filter((x: any) => x.enabled).map((kbBind: any) => {
                  const kbObj = kbById[kbBind.kb_id];
                  const rrModel = kbBind.rerank_model_id ? modelById[kbBind.rerank_model_id] : null;
                  return (
                    <div key={kbBind.kb_id} className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-3 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-white truncate">{kbObj?.name || kbBind.kb_id}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30 font-mono">
                          {kbBind.retrieval_mode} · K={kbBind.top_k}
                        </span>
                      </div>
                      <div className="text-[10px] text-zinc-400 font-mono flex flex-wrap gap-2">
                        <span>threshold ≥ {Number(kbBind.score_threshold || 0).toFixed(2)}</span>
                        {rrModel && <span className="text-violet-300">Rerank: {rrModel.display_name}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-xs text-zinc-500 py-3 text-center">
                {tr("未绑定知识库（点击「编排绑定」可挂载企业知识库并自动启用 search_knowledge 工具）", "No knowledge bases bound (click Orchestrate to attach KBs and enable search_knowledge)")}
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-xl font-semibold text-white tracking-tight flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500/25 to-violet-500/25 border border-indigo-500/30 flex items-center justify-center text-indigo-300">
                  <Bot className="w-4 h-4" />
                </span>
                Agent Hub
              </h2>
              <p className="text-xs text-zinc-400 mt-1">
                {tr(
                  "编排多租户 DeepAgents、挂载双形态 Skills / 自定义 Tools / MCP、配置 GKE 沙箱与不可变版本发布",
                  "Orchestrate multi-tenant DeepAgents, bind Skills / Tools / MCP, configure sandboxes, and publish immutable snapshots",
                )}
              </p>
            </div>
            <button
              onClick={() => setShowCreateModal(true)}
              className="flex items-center gap-1.5 bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-xs font-medium px-4 py-2.5 rounded-xl transition shadow-lg shadow-indigo-600/20"
            >
              <Plus className="w-4 h-4" /> {tr("新建 Agent", "New Agent")}
            </button>
          </div>

          {/* KPI Strip + Search/Filter */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3.5 flex items-center justify-between">
              <div>
                <div className="text-[11px] text-zinc-500">{tr("Agent 总数", "Total Agents")}</div>
                <div className="text-xl font-semibold font-mono text-white mt-0.5">{agents.length}</div>
              </div>
              <Layers className="w-5 h-5 text-indigo-400/70" />
            </div>
            <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3.5 flex items-center justify-between">
              <div>
                <div className="text-[11px] text-zinc-500">{tr("已发布上线", "Published")}</div>
                <div className="text-xl font-semibold font-mono text-emerald-400 mt-0.5">{publishedCount}</div>
              </div>
              <Rocket className="w-5 h-5 text-emerald-400/70" />
            </div>
            <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3.5 flex items-center justify-between">
              <div>
                <div className="text-[11px] text-zinc-500">{tr("全局共享 / 模板", "Global / Templates")}</div>
                <div className="text-xl font-semibold font-mono text-violet-300 mt-0.5">{globalCount}</div>
              </div>
              <Globe className="w-5 h-5 text-violet-400/70" />
            </div>
            <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3.5 flex items-center justify-between">
              <div>
                <div className="text-[11px] text-zinc-500">{tr("可用能力资产", "Available Assets")}</div>
                <div className="text-xs font-mono text-zinc-200 mt-1">
                  {skills.length} Skills · {tools.length} Tools · {mcps.length} MCP
                </div>
              </div>
              <Box className="w-5 h-5 text-amber-400/70" />
            </div>
          </div>

          {/* Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-2.5" />
              <input
                className="w-full bg-zinc-900/70 border border-zinc-800 focus:border-indigo-500 rounded-xl pl-9 pr-3 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none transition"
                placeholder={tr("搜索 Agent 名称、slug 或描述...", "Search agent name, slug, or description...")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <div className="flex bg-zinc-900/80 border border-zinc-800 rounded-xl p-0.5 text-xs">
              {(
                [
                  { id: "", label: tr("全部", "All") },
                  { id: "tenant", label: tr("租户私有", "Tenant") },
                  { id: "global", label: tr("全局共享", "Global") },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  onClick={() => setScopeFilter(f.id)}
                  className={`px-3 py-1 rounded-lg transition ${
                    scopeFilter === f.id ? "bg-indigo-600 text-white font-medium" : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <Toast message={notice} type="success" onClose={() => setNotice("")} />
          {error && <div className="text-xs text-rose-300 bg-rose-950/50 border border-rose-800/80 rounded-xl p-3">{error}</div>}

          {/* Agent Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredAgents.map((a) => {
              const isSelected = activeAgent?.id === a.id;
              const isPub = a.status === "published";
              return (
                <div
                  key={a.id}
                  onClick={() => setActiveAgent(isSelected ? null : a)}
                  className={`group cursor-pointer rounded-2xl border p-5 transition-all flex flex-col justify-between gap-4 ${
                    isSelected
                      ? "bg-gradient-to-b from-indigo-950/40 to-zinc-900/90 border-indigo-500/60 shadow-lg shadow-indigo-500/10"
                      : "bg-zinc-900/60 border-zinc-800/80 hover:border-zinc-700 hover:bg-zinc-900/90"
                  }`}
                >
                  <div className="space-y-3">
                    {/* Card Top */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500/20 to-violet-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-300 shrink-0">
                          <Bot className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openAgentDetail(a);
                            }}
                            className="font-semibold text-sm text-white hover:text-indigo-300 transition truncate block text-left"
                          >
                            {a.name}
                          </button>
                          <div className="text-[11px] font-mono text-zinc-500 truncate">{a.slug}</div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <button
                          onClick={() => setConfirmForkAgent(a)}
                          className="text-zinc-500 hover:text-indigo-300 p-1.5 rounded-lg hover:bg-zinc-800 transition"
                          title={tr("克隆 / Fork 为新 Agent", "Fork as new Agent")}
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                        {(a.scope === "tenant" || isPlatformAdmin) && (
                          <button
                            onClick={() => setConfirmDeleteAgent(a)}
                            className="text-zinc-500 hover:text-rose-400 p-1.5 rounded-lg hover:bg-zinc-800 transition"
                            title={tr("删除 Agent", "Delete Agent")}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Description */}
                    <p className="text-xs text-zinc-400 line-clamp-2 min-h-[2rem] leading-relaxed">
                      {a.description ||
                        tr(
                          "基于 DeepAgents Harness 构建的企业级智能体，支持多工具编排与版本灰度发布。",
                          "Enterprise agent built on DeepAgents Harness with multi-tool orchestration and immutable releases.",
                        )}
                    </p>

                    {/* Metadata Badges */}
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                      <span
                        className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border font-medium ${
                          isPub
                            ? "bg-emerald-500/10 text-emerald-300 border-emerald-500/30"
                            : "bg-zinc-800/80 text-zinc-400 border-zinc-700"
                        }`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${isPub ? "bg-emerald-400" : "bg-zinc-500"}`} />
                        {isPub ? tr(`已发布 v${a.latest_version_number}`, `Published v${a.latest_version_number}`) : tr("草稿态", "Draft")}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/25 font-mono">
                        {a.harness_type}
                      </span>
                      <span className="px-2 py-0.5 rounded-full bg-zinc-950 text-zinc-400 border border-zinc-800">
                        {a.scope === "global" ? tr("全局共享", "Global") : tr("租户私有", "Tenant")}
                      </span>
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div className="pt-3 border-t border-zinc-800/80 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={() => openAgentDetail(a)}
                      className={`flex items-center justify-center gap-1 text-xs bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-zinc-200 px-3 py-2 rounded-xl transition font-medium ${
                        a.scope === "global" && !isPlatformAdmin ? "flex-1" : ""
                      }`}
                      title={tr("查看 Agent 只读配置全景", "Inspect full read-only Agent configuration")}
                    >
                      <Eye className="w-3.5 h-3.5 text-emerald-400" /> {tr("详情", "Details")}
                    </button>
                    {a.scope === "tenant" || isPlatformAdmin ? (
                      <>
                        <button
                          onClick={() => openOrchestrate(a)}
                          className="flex-1 flex items-center justify-center gap-1.5 text-xs bg-zinc-800/90 hover:bg-zinc-700 text-zinc-100 py-2 rounded-xl transition font-medium"
                        >
                          <Settings2 className="w-3.5 h-3.5 text-indigo-400" /> {tr("编排", "Orchestrate")}
                        </button>
                        <button
                          onClick={() => openVersions(a)}
                          className="flex-1 flex items-center justify-center gap-1.5 text-xs bg-indigo-500/15 hover:bg-indigo-600 text-indigo-200 hover:text-white border border-indigo-500/30 py-2 rounded-xl transition font-medium"
                        >
                          <History className="w-3.5 h-3.5" /> {tr("发布", "Publish")}
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => setConfirmForkAgent(a)}
                        className="flex-1 flex items-center justify-center gap-1.5 text-xs bg-indigo-500/15 hover:bg-indigo-600 text-indigo-200 hover:text-white border border-indigo-500/30 py-2 rounded-xl transition font-medium"
                      >
                        <Copy className="w-3.5 h-3.5" /> {tr("克隆到本租户", "Fork to Tenant")}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {filteredAgents.length === 0 && (
              <div className="col-span-full bg-zinc-900/40 border border-dashed border-zinc-800 rounded-2xl p-12 text-center space-y-3">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-500">
                  <Bot className="w-6 h-6" />
                </div>
                <div className="text-sm font-medium text-zinc-300">{tr("暂无匹配的 Agent", "No matching agents")}</div>
                <p className="text-xs text-zinc-500">
                  {tr("点击右上角「新建 Agent」创建你的第一个 DeepAgent，或调整筛选条件。", "Click New Agent above to create your first DeepAgent, or adjust filters.")}
                </p>
              </div>
            )}
          </div>

          {/* Inline SSE Debug Drawer (when clicking any Agent card) */}
          {activeAgent && (
            <div className="bg-zinc-900/80 border border-indigo-500/40 rounded-2xl p-5 space-y-3 shadow-xl">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-semibold text-indigo-300 flex items-center gap-2">
                  <Terminal className="w-4 h-4" /> {tr("快速 SSE 事件调试", "Quick SSE Event Debugger")} — {activeAgent.name}
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-zinc-400">{tr("运行模式:", "Mode:")}</span>
                  <select
                    className="bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1 text-xs text-zinc-200"
                    value={runMode}
                    onChange={(e) => setRunMode(e.target.value as "draft" | "published")}
                  >
                    <option value="published">{tr("线上发布版 (published)", "Published (published)")}</option>
                    <option value="draft">{tr("草稿调试态 (draft)", "Draft Debug (draft)")}</option>
                  </select>
                </div>
              </div>
              <div className="flex gap-2">
                <input
                  className="flex-1 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2 text-sm text-white focus:outline-none"
                  placeholder={tr("输入测试消息，实时查看底层原始 SSE 事件流...", "Enter a test prompt to inspect raw SSE stream events...")}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && runAgentStream()}
                />
                <button
                  disabled={running}
                  onClick={runAgentStream}
                  className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2 rounded-xl text-xs font-semibold text-white transition"
                >
                  <Play className="w-3.5 h-3.5" /> {running ? tr("运行中...", "Running...") : tr("发送调试", "Run Debug")}
                </button>
              </div>
              {streamLog && (
                <pre className="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-64">
                  {streamLog}
                </pre>
              )}
            </div>
          )}
        </>
      )}

      {/* Modal 1: Create Agent */}
      <Modal
        open={showCreateModal}
        title={tr("新建 Agent", "New Agent")}
        subtitle={tr(
          "配置基础属性、默认模型与代码执行沙箱，创建后可随时挂载 Skills / Tools / MCP",
          "Configure basic properties, default model, and sandbox policy; bind Skills / Tools / MCP anytime after creation",
        )}
        maxWidth="max-w-2xl"
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowCreateModal(false);
        }}
      >
        <form onSubmit={handleCreateAgent} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                {tr("Slug（唯一标识）", "Slug (Unique Identifier)")}
              </label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2 text-sm font-mono text-white focus:outline-none"
                placeholder="sre-oncall-agent"
                value={cSlug}
                onChange={(e) => setCSlug(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">{tr("Agent 名称", "Agent Name")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2 text-sm text-white focus:outline-none"
                placeholder={tr("SRE 告警排障助手", "SRE On-call Assistant")}
                value={cName}
                onChange={(e) => setCName(e.target.value)}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium text-zinc-400 mb-1.5">{tr("默认逻辑模型", "Default Model")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2 text-sm text-white focus:outline-none"
                value={cModelId}
                onChange={(e) => setCModelId(e.target.value)}
              >
                <option value="">{tr("暂不绑定（Dry-Run 模拟模式）", "Unbound (Dry-Run simulation mode)")}</option>
                {chatModels
                  .filter((m) => cScope !== "global" || m.scope === "global")
                  .map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.display_name} ({m.alias})
                    </option>
                  ))}
              </select>
            </div>
            {isPlatformAdmin && (
              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1.5">{tr("作用域", "Scope")}</label>
                <select
                  className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2 text-sm text-white focus:outline-none"
                  value={cScope}
                  onChange={(e) => setCScope(e.target.value)}
                >
                  <option value="tenant">{tr("租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                  <option value="global">{tr("全局共享 / 模板 (global)", "Global Shared / Template (global)")}</option>
                </select>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5">{tr("简介描述（可选）", "Description (Optional)")}</label>
            <input
              className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2 text-sm text-white focus:outline-none"
              placeholder={tr("一句话说明这个 Agent 擅长解决什么问题...", "Briefly describe what this agent specializes in...")}
              value={cDesc}
              onChange={(e) => setCDesc(e.target.value)}
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-zinc-400 mb-1.5">System Prompt</label>
            <textarea
              rows={4}
              className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs font-mono text-zinc-100 focus:outline-none leading-relaxed"
              value={cPrompt}
              onChange={(e) => setCPrompt(e.target.value)}
            />
          </div>

          {/* Dedicated Clean Sandbox Toggle Card */}
          <SandboxConfigCard value={cSandbox} onChange={setCSandbox} />

          <div className="flex justify-end gap-2 pt-2 border-t border-zinc-800">
            <button type="button" onClick={() => setShowCreateModal(false)} className="px-4 py-2 text-xs rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white">
              {tr("创建 Agent", "Create Agent")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 2: Orchestration & Bindings (Clean 2-Tab Layout) */}
      <Modal
        open={Boolean(editAgent)}
        title={tr(`Agent 编排工作台 — ${editAgent?.name || ""}`, `Agent Orchestration — ${editAgent?.name || ""}`)}
        subtitle={tr(
          "编辑草稿配置与能力挂载，保存后前往「发布 / 回滚」即可生成不可变线上版本",
          "Edit draft config and capability bindings; publish a release afterwards to push live",
        )}
        maxWidth="max-w-3xl"
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setEditAgent(null);
        }}
      >
        <form onSubmit={handleSaveOrchestration} className="space-y-5">
          {/* Clean Tab Switcher */}
          <div className="flex bg-zinc-950 border border-zinc-800 rounded-xl p-1 text-xs">
            <button
              type="button"
              onClick={() => setEditTab("base")}
              className={`flex-1 py-2 rounded-lg font-medium transition flex items-center justify-center gap-1.5 ${
                editTab === "base" ? "bg-indigo-600 text-white shadow-sm" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Shield className="w-3.5 h-3.5" /> {tr("基础配置与沙箱策略", "Base Config & Sandbox")}
            </button>
            <button
              type="button"
              onClick={() => setEditTab("bindings")}
              className={`flex-1 py-2 rounded-lg font-medium transition flex items-center justify-center gap-1.5 ${
                editTab === "bindings" ? "bg-indigo-600 text-white shadow-sm" : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />{" "}
              {tr(
                `能力挂载（${Object.keys(skillConfigs).length + Object.keys(toolConfigs).length + Object.keys(mcpConfigs).length} 已选）`,
                `Capabilities (${Object.keys(skillConfigs).length + Object.keys(toolConfigs).length + Object.keys(mcpConfigs).length} selected)`,
              )}
            </button>
          </div>

          {editTab === "base" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">{tr("默认逻辑模型", "Default Model")}</label>
                  <select
                    className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-sm text-zinc-100 focus:outline-none"
                    value={eModelId}
                    onChange={(e) => setEModelId(e.target.value)}
                  >
                    <option value="">{tr("未绑定（Dry-Run 模拟模式）", "Unbound (Dry-Run simulation)")}</option>
                    {chatModels
                      .filter((m) => editAgent?.scope !== "global" || m.scope === "global")
                      .map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.display_name} ({m.alias})
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label
                    className="block text-xs font-medium text-zinc-400 mb-1.5"
                    title={tr("LangGraph 单次运行最大图步数（每轮工具调用约占 2~3 步，范围 10~250）", "LangGraph max graph steps per run (~2–3 steps per tool call, range 10–250)")}
                  >
                    {tr("最大循环步数", "Max Loop Steps")}
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={250}
                    className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-sm font-mono text-zinc-100 focus:outline-none"
                    value={eRecursionLimit}
                    onChange={(e) => setERecursionLimit(Number(e.target.value))}
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1.5">System Prompt</label>
                <textarea
                  rows={5}
                  className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-xs font-mono text-zinc-100 focus:outline-none leading-relaxed"
                  value={ePrompt}
                  onChange={(e) => setEPrompt(e.target.value)}
                />
              </div>

              {/* Clean Full-Width Sandbox Card */}
              <SandboxConfigCard value={eSandbox} onChange={setESandbox} />
            </div>
          )}

          {editTab === "bindings" && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
              {/* Skills (with Search & Version Pinning) */}
              <div className="bg-zinc-950/80 border border-zinc-800 rounded-2xl p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-amber-300 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" /> Skills
                  </span>
                  <span className="text-[10px] bg-amber-500/15 px-2 py-0.5 rounded-full">
                    {Object.keys(skillConfigs).length} / {skills.length}
                  </span>
                </div>
                <div className="relative">
                  <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={bindSkillQuery}
                    onChange={(e) => setBindSkillQuery(e.target.value)}
                    placeholder={tr("搜索 Skill 名称 / slug...", "Search skills...")}
                    className="w-full bg-zinc-900 border border-zinc-800 focus:border-amber-500/60 rounded-lg pl-7 pr-6 py-1.5 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none"
                  />
                  {bindSkillQuery && (
                    <button
                      type="button"
                      onClick={() => setBindSkillQuery("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {filteredBindSkills.map((s) => {
                    const cfg = skillConfigs[s.id];
                    const checked = Boolean(cfg);
                    const vers = skillVersionsMap[s.id] || [];
                    return (
                      <div
                        key={s.id}
                        className={`p-2.5 rounded-xl border transition space-y-2 ${
                          checked
                            ? "bg-amber-500/10 border-amber-500/40"
                            : "bg-zinc-900/50 border-zinc-800/80 hover:border-zinc-700"
                        }`}
                      >
                        <div
                          onClick={() => toggleSkillSelection(s.id)}
                          className="cursor-pointer flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-100 truncate">{s.name}</div>
                            <div className="text-[10px] text-zinc-500 mt-0.5">
                              {s.kind} · {s.scope}
                            </div>
                          </div>
                          <span
                            className={`w-4 h-4 rounded-md flex items-center justify-center shrink-0 mt-0.5 border ${
                              checked ? "bg-amber-500 border-amber-400 text-zinc-950" : "border-zinc-700"
                            }`}
                          >
                            {checked && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                        </div>
                        {checked && (
                          <div className="pt-1.5 border-t border-amber-500/20">
                            <select
                              className="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 text-[10px] text-zinc-300 focus:outline-none"
                              value={cfg.pinned_version_id || ""}
                              onChange={(e) =>
                                setSkillConfigs((prev) => ({
                                  ...prev,
                                  [s.id]: { pinned_version_id: e.target.value || null },
                                }))
                              }
                            >
                              <option value="">{tr("自动跟随最新 published 版", "Auto-follow latest active version")}</option>
                              {vers.map((v: any) => (
                                <option key={v.id} value={v.id}>
                                  {tr(`锁定 #${v.version_number} (${v.version_label})`, `Pin #${v.version_number} (${v.version_label})`)}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {filteredBindSkills.length === 0 && (
                    <div className="text-[11px] text-zinc-600 text-center py-6">
                      {bindSkillQuery.trim()
                        ? tr("无匹配的 Skill", "No matching skills")
                        : tr("暂无可用 Skill", "No skills available")}
                    </div>
                  )}
                </div>
              </div>

              {/* Custom Tools (with Search & Unified ShieldAlert HITL Toggle) */}
              <div className="bg-zinc-950/80 border border-zinc-800 rounded-2xl p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-indigo-300 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5" /> {tr("自定义 Tools", "Custom Tools")}
                  </span>
                  <span className="text-[10px] bg-indigo-500/15 px-2 py-0.5 rounded-full">
                    {Object.keys(toolConfigs).length} / {tools.length}
                  </span>
                </div>
                <div className="relative">
                  <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={bindToolQuery}
                    onChange={(e) => setBindToolQuery(e.target.value)}
                    placeholder={tr("搜索 Tool 名称 / 函数名...", "Search tools...")}
                    className="w-full bg-zinc-900 border border-zinc-800 focus:border-indigo-500/60 rounded-lg pl-7 pr-6 py-1.5 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none"
                  />
                  {bindToolQuery && (
                    <button
                      type="button"
                      onClick={() => setBindToolQuery("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
                  {filteredBindTools.map((t) => {
                    const cfg = toolConfigs[t.id];
                    const checked = Boolean(cfg);
                    const effectiveApproval = cfg
                      ? (cfg.require_approval_override ?? Boolean(t.require_approval))
                      : Boolean(t.require_approval);
                    return (
                      <div
                        key={t.id}
                        className={`p-2.5 rounded-xl border transition space-y-2 ${
                          checked
                            ? "bg-indigo-500/10 border-indigo-500/40"
                            : "bg-zinc-900/50 border-zinc-800/80 hover:border-zinc-700"
                        }`}
                      >
                        <div
                          onClick={() => toggleToolSelection(t.id)}
                          className="cursor-pointer flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-100 truncate">{t.display_name}</div>
                            <div className="text-[10px] text-zinc-500 font-mono mt-0.5 truncate">
                              {t.tool_type} · {t.name}
                            </div>
                          </div>
                          <span
                            className={`w-4 h-4 rounded-md flex items-center justify-center shrink-0 mt-0.5 border ${
                              checked ? "bg-indigo-500 border-indigo-400 text-white" : "border-zinc-700"
                            }`}
                          >
                            {checked && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                        </div>
                        {checked && (
                          <div className="pt-1.5 border-t border-indigo-500/20 flex items-center justify-between gap-2 text-[10px]">
                            <span className="text-zinc-400 truncate">
                              {tr("HITL 审批", "HITL Approval")}
                              <span className="text-zinc-500">
                                {cfg.require_approval_override === null
                                  ? tr(" · 默认", " · default")
                                  : tr(" · 已覆盖", " · override")}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleToolApprovalOverride(t.id, Boolean(t.require_approval))}
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border transition shrink-0 ${
                                effectiveApproval
                                  ? "bg-amber-500/15 border-amber-500/40 text-amber-400 font-medium"
                                  : "bg-zinc-900 border-zinc-800 text-zinc-500 hover:text-zinc-200"
                              }`}
                              title={
                                effectiveApproval
                                  ? tr("已标记需人工审批 (点击取消)", "HITL approval required (click to disable)")
                                  : tr("标记为高危工具需人工审批", "Mark tool as requiring HITL approval")
                              }
                            >
                              <ShieldAlert className="w-3 h-3" />
                              <span>{effectiveApproval ? tr("需审批", "HITL") : tr("直行", "Auto")}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {filteredBindTools.length === 0 && (
                    <div className="text-[11px] text-zinc-600 text-center py-6">
                      {bindToolQuery.trim()
                        ? tr("无匹配的 Tool", "No matching tools")
                        : tr("暂无可用 Tool", "No tools available")}
                    </div>
                  )}
                </div>
              </div>

              {/* MCP Servers (with Search, Tool-Level Search, Whitelist & ShieldAlert Approval) */}
              <div className="bg-zinc-950/80 border border-zinc-800 rounded-2xl p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-emerald-300 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Server className="w-3.5 h-3.5" /> MCP Servers
                  </span>
                  <span className="text-[10px] bg-emerald-500/15 px-2 py-0.5 rounded-full">
                    {Object.keys(mcpConfigs).length} / {mcps.length}
                  </span>
                </div>
                <div className="relative">
                  <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={bindMcpQuery}
                    onChange={(e) => setBindMcpQuery(e.target.value)}
                    placeholder={tr("搜索 MCP 服务或工具名...", "Search MCP server or tool...")}
                    className="w-full bg-zinc-900 border border-zinc-800 focus:border-emerald-500/60 rounded-lg pl-7 pr-6 py-1.5 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none"
                  />
                  {bindMcpQuery && (
                    <button
                      type="button"
                      onClick={() => setBindMcpQuery("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {filteredBindMcps.map((m) => {
                    const cfg = mcpConfigs[m.id];
                    const checked = Boolean(cfg);
                    const cachedList: any[] = m.cached_tools || [];
                    const allNames = cachedList.map((ct) => ct.name).filter(Boolean);
                    const q = bindMcpQuery.trim().toLowerCase();
                    const matchingTools = q
                      ? cachedList.filter(
                          (ct) => ct.name?.toLowerCase().includes(q) || ct.description?.toLowerCase().includes(q),
                        )
                      : cachedList;
                    const visibleTools = q && matchingTools.length > 0 ? matchingTools : cachedList;
                    return (
                      <div
                        key={m.id}
                        className={`p-2.5 rounded-xl border transition space-y-2 ${
                          checked
                            ? "bg-emerald-500/10 border-emerald-500/40"
                            : "bg-zinc-900/50 border-zinc-800/80 hover:border-zinc-700"
                        }`}
                      >
                        <div
                          onClick={() => toggleMcpSelection(m.id)}
                          className="cursor-pointer flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-100 truncate">{m.name}</div>
                            <div className="text-[10px] text-zinc-500 mt-0.5">
                              {m.transport} · {cachedList.length} tools
                              {q && matchingTools.length > 0 && (
                                <span className="text-emerald-400 ml-1">
                                  ({tr(`命中 ${matchingTools.length} 个工具`, `${matchingTools.length} matched`)})
                                </span>
                              )}
                            </div>
                          </div>
                          <span
                            className={`w-4 h-4 rounded-md flex items-center justify-center shrink-0 mt-0.5 border ${
                              checked ? "bg-emerald-500 border-emerald-400 text-zinc-950" : "border-zinc-700"
                            }`}
                          >
                            {checked && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                        </div>

                        {/* Per-Tool Fine-Grained Picker */}
                        {checked && (
                          <div className="pt-2 border-t border-emerald-500/20 space-y-1.5">
                            <div className="flex items-center justify-between text-[10px]">
                              <span className="text-zinc-400">
                                {cfg.allowed_tools === null
                                  ? tr(`全部工具 (${allNames.length})`, `All tools (${allNames.length})`)
                                  : tr(
                                      `已选白名单 (${cfg.allowed_tools.length}/${allNames.length})`,
                                      `Allowlist (${cfg.allowed_tools.length}/${allNames.length})`,
                                    )}
                              </span>
                              {allNames.length > 0 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMcpConfigs((prev) => ({
                                      ...prev,
                                      [m.id]: {
                                        ...prev[m.id],
                                        allowed_tools: prev[m.id].allowed_tools === null ? [] : null,
                                      },
                                    }))
                                  }
                                  className="text-emerald-300 hover:underline"
                                >
                                  {cfg.allowed_tools === null ? tr("改为手动勾选", "Custom select") : tr("恢复全选", "Select all")}
                                </button>
                              )}
                            </div>

                            {cachedList.length === 0 ? (
                              <div className="text-[10px] text-zinc-500 italic">
                                {tr("尚未同步工具，请先在「MCP Hub」点击同步。", "No tools synced yet. Sync this server in MCP Hub first.")}
                              </div>
                            ) : (
                              <div className="space-y-1 max-h-36 overflow-y-auto">
                                {visibleTools.map((ct: any) => {
                                  const tName = ct.name;
                                  const isAllowed =
                                    cfg.allowed_tools === null || cfg.allowed_tools.includes(tName);
                                  const needApproval = cfg.approval_required_tools.includes(tName);
                                  return (
                                    <div
                                      key={tName}
                                      className="flex items-center justify-between gap-1.5 bg-zinc-950/80 border border-zinc-800/80 rounded-lg px-2 py-1 text-[10px]"
                                    >
                                      <label className="flex items-center gap-1.5 cursor-pointer min-w-0 flex-1">
                                        <input
                                          type="checkbox"
                                          checked={isAllowed}
                                          onChange={() => toggleMcpToolWhitelist(m.id, tName, allNames)}
                                        />
                                        <span
                                          className={`font-mono truncate ${
                                            isAllowed ? "text-zinc-200" : "text-zinc-600 line-through"
                                          }`}
                                          title={ct.description || tName}
                                        >
                                          {tName}
                                        </span>
                                      </label>
                                      <button
                                        type="button"
                                        onClick={() => toggleMcpToolApproval(m.id, tName)}
                                        className={`p-0.5 rounded transition shrink-0 ${
                                          needApproval
                                            ? "text-amber-400 bg-amber-500/15"
                                            : "text-zinc-600 hover:text-zinc-300"
                                        }`}
                                        title={
                                          needApproval
                                            ? tr("已标记需人工审批 (点击取消)", "HITL approval required (click to disable)")
                                            : tr("标记为高危工具需人工审批", "Mark tool as requiring HITL approval")
                                        }
                                      >
                                        <ShieldAlert className="w-3 h-3" />
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {filteredBindMcps.length === 0 && (
                    <div className="text-[11px] text-zinc-600 text-center py-6">
                      {bindMcpQuery.trim()
                        ? tr("无匹配的 MCP 服务或工具", "No matching MCP servers or tools")
                        : tr("暂无可用 MCP", "No MCP servers available")}
                    </div>
                  )}
                </div>
              </div>

              {/* Knowledge Bases (RAG + Rerank) — Full-width row inside bindings */}
              <div className="md:col-span-3 bg-zinc-950/80 border border-zinc-800 rounded-2xl p-3.5 space-y-2.5">
                <div className="text-xs font-semibold text-sky-300 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5" /> {tr("知识库（Knowledge Bases · Agentic RAG）", "Knowledge Bases (Agentic RAG)")}
                  </span>
                  <span className="text-[10px] bg-sky-500/15 px-2 py-0.5 rounded-full">
                    {Object.keys(kbConfigs).length} / {knowledgeBases.length}
                  </span>
                </div>
                <div className="relative max-w-sm">
                  <Search className="w-3 h-3 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={bindKbQuery}
                    onChange={(e) => setBindKbQuery(e.target.value)}
                    placeholder={tr("搜索知识库名称或 slug...", "Search knowledge bases...")}
                    className="w-full bg-zinc-900 border border-zinc-800 focus:border-sky-500/60 rounded-lg pl-7 pr-6 py-1.5 text-[11px] text-zinc-200 placeholder-zinc-500 focus:outline-none"
                  />
                  {bindKbQuery && (
                    <button
                      type="button"
                      onClick={() => setBindKbQuery("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-56 overflow-y-auto pr-1">
                  {filteredBindKbs.map((kb) => {
                    const cfg = kbConfigs[kb.id];
                    const checked = Boolean(cfg);
                    return (
                      <div
                        key={kb.id}
                        className={`p-2.5 rounded-xl border transition space-y-2 ${
                          checked
                            ? "bg-sky-500/10 border-sky-500/40"
                            : "bg-zinc-900/50 border-zinc-800/80 hover:border-zinc-700"
                        }`}
                      >
                        <div
                          onClick={() => toggleKbSelection(kb)}
                          className="cursor-pointer flex items-start justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-100 truncate">{kb.name}</div>
                            <div className="text-[10px] text-zinc-500 font-mono mt-0.5 truncate">
                              {kb.slug} · {kb.document_count} docs · {kb.chunk_count} chunks · {kb.scope}
                            </div>
                          </div>
                          <span
                            className={`w-4 h-4 rounded-md flex items-center justify-center shrink-0 mt-0.5 border ${
                              checked ? "bg-sky-500 border-sky-400 text-zinc-950" : "border-zinc-700"
                            }`}
                          >
                            {checked && <Check className="w-3 h-3 stroke-[3]" />}
                          </span>
                        </div>
                        {checked && (
                          <div className="pt-2 border-t border-sky-500/20 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
                            <div>
                              <label className="text-zinc-400 block mb-0.5">{tr("检索模式", "Mode")}</label>
                              <select
                                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-1.5 py-1 text-[10px] text-zinc-200"
                                value={cfg.retrieval_mode}
                                onChange={(e) =>
                                  setKbConfigs((prev) => ({
                                    ...prev,
                                    [kb.id]: { ...prev[kb.id], retrieval_mode: e.target.value },
                                  }))
                                }
                              >
                                <option value="hybrid">hybrid</option>
                                <option value="vector">vector</option>
                                <option value="keyword">keyword</option>
                              </select>
                            </div>
                            <div>
                              <label className="text-zinc-400 block mb-0.5">Top-K</label>
                              <input
                                type="number"
                                min={1}
                                max={50}
                                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-1.5 py-1 text-[10px] text-zinc-200"
                                value={cfg.top_k}
                                onChange={(e) =>
                                  setKbConfigs((prev) => ({
                                    ...prev,
                                    [kb.id]: { ...prev[kb.id], top_k: Number(e.target.value) },
                                  }))
                                }
                              />
                            </div>
                            <div>
                              <label className="text-zinc-400 block mb-0.5">{tr("阈值", "Threshold")}</label>
                              <input
                                type="number"
                                step="0.05"
                                min={0}
                                max={1}
                                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-1.5 py-1 text-[10px] text-zinc-200"
                                value={cfg.score_threshold}
                                onChange={(e) =>
                                  setKbConfigs((prev) => ({
                                    ...prev,
                                    [kb.id]: { ...prev[kb.id], score_threshold: Number(e.target.value) },
                                  }))
                                }
                              />
                            </div>
                            <div>
                              <label className="text-zinc-400 block mb-0.5">Rerank</label>
                              <select
                                className="w-full bg-zinc-950 border border-zinc-800 rounded-md px-1.5 py-1 text-[10px] text-zinc-200"
                                value={cfg.rerank_model_id || ""}
                                onChange={(e) =>
                                  setKbConfigs((prev) => ({
                                    ...prev,
                                    [kb.id]: { ...prev[kb.id], rerank_model_id: e.target.value || null },
                                  }))
                                }
                              >
                                <option value="">{tr("无 / RRF", "None")}</option>
                                {rerankModels.map((rm) => (
                                  <option key={rm.id} value={rm.id}>
                                    {rm.display_name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {filteredBindKbs.length === 0 && (
                    <div className="col-span-full text-[11px] text-zinc-600 text-center py-4">
                      {tr("暂无可用知识库，请先前往左侧「知识库」面板创建并上传文档。", "No knowledge bases available. Create one in the Knowledge Bases panel first.")}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-zinc-800">
            <button type="button" onClick={() => setEditAgent(null)} className="px-4 py-2 text-xs rounded-xl bg-zinc-800 hover:bg-zinc-700 text-zinc-200">
              {tr("取消", "Cancel")}
            </button>
            <button disabled={savingConfig} type="submit" className="px-4 py-2 text-xs font-semibold rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white">
              {savingConfig ? tr("保存中...", "Saving...") : tr("保存草稿编排", "Save Draft")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 3: Publish & Version Rollback */}
      <Modal
        open={Boolean(versionAgent)}
        title={tr(`Agent 版本发布与回滚 — ${versionAgent?.name || ""}`, `Publish & Rollback — ${versionAgent?.name || ""}`)}
        subtitle={tr(
          "每次发布固化完整不可变快照（含 Prompt、Model、Sandbox 与 Skills/Tools/MCP 绑定），并关联 Trace 便于版本对比",
          "Each release freezes an immutable snapshot (Prompt, Model, Sandbox, and bindings) linked to Traces for auditing",
        )}
        maxWidth="max-w-2xl"
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setVersionAgent(null);
        }}
      >
        <div className="space-y-5">
          <form onSubmit={handlePublishVersion} className="bg-zinc-950 border border-zinc-800 rounded-2xl p-4 space-y-3">
            <div className="text-xs font-semibold text-indigo-300 flex items-center gap-1.5">
              <Rocket className="w-3.5 h-3.5" /> {tr("将当前草稿发布为新不可变版本", "Publish Current Draft as Immutable Version")}
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              <input
                required
                className="bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white"
                placeholder={tr("版本标签如 v1.0", "Label e.g. v1.0")}
                value={pubLabel}
                onChange={(e) => setPubLabel(e.target.value)}
              />
              <input
                className="col-span-2 bg-zinc-900 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white"
                placeholder={tr("发布说明 (Changelog)", "Release notes (Changelog)")}
                value={pubLog}
                onChange={(e) => setPubLog(e.target.value)}
              />
            </div>
            <div className="flex justify-end">
              <button disabled={publishing} type="submit" className="bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold px-4 py-2 rounded-xl text-white">
                {publishing ? tr("发布中...", "Publishing...") : tr("立即发布快照", "Publish Snapshot")}
              </button>
            </div>
          </form>

          <div className="space-y-2">
            <div className="text-xs font-medium text-zinc-400">
              {tr("历史发布快照", "Release Snapshots")} ({versionsData.items.length})
            </div>
            {versionsData.items.map((v) => {
              const isActive = v.id === versionsData.published_version_id;
              return (
                <div
                  key={v.id}
                  className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                    isActive ? "bg-indigo-950/30 border-indigo-500/60" : "bg-zinc-950 border-zinc-800"
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-xs font-medium">
                      <span className="text-white">
                        #{v.version_number} ({v.version_label})
                      </span>
                      {isActive && (
                        <span className="text-[10px] bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 px-2 py-0.5 rounded-full">
                          {tr("当前线上生效", "Live Active")}
                        </span>
                      )}
                      <span className="text-[10px] text-zinc-500 font-mono">{v.harness_type}</span>
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      Skills: {v.skills_count} · Tools: {v.tools_count} · MCP: {v.mcp_count} · KB: {v.knowledge_count ?? 0}
                      {v.changelog ? ` · ${v.changelog}` : ""}
                    </div>
                  </div>
                  {!isActive && (
                    <button
                      onClick={() => handleRollback(v.id)}
                      className="flex items-center gap-1 text-xs bg-zinc-800 hover:bg-indigo-600 px-3 py-1.5 rounded-xl shrink-0 transition"
                    >
                      <RotateCcw className="w-3 h-3" /> {tr("回滚此版", "Rollback")}
                    </button>
                  )}
                </div>
              );
            })}
            {versionsData.items.length === 0 && (
              <div className="text-xs text-zinc-500 text-center py-4">
                {tr("尚未发布过任何版本，可在上方发布第一个快照。", "No releases yet. Publish your first snapshot above.")}
              </div>
            )}
          </div>
        </div>
      </Modal>
      <ConfirmModal
        open={Boolean(confirmDeleteAgent)}
        title={tr("归档删除 Agent", "Archive Agent")}
        description={tr(
          `确定要删除 Agent「${confirmDeleteAgent?.name || ""}」吗？历史 Trace 与计费审计记录将完整保留。`,
          `Are you sure you want to archive "${confirmDeleteAgent?.name || ""}"? Historical traces and billing records will be preserved.`,
        )}
        onConfirm={executeDeleteAgent}
        onCancel={() => setConfirmDeleteAgent(null)}
      />
      <ConfirmModal
        open={Boolean(confirmForkAgent)}
        title={tr("克隆 / Fork Agent", "Fork Agent")}
        description={tr(
          `确定要克隆 Agent「${confirmForkAgent?.name || ""}」为新的租户 Agent 吗？将复制其系统提示词、沙箱策略与能力绑定配置。`,
          `Fork "${confirmForkAgent?.name || ""}" into a new tenant agent? System prompt, sandbox policy, and bindings will be cloned.`,
        )}
        confirmText={tr("确认克隆", "Fork Agent")}
        danger={false}
        onConfirm={executeForkAgent}
        onCancel={() => setConfirmForkAgent(null)}
      />
    </div>
  );
}
