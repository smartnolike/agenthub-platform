import React, { useEffect, useMemo, useState } from "react";
import {
  ArrowRightLeft,
  Bot,
  Building2,
  Check,
  Copy,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  Search,
  Shield,
  Trash2,
  UserCheck,
  UserCog,
  UserPlus,
  Users,
  UserX,
  X,
} from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";

interface CurrentTenantInfo {
  id: string;
  slug: string;
  name: string;
  role: string;
}

interface IamPanelProps {
  tenantId: string;
  currentTenant?: CurrentTenantInfo | null;
  isPlatformAdmin: boolean;
  onSwitchTenant: (nextTenantId: string) => void;
  onTenantsChanged: (switchToTenantId?: string) => void;
}

type SubTab = "members" | "users" | "tenants" | "api_keys";

export function IamPanel({
  tenantId,
  currentTenant,
  isPlatformAdmin,
  onSwitchTenant,
  onTenantsChanged,
}: IamPanelProps) {
  const { tr, dateLocale } = useI18n();
  const [subTab, setSubTab] = useState<SubTab>("members");
  const [members, setMembers] = useState<any[]>([]);
  const [users, setUsers] = useState<any[]>([]);
  const [apiKeys, setApiKeys] = useState<any[]>([]);
  const [tenants, setTenants] = useState<any[]>([]);
  const [userSearch, setUserSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Confirmations
  const [confirmRemoveMember, setConfirmRemoveMember] = useState<any | null>(null);
  const [confirmRevokeKey, setConfirmRevokeKey] = useState<any | null>(null);

  // Modal: Edit Member Role in Current Tenant
  const [editingMember, setEditingMember] = useState<any | null>(null);
  const [editMemberRole, setEditMemberRole] = useState("developer");
  const [savingMemberRole, setSavingMemberRole] = useState(false);

  // Modal: Add Member to Current Tenant
  const [showMemberModal, setShowMemberModal] = useState(false);
  const [memberMode, setMemberMode] = useState<"existing" | "new">("new");
  const [selectedExistingEmail, setSelectedExistingEmail] = useState("");
  const [mEmail, setMEmail] = useState("");
  const [mName, setMName] = useState("");
  const [mPassword, setMPassword] = useState("");
  const [mRole, setMRole] = useState("developer");

  // Modal: Create / Edit Global User (Platform Admin)
  const [showUserModal, setShowUserModal] = useState(false);
  const [editingUser, setEditingUser] = useState<any | null>(null);
  const [uEmail, setUEmail] = useState("");
  const [uName, setUName] = useState("");
  const [uPassword, setUPassword] = useState("");
  const [uIsAdmin, setUIsAdmin] = useState(false);
  const [uStatus, setUStatus] = useState<"active" | "disabled">("active");
  const [uBindings, setUBindings] = useState<Record<string, string>>({});

  // Modal: Manage User Tenant Bindings (Platform Admin)
  const [bindingUser, setBindingUser] = useState<any | null>(null);
  const [editBindings, setEditBindings] = useState<Record<string, string>>({});
  const [savingBindings, setSavingBindings] = useState(false);

  // Modal: Create / Edit Tenant
  const [showTenantModal, setShowTenantModal] = useState(false);
  const [editingTenant, setEditingTenant] = useState<any | null>(null);
  const [tSlug, setTSlug] = useState("");
  const [tName, setTName] = useState("");
  const [tStatus, setTStatus] = useState<"active" | "suspended">("active");
  const [tInitialAdminId, setTInitialAdminId] = useState("");
  const [tSwitchAfterCreate, setTSwitchAfterCreate] = useState(true);

  // Modal: Create API Key
  const [showKeyModal, setShowKeyModal] = useState(false);
  const [createdPlainKey, setCreatedPlainKey] = useState("");
  const [copied, setCopied] = useState(false);
  const [kName, setKName] = useState("");
  const [kDays, setKDays] = useState(90);

  async function loadAll() {
    if (!tenantId) return;
    setError("");
    try {
      const reqs: Promise<any>[] = [
        apiFetch(`/tenants/${tenantId}/members`),
        apiFetch("/api-keys"),
      ];
      if (isPlatformAdmin) {
        reqs.push(apiFetch("/tenants"));
        reqs.push(apiFetch("/users"));
      }
      const [mRes, kRes, tRes, uRes] = await Promise.all(reqs);
      setMembers(mRes.items || []);
      setApiKeys(kRes.items || []);
      if (tRes) setTenants(tRes.items || []);
      if (uRes) setUsers(uRes.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    loadAll();
  }, [tenantId, isPlatformAdmin]);

  const activeTenantLabel = useMemo(() => {
    if (currentTenant) return `${currentTenant.name} (${currentTenant.slug})`;
    const found = tenants.find((t) => t.id === tenantId);
    return found ? `${found.name} (${found.slug})` : tenantId;
  }, [currentTenant, tenants, tenantId]);

  const availableExistingUsers = useMemo(() => {
    const memberIds = new Set(members.map((m) => m.user_id));
    return users.filter((u) => !memberIds.has(u.id) && u.status === "active");
  }, [users, members]);

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return users;
    return users.filter(
      (u) =>
        u.email?.toLowerCase().includes(q) ||
        u.display_name?.toLowerCase().includes(q) ||
        (u.memberships || []).some(
          (m: any) =>
            m.tenant_name?.toLowerCase().includes(q) ||
            m.tenant_slug?.toLowerCase().includes(q),
        ),
    );
  }, [users, userSearch]);

  function openAddMemberModal() {
    setError("");
    const canPickExisting = isPlatformAdmin && availableExistingUsers.length > 0;
    setMemberMode(canPickExisting ? "existing" : "new");
    setSelectedExistingEmail(canPickExisting ? availableExistingUsers[0].email : "");
    setMEmail("");
    setMName("");
    setMPassword("");
    setMRole("developer");
    setShowMemberModal(true);
  }

  async function handleAddMember(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const isExisting = memberMode === "existing" && isPlatformAdmin;
      const targetEmail = isExisting ? selectedExistingEmail : mEmail.trim();
      if (!targetEmail) {
        setError(tr("请选择或填写成员邮箱", "Please select or enter a member email"));
        return;
      }
      await apiFetch(`/tenants/${tenantId}/members`, {
        method: "POST",
        body: JSON.stringify({
          email: targetEmail,
          display_name: isExisting ? null : mName.trim() || null,
          password: isExisting ? null : mPassword || null,
          role: mRole,
        }),
      });
      setShowMemberModal(false);
      setMEmail("");
      setMName("");
      setMPassword("");
      setNotice(
        tr(
          `成员已加入租户「${currentTenant?.name || activeTenantLabel}」`,
          `Member added to "${currentTenant?.name || activeTenantLabel}"`,
        ),
      );
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  function openEditMemberRoleModal(m: any) {
    setError("");
    setEditingMember(m);
    setEditMemberRole(m.role || "developer");
  }

  async function handleSaveMemberRole(e: React.FormEvent) {
    e.preventDefault();
    if (!editingMember) return;
    setSavingMemberRole(true);
    setError("");
    try {
      await apiFetch(`/tenants/${tenantId}/members/${editingMember.user_id}`, {
        method: "PATCH",
        body: JSON.stringify({ role: editMemberRole }),
      });
      setNotice(
        tr(
          `已将「${editingMember.display_name}」的角色更新为 ${editMemberRole}`,
          `Updated "${editingMember.display_name}" role to ${editMemberRole}`,
        ),
      );
      setEditingMember(null);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSavingMemberRole(false);
    }
  }

  function renderRoleBadge(role: string) {
    const styles: Record<string, string> = {
      tenant_admin: "bg-amber-500/15 text-amber-300 border-amber-500/35",
      developer: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
      member: "bg-zinc-800 text-zinc-300 border-zinc-700",
    };
    const labels: Record<string, string> = {
      tenant_admin: tr("租户管理员 · tenant_admin", "Tenant Admin · tenant_admin"),
      developer: tr("开发者 · developer", "Developer · developer"),
      member: tr("普通成员 · member", "Member · member"),
    };
    return (
      <span
        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
          styles[role] || "bg-zinc-800 text-zinc-300 border-zinc-700"
        }`}
      >
        {labels[role] || role}
      </span>
    );
  }

  async function executeRemoveMember() {
    if (!confirmRemoveMember) return;
    const target = confirmRemoveMember;
    setConfirmRemoveMember(null);
    setError("");
    try {
      await apiFetch(`/tenants/${tenantId}/members/${target.user_id}`, { method: "DELETE" });
      setNotice(tr(`已将「${target.display_name}」移出当前租户`, `Removed "${target.display_name}" from tenant`));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  // Global Users (Platform Admin)
  function openCreateUserModal() {
    setError("");
    setEditingUser(null);
    setUEmail("");
    setUName("");
    setUPassword("");
    setUIsAdmin(false);
    setUStatus("active");
    // Pre-select current tenant by default so new user can immediately log in & work
    setUBindings(tenantId ? { [tenantId]: "developer" } : {});
    setShowUserModal(true);
  }

  function openEditUserModal(u: any) {
    setError("");
    setEditingUser(u);
    setUEmail(u.email || "");
    setUName(u.display_name || "");
    setUPassword("");
    setUIsAdmin(Boolean(u.is_platform_admin));
    setUStatus(u.status === "disabled" ? "disabled" : "active");
    setShowUserModal(true);
  }

  async function handleSaveUser(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      if (editingUser) {
        const body: Record<string, any> = {
          display_name: uName.trim(),
          status: uStatus,
          is_platform_admin: uIsAdmin,
        };
        if (uPassword.trim()) body.password = uPassword.trim();
        await apiFetch(`/users/${editingUser.id}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        setNotice(tr(`用户「${uName.trim()}」信息已更新`, `User "${uName.trim()}" updated`));
      } else {
        const memberships = Object.entries(uBindings).map(([tid, role]) => ({
          tenant_id: tid,
          role,
        }));
        await apiFetch("/users", {
          method: "POST",
          body: JSON.stringify({
            email: uEmail.trim(),
            display_name: uName.trim() || null,
            password: uPassword,
            is_platform_admin: uIsAdmin,
            memberships,
          }),
        });
        setNotice(
          tr(
            `用户「${uEmail.trim()}」已创建并绑定 ${memberships.length} 个租户`,
            `User "${uEmail.trim()}" created with ${memberships.length} tenant binding(s)`,
          ),
        );
      }
      setShowUserModal(false);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleToggleUserStatus(u: any) {
    setError("");
    const nextStatus = u.status === "active" ? "disabled" : "active";
    try {
      await apiFetch(`/users/${u.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextStatus }),
      });
      setNotice(
        nextStatus === "active"
          ? tr(`已启用用户「${u.display_name}」`, `Enabled user "${u.display_name}"`)
          : tr(`已禁用用户「${u.display_name}」`, `Disabled user "${u.display_name}"`),
      );
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  function openBindingsModal(u: any) {
    setError("");
    setBindingUser(u);
    const map: Record<string, string> = {};
    for (const m of u.memberships || []) {
      map[m.tenant_id] = m.role;
    }
    setEditBindings(map);
  }

  async function handleSaveBindings(e: React.FormEvent) {
    e.preventDefault();
    if (!bindingUser) return;
    setSavingBindings(true);
    setError("");
    try {
      const memberships = Object.entries(editBindings).map(([tid, role]) => ({
        tenant_id: tid,
        role,
      }));
      await apiFetch(`/users/${bindingUser.id}/memberships`, {
        method: "PUT",
        body: JSON.stringify({ memberships }),
      });
      setNotice(
        tr(
          `已更新「${bindingUser.display_name}」的租户权限绑定（${memberships.length} 个租户）`,
          `Updated tenant bindings for "${bindingUser.display_name}" (${memberships.length} tenant(s))`,
        ),
      );
      setBindingUser(null);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSavingBindings(false);
    }
  }

  // Tenants (Platform Admin)
  function openCreateTenantModal() {
    setError("");
    setEditingTenant(null);
    setTSlug("");
    setTName("");
    setTStatus("active");
    setTInitialAdminId("");
    setTSwitchAfterCreate(true);
    setShowTenantModal(true);
  }

  function openEditTenantModal(t: any) {
    setError("");
    setEditingTenant(t);
    setTSlug(t.slug || "");
    setTName(t.name || "");
    setTStatus(t.status === "suspended" ? "suspended" : "active");
    setShowTenantModal(true);
  }

  async function handleSaveTenant(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      if (editingTenant) {
        await apiFetch(`/tenants/${editingTenant.id}`, {
          method: "PATCH",
          body: JSON.stringify({ name: tName.trim(), status: tStatus }),
        });
        setShowTenantModal(false);
        setNotice(tr(`租户「${tName.trim()}」已更新`, `Tenant "${tName.trim()}" updated`));
        onTenantsChanged();
        await loadAll();
      } else {
        const created = await apiFetch("/tenants", {
          method: "POST",
          body: JSON.stringify({
            slug: tSlug.trim(),
            name: tName.trim(),
            initial_admin_user_id: tInitialAdminId || null,
          }),
        });
        setShowTenantModal(false);
        setTSlug("");
        setTName("");
        setTInitialAdminId("");
        setNotice(
          tSwitchAfterCreate
            ? tr(`已创建租户「${created.name}」并切换到该工作空间`, `Created tenant "${created.name}" and switched workspace`)
            : tr(`新租户「${created.name}」已创建并初始化默认配额`, `Tenant "${created.name}" created with default quota`),
        );
        onTenantsChanged(tSwitchAfterCreate ? created.id : undefined);
        await loadAll();
      }
    } catch (err: any) {
      setError(err.message);
    }
  }

  // API Keys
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

  async function executeRevokeKey() {
    if (!confirmRevokeKey) return;
    const target = confirmRevokeKey;
    setConfirmRevokeKey(null);
    setError("");
    try {
      await apiFetch(`/api-keys/${target.id}`, { method: "DELETE" });
      setNotice(tr(`API Key「${target.name}」已吊销`, `API key "${target.name}" revoked`));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  const tabs: { id: SubTab; label: string; icon: React.ReactNode; show: boolean }[] = [
    {
      id: "members",
      label: tr(`当前租户成员 (${members.length})`, `Tenant Members (${members.length})`),
      icon: <Users className="w-3.5 h-3.5" />,
      show: true,
    },
    {
      id: "users",
      label: tr(`平台用户管理 (${users.length})`, `All Users (${users.length})`),
      icon: <UserCog className="w-3.5 h-3.5" />,
      show: isPlatformAdmin,
    },
    {
      id: "tenants",
      label: tr(`租户管理 (${tenants.length})`, `Tenants (${tenants.length})`),
      icon: <Building2 className="w-3.5 h-3.5" />,
      show: isPlatformAdmin,
    },
    {
      id: "api_keys",
      label: `API Keys (${apiKeys.length})`,
      icon: <KeyRound className="w-3.5 h-3.5" />,
      show: true,
    },
  ];

  function toggleTenantBindingMap(
    setter: React.Dispatch<React.SetStateAction<Record<string, string>>>,
    tid: string,
  ) {
    setter((prev) => {
      if (prev[tid]) {
        const copy = { ...prev };
        delete copy[tid];
        return copy;
      }
      return { ...prev, [tid]: "developer" };
    });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white flex items-center gap-2">
            <Shield className="w-5 h-5 text-indigo-400" /> {tr("IAM 与多租户管理", "IAM & Multi-Tenancy")}
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            {tr(
              "全局账号与多租户隔离工作空间：在「租户管理」切换工作空间，在「用户管理」分配账号所属租户与角色",
              "Global accounts & isolated tenant workspaces: switch workspaces in Tenants, assign user memberships in All Users",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {subTab === "members" && (
            <button
              type="button"
              onClick={openAddMemberModal}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3.5 py-2 rounded-lg transition"
            >
              <UserPlus className="w-3.5 h-3.5" /> {tr("添加成员到当前租户", "Add Member")}
            </button>
          )}
          {subTab === "users" && isPlatformAdmin && (
            <button
              type="button"
              onClick={openCreateUserModal}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3.5 py-2 rounded-lg transition"
            >
              <UserPlus className="w-3.5 h-3.5" /> {tr("新建用户并绑定租户", "New User")}
            </button>
          )}
          {subTab === "tenants" && isPlatformAdmin && (
            <button
              type="button"
              onClick={openCreateTenantModal}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3.5 py-2 rounded-lg transition"
            >
              <Plus className="w-3.5 h-3.5" /> {tr("新建租户", "New Tenant")}
            </button>
          )}
          {subTab === "api_keys" && (
            <button
              type="button"
              onClick={() => {
                setCreatedPlainKey("");
                setShowKeyModal(true);
              }}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3.5 py-2 rounded-lg transition"
            >
              <Plus className="w-3.5 h-3.5" /> {tr("生成 API Key", "Generate API Key")}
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
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                subTab === t.id
                  ? "bg-indigo-600/20 text-indigo-300 border border-indigo-500/40"
                  : "text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900 border border-transparent"
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
      </div>

      <Toast message={notice} type="success" onClose={() => setNotice("")} />
      {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

      {/* Tab 1: Current Tenant Members */}
      {subTab === "members" && (
        <div className="space-y-3">
          {/* Active Tenant Context Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-indigo-500/10 border border-indigo-500/30 rounded-xl px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Building2 className="w-4 h-4 text-indigo-400 shrink-0" />
              <span className="text-zinc-300">
                {tr("当前正在管理租户：", "Managing tenant:")}{" "}
                <strong className="text-white font-semibold">{activeTenantLabel}</strong>
              </span>
            </div>
            {isPlatformAdmin && tenants.length > 1 && (
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-zinc-400">{tr("快速切换：", "Switch:")}</span>
                <select
                  className="bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                  value={tenantId}
                  onChange={(e) => onSwitchTenant(e.target.value)}
                >
                  {tenants
                    .filter((t) => t.status === "active")
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name} ({t.slug})
                      </option>
                    ))}
                </select>
              </div>
            )}
          </div>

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
                      {m.status === "disabled" && (
                        <span className="ml-2 text-[10px] bg-rose-950/60 text-rose-300 border border-rose-800 px-1.5 py-0.5 rounded">
                          {tr("已禁用", "Disabled")}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-zinc-400">{m.email}</td>
                    <td className="px-4 py-3">{renderRoleBadge(m.role)}</td>
                    <td className="px-4 py-3 text-right">
                      {!m.is_platform_admin && (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditMemberRoleModal(m)}
                            className="text-zinc-400 hover:text-indigo-300 p-1.5 rounded-lg hover:bg-zinc-800 transition"
                            title={tr("修改租户角色", "Change tenant role")}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRemoveMember(m)}
                            className="text-zinc-400 hover:text-rose-400 p-1.5 rounded-lg hover:bg-zinc-800 transition"
                            title={tr("移出租户", "Remove from tenant")}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {members.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                      {tr("当前租户暂无成员，点击右上角添加成员。", "No members in this tenant yet.")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Global Users (Platform Admin) */}
      {subTab === "users" && isPlatformAdmin && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full sm:w-80">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder={tr("搜索用户名、邮箱或所属租户...", "Search name, email, or tenant...")}
                className="w-full bg-zinc-900 border border-zinc-800 focus:border-indigo-500 rounded-xl pl-8 pr-7 py-2 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none"
              />
              {userSearch && (
                <button
                  type="button"
                  onClick={() => setUserSearch("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-200"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="text-[11px] text-zinc-500">
              {tr(
                "普通用户登录后仅可见其绑定的租户，并在对应租户内创建隔离资源",
                "Regular users only see their bound tenants upon login and create isolated resources there",
              )}
            </div>
          </div>

          <div className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-950/80 text-zinc-400 border-b border-zinc-800">
                <tr>
                  <th className="px-4 py-3">{tr("用户", "User")}</th>
                  <th className="px-4 py-3">{tr("状态", "Status")}</th>
                  <th className="px-4 py-3">{tr("已绑定租户与角色", "Bound Tenants & Roles")}</th>
                  <th className="px-4 py-3 text-right">{tr("操作", "Actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {filteredUsers.map((u) => {
                  const bindings: any[] = u.memberships || [];
                  return (
                    <tr key={u.id} className="hover:bg-zinc-800/30">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-white">{u.display_name}</span>
                          {u.is_platform_admin && (
                            <span className="text-[10px] bg-indigo-950 text-indigo-300 border border-indigo-700/50 px-1.5 py-0.5 rounded">
                              Platform Admin
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-400 mt-0.5">{u.email}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full border ${
                            u.status === "active"
                              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                              : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                          }`}
                        >
                          {u.status === "active" ? tr("正常", "Active") : tr("已禁用", "Disabled")}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          {bindings.map((b) => (
                            <span
                              key={b.tenant_id}
                              className="inline-flex items-center gap-1 text-[10px] bg-zinc-950 border border-zinc-800 rounded-md px-2 py-0.5 text-zinc-200"
                            >
                              <Building2 className="w-2.5 h-2.5 text-indigo-400" />
                              <span>{b.tenant_name}</span>
                              <span className="text-emerald-400 font-mono">· {b.role}</span>
                            </span>
                          ))}
                          {bindings.length === 0 && (
                            <span className="text-[11px] text-zinc-500 italic">
                              {u.is_platform_admin
                                ? tr("平台管理员（可访问全部活跃租户）", "Platform Admin (accesses all active tenants)")
                                : tr("未绑定任何租户", "No tenants assigned")}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openBindingsModal(u)}
                            className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 transition"
                            title={tr("分配租户与角色", "Assign tenants & roles")}
                          >
                            <Link2 className="w-3 h-3" /> {tr("分配租户", "Tenants")}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditUserModal(u)}
                            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition"
                            title={tr("编辑用户 / 重置密码", "Edit user / reset password")}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleUserStatus(u)}
                            className={`p-1.5 rounded-lg transition ${
                              u.status === "active"
                                ? "text-zinc-400 hover:text-rose-400 hover:bg-zinc-800"
                                : "text-emerald-400 hover:bg-zinc-800"
                            }`}
                            title={u.status === "active" ? tr("禁用账号", "Disable user") : tr("启用账号", "Enable user")}
                          >
                            {u.status === "active" ? <UserX className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filteredUsers.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                      {tr("没有匹配的用户", "No matching users found")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Tenants (Platform Admin) */}
      {subTab === "tenants" && isPlatformAdmin && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {tenants.map((t) => {
            const isCurrent = t.id === tenantId;
            return (
              <div
                key={t.id}
                className={`rounded-2xl p-4 space-y-3 border transition ${
                  isCurrent
                    ? "bg-indigo-500/10 border-indigo-500/50 shadow-md"
                    : "bg-zinc-900 border-zinc-800 hover:border-zinc-700"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-semibold text-sm text-white truncate">{t.name}</span>
                      {isCurrent && (
                        <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/40 font-medium">
                          {tr("当前工作空间", "Active Workspace")}
                        </span>
                      )}
                    </div>
                    <div className="text-xs font-mono text-indigo-300 mt-0.5">slug: {t.slug}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full border ${
                        t.status === "active"
                          ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                          : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                      }`}
                    >
                      {t.status}
                    </span>
                    <button
                      type="button"
                      onClick={() => openEditTenantModal(t)}
                      className="text-zinc-400 hover:text-indigo-300 p-1 rounded"
                      title={tr("编辑租户", "Edit tenant")}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-3 text-[11px] text-zinc-400">
                  <span className="inline-flex items-center gap-1">
                    <Users className="w-3.5 h-3.5 text-zinc-500" />
                    {t.member_count ?? 0} {tr("成员", "members")}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Bot className="w-3.5 h-3.5 text-zinc-500" />
                    {t.agent_count ?? 0} Agents
                  </span>
                </div>

                <div className="pt-2.5 border-t border-zinc-800/80 flex items-center justify-between gap-2">
                  {isCurrent ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-indigo-300 font-medium">
                      <Check className="w-3.5 h-3.5" /> {tr("当前已在此租户", "Currently selected")}
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={t.status !== "active"}
                      onClick={() => {
                        onSwitchTenant(t.id);
                        setNotice(tr(`已切换至租户「${t.name}」`, `Switched to tenant "${t.name}"`));
                      }}
                      className="inline-flex items-center gap-1.5 text-[11px] font-medium px-3 py-1.5 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 transition disabled:opacity-40"
                    >
                      <ArrowRightLeft className="w-3 h-3" /> {tr("切换到此租户", "Switch Workspace")}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={t.status !== "active"}
                    onClick={() => {
                      if (!isCurrent) onSwitchTenant(t.id);
                      setSubTab("members");
                    }}
                    className="text-[11px] text-zinc-400 hover:text-zinc-100 px-2 py-1 rounded-lg hover:bg-zinc-800 transition disabled:opacity-40"
                  >
                    {tr("管理成员", "Members")} →
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Tab 4: API Keys */}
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
                    <button
                      type="button"
                      onClick={() => setConfirmRevokeKey(k)}
                      className="text-rose-400 hover:text-rose-300 text-xs"
                    >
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

      {/* Modal: Add Member to Current Tenant */}
      <Modal
        open={showMemberModal}
        title={tr("添加租户成员", "Add Tenant Member")}
        subtitle={tr(
          `目标租户：${activeTenantLabel}`,
          `Target tenant: ${activeTenantLabel}`,
        )}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowMemberModal(false);
        }}
      >
        <form onSubmit={handleAddMember} className="space-y-3.5">
          {isPlatformAdmin && availableExistingUsers.length > 0 && (
            <div className="flex bg-zinc-950 border border-zinc-800 rounded-xl p-1 text-xs">
              <button
                type="button"
                onClick={() => setMemberMode("existing")}
                className={`flex-1 py-1.5 rounded-lg font-medium transition ${
                  memberMode === "existing" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {tr(`选择已有用户 (${availableExistingUsers.length})`, `Existing User (${availableExistingUsers.length})`)}
              </button>
              <button
                type="button"
                onClick={() => setMemberMode("new")}
                className={`flex-1 py-1.5 rounded-lg font-medium transition ${
                  memberMode === "new" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {tr("新建用户并加入", "Create New User")}
              </button>
            </div>
          )}

          {memberMode === "existing" && isPlatformAdmin && availableExistingUsers.length > 0 ? (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("选择平台用户", "Select User")}</label>
              <select
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={selectedExistingEmail}
                onChange={(e) => setSelectedExistingEmail(e.target.value)}
              >
                {availableExistingUsers.map((u) => (
                  <option key={u.id} value={u.email}>
                    {u.display_name} ({u.email})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("成员邮箱", "Member Email")}</label>
                <input
                  required
                  type="email"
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
                  <label className="block text-xs text-zinc-400 mb-1">
                    {tr("初始密码（新用户必填）", "Initial Password")}
                  </label>
                  <input
                    type="password"
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                    value={mPassword}
                    onChange={(e) => setMPassword(e.target.value)}
                  />
                </div>
              </div>
            </>
          )}

          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("租户内 RBAC 角色", "RBAC Role in Tenant")}</label>
            <select
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              value={mRole}
              onChange={(e) => setMRole(e.target.value)}
            >
              <option value="tenant_admin">{tr("租户管理员 (tenant_admin) — 管理成员与全部租户资源", "Tenant Admin (tenant_admin)")}</option>
              <option value="developer">{tr("开发者 (developer) — 创建与发布 Agent / Skill / MCP / Tool", "Developer (developer)")}</option>
              <option value="member">{tr("普通成员 (member) — 对话使用与查看 Trace", "Member (member)")}</option>
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowMemberModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">
              {tr("确认加入", "Add Member")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Create / Edit Global User */}
      <Modal
        open={showUserModal}
        title={
          editingUser
            ? tr(`编辑用户 — ${editingUser.display_name}`, `Edit User — ${editingUser.display_name}`)
            : tr("新建平台用户并绑定租户", "Create User & Assign Tenants")
        }
        subtitle={
          editingUser
            ? tr("修改姓名、账号状态或重置登录密码", "Update profile, account status, or reset password")
            : tr("创建账号的同时勾选其可访问的租户与角色，创建后即可直接登录", "Create an account and assign tenant workspaces & roles in one step")
        }
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowUserModal(false);
        }}
      >
        <form onSubmit={handleSaveUser} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("登录邮箱", "Email")}</label>
              <input
                required
                type="email"
                disabled={Boolean(editingUser)}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm disabled:opacity-60"
                placeholder="alice@corp.local"
                value={uEmail}
                onChange={(e) => setUEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("显示名称", "Display Name")}</label>
              <input
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder="Alice"
                value={uName}
                onChange={(e) => setUName(e.target.value)}
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">
              {editingUser
                ? tr("重置密码（留空则不修改）", "Reset Password (leave blank to keep unchanged)")
                : tr("初始登录密码（至少 6 位）", "Initial Password (min 6 chars)")}
            </label>
            <input
              type="password"
              required={!editingUser}
              minLength={editingUser ? undefined : 6}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              value={uPassword}
              onChange={(e) => setUPassword(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 bg-zinc-950/70 border border-zinc-800 rounded-xl px-3.5 py-2.5">
            <label className="flex items-center gap-2 text-xs text-zinc-200 cursor-pointer">
              <input
                type="checkbox"
                checked={uIsAdmin}
                onChange={(e) => setUIsAdmin(e.target.checked)}
              />
              <span>{tr("授予平台管理员权限（Platform Admin）", "Grant Platform Admin privilege")}</span>
            </label>
            {editingUser && (
              <select
                className="bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1 text-xs"
                value={uStatus}
                onChange={(e) => setUStatus(e.target.value as "active" | "disabled")}
              >
                <option value="active">{tr("账号正常 (active)", "Active")}</option>
                <option value="disabled">{tr("禁用账号 (disabled)", "Disabled")}</option>
              </select>
            )}
          </div>

          {!editingUser && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-zinc-300">
                {tr("绑定租户与角色（可多选）", "Assign Tenants & Roles (multi-select)")}
              </div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {tenants.map((t) => {
                  const selectedRole = uBindings[t.id];
                  const checked = Boolean(selectedRole);
                  return (
                    <div
                      key={t.id}
                      className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs transition ${
                        checked
                          ? "bg-indigo-500/10 border-indigo-500/40"
                          : "bg-zinc-950/70 border-zinc-800"
                      }`}
                    >
                      <label className="flex items-center gap-2 cursor-pointer min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTenantBindingMap(setUBindings, t.id)}
                        />
                        <span className="font-medium text-zinc-100 truncate">{t.name}</span>
                        <span className="text-[10px] font-mono text-zinc-500 truncate">({t.slug})</span>
                      </label>
                      {checked && (
                        <select
                          className="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-[11px] text-emerald-300"
                          value={selectedRole}
                          onChange={(e) =>
                            setUBindings((prev) => ({ ...prev, [t.id]: e.target.value }))
                          }
                        >
                          <option value="tenant_admin">tenant_admin</option>
                          <option value="developer">developer</option>
                          <option value="member">member</option>
                        </select>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowUserModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">
              {editingUser ? tr("保存修改", "Save Changes") : tr("创建用户", "Create User")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Sync User Tenant Memberships */}
      <Modal
        open={Boolean(bindingUser)}
        title={tr(`分配租户权限 — ${bindingUser?.display_name || ""}`, `Assign Tenants — ${bindingUser?.display_name || ""}`)}
        subtitle={bindingUser?.email || ""}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setBindingUser(null);
        }}
      >
        <form onSubmit={handleSaveBindings} className="space-y-4">
          <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
            {tenants.map((t) => {
              const selectedRole = editBindings[t.id];
              const checked = Boolean(selectedRole);
              return (
                <div
                  key={t.id}
                  className={`flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border text-xs transition ${
                    checked
                      ? "bg-indigo-500/10 border-indigo-500/40"
                      : "bg-zinc-950/70 border-zinc-800"
                  }`}
                >
                  <label className="flex items-center gap-2.5 cursor-pointer min-w-0 flex-1">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTenantBindingMap(setEditBindings, t.id)}
                    />
                    <div className="min-w-0">
                      <div className="font-medium text-zinc-100 truncate">{t.name}</div>
                      <div className="text-[10px] font-mono text-zinc-500">{t.slug}</div>
                    </div>
                  </label>
                  {checked && (
                    <select
                      className="bg-zinc-900 border border-zinc-700 rounded-lg px-2 py-1 text-[11px] text-emerald-300"
                      value={selectedRole}
                      onChange={(e) =>
                        setEditBindings((prev) => ({ ...prev, [t.id]: e.target.value }))
                      }
                    >
                      <option value="tenant_admin">tenant_admin</option>
                      <option value="developer">developer</option>
                      <option value="member">member</option>
                    </select>
                  )}
                </div>
              );
            })}
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-zinc-800">
            <button type="button" onClick={() => setBindingUser(null)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
              {tr("取消", "Cancel")}
            </button>
            <button
              type="submit"
              disabled={savingBindings}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50"
            >
              {savingBindings ? tr("保存中...", "Saving...") : tr("保存租户绑定", "Save Bindings")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Create / Edit Tenant */}
      <Modal
        open={showTenantModal}
        title={
          editingTenant
            ? tr(`编辑租户 — ${editingTenant.name}`, `Edit Tenant — ${editingTenant.name}`)
            : tr("新建企业租户 / 团队", "Create Enterprise Tenant / Team")
        }
        subtitle={
          editingTenant
            ? tr("修改租户显示名称或启停状态", "Update tenant display name or status")
            : tr("自动初始化独立隔离空间与默认配额策略", "Automatically initializes an isolated workspace and default quota policy")
        }
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowTenantModal(false);
        }}
      >
        <form onSubmit={handleSaveTenant} className="space-y-3.5">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("租户 Slug（唯一标识）", "Tenant Slug (Unique ID)")}</label>
            <input
              required
              disabled={Boolean(editingTenant)}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono disabled:opacity-60"
              placeholder="e.g. data-science-team"
              value={tSlug}
              onChange={(e) => setTSlug(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("租户显示名称", "Display Name")}</label>
            <input
              required
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              placeholder={tr("如 数据科学团队", "e.g. Data Science Team")}
              value={tName}
              onChange={(e) => setTName(e.target.value)}
            />
          </div>
          {editingTenant ? (
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("状态", "Status")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                value={tStatus}
                onChange={(e) => setTStatus(e.target.value as "active" | "suspended")}
              >
                <option value="active">{tr("运行中 (active)", "Active")}</option>
                <option value="suspended">{tr("已停用 (suspended)", "Suspended")}</option>
              </select>
            </div>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">
                  {tr("初始租户管理员（可选）", "Initial Tenant Admin (Optional)")}
                </label>
                <select
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  value={tInitialAdminId}
                  onChange={(e) => setTInitialAdminId(e.target.value)}
                >
                  <option value="">
                    {tr("-- 暂不指定（平台管理员仍可随时切入管理）--", "-- None (Platform Admin can still manage anytime) --")}
                  </option>
                  {users
                    .filter((u) => u.status === "active")
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.display_name} ({u.email})
                      </option>
                    ))}
                </select>
              </div>
              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={tSwitchAfterCreate}
                  onChange={(e) => setTSwitchAfterCreate(e.target.checked)}
                />
                <span>{tr("创建后立即切换到该租户工作空间", "Switch to this tenant immediately after creation")}</span>
              </label>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowTenantModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">
              {editingTenant ? tr("保存修改", "Save Changes") : tr("创建租户", "Create Tenant")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Create API Key */}
      <Modal
        open={showKeyModal}
        title={tr("生成租户 API Key", "Generate Tenant API Key")}
        subtitle={tr("明文 Key 仅在生成时展示一次，请妥善保存", "The plaintext key is only displayed once upon creation")}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowKeyModal(false);
        }}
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
                type="button"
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
              <button type="button" onClick={() => setShowKeyModal(false)} className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 text-white">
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
              <button type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">
                {tr("生成 Key", "Generate Key")}
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Modal: Edit Member Role */}
      <Modal
        open={Boolean(editingMember)}
        title={tr(`修改成员角色 — ${editingMember?.display_name || ""}`, `Change Role — ${editingMember?.display_name || ""}`)}
        subtitle={tr(
          `${editingMember?.email || ""} · 租户：${activeTenantLabel}`,
          `${editingMember?.email || ""} · Tenant: ${activeTenantLabel}`,
        )}
        maxWidth="max-w-md"
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setEditingMember(null);
        }}
      >
        <form onSubmit={handleSaveMemberRole} className="space-y-4">
          <div className="space-y-2">
            {(
              [
                {
                  value: "tenant_admin",
                  title: tr("租户管理员 (tenant_admin)", "Tenant Admin (tenant_admin)"),
                  desc: tr("可管理当前租户成员、配额及全部租户内资源", "Manage tenant members, quotas, and all tenant resources"),
                },
                {
                  value: "developer",
                  title: tr("开发者 (developer)", "Developer (developer)"),
                  desc: tr("可创建、编排、发布租户内的 Agent / Skill / MCP / Tool", "Create, orchestrate, and publish tenant Agents, Skills, MCP & Tools"),
                },
                {
                  value: "member",
                  title: tr("普通成员 (member)", "Member (member)"),
                  desc: tr("可在对话工作台使用 Agent 并查看运行 Trace", "Chat with Agents and inspect execution traces"),
                },
              ] as const
            ).map((opt) => {
              const selected = editMemberRole === opt.value;
              return (
                <label
                  key={opt.value}
                  className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                    selected
                      ? "bg-indigo-500/10 border-indigo-500/45"
                      : "bg-zinc-950/70 border-zinc-800 hover:border-zinc-700"
                  }`}
                >
                  <input
                    type="radio"
                    name="editMemberRole"
                    value={opt.value}
                    checked={selected}
                    onChange={() => setEditMemberRole(opt.value)}
                    className="mt-0.5"
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-zinc-100">{opt.title}</div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">{opt.desc}</div>
                  </div>
                </label>
              );
            })}
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-zinc-800">
            <button
              type="button"
              onClick={() => setEditingMember(null)}
              className="px-4 py-2 text-xs rounded-lg bg-zinc-800"
            >
              {tr("取消", "Cancel")}
            </button>
            <button
              type="submit"
              disabled={savingMemberRole}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50"
            >
              {savingMemberRole ? tr("保存中...", "Saving...") : tr("保存角色", "Save Role")}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(confirmRemoveMember)}
        title={tr("移出租户成员", "Remove Tenant Member")}
        description={tr(
          `确定要将「${confirmRemoveMember?.display_name || ""}」（${confirmRemoveMember?.email || ""}）从租户「${currentTenant?.name || activeTenantLabel}」中移出吗？账号本身不会被删除。`,
          `Remove "${confirmRemoveMember?.display_name || ""}" (${confirmRemoveMember?.email || ""}) from "${currentTenant?.name || activeTenantLabel}"? The user account itself will remain intact.`,
        )}
        confirmText={tr("确认移出", "Remove")}
        onConfirm={executeRemoveMember}
        onCancel={() => setConfirmRemoveMember(null)}
      />

      <ConfirmModal
        open={Boolean(confirmRevokeKey)}
        title={tr("吊销 API Key", "Revoke API Key")}
        description={tr(
          `确定要吊销 API Key「${confirmRevokeKey?.name || ""}」吗？吊销后使用该 Key 的外部服务将立即失效。`,
          `Revoke API key "${confirmRevokeKey?.name || ""}"? Any external services using this key will lose access immediately.`,
        )}
        confirmText={tr("确认吊销", "Revoke")}
        onConfirm={executeRevokeKey}
        onCancel={() => setConfirmRevokeKey(null)}
      />
    </div>
  );
}
