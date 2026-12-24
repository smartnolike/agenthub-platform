import React, { useEffect, useState } from "react";
import {
  Building2,
  Check,
  Copy,
  KeyRound,
  Plus,
  Shield,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";

interface IamPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
  onTenantsChanged: () => void;
}

type SubTab = "members" | "api_keys" | "tenants";

export function IamPanel({ tenantId, isPlatformAdmin, onTenantsChanged }: IamPanelProps) {
  const { tr, dateLocale } = useI18n();
  const [subTab, setSubTab] = useState<SubTab>("members");
  const [members, setMembers] = useState<any[]>([]);
  const [apiKeys, setApiKeys] = useState<any[]>([]);
  const [tenants, setTenants] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Modals
  const [showMemberModal, setShowMemberModal] = useState(false);
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [createdPlainKey, setCreatedPlainKey] = useState("");
  const [copied, setCopied] = useState(false);
  const [showTenantModal, setShowTenantModal] = useState(false);

  // Member form
  const [mEmail, setMEmail] = useState("");
  const [mName, setMName] = useState("");
  const [mPassword, setMPassword] = useState("");
  const [mRole, setMRole] = useState("developer");

  // API Key form
  const [kName, setKName] = useState("");
  const [kDays, setKDays] = useState(90);

  // Tenant form
  const [tSlug, setTSlug] = useState("");
  const [tName, setTName] = useState("");

  async function loadAll() {
    if (!tenantId) return;
    setError("");
    try {
      const reqs: Promise<any>[] = [
        apiFetch(`/tenants/${tenantId}/members`),
        apiFetch("/api-keys"),
      ];
      if (isPlatformAdmin) reqs.push(apiFetch("/tenants"));
      const [mRes, kRes, tRes] = await Promise.all(reqs);
      setMembers(mRes.items || []);
      setApiKeys(kRes.items || []);
      if (tRes) setTenants(tRes.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    loadAll();
  }, [tenantId, isPlatformAdmin]);

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiFetch(`/tenants/${tenantId}/members`, {
        method: "POST",
        body: JSON.stringify({
          email: mEmail.trim(),
          display_name: mName.trim() || null,
          password: mPassword || null,
          role: mRole,
        }),
      });
      setShowMemberModal(false);
      setMEmail("");
      setMName("");
      setMPassword("");
      setNotice(tr("成员已加入当前租户并分配角色", "Member added to tenant with assigned role"));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleRemoveMember(userId: string) {
    setError("");
    try {
      await apiFetch(`/tenants/${tenantId}/members/${userId}`, { method: "DELETE" });
      setNotice(tr("已移除租户成员", "Tenant member removed"));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleCreateApiKey(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const res = await apiFetch("/api-keys", {
        method: "POST",
        body: JSON.stringify({
          name: kName.trim(),
          scopes: ["agent:run", "traces:read"],
          expires_in_days: Number(kDays),
        }),
      });
      setCreatedPlainKey(res.plaintext_key);
      setKName("");
      setCopied(false);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleRevokeKey(id: string) {
    setError("");
    try {
      await apiFetch(`/api-keys/${id}`, { method: "DELETE" });
      setNotice(tr("API Key 已吊销", "API key revoked"));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiFetch("/tenants", {
        method: "POST",
        body: JSON.stringify({ slug: tSlug.trim(), name: tName.trim() }),
      });
      setShowTenantModal(false);
      setTSlug("");
      setTName("");
      setNotice(tr("新租户已创建并自动初始化默认配额策略", "Tenant created with default quota policy initialized"));
      onTenantsChanged();
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  const tabs: { id: SubTab; label: string; icon: React.ReactNode; show: boolean }[] = [
    {
      id: "members",
      label: tr(`团队成员与 RBAC (${members.length})`, `Members & RBAC (${members.length})`),
      icon: <Users className="w-3.5 h-3.5" />,
      show: true,
    },
    {
      id: "api_keys",
      label: `API Keys (${apiKeys.length})`,
      icon: <KeyRound className="w-3.5 h-3.5" />,
      show: true,
    },
    {
      id: "tenants",
      label: tr(`租户管理 (${tenants.length})`, `Tenants (${tenants.length})`),
      icon: <Building2 className="w-3.5 h-3.5" />,
      show: isPlatformAdmin,
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white flex items-center gap-2">
            <Shield className="w-5 h-5 text-indigo-400" /> {tr("IAM 与多租户管理", "IAM & Multi-Tenancy")}
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            {tr(
              "管理租户隔离、RBAC 成员权限与外部程序接入 API Key（加密凭据已独立至左侧「凭据保险箱」）",
              "Manage tenant isolation, RBAC memberships, and programmatic API keys (encrypted credentials live in Secret Vault)",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {subTab === "members" && (
            <button
              onClick={() => setShowMemberModal(true)}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg"
            >
              <UserPlus className="w-3.5 h-3.5" /> {tr("添加成员", "Add Member")}
            </button>
          )}
          {subTab === "api_keys" && (
            <button
              onClick={() => {
                setCreatedPlainKey("");
                setShowKeyModal(true);
              }}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg"
            >
              <Plus className="w-3.5 h-3.5" /> {tr("生成 API Key", "Generate API Key")}
            </button>
          )}
          {subTab === "tenants" && isPlatformAdmin && (
            <button
              onClick={() => setShowTenantModal(true)}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg"
            >
              <Plus className="w-3.5 h-3.5" /> {tr("新建租户", "New Tenant")}
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 border-b border-zinc-800 pb-3">
        {tabs
          .filter((t) => t.show)
          .map((t) => (
            <button
              key={t.id}
              onClick={() => setSubTab(t.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                subTab === t.id
                  ? "bg-indigo-600/20 text-indigo-300 border border-indigo-500/40"
                  : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
      </div>

      <Toast message={notice} type="success" onClose={() => setNotice("")} />
      {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

      {/* Tab 1: Members */}
      {subTab === "members" && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-zinc-950/80 text-zinc-400 border-b border-zinc-800">
              <tr>
                <th className="px-4 py-3">{tr("成员", "Member")}</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">{tr("租户角色 (RBAC)", "Tenant Role (RBAC)")}</th>
                <th className="px-4 py-3 text-right">{tr("操作", "Actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {members.map((m) => (
                <tr key={m.user_id} className="hover:bg-zinc-800/30">
                  <td className="px-4 py-3 font-medium text-white">
                    {m.display_name}
                    {m.is_platform_admin && (
                      <span className="ml-2 text-[10px] bg-indigo-950 text-indigo-300 border border-indigo-700/50 px-1.5 py-0.5 rounded">
                        Platform Admin
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-zinc-400">{m.email}</td>
                  <td className="px-4 py-3">
                    <span className="px-2 py-0.5 rounded bg-zinc-800 text-emerald-300">{m.role}</span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {!m.is_platform_admin && (
                      <button
                        onClick={() => handleRemoveMember(m.user_id)}
                        className="text-zinc-400 hover:text-rose-400 p-1"
                        title={tr("移出租户", "Remove from tenant")}
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 2: API Keys */}
      {subTab === "api_keys" && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-zinc-950/80 text-zinc-400 border-b border-zinc-800">
              <tr>
                <th className="px-4 py-3">{tr("名称", "Name")}</th>
                <th className="px-4 py-3">{tr("Key 前缀", "Key Prefix")}</th>
                <th className="px-4 py-3">{tr("权限范围", "Scopes")}</th>
                <th className="px-4 py-3">{tr("过期时间", "Expires")}</th>
                <th className="px-4 py-3 text-right">{tr("操作", "Actions")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {apiKeys.map((k) => (
                <tr key={k.id} className="hover:bg-zinc-800/30">
                  <td className="px-4 py-3 font-medium text-white">{k.name}</td>
                  <td className="px-4 py-3 font-mono text-amber-300">{k.key_prefix}...</td>
                  <td className="px-4 py-3 text-zinc-400">{(k.scopes || []).join(", ")}</td>
                  <td className="px-4 py-3 text-zinc-500">
                    {k.expires_at ? new Date(k.expires_at).toLocaleDateString(dateLocale) : tr("永不过期", "Never")}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button onClick={() => handleRevokeKey(k.id)} className="text-rose-400 hover:text-rose-300 text-xs">
                      {tr("吊销", "Revoke")}
                    </button>
                  </td>
                </tr>
              ))}
              {apiKeys.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-zinc-500">
                    {tr(
                      "暂无 API Key，点击右上角生成用于外部系统 / SDK 调用的租户级 Key。",
                      "No API keys yet. Click Generate API Key above for external services or SDK calls.",
                    )}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 3: Tenants (Platform Admin) */}
      {subTab === "tenants" && isPlatformAdmin && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {tenants.map((t) => (
            <div key={t.id} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-sm text-white">{t.name}</span>
                <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-950 text-emerald-300">{t.status}</span>
              </div>
              <div className="text-xs font-mono text-indigo-300">slug: {t.slug}</div>
              <div className="text-[11px] text-zinc-500 font-mono truncate">id: {t.id}</div>
            </div>
          ))}
        </div>
      )}

      {/* Modal: Add Member */}
      <Modal
        open={showMemberModal}
        title={tr("添加租户成员", "Add Tenant Member")}
        subtitle={tr("若邮箱尚未注册将自动创建用户并加入当前租户", "Creates the user automatically if the email is not registered yet")}
        onClose={() => setShowMemberModal(false)}
      >
        <form onSubmit={handleAddMember} className="space-y-3.5">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("成员邮箱", "Member Email")}</label>
            <input
              required
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              placeholder="dev@corp.local"
              value={mEmail}
              onChange={(e) => setMEmail(e.target.value)}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("姓名（新用户可选）", "Display Name (Optional)")}</label>
              <input
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={mName}
                onChange={(e) => setMName(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("RBAC 角色", "RBAC Role")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={mRole}
                onChange={(e) => setMRole(e.target.value)}
              >
                <option value="tenant_admin">{tr("租户管理员 (tenant_admin)", "Tenant Admin (tenant_admin)")}</option>
                <option value="developer">{tr("开发者 (developer)", "Developer (developer)")}</option>
                <option value="member">{tr("普通成员 (member)", "Member (member)")}</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">
              {tr("初始密码（若为新用户必填）", "Initial Password (Required for new users)")}
            </label>
            <input
              type="password"
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              value={mPassword}
              onChange={(e) => setMPassword(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowMemberModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">
              {tr("添加成员", "Add Member")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Create API Key */}
      <Modal
        open={showKeyModal}
        title={tr("生成租户 API Key", "Generate Tenant API Key")}
        subtitle={tr("明文 Key 仅在生成时展示一次，请妥善保存", "The plaintext key is only displayed once upon creation")}
        onClose={() => setShowKeyModal(false)}
      >
        {createdPlainKey ? (
          <div className="space-y-4">
            <div className="text-xs text-amber-300 bg-amber-950/40 border border-amber-700/50 rounded-lg p-3">
              {tr(
                "请立即复制下方 API Key，关闭弹窗后将无法再次查看明文：",
                "Copy your API key now. You will not be able to view it again after closing this dialog:",
              )}
            </div>
            <div className="flex items-center gap-2 bg-zinc-950 border border-zinc-700 rounded-lg p-3">
              <code className="text-xs text-emerald-300 break-all flex-1">{createdPlainKey}</code>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(createdPlainKey);
                  setCopied(true);
                }}
                className="bg-zinc-800 hover:bg-zinc-700 p-2 rounded-lg text-zinc-200"
              >
                {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>
            <div className="flex justify-end">
              <button onClick={() => setShowKeyModal(false)} className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600">
                {tr("我已保存", "I've Saved It")}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateApiKey} className="space-y-3.5">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("Key 名称", "Key Name")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder={tr("如 ci-pipeline-bot", "e.g. ci-pipeline-bot")}
                value={kName}
                onChange={(e) => setKName(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("有效天数", "Expires In (Days)")}</label>
              <input
                type="number"
                min={1}
                max={365}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={kDays}
                onChange={(e) => setKDays(Number(e.target.value))}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowKeyModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
                {tr("取消", "Cancel")}
              </button>
              <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">
                {tr("生成 Key", "Generate Key")}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal: Create Tenant */}
      <Modal
        open={showTenantModal}
        title={tr("新建企业租户 / 团队", "Create Enterprise Tenant / Team")}
        subtitle={tr("自动初始化独立隔离空间与默认配额策略", "Automatically initializes an isolated workspace and default quota policy")}
        onClose={() => setShowTenantModal(false)}
      >
        <form onSubmit={handleCreateTenant} className="space-y-3.5">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("租户 Slug（唯一标识）", "Tenant Slug (Unique ID)")}</label>
            <input
              required
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
              placeholder="data-platform-team"
              value={tSlug}
              onChange={(e) => setTSlug(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("租户名称", "Tenant Name")}</label>
            <input
              required
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              placeholder={tr("数据平台研发部", "Data Platform Team")}
              value={tName}
              onChange={(e) => setTName(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowTenantModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">
              {tr("创建租户", "Create Tenant")}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
