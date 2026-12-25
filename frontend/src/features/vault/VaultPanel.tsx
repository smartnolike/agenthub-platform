import React, { useEffect, useMemo, useState } from "react";
import { KeyRound, Lock, Pencil, Plus, RefreshCw, Search, ShieldCheck, Trash2 } from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { getSecretCategories, getSecretCategoryMeta, SecretCategory } from "../../lib/secrets";

interface VaultPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
}

export function VaultPanel({ tenantId, isPlatformAdmin }: VaultPanelProps) {
  const { lang, tr } = useI18n();
  const categories = getSecretCategories(lang);

  const [secrets, setSecrets] = useState<any[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<string>("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Create / Edit modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingSecret, setEditingSecret] = useState<any | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<any | null>(null);

  // Form fields
  const [fScope, setFScope] = useState("tenant");
  const [fName, setFName] = useState("");
  const [fCategory, setFCategory] = useState<SecretCategory>("llm_api_key");
  const [fDesc, setFDesc] = useState("");
  const [fInputMode, setFInputMode] = useState<"token" | "sa_json">("token");
  const [fValue, setFValue] = useState("");

  async function loadSecrets() {
    if (!tenantId) return;
    setError("");
    try {
      const res = await apiFetch("/secrets");
      setSecrets(res.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    loadSecrets();
  }, [tenantId]);

  const filtered = useMemo(() => {
    const ql = query.trim().toLowerCase();
    return secrets.filter((s) => {
      if (categoryFilter && s.category !== categoryFilter) return false;
      if (!ql) return true;
      return (
        String(s.name || "").toLowerCase().includes(ql) ||
        String(s.description || "").toLowerCase().includes(ql)
      );
    });
  }, [secrets, categoryFilter, query]);

  const categoryCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of secrets) {
      const cat = s.category || "general";
      map[cat] = (map[cat] || 0) + 1;
    }
    return map;
  }, [secrets]);

  function openCreateModal() {
    setEditingSecret(null);
    setFScope("tenant");
    setFName("");
    setFCategory((categoryFilter as SecretCategory) || "llm_api_key");
    setFDesc("");
    setFInputMode("token");
    setFValue("");
    setError("");
    setModalOpen(true);
  }

  function openEditModal(sec: any) {
    setEditingSecret(sec);
    setFScope(sec.scope || "tenant");
    setFName(sec.name || "");
    setFCategory((sec.category as SecretCategory) || "general");
    setFDesc(sec.description || "");
    setFInputMode("token");
    setFValue("");
    setError("");
    setModalOpen(true);
  }

  function buildSecretDataPayload(raw: string): Record<string, any> {
    const trimmed = raw.trim();
    if (fInputMode === "sa_json" || (fCategory === "llm_api_key" && trimmed.startsWith("{"))) {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error(tr("Service Account JSON 必须是合法 JSON 对象", "Service Account JSON must be a valid JSON object"));
      }
      return { service_account_json: parsed };
    }
    return { api_key: trimmed, token: trimmed };
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      if (editingSecret) {
        const body: Record<string, any> = {
          name: fName.trim(),
          category: fCategory,
          description: fDesc.trim() || null,
        };
        if (fValue.trim()) {
          body.data = buildSecretDataPayload(fValue);
        }
        await apiFetch(`/secrets/${editingSecret.id}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        setNotice(
          fValue.trim()
            ? tr(
                `凭据「${fName.trim()}」已更新并完成密文轮换（自动重加密）`,
                `Secret "${fName.trim()}" updated and rotated with fresh encryption`,
              )
            : tr(`凭据「${fName.trim()}」元信息已更新`, `Metadata updated for secret "${fName.trim()}"`),
        );
      } else {
        if (!fValue.trim()) {
          throw new Error(tr("请输入密钥或 Token 值", "Please enter a secret key or token value"));
        }
        await apiFetch("/secrets", {
          method: "POST",
          body: JSON.stringify({
            scope: fScope,
            name: fName.trim(),
            category: fCategory,
            description: fDesc.trim() || null,
            data: buildSecretDataPayload(fValue),
          }),
        });
        setNotice(
          tr(
            `凭据「${fName.trim()}」已使用 AES-256-GCM 加密入库`,
            `Secret "${fName.trim()}" encrypted with AES-256-GCM and stored`,
          ),
        );
      }
      setModalOpen(false);
      await loadSecrets();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function executeDelete() {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    setError("");
    try {
      await apiFetch(`/secrets/${target.id}`, { method: "DELETE" });
      setNotice(tr(`已删除凭据「${target.name}」`, `Deleted secret "${target.name}"`));
      await loadSecrets();
    } catch (err: any) {
      setError(err.message);
    }
  }

  const activeMeta = getSecretCategoryMeta(fCategory, lang);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-500/25 to-teal-500/25 border border-emerald-500/30 flex items-center justify-center text-emerald-300">
              <Lock className="w-4 h-4" />
            </span>
            {tr("凭据保险箱 (Vault)", "Secret Vault")}
          </h2>
          <p className="text-xs text-zinc-400 mt-1">
            {tr(
              "AES-256-GCM 信封加密存储；按用途分类管理，支持原地密钥轮换（零中断更新上游模型/MCP/Tool/GitHub 引用）。",
              "AES-256-GCM envelope-encrypted storage; organized by category with zero-downtime in-place secret rotation across Models, MCP, Tools, and GitHub.",
            )}
          </p>
        </div>

        <button
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-medium px-3.5 py-2 rounded-xl transition shadow-md shadow-emerald-600/20"
        >
          <Plus className="w-3.5 h-3.5" /> {tr("新建加密凭据", "New Secret")}
        </button>
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800/80 rounded-xl p-3">{error}</div>
      )}
      <Toast message={notice} onClose={() => setNotice("")} />

      {/* Category Filter Pills & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          <button
            onClick={() => setCategoryFilter("")}
            className={`px-3 py-1.5 rounded-xl text-xs border transition ${
              categoryFilter === ""
                ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/40 font-medium"
                : "bg-zinc-900/70 text-zinc-400 border-zinc-800 hover:text-zinc-200"
            }`}
          >
            {tr("全部", "All")} ({secrets.length})
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              onClick={() => setCategoryFilter(c.id)}
              className={`px-3 py-1.5 rounded-xl text-xs border transition ${
                categoryFilter === c.id
                  ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/40 font-medium"
                  : "bg-zinc-900/70 text-zinc-400 border-zinc-800 hover:text-zinc-200"
              }`}
            >
              {c.shortLabel} ({categoryCounts[c.id] || 0})
            </button>
          ))}
        </div>

        <div className="relative w-64">
          <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            className="w-full bg-zinc-900/90 border border-zinc-800 focus:border-indigo-500 rounded-xl pl-8 pr-3 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
            placeholder={tr("搜索凭据名称或说明...", "Search secret name or description...")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {/* Secrets Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {filtered.map((s) => {
          const meta = getSecretCategoryMeta(s.category, lang);
          const canMutate = s.scope === "tenant" || isPlatformAdmin;
          return (
            <div
              key={s.id}
              className="bg-zinc-900/75 border border-zinc-800/90 hover:border-zinc-700 rounded-2xl p-4 flex flex-col justify-between gap-3 transition"
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-center text-emerald-400 shrink-0">
                      <KeyRound className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-mono text-sm font-semibold text-white truncate">{s.name}</div>
                      <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-md border ${meta.badgeClass}`}>
                          {meta.shortLabel}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-400">
                          {s.scope}
                        </span>
                        <span className="text-[10px] font-mono text-zinc-500">v{s.key_version}</span>
                      </div>
                    </div>
                  </div>
                </div>

                <p className="text-xs text-zinc-400 line-clamp-2 min-h-[2rem]">
                  {s.description ||
                    tr("已通过 AES-256-GCM 加密保护，明文永不回显。", "Protected with AES-256-GCM encryption; plaintext is never exposed.")}
                </p>
              </div>

              <div className="pt-2.5 border-t border-zinc-800/80 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  <span>
                    {tr("被引用", "Referenced by")} <strong className="text-zinc-200">{s.usage_count ?? 0}</strong>{" "}
                    {tr("处", "resources")}
                  </span>
                </div>

                {canMutate && (
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => openEditModal(s)}
                      className="inline-flex items-center gap-1 text-[11px] bg-zinc-800 hover:bg-indigo-600 text-zinc-200 hover:text-white px-2.5 py-1 rounded-lg transition"
                      title={tr("修改元信息或原地轮换密钥", "Edit metadata or rotate secret in-place")}
                    >
                      <Pencil className="w-3 h-3" /> {tr("更新 / 轮换", "Edit / Rotate")}
                    </button>
                    <button
                      onClick={() => setConfirmDelete(s)}
                      className="text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg transition"
                      title={tr("删除凭据", "Delete secret")}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className="col-span-full bg-zinc-900/40 border border-dashed border-zinc-800 rounded-2xl p-12 text-center space-y-2">
            <Lock className="w-8 h-8 text-zinc-600 mx-auto" />
            <div className="text-sm text-zinc-300 font-medium">{tr("暂无匹配的加密凭据", "No matching secrets found")}</div>
            <div className="text-xs text-zinc-500">
              {tr(
                "点击右上角「新建加密凭据」存入模型 Key、MCP Token 或 GitHub PAT。",
                "Click New Secret above to store LLM API keys, MCP tokens, or GitHub PATs.",
              )}
            </div>
          </div>
        )}
      </div>

      {/* Create / Edit Secret Modal */}
      <Modal
        open={modalOpen}
        title={
          editingSecret
            ? tr(`更新凭据 — ${editingSecret.name}`, `Update Secret — ${editingSecret.name}`)
            : tr("新建加密凭据 (Vault)", "Create Encrypted Secret")
        }
        subtitle={
          editingSecret
            ? tr(
                "修改分类或说明；如需轮换密钥请输入新值（留空则保持原密文不变），所有引用方自动生效",
                "Update category or description; enter a new value to rotate in-place (leave blank to keep existing ciphertext)",
              )
            : tr(
                "密钥经独立 DEK + Master KEK（AES-256-GCM）信封加密入库，前端永远不可读取明文",
                "Encrypted via per-secret DEK + Master KEK (AES-256-GCM); plaintext is never returned to clients",
              )
        }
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
              <label className="block text-xs text-zinc-400 mb-1">{tr("凭据名称", "Secret Name")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                placeholder="openai-prod-key"
                value={fName}
                onChange={(e) => setFName(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("凭据分类", "Category")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                value={fCategory}
                onChange={(e) => setFCategory(e.target.value as SecretCategory)}
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {!editingSecret && isPlatformAdmin && (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                value={fScope}
                onChange={(e) => setFScope(e.target.value)}
              >
                <option value="tenant">{tr("租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                <option value="global">{tr("全局共享 (global)", "Global Shared (global)")}</option>
              </select>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs text-zinc-400">
                {editingSecret
                  ? tr("新密钥值（留空则不修改现有密文）", "New Secret Value (Leave blank to keep existing)")
                  : tr("密钥 / Token 明文", "Secret / Token Plaintext")}
              </label>
              {fCategory === "llm_api_key" && (
                <div className="inline-flex items-center gap-1 text-[10px]">
                  <button
                    type="button"
                    onClick={() => setFInputMode("token")}
                    className={`px-2 py-0.5 rounded border ${
                      fInputMode === "token"
                        ? "bg-indigo-500/20 border-indigo-500/40 text-indigo-300"
                        : "border-zinc-800 text-zinc-500"
                    }`}
                  >
                    API Key
                  </button>
                  <button
                    type="button"
                    onClick={() => setFInputMode("sa_json")}
                    className={`px-2 py-0.5 rounded border ${
                      fInputMode === "sa_json"
                        ? "bg-indigo-500/20 border-indigo-500/40 text-indigo-300"
                        : "border-zinc-800 text-zinc-500"
                    }`}
                  >
                    GCP SA JSON
                  </button>
                </div>
              )}
            </div>

            {fInputMode === "sa_json" ? (
              <textarea
                required={!editingSecret}
                rows={4}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono text-white"
                placeholder='{"type": "service_account", "project_id": "...", ...}'
                value={fValue}
                onChange={(e) => setFValue(e.target.value)}
              />
            ) : (
              <input
                required={!editingSecret}
                type="password"
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                placeholder={
                  editingSecret
                    ? tr("留空保持原密钥不变，输入新值即刻轮换", "Leave blank to keep current value, or enter a new value to rotate")
                    : activeMeta.placeholder
                }
                value={fValue}
                onChange={(e) => setFValue(e.target.value)}
              />
            )}
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("用途说明（可选）", "Description (Optional)")}</label>
            <input
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
              placeholder={tr(
                "例如：生产环境 OpenAI 账单 Key / 内部 GitHub Skill 仓库只读 Token",
                "e.g. Production OpenAI billing key / Internal GitHub skills read-only token",
              )}
              value={fDesc}
              onChange={(e) => setFDesc(e.target.value)}
            />
          </div>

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
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50"
            >
              {editingSecret ? <RefreshCw className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
              {submitting
                ? tr("保存中...", "Saving...")
                : editingSecret
                  ? tr("保存更新", "Save Changes")
                  : tr("加密存入 Vault", "Encrypt & Store")}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title={tr("确认删除加密凭据？", "Delete Encrypted Secret?")}
        description={tr(
          `删除「${confirmDelete?.name}」后将无法恢复。${
            (confirmDelete?.usage_count || 0) > 0
              ? `警告：当前仍有 ${confirmDelete.usage_count} 个资源引用该凭据，建议改用「更新 / 轮换」替代删除！`
              : ""
          }`,
          `Deleting "${confirmDelete?.name}" cannot be undone. ${
            (confirmDelete?.usage_count || 0) > 0
              ? `Warning: ${confirmDelete.usage_count} resource(s) currently reference this secret. Consider using Edit / Rotate instead.`
              : ""
          }`,
        )}
        confirmText={tr("确认删除", "Delete")}
        onConfirm={executeDelete}
        onCancel={() => setConfirmDelete(null)}
      />
    </div>
  );
}
