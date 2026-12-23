import React, { useEffect, useState } from "react";
import {
  Building2,
  Check,
  Copy,
  KeyRound,
  Lock,
  Plus,
  Shield,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import { Modal } from "../../components/Modal";
import { apiFetch } from "../../lib/api";

interface IamPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
  onTenantsChanged: () => void;
}

type SubTab = "members" | "api_keys" | "secrets" | "tenants";

export function IamPanel({ tenantId, isPlatformAdmin, onTenantsChanged }: IamPanelProps) {
  const [subTab, setSubTab] = useState<SubTab>("members");
  const [members, setMembers] = useState<any[]>([]);
  const [apiKeys, setApiKeys] = useState<any[]>([]);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [tenants, setTenants] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Modals
  const [showMemberModal, setShowMemberModal] = useState(false);
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [createdPlainKey, setCreatedPlainKey] = useState("");
  const [copied, setCopied] = useState(false);
  const [showSecretModal, setShowSecretModal] = useState(false);
  const [showTenantModal, setShowTenantModal] = useState(false);

  // Member form
  const [mEmail, setMEmail] = useState("");
  const [mName, setMName] = useState("");
  const [mPassword, setMPassword] = useState("");
  const [mRole, setMRole] = useState("developer");

  // API Key form
  const [kName, setKName] = useState("");
  const [kDays, setKDays] = useState(90);

  // Secret form
  const [sScope, setSScope] = useState("tenant");
  const [sName, setSName] = useState("");
  const [sKeyVal, setSKeyVal] = useState("");
  const [sDesc, setSDesc] = useState("");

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
        apiFetch("/secrets"),
      ];
      if (isPlatformAdmin) reqs.push(apiFetch("/tenants"));
      const [mRes, kRes, sRes, tRes] = await Promise.all(reqs);
      setMembers(mRes.items || []);
      setApiKeys(kRes.items || []);
      setSecrets(sRes.items || []);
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
      setNotice("成员已加入当前租户并分配角色");
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleRemoveMember(userId: string) {
    setError("");
    try {
      await apiFetch(`/tenants/${tenantId}/members/${userId}`, { method: "DELETE" });
      setNotice("已移除租户成员");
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
      setNotice("API Key 已吊销");
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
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
          description: sDesc.trim() || null,
          data: { api_key: sKeyVal.trim(), token: sKeyVal.trim() },
        }),
      });
      setShowSecretModal(false);
      setSName("");
      setSKeyVal("");
      setSDesc("");
      setNotice("凭据已通过 AES-256-GCM 加密存入 Vault");
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleDeleteSecret(id: string) {
    setError("");
    try {
      await apiFetch(`/secrets/${id}`, { method: "DELETE" });
      setNotice("凭据已删除");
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
      setNotice("新租户已创建并自动初始化默认配额策略");
      onTenantsChanged();
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  const tabs: { id: SubTab; label: string; icon: React.ReactNode; show: boolean }[] = [
    { id: "members", label: `团队成员与 RBAC (${members.length})`, icon: <Users className="w-3.5 h-3.5" />, show: true },
    { id: "api_keys", label: `API Keys (${apiKeys.length})`, icon: <KeyRound className="w-3.5 h-3.5" />, show: true },
    { id: "secrets", label: `加密凭据 Vault (${secrets.length})`, icon: <Lock className="w-3.5 h-3.5" />, show: true },
    { id: "tenants", label: `租户管理 (${tenants.length})`, icon: <Building2 className="w-3.5 h-3.5" />, show: isPlatformAdmin },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white flex items-center gap-2">
            <Shield className="w-5 h-5 text-indigo-400" /> IAM、多租户与凭据管理
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            管理租户隔离、RBAC 成员权限、外部程序接入 API Key 与 AES-256-GCM 凭据保险箱
          </p>
        </div>
        <div className="flex items-center gap-2">
          {subTab === "members" && (
            <button onClick={() => setShowMemberModal(true)} className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg">
              <UserPlus className="w-3.5 h-3.5" /> 添加成员
            </button>
          )}
          {subTab === "api_keys" && (
            <button onClick={() => { setCreatedPlainKey(""); setShowKeyModal(true); }} className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg">
              <Plus className="w-3.5 h-3.5" /> 生成 API Key
            </button>
          )}
          {subTab === "secrets" && (
            <button onClick={() => setShowSecretModal(true)} className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg">
              <Plus className="w-3.5 h-3.5" /> 新建加密凭据
            </button>
          )}
          {subTab === "tenants" && isPlatformAdmin && (
            <button onClick={() => setShowTenantModal(true)} className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg">
              <Plus className="w-3.5 h-3.5" /> 新建租户
            </button>
          )}
        </div>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-2 border-b border-slate-800 pb-3">
        {tabs.filter((t) => t.show).map((t) => (
          <button
            key={t.id}
            onClick={() => setSubTab(t.id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
              subTab === t.id
                ? "bg-indigo-600/20 text-indigo-300 border border-indigo-500/40"
                : "text-slate-400 hover:text-slate-200 hover:bg-slate-900"
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-lg p-3">{error}</div>}
      {notice && <div className="text-xs text-emerald-300 bg-emerald-950/50 border border-emerald-800 rounded-lg p-3">{notice}</div>}

      {/* Tab 1: Members */}
      {subTab === "members" && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3">成员</th>
                <th className="px-4 py-3">Email</th>
                <th className="px-4 py-3">租户角色 (RBAC)</th>
                <th className="px-4 py-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {members.map((m) => (
                <tr key={m.user_id} className="hover:bg-slate-800/30">
                  <td className="px-4 py-3 font-medium text-white">
                    {m.display_name}
                    {m.is_platform_admin && (
                      <span className="ml-2 text-[10px] bg-indigo-950 text-indigo-300 border border-indigo-700/50 px-1.5 py-0.5 rounded">
                        Platform Admin
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-400">{m.email}</td>
                  <td className="px-4 py-3">
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-emerald-300">{m.role}</span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {!m.is_platform_admin && (
                      <button
                        onClick={() => handleRemoveMember(m.user_id)}
                        className="text-slate-400 hover:text-rose-400 p-1"
                        title="移出租户"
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
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-950/80 text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-4 py-3">名称</th>
                <th className="px-4 py-3">Key 前缀</th>
                <th className="px-4 py-3">权限范围</th>
                <th className="px-4 py-3">过期时间</th>
                <th className="px-4 py-3 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {apiKeys.map((k) => (
                <tr key={k.id} className="hover:bg-slate-800/30">
                  <td className="px-4 py-3 font-medium text-white">{k.name}</td>
                  <td className="px-4 py-3 font-mono text-amber-300">{k.key_prefix}...</td>
                  <td className="px-4 py-3 text-slate-400">{(k.scopes || []).join(", ")}</td>
                  <td className="px-4 py-3 text-slate-500">{k.expires_at ? new Date(k.expires_at).toLocaleDateString() : "永不过期"}</td>
                  <td className="px-4 py-3 text-right">
                    <button onClick={() => handleRevokeKey(k.id)} className="text-rose-400 hover:text-rose-300 text-xs">
                      吊销
                    </button>
                  </td>
                </tr>
              ))}
              {apiKeys.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                    暂无 API Key，点击右上角生成用于外部系统 / SDK 调用的租户级 Key。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 3: Secrets Vault */}
      {subTab === "secrets" && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {secrets.map((s) => (
            <div key={s.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col justify-between space-y-2">
              <div>
                <div className="flex items-center justify-between">
                  <span className="font-medium text-sm text-white flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-amber-400" /> {s.name}
                  </span>
                  <span className="text-[10px] px-2 py-0.5 rounded bg-slate-800 text-indigo-300">{s.scope}</span>
                </div>
                <p className="text-xs text-slate-400 mt-1">{s.description || "AES-256-GCM 加密凭据"}</p>
              </div>
              <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-500">
                <span>key_version: v{s.key_version}</span>
                <button onClick={() => handleDeleteSecret(s.id)} className="text-slate-400 hover:text-rose-400">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
          {secrets.length === 0 && (
            <div className="col-span-full text-xs text-slate-500 bg-slate-900/50 border border-dashed border-slate-800 rounded-xl p-8 text-center">
              暂无加密凭据。
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Tenants (Platform Admin) */}
      {subTab === "tenants" && isPlatformAdmin && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {tenants.map((t) => (
            <div key={t.id} className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="font-medium text-sm text-white">{t.name}</span>
                <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-950 text-emerald-300">{t.status}</span>
              </div>
              <div className="text-xs font-mono text-indigo-300">slug: {t.slug}</div>
              <div className="text-[11px] text-slate-500 font-mono truncate">id: {t.id}</div>
            </div>
          ))}
        </div>
      )}

      {/* Modal: Add Member */}
      <Modal open={showMemberModal} title="添加租户成员" subtitle="若邮箱尚未注册将自动创建用户并加入当前租户" onClose={() => setShowMemberModal(false)}>
        <form onSubmit={handleAddMember} className="space-y-3.5">
          <div>
            <label className="block text-xs text-slate-400 mb-1">成员邮箱</label>
            <input required className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" placeholder="dev@corp.local" value={mEmail} onChange={(e) => setMEmail(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">姓名（新用户可选）</label>
              <input className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={mName} onChange={(e) => setMName(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">RBAC 角色</label>
              <select className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={mRole} onChange={(e) => setMRole(e.target.value)}>
                <option value="tenant_admin">租户管理员 (tenant_admin)</option>
                <option value="developer">开发者 (developer)</option>
                <option value="member">普通成员 (member)</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">初始密码（若为新用户必填）</label>
            <input type="password" className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={mPassword} onChange={(e) => setMPassword(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowMemberModal(false)} className="px-4 py-2 text-xs rounded-lg bg-slate-800">取消</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">添加成员</button>
          </div>
        </form>
      </Modal>

      {/* Modal: Create API Key */}
      <Modal open={showKeyModal} title="生成租户 API Key" subtitle="明文 Key 仅在生成时展示一次，请妥善保存" onClose={() => setShowKeyModal(false)}>
        {createdPlainKey ? (
          <div className="space-y-4">
            <div className="text-xs text-amber-300 bg-amber-950/40 border border-amber-700/50 rounded-lg p-3">
              请立即复制下方 API Key，关闭弹窗后将无法再次查看明文：
            </div>
            <div className="flex items-center gap-2 bg-slate-950 border border-slate-700 rounded-lg p-3">
              <code className="text-xs text-emerald-300 break-all flex-1">{createdPlainKey}</code>
              <button
                onClick={() => {
                  navigator.clipboard.writeText(createdPlainKey);
                  setCopied(true);
                }}
                className="bg-slate-800 hover:bg-slate-700 p-2 rounded-lg text-slate-200"
              >
                {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>
            <div className="flex justify-end">
              <button onClick={() => setShowKeyModal(false)} className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600">我已保存</button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleCreateApiKey} className="space-y-3.5">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Key 名称</label>
              <input required className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" placeholder="如 ci-pipeline-bot" value={kName} onChange={(e) => setKName(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">有效天数</label>
              <input type="number" min={1} max={365} className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={kDays} onChange={(e) => setKDays(Number(e.target.value))} />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowKeyModal(false)} className="px-4 py-2 text-xs rounded-lg bg-slate-800">取消</button>
              <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">生成 Key</button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal: Create Secret */}
      <Modal open={showSecretModal} title="新建加密凭据（Vault）" subtitle="可用于 Model Provider、MCP Server、HTTP Tool 或私有 GitHub 仓库" onClose={() => setShowSecretModal(false)}>
        <form onSubmit={handleCreateSecret} className="space-y-3.5">
          {isPlatformAdmin && (
            <div>
              <label className="block text-xs text-slate-400 mb-1">作用域</label>
              <select className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={sScope} onChange={(e) => setSScope(e.target.value)}>
                <option value="tenant">当前租户私有 (tenant)</option>
                <option value="global">全局共享 (global)</option>
              </select>
            </div>
          )}
          <div>
            <label className="block text-xs text-slate-400 mb-1">凭据名称</label>
            <input required className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" placeholder="github-pat / mcp-bearer" value={sName} onChange={(e) => setSName(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Token / API Key 明文</label>
            <input required type="password" className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={sKeyVal} onChange={(e) => setSKeyVal(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">备注（可选）</label>
            <input className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" value={sDesc} onChange={(e) => setSDesc(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowSecretModal(false)} className="px-4 py-2 text-xs rounded-lg bg-slate-800">取消</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">加密保存</button>
          </div>
        </form>
      </Modal>

      {/* Modal: Create Tenant */}
      <Modal open={showTenantModal} title="新建企业租户 / 团队" subtitle="自动初始化独立隔离空间与默认配额策略" onClose={() => setShowTenantModal(false)}>
        <form onSubmit={handleCreateTenant} className="space-y-3.5">
          <div>
            <label className="block text-xs text-slate-400 mb-1">租户 Slug（唯一标识）</label>
            <input required className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm font-mono" placeholder="data-platform-team" value={tSlug} onChange={(e) => setTSlug(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">租户名称</label>
            <input required className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-sm" placeholder="数据平台研发部" value={tName} onChange={(e) => setTName(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowTenantModal(false)} className="px-4 py-2 text-xs rounded-lg bg-slate-800">取消</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">创建租户</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
