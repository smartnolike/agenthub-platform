import React, { useEffect, useMemo, useState } from "react";
import { CheckCircle2, Cpu, KeyRound, Pencil, Plug, Plus, RefreshCw, Trash2, XCircle } from "lucide-react";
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

export function ModelsPanel({ tenantId, isPlatformAdmin }: ModelsPanelProps) {
  const { tr } = useI18n();
  const [providers, setProviders] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [providerTypes, setProviderTypes] = useState<string[]>([
    "openai_compatible",
    "anthropic",
    "google_genai",
    "vertex_ai",
  ]);
  const [testStatus, setTestStatus] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Modals
  const [showProviderModal, setShowProviderModal] = useState(false);
  const [editingProvider, setEditingProvider] = useState<any | null>(null);
  const [showModelModal, setShowModelModal] = useState(false);
  const [editingModel, setEditingModel] = useState<any | null>(null);
  const [showSecretModal, setShowSecretModal] = useState(false);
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
  const [mScope, setMScope] = useState("tenant");
  const [mProviderId, setMProviderId] = useState("");
  const [mAlias, setMAlias] = useState("");
  const [mModelId, setMModelId] = useState("");
  const [mDisplayName, setMDisplayName] = useState("");
  const [mContextWindow, setMContextWindow] = useState(128000);
  const [mInPrice, setMInPrice] = useState("3.0");
  const [mOutPrice, setMOutPrice] = useState("15.0");

  // Secret form
  const [sScope, setSScope] = useState("tenant");
  const [sName, setSName] = useState("");
  const [sApiKey, setSApiKey] = useState("");
  const [sDesc, setSDesc] = useState("");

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
    setShowProviderModal(true);
  }

  function openCreateModel() {
    setEditingModel(null);
    setMScope("tenant");
    setMProviderId(providers[0]?.id || "");
    setMAlias("");
    setMModelId("");
    setMDisplayName("");
    setMContextWindow(128000);
    setMInPrice("3.0");
    setMOutPrice("15.0");
    setShowModelModal(true);
  }

  function openEditModel(m: any) {
    setEditingModel(m);
    setMScope(m.scope || "tenant");
    setMProviderId(m.provider_id || providers[0]?.id || "");
    setMAlias(m.alias || "");
    setMModelId(m.model_id || "");
    setMDisplayName(m.display_name || "");
    setMContextWindow(m.context_window || 128000);
    setMInPrice(String(m.input_price_per_1m ?? "0"));
    setMOutPrice(String(m.output_price_per_1m ?? "0"));
    setShowModelModal(true);
  }

  async function handleCreateSecret(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiFetch("/secrets", {
        method: "POST",
        body: JSON.stringify({
          scope: sScope,
          name: sName.trim(),
          category: "llm_api_key",
          description: sDesc.trim() || null,
          data: { api_key: sApiKey.trim() },
        }),
      });
      setShowSecretModal(false);
      setSName("");
      setSApiKey("");
      setSDesc("");
      setNotice(tr("加密凭据已存入 Vault（模型密钥分类 · AES-256-GCM）", "Secret encrypted and saved to Vault (LLM Key · AES-256-GCM)"));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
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
      const payload = {
        provider_id: mProviderId,
        alias: mAlias.trim(),
        model_id: mModelId.trim(),
        display_name: mDisplayName.trim() || mModelId.trim(),
        context_window: Number(mContextWindow),
        input_price_per_1m: mInPrice,
        output_price_per_1m: mOutPrice,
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
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">{tr("模型网关（Model Gateway）", "Model Gateway")}</h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            {tr(
              "统一管理可扩展 Provider 连接、加密凭据、逻辑模型别名与 Token 计费单价",
              "Manage extensible LLM providers, Vault credentials, logical model aliases, and token pricing",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowSecretModal(true)}
            className="flex items-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium px-3 py-2 rounded-lg"
          >
            <KeyRound className="w-3.5 h-3.5 text-amber-400" /> {tr("新建凭据", "New Secret")} ({secrets.length})
          </button>
          <button
            onClick={openCreateProvider}
            className="flex items-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium px-3 py-2 rounded-lg"
          >
            <Plug className="w-3.5 h-3.5 text-emerald-400" /> {tr("新建 Provider", "New Provider")}
          </button>
          <button
            onClick={openCreateModel}
            disabled={providers.length === 0}
            className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-medium px-3.5 py-2 rounded-lg"
          >
            <Plus className="w-3.5 h-3.5" /> {tr("新建 Model Config", "New Model Config")}
          </button>
        </div>
      </div>

      <Toast message={notice} type="success" onClose={() => setNotice("")} />
      {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

      {/* Providers Section */}
      <div className="space-y-3">
        <h3 className="text-sm font-medium text-zinc-300 flex items-center gap-2">
          <Plug className="w-4 h-4 text-emerald-400" /> {tr("提供商连接（Providers）", "Model Providers")}
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {providers.map((p) => {
            const st = testStatus[p.id];
            return (
              <div key={p.id} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-sm text-white">{p.name}</span>
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-800 text-emerald-300">{p.scope}</span>
                    {(p.scope === "tenant" || isPlatformAdmin) && (
                      <>
                        <button
                          onClick={() => openEditProvider(p)}
                          className="text-zinc-400 hover:text-indigo-300 p-1 rounded"
                          title={tr("编辑 Provider", "Edit Provider")}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => setConfirmDelete({ kind: "provider", item: p })}
                          className="text-zinc-500 hover:text-rose-400 p-1 rounded"
                          title={tr("删除 Provider", "Delete Provider")}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="text-xs text-indigo-300">{p.provider_type}</div>
                <div className="text-[11px] font-mono text-zinc-400 truncate">
                  {p.provider_type === "vertex_ai"
                    ? `project: ${p.extra_config?.project_id || "ADC"} · ${p.extra_config?.location || "us-central1"}${
                        p.extra_config?.proxy ? ` · proxy: ${p.extra_config.proxy}` : ""
                      }`
                    : p.base_url || "Default Official Endpoint"}
                </div>
                <div className="pt-2 flex items-center justify-between border-t border-zinc-800/80">
                  <button
                    onClick={() => handleTestProvider(p.id)}
                    className="flex items-center gap-1 text-[11px] text-zinc-300 hover:text-white bg-zinc-800 hover:bg-zinc-700 px-2.5 py-1 rounded-md"
                  >
                    <RefreshCw className="w-3 h-3" /> {tr("测试连通", "Test Connection")}
                  </button>
                  {st && (
                    <span className={`flex items-center gap-1 text-[11px] ${st.ok ? "text-emerald-400" : "text-rose-400"}`}>
                      {st.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
                      <span className="truncate max-w-[140px]">{st.msg}</span>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {providers.length === 0 && (
            <div className="col-span-full text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-xl p-6 text-center">
              {tr(
                "还没有配置 Model Provider，点击右上角「新建 Provider」添加 OpenAI / Anthropic / Gemini 或私有化代理连接。",
                "No model providers configured yet. Click New Provider above to connect OpenAI, Anthropic, Gemini, Vertex AI, or a private gateway.",
              )}
            </div>
          )}
        </div>
      </div>

      {/* Model Configs Section */}
      <div className="space-y-3">
        <h3 className="text-sm font-medium text-zinc-300 flex items-center gap-2">
          <Cpu className="w-4 h-4 text-indigo-400" /> {tr("当前租户生效逻辑模型（Resolved Models）", "Resolved Tenant Models")}
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {models.map((m) => (
            <div key={m.id} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-sm text-white">{m.display_name}</span>
                <div className="flex items-center gap-1">
                  <span className="text-[10px] px-2 py-0.5 rounded bg-zinc-800 text-indigo-300">{m.scope}</span>
                  {(m.scope === "tenant" || isPlatformAdmin) && (
                    <>
                      <button
                        onClick={() => openEditModel(m)}
                        className="text-zinc-400 hover:text-indigo-300 p-1 rounded"
                        title={tr("编辑模型配置", "Edit model config")}
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => setConfirmDelete({ kind: "model", item: m })}
                        className="text-zinc-500 hover:text-rose-400 p-1 rounded"
                        title={tr("删除模型配置", "Delete model config")}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
              <div className="text-xs text-indigo-300">
                alias: <code className="bg-zinc-950 px-1.5 py-0.5 rounded">{m.alias}</code> → {m.model_id}
              </div>
              <div className="text-[11px] text-zinc-400">
                {tr("上下文:", "Context:")} {m.context_window?.toLocaleString()} · In ${m.input_price_per_1m}/1M · Out $
                {m.output_price_per_1m}/1M
              </div>
            </div>
          ))}
          {models.length === 0 && (
            <div className="col-span-full text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-xl p-6 text-center">
              {tr(
                "暂无生效模型配置，创建 Provider 后点击「新建 Model Config」添加。",
                "No active model configs yet. Create a provider first, then click New Model Config.",
              )}
            </div>
          )}
        </div>
      </div>

      {/* Modal: Create Secret */}
      <Modal
        open={showSecretModal}
        title={tr("新建加密凭据（Credential Vault）", "New Encrypted Secret (Vault)")}
        subtitle={tr("使用 AES-256-GCM 信封加密存储，创建后永不返回明文", "Stored with AES-256-GCM envelope encryption; plaintext is never returned")}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowSecretModal(false);
        }}
      >
        <form onSubmit={handleCreateSecret} className="space-y-4">
          {isPlatformAdmin && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={sScope} onChange={(e) => setSScope(e.target.value)}>
                <option value="tenant">{tr("当前租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                <option value="global">{tr("平台全局共享 (global)", "Global Shared (global)")}</option>
              </select>
            </div>
          )}
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("凭据名称", "Secret Name")}</label>
            <input
              required
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              placeholder={tr("如 openai-prod-key", "e.g. openai-prod-key")}
              value={sName}
              onChange={(e) => setSName(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">API Key / Token</label>
            <input
              required
              type="password"
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              placeholder="sk-..."
              value={sApiKey}
              onChange={(e) => setSApiKey(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("备注（可选）", "Description (Optional)")}</label>
            <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={sDesc} onChange={(e) => setSDesc(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowSecretModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">
              {tr("加密保存", "Encrypt & Save")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Create / Edit Provider */}
      <Modal
        open={showProviderModal}
        title={
          editingProvider
            ? tr(`编辑 Model Provider — ${editingProvider.name}`, `Edit Model Provider — ${editingProvider.name}`)
            : tr("新建 Model Provider", "New Model Provider")
        }
        subtitle={tr("支持标准提供商或企业内部 OpenAI 兼容网关", "Supports official providers and enterprise OpenAI-compatible gateways")}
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
                placeholder={tr("如 OpenAI / DeepSeek / 企业网关", "e.g. OpenAI / DeepSeek / Internal Gateway")}
                value={pName}
                onChange={(e) => setPName(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("提供商适配器", "Provider Adapter")}</label>
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={pType} onChange={(e) => setPType(e.target.value)}>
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
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={pScope} onChange={(e) => setPScope(e.target.value)}>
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
                {tr("Base URL（可选，私有代理/自建网关必填）", "Base URL (Optional; required for custom gateways/proxies)")}
              </label>
              <input
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder="https://api.openai.com/v1"
                value={pBaseUrl}
                onChange={(e) => setPBaseUrl(e.target.value)}
              />
            </div>
          )}
          <div>
            <label className="block text-xs text-zinc-400 mb-1">
              {tr("选择 Vault 凭据（优先显示模型密钥类）", "Select Vault Secret (LLM keys prioritized)")}
            </label>
            <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={pSecretId} onChange={(e) => setPSecretId(e.target.value)}>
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
                      "Service Account JSON（可选；在 GKE 上留空将自动走 Workload Identity ADC）",
                      "Service Account JSON (Optional; leave blank on GKE to use Workload Identity ADC)",
                    )
                  : tr("或直接填入 API Key（提交时自动存入 Vault）", "Or enter API Key directly (auto-stored in Vault on submit)")}
              </label>
              {pType === "vertex_ai" ? (
                <textarea
                  rows={3}
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono"
                  placeholder={tr('{"type": "service_account", ...}（留空则走 ADC）', '{"type": "service_account", ...} (leave blank for ADC)')}
                  value={pInlineApiKey}
                  onChange={(e) => setPInlineApiKey(e.target.value)}
                />
              ) : pType === "google_genai" ? (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {tr("HTTP Proxy（可选，通过代理访问 Gemini API）", "HTTP Proxy (Optional, route Gemini API via proxy)")}
              </label>
              <input
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
                placeholder="http://127.0.0.1:7890"
                value={pProxy}
                onChange={(e) => setPProxy(e.target.value)}
              />
            </div>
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
            <button type="button" onClick={() => setShowProviderModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">
              {editingProvider ? tr("保存修改", "Save Changes") : tr("创建 Provider", "Create Provider")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Create / Edit Model Config */}
      <Modal
        open={showModelModal}
        title={
          editingModel
            ? tr(`编辑逻辑模型 — ${editingModel.display_name}`, `Edit Model Config — ${editingModel.display_name}`)
            : tr("新建逻辑模型（Model Config）", "New Model Config")
        }
        subtitle={tr(
          "租户级同名 alias 运行时自动覆盖全局 alias，并按单价自动计费",
          "Tenant-scoped aliases override global aliases with the same name and meter costs automatically",
        )}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowModelModal(false);
        }}
      >
        <form onSubmit={handleSaveModelConfig} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("所属 Provider", "Provider")}</label>
              <select required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={mProviderId} onChange={(e) => setMProviderId(e.target.value)}>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.provider_type})
                  </option>
                ))}
              </select>
            </div>
            {!editingModel && isPlatformAdmin && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
                <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={mScope} onChange={(e) => setMScope(e.target.value)}>
                  <option value="tenant">{tr("当前租户 (tenant)", "Tenant (tenant)")}</option>
                  <option value="global">{tr("全局共享 (global)", "Global (global)")}</option>
                </select>
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("逻辑别名 (alias)", "Logical Alias")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder={tr("如 default-reasoning", "e.g. default-reasoning")}
                value={mAlias}
                onChange={(e) => setMAlias(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("真实模型 ID (model_id)", "Upstream Model ID")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder={tr("如 claude-sonnet-4-6 / gpt-4o", "e.g. claude-sonnet-4-6 / gpt-4o")}
                value={mModelId}
                onChange={(e) => setMModelId(e.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("展示名称", "Display Name")}</label>
              <input
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder="Claude Sonnet 4.6"
                value={mDisplayName}
                onChange={(e) => setMDisplayName(e.target.value)}
              />
            </div>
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
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("输入单价 (USD / 1M Tokens)", "Input Price (USD / 1M Tokens)")}</label>
              <input
                type="number"
                step="0.0001"
                min={0}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={mInPrice}
                onChange={(e) => setMInPrice(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("输出单价 (USD / 1M Tokens)", "Output Price (USD / 1M Tokens)")}</label>
              <input
                type="number"
                step="0.0001"
                min={0}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={mOutPrice}
                onChange={(e) => setMOutPrice(e.target.value)}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowModelModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">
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
