import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowUpDown,
  Binary,
  CheckCircle2,
  Cpu,
  KeyRound,
  Layers,
  MessageSquare,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { sortSecretsByPreferredCategory } from "../../lib/secrets";

interface ModelsPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
}

type GatewayTab = "models" | "providers";
type ModelCategory = "chat" | "embedding" | "rerank";
type CategoryFilter = "all" | ModelCategory;

function getModelCategory(m: any): ModelCategory {
  const caps = (m?.capabilities || []).map((c: string) => String(c).toLowerCase());
  if (caps.includes("rerank")) return "rerank";
  if (caps.includes("embedding")) return "embedding";
  return "chat";
}

function adapterMeta(providerType: string): { label: string; cls: string } {
  switch (providerType) {
    case "vertex_ai":
      return { label: "Vertex AI", cls: "bg-sky-500/15 text-sky-300 border-sky-500/30" };
    case "anthropic":
      return { label: "Anthropic", cls: "bg-amber-500/15 text-amber-300 border-amber-500/30" };
    case "google_genai":
      return { label: "Google GenAI", cls: "bg-blue-500/15 text-blue-300 border-blue-500/30" };
    case "rerank_http":
      return { label: "Rerank HTTP", cls: "bg-violet-500/15 text-violet-300 border-violet-500/30" };
    default:
      return { label: "OpenAI Compatible", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" };
  }
}

export function ModelsPanel({ tenantId, isPlatformAdmin }: ModelsPanelProps) {
  const { tr } = useI18n();
  const [providers, setProviders] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [providerTypes, setProviderTypes] = useState<string[]>([
    "openai_compatible",
    "rerank_http",
    "anthropic",
    "google_genai",
    "vertex_ai",
  ]);
  const [testStatus, setTestStatus] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Workspace view & filters
  const [activeTab, setActiveTab] = useState<GatewayTab>("models");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [providerFilter, setProviderFilter] = useState("");
  const [search, setSearch] = useState("");

  // Modals
  const [showProviderModal, setShowProviderModal] = useState(false);
  const [editingProvider, setEditingProvider] = useState<any | null>(null);
  const [showModelModal, setShowModelModal] = useState(false);
  const [editingModel, setEditingModel] = useState<any | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{ kind: "provider" | "model"; item: any } | null>(null);

  // Provider form
  const [pScope, setPScope] = useState("tenant");
  const [pName, setPName] = useState("");
  const [pType, setPType] = useState("openai_compatible");
  const [pBaseUrl, setPBaseUrl] = useState("");
  const [pSecretId, setPSecretId] = useState("");
  const [pInlineApiKey, setPInlineApiKey] = useState("");
  const [pGcpProject, setPGcpProject] = useState("");
  const [pGcpLocation, setPGcpLocation] = useState("us-central1");
  const [pProxy, setPProxy] = useState("");

  // Model Config form
  const [mCategory, setMCategory] = useState<ModelCategory>("chat");
  const [mScope, setMScope] = useState("tenant");
  const [mProviderId, setMProviderId] = useState("");
  const [mAlias, setMAlias] = useState("");
  const [mAliasTouched, setMAliasTouched] = useState(false);
  const [mModelId, setMModelId] = useState("");
  const [mDisplayName, setMDisplayName] = useState("");
  const [mContextWindow, setMContextWindow] = useState(128000);
  const [mCapabilities, setMCapabilities] = useState<string[]>(["chat", "tools"]);
  const [mDimensions, setMDimensions] = useState("");
  const [mInPrice, setMInPrice] = useState("3.0");
  const [mOutPrice, setMOutPrice] = useState("15.0");

  async function loadAll() {
    setError("");
    try {
      const [pRes, mRes, sRes, tRes] = await Promise.all([
        apiFetch("/models/providers"),
        apiFetch("/models/resolved"),
        apiFetch("/secrets"),
        apiFetch("/models/provider-types"),
      ]);
      setProviders(pRes.items || []);
      setModels(mRes.items || []);
      setSecrets(sRes.items || []);
      if (tRes.items?.length) setProviderTypes(tRes.items);
      if (pRes.items?.length && !mProviderId) {
        setMProviderId(pRes.items[0].id);
      }
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    if (tenantId) loadAll();
  }, [tenantId]);

  const { matched: llmSecrets, others: otherSecrets } = useMemo(
    () => sortSecretsByPreferredCategory(secrets, "llm_api_key"),
    [secrets],
  );

  const providerMap = useMemo(() => {
    const map: Record<string, any> = {};
    for (const p of providers) map[p.id] = p;
    return map;
  }, [providers]);

  const modelCountByProvider = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const m of models) {
      if (m.provider_id) counts[m.provider_id] = (counts[m.provider_id] || 0) + 1;
    }
    return counts;
  }, [models]);

  const stats = useMemo(() => {
    let chat = 0;
    let embedding = 0;
    let rerank = 0;
    for (const m of models) {
      const cat = getModelCategory(m);
      if (cat === "chat") chat += 1;
      else if (cat === "embedding") embedding += 1;
      else rerank += 1;
    }
    return { providers: providers.length, chat, embedding, rerank };
  }, [providers, models]);

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((m) => {
      const cat = getModelCategory(m);
      if (categoryFilter !== "all" && cat !== categoryFilter) return false;
      if (providerFilter && m.provider_id !== providerFilter) return false;
      if (q) {
        const provName = (providerMap[m.provider_id]?.name || "").toLowerCase();
        const hit =
          (m.display_name || "").toLowerCase().includes(q) ||
          (m.alias || "").toLowerCase().includes(q) ||
          (m.model_id || "").toLowerCase().includes(q) ||
          provName.includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [models, categoryFilter, providerFilter, search, providerMap]);

  const eligibleProvidersForModel = useMemo(() => {
    const effectiveScope = editingModel ? editingModel.scope : mScope;
    return providers.filter((p) => (effectiveScope === "global" ? p.scope === "global" : true));
  }, [providers, editingModel, mScope]);

  function openCreateProvider() {
    setEditingProvider(null);
    setPScope("tenant");
    setPName("");
    setPType("openai_compatible");
    setPBaseUrl("");
    setPSecretId("");
    setPInlineApiKey("");
    setPGcpProject("");
    setPGcpLocation("us-central1");
    setPProxy("");
    setError("");
    setShowProviderModal(true);
  }

  function openEditProvider(p: any) {
    setEditingProvider(p);
    setPScope(p.scope || "tenant");
    setPName(p.name || "");
    setPType(p.provider_type || "openai_compatible");
    setPBaseUrl(p.base_url || "");
    setPSecretId(p.secret_id || "");
    setPInlineApiKey("");
    setPGcpProject(p.extra_config?.project_id || "");
    setPGcpLocation(p.extra_config?.location || "us-central1");
    setPProxy(p.extra_config?.proxy || "");
    setError("");
    setShowProviderModal(true);
  }

  function applyModelCategoryDefaults(nextCat: ModelCategory, isNew: boolean) {
    setMCategory(nextCat);
    if (nextCat === "chat") {
      setMCapabilities((prev) => {
        const cleaned = prev.filter((c) => c !== "embedding" && c !== "rerank");
        return cleaned.length > 0 ? cleaned : ["chat", "tools"];
      });
      if (isNew) {
        setMContextWindow(128000);
        setMInPrice("3.0");
        setMOutPrice("15.0");
      }
    } else if (nextCat === "embedding") {
      setMCapabilities(["embedding"]);
      if (isNew) {
        setMContextWindow(8192);
        setMInPrice("0.02");
        setMOutPrice("0");
      }
    } else {
      setMCapabilities(["rerank"]);
      if (isNew) {
        setMContextWindow(8192);
        setMInPrice("0");
        setMOutPrice("0");
        const rerankProv = providers.find((p) => p.provider_type === "rerank_http");
        if (rerankProv) setMProviderId(rerankProv.id);
      }
    }
  }

  function openCreateModel(presetProviderId?: string, presetCategory?: ModelCategory) {
    const initialCat: ModelCategory =
      presetCategory ||
      (categoryFilter !== "all" ? categoryFilter : "chat");
    setEditingModel(null);
    const chosenProv =
      (presetProviderId && providerMap[presetProviderId]) ||
      (initialCat === "rerank" ? providers.find((p) => p.provider_type === "rerank_http") : null) ||
      providers[0];
    setMScope(chosenProv?.scope === "global" && isPlatformAdmin ? "global" : "tenant");
    setMProviderId(chosenProv?.id || "");
    setMAlias("");
    setMAliasTouched(false);
    setMModelId("");
    setMDisplayName("");
    setMDimensions("");
    setError("");
    applyModelCategoryDefaults(initialCat, true);
    if (presetProviderId) setMProviderId(presetProviderId);
    setShowModelModal(true);
  }

  function openEditModel(m: any) {
    const cat = getModelCategory(m);
    setEditingModel(m);
    setMCategory(cat);
    setMScope(m.scope || "tenant");
    setMProviderId(m.provider_id || providers[0]?.id || "");
    setMAlias(m.alias || "");
    setMAliasTouched(true);
    setMModelId(m.model_id || "");
    setMDisplayName(m.display_name || "");
    setMContextWindow(m.context_window || 128000);
    setMCapabilities(Array.isArray(m.capabilities) && m.capabilities.length > 0 ? m.capabilities : [cat]);
    setMDimensions(m.default_params?.dimensions ? String(m.default_params.dimensions) : "");
    setMInPrice(String(m.input_price_per_1m ?? "0"));
    setMOutPrice(String(m.output_price_per_1m ?? "0"));
    setError("");
    setShowModelModal(true);
  }

  function toggleChatCapability(cap: string) {
    setMCapabilities((prev) => {
      const next = prev.includes(cap) ? prev.filter((c) => c !== cap) : [...prev, cap];
      return next.length > 0 ? next : ["chat"];
    });
  }

  async function handleSaveProvider(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      let resolvedSecretId = pSecretId || null;
      if (!resolvedSecretId && pInlineApiKey.trim()) {
        const trimmed = pInlineApiKey.trim();
        const dataPayload =
          pType === "vertex_ai" && trimmed.startsWith("{")
            ? { service_account_json: JSON.parse(trimmed) }
            : { api_key: trimmed };
        const secRes = await apiFetch("/secrets", {
          method: "POST",
          body: JSON.stringify({
            scope: editingProvider ? editingProvider.scope : pScope,
            name: `${pName.trim().toLowerCase().replace(/\s+/g, "-")}-key-${Date.now().toString().slice(-4)}`,
            category: "llm_api_key",
            description: `Auto-created for provider ${pName}`,
            data: dataPayload,
          }),
        });
        resolvedSecretId = secRes.id;
      }

      const payload: Record<string, any> = {
        name: pName.trim(),
        provider_type: pType,
        base_url: pType === "vertex_ai" ? null : pBaseUrl.trim() || null,
        secret_id: resolvedSecretId,
        extra_config:
          pType === "vertex_ai"
            ? {
                project_id: pGcpProject.trim(),
                location: pGcpLocation.trim() || "us-central1",
                ...(pProxy.trim() ? { proxy: pProxy.trim() } : {}),
              }
            : {},
      };

      if (editingProvider) {
        await apiFetch(`/models/providers/${editingProvider.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setNotice(tr(`Model Provider「${pName.trim()}」已更新`, `Model Provider "${pName.trim()}" updated`));
      } else {
        await apiFetch("/models/providers", {
          method: "POST",
          body: JSON.stringify({ scope: pScope, ...payload }),
        });
        setNotice(tr("Model Provider 创建成功", "Model Provider created"));
      }
      setShowProviderModal(false);
      setEditingProvider(null);
      setPName("");
      setPBaseUrl("");
      setPSecretId("");
      setPInlineApiKey("");
      setPGcpProject("");
      setPProxy("");
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleSaveModelConfig(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const nextDefaultParams: Record<string, any> = { ...(editingModel?.default_params || {}) };
      const dimNum = Number(mDimensions);
      if (mCategory === "embedding" && mDimensions.trim() && Number.isFinite(dimNum) && dimNum > 0) {
        nextDefaultParams.dimensions = Math.floor(dimNum);
      } else {
        delete nextDefaultParams.dimensions;
      }

      const finalCaps =
        mCategory === "embedding"
          ? ["embedding"]
          : mCategory === "rerank"
            ? ["rerank"]
            : mCapabilities.filter((c) => c !== "embedding" && c !== "rerank");

      const payload = {
        provider_id: mProviderId,
        alias: mAlias.trim(),
        model_id: mModelId.trim(),
        display_name: mDisplayName.trim() || mModelId.trim(),
        context_window: Number(mContextWindow) || 8192,
        capabilities: finalCaps.length > 0 ? finalCaps : ["chat"],
        default_params: nextDefaultParams,
        input_price_per_1m: mInPrice || "0",
        output_price_per_1m: mCategory === "chat" ? mOutPrice || "0" : "0",
      };
      if (editingModel) {
        await apiFetch(`/models/configs/${editingModel.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setNotice(tr(`逻辑模型「${payload.display_name}」已更新`, `Model config "${payload.display_name}" updated`));
      } else {
        await apiFetch("/models/configs", {
          method: "POST",
          body: JSON.stringify({ scope: mScope, ...payload }),
        });
        setNotice(tr("逻辑模型配置创建成功", "Model config created"));
      }
      setShowModelModal(false);
      setEditingModel(null);
      setMAlias("");
      setMModelId("");
      setMDisplayName("");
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
      if (kind === "provider") {
        await apiFetch(`/models/providers/${item.id}`, { method: "DELETE" });
        setNotice(tr(`Provider「${item.name}」已删除`, `Provider "${item.name}" deleted`));
      } else {
        await apiFetch(`/models/configs/${item.id}`, { method: "DELETE" });
        setNotice(tr(`模型「${item.display_name}」已删除`, `Model "${item.display_name}" deleted`));
      }
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleTestProvider(providerId: string) {
    setTestStatus((prev) => ({ ...prev, [providerId]: { ok: true, msg: tr("测试中...", "Testing...") } }));
    try {
      const res = await apiFetch(`/models/providers/${providerId}/test`, { method: "POST" });
      setTestStatus((prev) => ({
        ...prev,
        [providerId]: {
          ok: Boolean(res.ok),
          msg: res.ok ? tr("连通正常", "Connected") : res.error || tr("连通失败", "Connection failed"),
        },
      }));
    } catch (err: any) {
      setTestStatus((prev) => ({ ...prev, [providerId]: { ok: false, msg: err.message } }));
    }
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">{tr("模型网关（Model Gateway）", "Model Gateway")}</h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            {tr(
              "统一管理对话 LLM、向量 Embedding、重排 Rerank 模型路由与提供商连接",
              "Manage Chat LLMs, Embedding & Rerank models, provider connections, and token pricing",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={openCreateProvider}
            className="flex items-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium px-3.5 py-2 rounded-xl transition"
          >
            <Plug className="w-3.5 h-3.5 text-emerald-400" /> {tr("新建 Provider", "New Provider")}
          </button>
          <button
            onClick={() => openCreateModel()}
            disabled={providers.length === 0}
            className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium px-3.5 py-2 rounded-xl transition shadow-sm"
          >
            <Plus className="w-3.5 h-3.5" /> {tr("新建模型", "New Model")}
          </button>
        </div>
      </div>

      <Toast message={notice} type="success" onClose={() => setNotice("")} />
      {error && !showProviderModal && !showModelModal && (
        <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>
      )}

      {/* 4 Clickable Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setActiveTab("providers")}
          className={`text-left rounded-2xl p-3.5 border transition ${
            activeTab === "providers"
              ? "bg-emerald-500/10 border-emerald-500/40"
              : "bg-zinc-900 border-zinc-800 hover:border-zinc-700"
          }`}
        >
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>{tr("提供商连接", "Providers")}</span>
            <Plug className="w-3.5 h-3.5 text-emerald-400" />
          </div>
          <div className="text-xl font-semibold text-white mt-1 font-mono">{stats.providers}</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("models");
            setCategoryFilter("chat");
          }}
          className={`text-left rounded-2xl p-3.5 border transition ${
            activeTab === "models" && categoryFilter === "chat"
              ? "bg-indigo-500/10 border-indigo-500/40"
              : "bg-zinc-900 border-zinc-800 hover:border-zinc-700"
          }`}
        >
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>{tr("对话模型 (Chat LLM)", "Chat LLMs")}</span>
            <MessageSquare className="w-3.5 h-3.5 text-indigo-400" />
          </div>
          <div className="text-xl font-semibold text-white mt-1 font-mono">{stats.chat}</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("models");
            setCategoryFilter("embedding");
          }}
          className={`text-left rounded-2xl p-3.5 border transition ${
            activeTab === "models" && categoryFilter === "embedding"
              ? "bg-sky-500/10 border-sky-500/40"
              : "bg-zinc-900 border-zinc-800 hover:border-zinc-700"
          }`}
        >
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>{tr("向量模型 (Embedding)", "Embedding Models")}</span>
            <Binary className="w-3.5 h-3.5 text-sky-400" />
          </div>
          <div className="text-xl font-semibold text-white mt-1 font-mono">{stats.embedding}</div>
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveTab("models");
            setCategoryFilter("rerank");
          }}
          className={`text-left rounded-2xl p-3.5 border transition ${
            activeTab === "models" && categoryFilter === "rerank"
              ? "bg-violet-500/10 border-violet-500/40"
              : "bg-zinc-900 border-zinc-800 hover:border-zinc-700"
          }`}
        >
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>{tr("重排模型 (Rerank)", "Rerank Models")}</span>
            <ArrowUpDown className="w-3.5 h-3.5 text-violet-400" />
          </div>
          <div className="text-xl font-semibold text-white mt-1 font-mono">{stats.rerank}</div>
        </button>
      </div>

      {/* Main Workspace Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-3">
        <div className="inline-flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded-xl p-1">
          <button
            type="button"
            onClick={() => setActiveTab("models")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
              activeTab === "models"
                ? "bg-indigo-600 text-white shadow-sm"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Cpu className="w-3.5 h-3.5" /> {tr("逻辑模型目录", "Model Catalog")}
            <span className="text-[10px] opacity-80 font-mono">({models.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("providers")}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition ${
              activeTab === "providers"
                ? "bg-indigo-600 text-white shadow-sm"
                : "text-zinc-400 hover:text-zinc-200"
            }`}
          >
            <Plug className="w-3.5 h-3.5" /> {tr("提供商连接", "Providers")}
            <span className="text-[10px] opacity-80 font-mono">({providers.length})</span>
          </button>
        </div>

        {activeTab === "models" && (
          <div className="flex flex-wrap items-center gap-2">
            {/* Category Filter Pills */}
            <div className="inline-flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded-xl p-1 text-[11px]">
              {(
                [
                  { id: "all", label: tr("全部", "All"), count: models.length },
                  { id: "chat", label: tr("对话", "Chat"), count: stats.chat },
                  { id: "embedding", label: "Embedding", count: stats.embedding },
                  { id: "rerank", label: "Rerank", count: stats.rerank },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setCategoryFilter(pill.id)}
                  className={`px-2.5 py-1 rounded-lg transition ${
                    categoryFilter === pill.id
                      ? "bg-zinc-800 text-white font-medium"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {pill.label} <span className="opacity-60 font-mono">{pill.count}</span>
                </button>
              ))}
            </div>

            <select
              className="bg-zinc-900 border border-zinc-800 rounded-xl px-2.5 py-1.5 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
              value={providerFilter}
              onChange={(e) => setProviderFilter(e.target.value)}
            >
              <option value="">{tr("全部 Provider", "All Providers")}</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                className="bg-zinc-900 border border-zinc-800 focus:border-indigo-500 rounded-xl pl-8 pr-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none w-48"
                placeholder={tr("搜索别名 / 模型 ID...", "Search alias / model...")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>
        )}
      </div>

      {/* Tab 1: Model Catalog */}
      {activeTab === "models" && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredModels.map((m) => {
            const cat = getModelCategory(m);
            const prov = providerMap[m.provider_id];
            const catStyle =
              cat === "embedding"
                ? {
                    icon: Binary,
                    label: "Embedding",
                    iconBox: "bg-sky-500/15 text-sky-300 border-sky-500/30",
                    badge: "bg-sky-500/15 text-sky-300 border-sky-500/30",
                  }
                : cat === "rerank"
                  ? {
                      icon: ArrowUpDown,
                      label: "Rerank",
                      iconBox: "bg-violet-500/15 text-violet-300 border-violet-500/30",
                      badge: "bg-violet-500/15 text-violet-300 border-violet-500/30",
                    }
                  : {
                      icon: MessageSquare,
                      label: tr("对话 LLM", "Chat LLM"),
                      iconBox: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
                      badge: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
                    };
            const CatIcon = catStyle.icon;

            return (
              <div
                key={m.id}
                className="group bg-zinc-900 border border-zinc-800 hover:border-indigo-500/40 rounded-2xl p-4 flex flex-col justify-between gap-3.5 transition shadow-sm hover:shadow-md"
              >
                <div className="space-y-3">
                  {/* Header: Icon + Name + Provider + Actions */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${catStyle.iconBox}`}
                      >
                        <CatIcon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="font-semibold text-sm text-white truncate" title={m.display_name}>
                          {m.display_name}
                        </div>
                        <div className="text-[11px] text-zinc-400 truncate mt-0.5 flex items-center gap-1.5">
                          <span>{prov ? prov.name : tr("未知 Provider", "Unknown Provider")}</span>
                          <span className="opacity-40">·</span>
                          <span className="text-[10px] uppercase tracking-wide">{m.scope}</span>
                        </div>
                      </div>
                    </div>

                    {(m.scope === "tenant" || isPlatformAdmin) && (
                      <div className="flex items-center gap-0.5 shrink-0 opacity-75 group-hover:opacity-100 transition">
                        <button
                          onClick={() => openEditModel(m)}
                          className="text-zinc-400 hover:text-indigo-300 p-1.5 rounded-lg hover:bg-zinc-800 transition"
                          title={tr("编辑模型配置", "Edit model config")}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setConfirmDelete({ kind: "model", item: m })}
                          className="text-zinc-500 hover:text-rose-400 p-1.5 rounded-lg hover:bg-zinc-800 transition"
                          title={tr("删除模型配置", "Delete model config")}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Clean Model ID + Alias Pill Row */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="inline-flex items-center gap-1 max-w-full px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800/90 text-[11px] font-mono text-zinc-200 truncate"
                      title={`Model ID: ${m.model_id}`}
                    >
                      <Cpu className="w-3 h-3 text-zinc-500 shrink-0" />
                      <span className="truncate">{m.model_id}</span>
                    </span>
                    {m.alias && m.alias !== m.model_id && (
                      <span
                        className="inline-flex items-center px-2 py-1 rounded-lg bg-indigo-500/10 border border-indigo-500/25 text-[10px] font-mono text-indigo-300 truncate max-w-[160px]"
                        title={`Alias: ${m.alias}`}
                      >
                        @{m.alias}
                      </span>
                    )}
                  </div>

                  {/* Badges Row: Category + Dimensions / Capabilities */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`text-[10px] px-2 py-0.5 rounded-full border font-medium ${catStyle.badge}`}>
                      {catStyle.label}
                    </span>
                    {cat === "embedding" && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full font-mono bg-sky-500/10 text-sky-300 border border-sky-500/25">
                        {m.default_params?.dimensions
                          ? `${m.default_params.dimensions}d`
                          : tr("默认维度", "auto dim")}
                      </span>
                    )}
                    {cat === "chat" &&
                      Array.isArray(m.capabilities) &&
                      m.capabilities
                        .filter((c: string) => c !== "chat")
                        .map((cap: string) => (
                          <span
                            key={cap}
                            className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 font-mono"
                          >
                            {cap}
                          </span>
                        ))}
                  </div>
                </div>

                {/* Footer metrics */}
                <div className="pt-2.5 border-t border-zinc-800/70 flex items-center justify-between text-[11px] text-zinc-400 font-mono">
                  {cat === "chat" ? (
                    <>
                      <span>{Math.round((m.context_window || 0) / 1000)}k ctx</span>
                      <span>
                        In ${m.input_price_per_1m} · Out ${m.output_price_per_1m} /1M
                      </span>
                    </>
                  ) : cat === "embedding" ? (
                    <>
                      <span>{Math.round((m.context_window || 0) / 1000)}k max input</span>
                      <span>${m.input_price_per_1m} /1M tok</span>
                    </>
                  ) : (
                    <>
                      <span className="inline-flex items-center gap-1 text-violet-300">
                        <Sparkles className="w-3 h-3" /> Cross-Encoder
                      </span>
                      <span>${m.input_price_per_1m} /1M</span>
                    </>
                  )}
                </div>
              </div>
            );
          })}

          {filteredModels.length === 0 && (
            <div className="col-span-full text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-2xl p-10 text-center space-y-2">
              <div>
                {models.length === 0
                  ? tr(
                      "暂无逻辑模型配置。先创建 Provider 连接，再点击右上角「新建模型」添加对话、Embedding 或 Rerank 模型。",
                      "No model configs yet. Create a Provider first, then click New Model to add Chat, Embedding, or Rerank models.",
                    )
                  : tr("当前筛选条件下没有匹配的模型。", "No models match your current filter.")}
              </div>
              {providers.length > 0 && (
                <button
                  type="button"
                  onClick={() => openCreateModel()}
                  className="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3.5 py-1.5 rounded-lg transition"
                >
                  <Plus className="w-3.5 h-3.5" /> {tr("立即添加模型", "Add Model Now")}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Providers */}
      {activeTab === "providers" && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {providers.map((p) => {
            const st = testStatus[p.id];
            const am = adapterMeta(p.provider_type);
            const linkedCount = modelCountByProvider[p.id] || 0;
            return (
              <div
                key={p.id}
                className="bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded-2xl p-4 flex flex-col justify-between gap-3 transition"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-white truncate">{p.name}</div>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1">
                        <span className={`text-[10px] px-2 py-0.5 rounded-md border font-medium ${am.cls}`}>
                          {am.label}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-zinc-800 text-zinc-300">
                          {p.scope}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-zinc-800 text-zinc-300 inline-flex items-center gap-1 font-mono">
                          <Layers className="w-2.5 h-2.5 text-indigo-400" /> {linkedCount}{" "}
                          {tr("模型", "models")}
                        </span>
                      </div>
                    </div>

                    {(p.scope === "tenant" || isPlatformAdmin) && (
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          onClick={() => openEditProvider(p)}
                          className="text-zinc-400 hover:text-indigo-300 p-1.5 rounded-lg hover:bg-zinc-800 transition"
                          title={tr("编辑 Provider", "Edit Provider")}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setConfirmDelete({ kind: "provider", item: p })}
                          className="text-zinc-500 hover:text-rose-400 p-1.5 rounded-lg hover:bg-zinc-800 transition"
                          title={tr("删除 Provider", "Delete Provider")}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl px-3 py-2 space-y-1 text-[11px]">
                    <div className="font-mono text-zinc-300 truncate" title={p.base_url || ""}>
                      {p.provider_type === "vertex_ai"
                        ? `project: ${p.extra_config?.project_id || "ADC"} · ${p.extra_config?.location || "us-central1"}${
                            p.extra_config?.proxy ? ` · proxy: ${p.extra_config.proxy}` : ""
                          }`
                        : p.base_url || "Default Official Endpoint"}
                    </div>
                    <div className="flex items-center gap-1.5 text-[10px] text-zinc-400">
                      {p.secret_id ? (
                        <>
                          <ShieldCheck className="w-3 h-3 text-emerald-400" />
                          <span>{tr("已绑定 Vault 加密凭据", "Vault secret attached")}</span>
                        </>
                      ) : (
                        <>
                          <KeyRound className="w-3 h-3 text-amber-400" />
                          <span>
                            {p.provider_type === "vertex_ai"
                              ? tr("Workload Identity / ADC", "Workload Identity / ADC")
                              : tr("未绑定凭据", "No secret attached")}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="pt-2.5 border-t border-zinc-800/80 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => handleTestProvider(p.id)}
                      className="inline-flex items-center gap-1 text-[11px] text-zinc-300 hover:text-white bg-zinc-800 hover:bg-zinc-700 px-2.5 py-1 rounded-lg transition"
                    >
                      <RefreshCw className="w-3 h-3" /> {tr("测试", "Test")}
                    </button>
                    <button
                      onClick={() =>
                        openCreateModel(p.id, p.provider_type === "rerank_http" ? "rerank" : undefined)
                      }
                      className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-white bg-indigo-500/15 hover:bg-indigo-600 border border-indigo-500/30 px-2.5 py-1 rounded-lg transition"
                    >
                      <Plus className="w-3 h-3" /> {tr("添加模型", "Add Model")}
                    </button>
                  </div>
                  {st && (
                    <span
                      className={`flex items-center gap-1 text-[11px] min-w-0 ${
                        st.ok ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {st.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="truncate max-w-[110px]" title={st.msg}>
                        {st.msg}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            );
          })}

          {providers.length === 0 && (
            <div className="col-span-full text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-2xl p-10 text-center">
              {tr(
                "还没有配置 Model Provider，点击右上角「新建 Provider」添加 OpenAI / Anthropic / Gemini / Vertex AI 或 Rerank 网关。",
                "No model providers configured yet. Click New Provider above to connect OpenAI, Anthropic, Gemini, Vertex AI, or a Rerank endpoint.",
              )}
            </div>
          )}
        </div>
      )}

      {/* Modal: Create / Edit Provider */}
      <Modal
        open={showProviderModal}
        title={
          editingProvider
            ? tr(`编辑 Model Provider — ${editingProvider.name}`, `Edit Model Provider — ${editingProvider.name}`)
            : tr("新建 Model Provider", "New Model Provider")
        }
        subtitle={tr(
          "支持 OpenAI 兼容、Vertex AI、Anthropic、Google GenAI 及标准 /rerank 服务",
          "Supports OpenAI-compatible, Vertex AI, Anthropic, Google GenAI, and standard /rerank HTTP endpoints",
        )}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowProviderModal(false);
        }}
      >
        <form onSubmit={handleSaveProvider} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("连接名称", "Provider Name")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder={tr("如 OpenAI / Vertex AI / BGE Rerank", "e.g. OpenAI / Vertex AI / BGE Rerank")}
                value={pName}
                onChange={(e) => setPName(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("提供商适配器", "Provider Adapter")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={pType}
                onChange={(e) => setPType(e.target.value)}
              >
                {providerTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {!editingProvider && isPlatformAdmin && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={pScope}
                onChange={(e) => setPScope(e.target.value)}
              >
                <option value="tenant">{tr("当前租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                <option value="global">{tr("平台全局共享 (global)", "Global Shared (global)")}</option>
              </select>
            </div>
          )}
          {pType === "vertex_ai" ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">GCP Project ID</label>
                  <input
                    required
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                    placeholder="my-gcp-project-id"
                    value={pGcpProject}
                    onChange={(e) => setPGcpProject(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Region / Location</label>
                  <input
                    required
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                    placeholder={tr("us-central1 或 global", "us-central1 or global")}
                    value={pGcpLocation}
                    onChange={(e) => setPGcpLocation(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  {tr("HTTP Proxy（可选，通过代理访问 Vertex AI）", "HTTP Proxy (Optional, route Vertex AI via proxy)")}
                </label>
                <input
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
                  placeholder="http://127.0.0.1:7890"
                  value={pProxy}
                  onChange={(e) => setPProxy(e.target.value)}
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {pType === "rerank_http"
                  ? tr("Rerank Endpoint URL（Cohere / Jina / SiliconFlow / vLLM / TEI）", "Rerank Endpoint URL (Cohere / Jina / SiliconFlow / vLLM / TEI)")
                  : tr("Base URL（可选，私有代理/自建网关必填）", "Base URL (Optional; required for custom gateways/proxies)")}
              </label>
              <input
                required={pType === "rerank_http"}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder={
                  pType === "rerank_http" ? "https://api.siliconflow.cn/v1/rerank" : "https://api.openai.com/v1"
                }
                value={pBaseUrl}
                onChange={(e) => setPBaseUrl(e.target.value)}
              />
            </div>
          )}
          <div>
            <label className="block text-xs text-zinc-400 mb-1">
              {tr("选择 Vault 凭据（优先显示模型密钥类）", "Select Vault Secret (LLM keys prioritized)")}
            </label>
            <select
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              value={pSecretId}
              onChange={(e) => setPSecretId(e.target.value)}
            >
              <option value="">
                {tr("-- 不选（或在下方直接填 API Key 自动加密）--", "-- None (or paste an API key below to auto-encrypt) --")}
              </option>
              {llmSecrets.length > 0 && (
                <optgroup label={tr("推荐：模型密钥 / GCP SA", "Recommended: LLM Key / GCP SA")}>
                  {llmSecrets.map((s) => (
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
          {!pSecretId && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {pType === "vertex_ai"
                  ? tr(
                      "Service Account JSON（全局 Provider 留空可走 GKE Workload Identity ADC；租户 Provider 必填）",
                      "Service Account JSON (Global provider may use GKE ADC; required for tenant providers)",
                    )
                  : tr("或直接填入 API Key（提交时自动存入 Vault）", "Or enter API Key directly (auto-stored in Vault on submit)")}
              </label>
              {pType === "vertex_ai" ? (
                <textarea
                  rows={3}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono"
                  placeholder={tr('{"type": "service_account", ...}', '{"type": "service_account", ...}')}
                  value={pInlineApiKey}
                  onChange={(e) => setPInlineApiKey(e.target.value)}
                />
              ) : (
                <input
                  type="password"
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  placeholder="sk-..."
                  value={pInlineApiKey}
                  onChange={(e) => setPInlineApiKey(e.target.value)}
                />
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowProviderModal(false)}
              className="px-4 py-2 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700"
            >
              {tr("取消", "Cancel")}
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white"
            >
              {editingProvider ? tr("保存修改", "Save Changes") : tr("创建 Provider", "Create Provider")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Smart Model-Type-Driven Create / Edit Model Config */}
      <Modal
        open={showModelModal}
        title={
          editingModel
            ? tr(`编辑逻辑模型 — ${editingModel.display_name}`, `Edit Model Config — ${editingModel.display_name}`)
            : tr("新建逻辑模型（Model Config）", "New Model Config")
        }
        subtitle={tr(
          "先选择模型类型，表单将自动联动对应参数（对话 LLM / 向量 Embedding / 重排 Rerank）",
          "Pick a model type to configure tailored parameters for Chat LLM, Embedding, or Rerank",
        )}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowModelModal(false);
        }}
      >
        <form onSubmit={handleSaveModelConfig} className="space-y-4">
          {/* 3-segment Model Type Switcher */}
          <div>
            <label className="block text-xs text-zinc-400 mb-1.5">{tr("模型类型", "Model Type")}</label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: "chat", label: tr("对话 LLM", "Chat LLM"), icon: MessageSquare, activeCls: "bg-indigo-600 border-indigo-600 text-white shadow-sm" },
                  { id: "embedding", label: "Embedding", icon: Binary, activeCls: "bg-sky-600 border-sky-600 text-white shadow-sm" },
                  { id: "rerank", label: "Rerank", icon: ArrowUpDown, activeCls: "bg-violet-600 border-violet-600 text-white shadow-sm" },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = mCategory === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => applyModelCategoryDefaults(item.id, !editingModel)}
                    className={`flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl border text-xs font-medium transition ${
                      active
                        ? item.activeCls
                        : "bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" /> {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("所属 Provider", "Provider")}</label>
              <select
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={mProviderId}
                onChange={(e) => setMProviderId(e.target.value)}
              >
                {eligibleProvidersForModel.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.provider_type})
                  </option>
                ))}
              </select>
            </div>
            {!editingModel && isPlatformAdmin && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
                <select
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  value={mScope}
                  onChange={(e) => {
                    const nextScope = e.target.value;
                    setMScope(nextScope);
                    if (nextScope === "global") {
                      const gp = providers.find((p) => p.scope === "global");
                      setMProviderId(gp?.id || "");
                    }
                  }}
                >
                  <option value="tenant">{tr("当前租户 (tenant)", "Tenant (tenant)")}</option>
                  <option value="global">{tr("全局共享 (global)", "Global (global)")}</option>
                </select>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {tr("真实模型 ID (model_id)", "Upstream Model ID")}
              </label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
                placeholder={
                  mCategory === "embedding"
                    ? "text-embedding-3-small / bge-m3"
                    : mCategory === "rerank"
                      ? "BAAI/bge-reranker-v2-m3"
                      : "gemini-2.5-pro / gpt-4o"
                }
                value={mModelId}
                onChange={(e) => {
                  const val = e.target.value;
                  setMModelId(val);
                  if (!mAliasTouched) {
                    setMAlias(val.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-"));
                  }
                }}
              />
              <div className="text-[10px] text-zinc-500 mt-1">
                {tr("上游 API 要求的精确模型名", "Exact model identifier sent to upstream API")}
              </div>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {tr("逻辑别名 (alias)", "Logical Alias")}
              </label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
                placeholder={
                  mCategory === "embedding"
                    ? "default-embedding"
                    : mCategory === "rerank"
                      ? "default-rerank"
                      : "default-reasoning"
                }
                value={mAlias}
                onChange={(e) => {
                  setMAliasTouched(true);
                  setMAlias(e.target.value);
                }}
              />
              <div className="text-[10px] text-zinc-500 mt-1">
                {tr("默认随 Model ID 自动填，同名可覆盖全局模型", "Auto-filled from Model ID; tenant alias overrides global")}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("展示名称", "Display Name")}</label>
              <input
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder={
                  mCategory === "embedding"
                    ? "BGE-M3 Embedding"
                    : mCategory === "rerank"
                      ? "BGE Reranker v2 M3"
                      : "Gemini 2.5 Pro"
                }
                value={mDisplayName}
                onChange={(e) => setMDisplayName(e.target.value)}
              />
            </div>
            {mCategory === "embedding" ? (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  {tr("向量维度（Dimensions，可选）", "Embedding Dimensions (Optional)")}
                </label>
                <input
                  type="number"
                  min={64}
                  max={8192}
                  step={1}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  placeholder={tr("留空默认，如 768 / 1024 / 1536", "Blank = default, e.g. 768 / 1024")}
                  value={mDimensions}
                  onChange={(e) => setMDimensions(e.target.value)}
                />
              </div>
            ) : mCategory === "chat" ? (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("上下文窗口", "Context Window")}</label>
                <input
                  type="number"
                  min={1}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  value={mContextWindow}
                  onChange={(e) => setMContextWindow(Number(e.target.value))}
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  {tr("单价 (USD / 1M Tokens，可选)", "Price (USD / 1M Tokens, optional)")}
                </label>
                <input
                  type="number"
                  step="0.0001"
                  min={0}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  value={mInPrice}
                  onChange={(e) => setMInPrice(e.target.value)}
                />
              </div>
            )}
          </div>

          {mCategory === "chat" && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">
                {tr("扩展能力标签（Capabilities）", "Chat Capabilities")}
              </label>
              <div className="flex flex-wrap gap-1.5">
                {["chat", "tools", "vision", "reasoning"].map((cap) => {
                  const active = mCapabilities.includes(cap);
                  return (
                    <button
                      key={cap}
                      type="button"
                      onClick={() => toggleChatCapability(cap)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-mono border transition ${
                        active
                          ? "bg-indigo-600 border-indigo-500 text-white font-medium"
                          : "bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {cap}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {mCategory !== "rerank" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  {tr("输入单价 (USD / 1M Tokens)", "Input Price (USD / 1M Tokens)")}
                </label>
                <input
                  type="number"
                  step="0.0001"
                  min={0}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  value={mInPrice}
                  onChange={(e) => setMInPrice(e.target.value)}
                />
              </div>
              {mCategory === "chat" ? (
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    {tr("输出单价 (USD / 1M Tokens)", "Output Price (USD / 1M Tokens)")}
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    min={0}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                    value={mOutPrice}
                    onChange={(e) => setMOutPrice(e.target.value)}
                  />
                </div>
              ) : (
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">{tr("最大输入 Token", "Max Input Tokens")}</label>
                  <input
                    type="number"
                    min={1}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                    value={mContextWindow}
                    onChange={(e) => setMContextWindow(Number(e.target.value))}
                  />
                </div>
              )}
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowModelModal(false)}
              className="px-4 py-2 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700"
            >
              {tr("取消", "Cancel")}
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white"
            >
              {editingModel ? tr("保存修改", "Save Changes") : tr("保存模型", "Save Model")}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title={
          confirmDelete?.kind === "provider"
            ? tr("删除 Model Provider", "Delete Model Provider")
            : tr("删除逻辑模型配置", "Delete Model Config")
        }
        description={tr(
          `确定要删除「${confirmDelete?.kind === "provider" ? confirmDelete?.item?.name : confirmDelete?.item?.display_name}」吗？`,
          `Are you sure you want to delete "${confirmDelete?.kind === "provider" ? confirmDelete?.item?.name : confirmDelete?.item?.display_name}"?`,
        )}
        onConfirm={executeConfirmDelete}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}
