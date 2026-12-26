import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  BookOpen,
  Bot,
  Box,
  ChevronsUpDown,
  Cpu,
  CreditCard,
  Globe,
  LayoutDashboard,
  Lock,
  LogOut,
  MessageSquare,
  Monitor,
  Moon,
  Server,
  Shield,
  Sparkles,
  Sun,
  Wrench,
} from "lucide-react";
import { AgentsPanel } from "./features/agents/AgentsPanel";
import { BillingPanel } from "./features/billing/BillingPanel";
import { ChatPanel } from "./features/chat/ChatPanel";
import { DashboardPanel } from "./features/dashboard/DashboardPanel";
import { IamPanel } from "./features/iam/IamPanel";
import { KnowledgePanel } from "./features/knowledge/KnowledgePanel";
import { McpPanel } from "./features/mcp/McpPanel";
import { ModelsPanel } from "./features/models/ModelsPanel";
import { SkillsPanel } from "./features/skills/SkillsPanel";
import { ToolsPanel } from "./features/tools/ToolsPanel";
import { TracesPanel } from "./features/traces/TracesPanel";
import { VaultPanel } from "./features/vault/VaultPanel";
import {
  apiFetch,
  getAuth,
  isTokenExpiringSoon,
  logoutSession,
  refreshAccessToken,
  setAuth,
  subscribeAuthExpired,
  subscribeTokenRefreshed,
} from "./lib/api";
import { LanguageSwitcher, useI18n } from "./lib/i18n";
import { getEnterpriseNavItems } from "./lib/extensions";
import { ThemeMode, ThemeSwitcher, useTheme } from "./lib/theme";

type CoreTab = "dashboard" | "chat" | "agents" | "knowledge" | "skills" | "mcp" | "tools" | "models" | "traces" | "billing" | "vault" | "iam";
type Tab = CoreTab | (string & {});

export default function App() {
  const { t, tr, lang, setLang } = useI18n();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const [token, setToken] = useState(getAuth().token);
  const [tenantId, setTenantId] = useState(getAuth().tenantId);
  const [me, setMe] = useState<any>(null);
  const [tab, setTab] = useState<Tab>("dashboard");
  const [inspectTraceId, setInspectTraceId] = useState<string | null>(null);
  const [chatAgentId, setChatAgentId] = useState<string | null>(null);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userMenuRef = useRef<HTMLDivElement | null>(null);

  const [email, setEmail] = useState(import.meta.env.DEV ? "admin@agenthub.local" : "");
  const [password, setPassword] = useState(import.meta.env.DEV ? "Admin123!ChangeMe" : "");
  const [error, setError] = useState("");

  function resetLocalSession(expiredMessage = "") {
    setToken("");
    setTenantId("");
    setMe(null);
    setInspectTraceId(null);
    setChatAgentId(null);
    if (expiredMessage) setError(expiredMessage);
  }

  async function handleLogout() {
    await logoutSession();
    resetLocalSession("");
  }

  async function loadMe(preferredTenantId?: string) {
    try {
      const data = await apiFetch("/auth/me");
      setMe(data);
      const tenants: any[] = data.tenants || [];
      const targetTenantId = preferredTenantId || getAuth().tenantId || tenantId;
      const validTarget = tenants.find((t: any) => t.id === targetTenantId);
      const nextTenantId = validTarget ? validTarget.id : tenants[0]?.id || "";
      if (nextTenantId) {
        setAuth(getAuth().token || token, nextTenantId);
      }
      setTenantId(nextTenantId);
    } catch {
      await handleLogout();
    }
  }

  function handleSwitchTenant(nextTenantId: string) {
    if (!nextTenantId) return;
    setTenantId(nextTenantId);
    setAuth(getAuth().token || token, nextTenantId);
    setInspectTraceId(null);
    setChatAgentId(null);
  }

  const isAuthenticated = Boolean(token);

  useEffect(() => {
    const unsubRefresh = subscribeTokenRefreshed((newToken) => {
      setToken(newToken);
    });
    const unsubExpired = subscribeAuthExpired(() => {
      resetLocalSession(t("app.sessionExpired"));
    });
    return () => {
      unsubRefresh();
      unsubExpired();
    };
  }, [t]);

  useEffect(() => {
    if (isAuthenticated) {
      loadMe();
    }
  }, [isAuthenticated]);

  // Proactive silent refresh: check every 60s and whenever the browser tab becomes visible again
  useEffect(() => {
    if (!isAuthenticated) return;
    const checkAndRefresh = () => {
      const current = getAuth().token;
      if (current && isTokenExpiringSoon(current, 180)) {
        void refreshAccessToken();
      }
    };
    const timer = window.setInterval(checkAndRefresh, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === "visible") checkAndRefresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isAuthenticated]);

  useEffect(() => {
    if (!userMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (userMenuRef.current && !userMenuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setUserMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [userMenuOpen]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const res = await apiFetch("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      setTenantId("");
      setMe(null);
      setAuth(res.access_token);
      setToken(res.access_token);
    } catch (err: any) {
      setError(err.message);
    }
  }

  if (!token) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-950 px-4 relative overflow-hidden">
        <div className="absolute top-5 right-5 z-10 flex items-center gap-2">
          <LanguageSwitcher variant="pill" />
          <ThemeSwitcher />
        </div>
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(99,102,241,0.16),_transparent_60%)] pointer-events-none" />
        <form
          onSubmit={handleLogin}
          className="relative w-full max-w-md bg-zinc-900/80 backdrop-blur-xl border border-zinc-800 rounded-2xl p-8 space-y-5 shadow-2xl"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white shadow-lg shadow-indigo-500/25">
              <Box className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-white tracking-tight">{t("app.brandFull")}</h1>
              <p className="text-xs text-zinc-400">{t("app.loginSubtitle")}</p>
            </div>
          </div>

          {error && (
            <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800/80 rounded-xl p-3">{error}</div>
          )}

          <div className="space-y-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">{t("app.email")}</label>
              <input
                className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none transition"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">{t("app.password")}</label>
              <input
                type="password"
                className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none transition"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          </div>

          <button
            type="submit"
            className="w-full bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white text-sm font-medium py-2.5 rounded-xl transition shadow-lg shadow-indigo-600/20"
          >
            {t("app.signIn")}
          </button>
        </form>
      </div>
    );
  }

  const eeNavItems = getEnterpriseNavItems();
  const eeByGroup = (group: "workspace" | "orchestration" | "governance") =>
    eeNavItems
      .filter((item) => item.group === group)
      .map((item) => ({ id: item.id as Tab, label: item.label(tr), icon: item.icon }));

  const navGroups: { title: string; items: { id: Tab; label: string; icon: React.ReactNode }[] }[] = [
    {
      title: t("nav.group.workspace"),
      items: [
        { id: "dashboard", label: t("nav.dashboard"), icon: <LayoutDashboard className="w-4 h-4" /> },
        { id: "chat", label: t("nav.chat"), icon: <MessageSquare className="w-4 h-4" /> },
        ...eeByGroup("workspace"),
      ],
    },
    {
      title: t("nav.group.orchestration"),
      items: [
        { id: "agents", label: t("nav.agents"), icon: <Bot className="w-4 h-4" /> },
        { id: "knowledge", label: t("nav.knowledge"), icon: <BookOpen className="w-4 h-4" /> },
        { id: "skills", label: t("nav.skills"), icon: <Sparkles className="w-4 h-4" /> },
        { id: "mcp", label: t("nav.mcp"), icon: <Server className="w-4 h-4" /> },
        { id: "tools", label: t("nav.tools"), icon: <Wrench className="w-4 h-4" /> },
        { id: "models", label: t("nav.models"), icon: <Cpu className="w-4 h-4" /> },
        ...eeByGroup("orchestration"),
      ],
    },
    {
      title: t("nav.group.governance"),
      items: [
        { id: "traces", label: t("nav.traces"), icon: <Activity className="w-4 h-4" /> },
        { id: "billing", label: t("nav.billing"), icon: <CreditCard className="w-4 h-4" /> },
        { id: "vault", label: t("nav.vault"), icon: <Lock className="w-4 h-4" /> },
        { id: "iam", label: t("nav.iam"), icon: <Shield className="w-4 h-4" /> },
        ...eeByGroup("governance"),
      ],
    },
  ];

  return (
    <div className="min-h-screen flex bg-zinc-950 text-zinc-100">
      {/* Refined Sidebar */}
      <aside className="w-60 border-r border-zinc-800/80 bg-zinc-950 flex flex-col p-3.5 shrink-0">
        <div className="flex items-center gap-2.5 px-2 py-1.5 mb-5">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white shadow-md shadow-indigo-500/20">
            <Box className="w-4 h-4" />
          </div>
          <div>
            <div className="text-sm font-semibold text-white leading-tight">{t("app.brand")}</div>
            <div className="text-[10px] text-zinc-500">{t("app.subtitle")}</div>
          </div>
        </div>

        {/* Workspace / Tenant Switcher */}
        <div className="mb-5 px-1">
          <label className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500 block mb-1.5 px-1">
            {t("app.currentTenant")}
          </label>
          <select
            className="w-full bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded-xl px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500 transition"
            value={tenantId}
            onChange={(e) => handleSwitchTenant(e.target.value)}
          >
            {(me?.tenants || []).map((t: any) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>

        {/* Grouped Navigation */}
        <nav className="space-y-5 flex-1 overflow-y-auto px-1">
          {navGroups.map((group) => (
            <div key={group.title} className="space-y-1">
              <div className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500 px-2.5 mb-1.5">
                {group.title}
              </div>
              {group.items.map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      if (item.id !== "traces") setInspectTraceId(null);
                      setTab(item.id);
                    }}
                    className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-[13px] transition ${
                      active
                        ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-medium"
                        : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 border border-transparent"
                    }`}
                  >
                    {item.icon}
                    {item.label}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        {/* User Profile Card with Upward Popover Menu */}
        {(() => {
          const currentTenantObj = (me?.tenants || []).find((x: any) => x.id === tenantId);
          const roleKey = me?.is_platform_admin ? "platform_admin" : currentTenantObj?.role || "member";
          const roleBadgeMap: Record<string, { label: string; cls: string }> = {
            platform_admin: {
              label: "Platform Admin",
              cls: "bg-indigo-500/15 text-indigo-300 border-indigo-500/35",
            },
            tenant_admin: {
              label: tr("租户管理员", "Tenant Admin"),
              cls: "bg-amber-500/15 text-amber-300 border-amber-500/35",
            },
            developer: {
              label: tr("开发者", "Developer"),
              cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
            },
            member: {
              label: tr("成员", "Member"),
              cls: "bg-zinc-800 text-zinc-300 border-zinc-700",
            },
          };
          const roleBadge = roleBadgeMap[roleKey] || roleBadgeMap.member;
          const displayName = me?.display_name || "Admin";
          const avatarChar = displayName.trim().slice(0, 1).toUpperCase();
          const themeOpts: { id: ThemeMode; label: string; icon: React.ReactNode }[] = [
            { id: "system", label: t("theme.system"), icon: <Monitor className="w-3.5 h-3.5" /> },
            { id: "light", label: t("theme.light"), icon: <Sun className="w-3.5 h-3.5" /> },
            { id: "dark", label: t("theme.dark"), icon: <Moon className="w-3.5 h-3.5" /> },
          ];

          return (
            <div ref={userMenuRef} className="relative pt-3 mt-3 border-t border-zinc-800/80 px-1">
              {userMenuOpen && (
                <div className="absolute bottom-full left-0 right-0 mb-2 z-50 bg-zinc-900 border border-zinc-800 rounded-2xl p-3 shadow-2xl space-y-3">
                  {/* Account Header */}
                  <div className="pb-2.5 border-b border-zinc-800/80 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white truncate">{displayName}</span>
                      <span className={`text-[10px] px-2 py-0.5 rounded-full border font-medium shrink-0 ${roleBadge.cls}`}>
                        {roleBadge.label}
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-400 truncate">{me?.email}</div>
                  </div>

                  {/* Theme Switcher */}
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider px-0.5">
                      {tr("外观主题", "Appearance")}
                    </div>
                    <div className="theme-switcher grid grid-cols-3 gap-1 bg-zinc-950 border border-zinc-800 rounded-xl p-1 text-[11px]">
                      {themeOpts.map((opt) => {
                        const active = themeMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setThemeMode(opt.id)}
                            className={`flex items-center justify-center gap-1 py-1.5 rounded-lg transition ${
                              active
                                ? "bg-indigo-600 text-white font-medium shadow-sm"
                                : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60"
                            }`}
                          >
                            {opt.icon}
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Language Switcher */}
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider px-0.5 flex items-center gap-1">
                      <Globe className="w-3 h-3" /> {tr("界面语言", "Language")}
                    </div>
                    <div className="grid grid-cols-2 gap-1 bg-zinc-950 border border-zinc-800 rounded-xl p-1 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setLang("zh")}
                        className={`py-1.5 rounded-lg transition ${
                          lang === "zh"
                            ? "bg-indigo-600 text-white font-medium shadow-sm"
                            : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60"
                        }`}
                      >
                        简体中文
                      </button>
                      <button
                        type="button"
                        onClick={() => setLang("en")}
                        className={`py-1.5 rounded-lg transition ${
                          lang === "en"
                            ? "bg-indigo-600 text-white font-medium shadow-sm"
                            : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/60"
                        }`}
                      >
                        English
                      </button>
                    </div>
                  </div>

                  {/* Logout Action */}
                  <div className="pt-2 border-t border-zinc-800/80">
                    <button
                      type="button"
                      onClick={() => {
                        setUserMenuOpen(false);
                        handleLogout();
                      }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-medium text-rose-400 hover:bg-rose-950/70 transition"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>{t("app.signOut")}</span>
                    </button>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => setUserMenuOpen((prev) => !prev)}
                className={`w-full flex items-center gap-2.5 p-2 rounded-xl border transition text-left ${
                  userMenuOpen
                    ? "bg-zinc-900 border-indigo-500/40"
                    : "bg-zinc-900/50 hover:bg-zinc-900 border-zinc-800/80 hover:border-zinc-700"
                }`}
              >
                <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white text-xs font-semibold shrink-0 shadow-sm">
                  {avatarChar}
                </div>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="text-xs font-medium text-zinc-100 truncate">{displayName}</div>
                  <div>
                    <span className={`inline-flex items-center text-[10px] px-1.5 py-[1px] rounded-md border font-medium ${roleBadge.cls}`}>
                      {roleBadge.label}
                    </span>
                  </div>
                </div>
                <ChevronsUpDown className="w-3.5 h-3.5 text-zinc-500 shrink-0" />
              </button>
            </div>
          );
        })()}
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-6 overflow-auto bg-[radial-gradient(ellipse_at_top_right,_rgba(99,102,241,0.06),_transparent_50%)]">
        {!tenantId ? (
          <div className="h-full flex items-center justify-center text-xs text-zinc-400">
            {me ? t("app.noTenants") : t("app.loadingWorkspace")}
          </div>
        ) : (
          <>
            {tab === "dashboard" && (
              <DashboardPanel
                key={`dash-${tenantId}`}
                tenantId={tenantId}
                onInspectTrace={(traceId) => {
                  setInspectTraceId(traceId);
                  setTab("traces");
                }}
                onNavigate={(nextTab) => setTab(nextTab)}
              />
            )}
            {tab === "chat" && (
              <ChatPanel
                key={`chat-${tenantId}`}
                tenantId={tenantId}
                initialAgentId={chatAgentId}
                onInspectTrace={(traceId) => {
                  setInspectTraceId(traceId);
                  setTab("traces");
                }}
              />
            )}
            {tab === "agents" && (
              <AgentsPanel
                key={`agents-${tenantId}`}
                tenantId={tenantId}
                isPlatformAdmin={Boolean(me?.is_platform_admin)}
                onChatWithAgent={(agentId) => {
                  setChatAgentId(agentId);
                  setTab("chat");
                }}
                onOpenTraces={() => {
                  setInspectTraceId(null);
                  setTab("traces");
                }}
              />
            )}
            {tab === "knowledge" && <KnowledgePanel key={`kb-${tenantId}`} tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
            {tab === "skills" && <SkillsPanel key={`skills-${tenantId}`} tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
            {tab === "mcp" && <McpPanel key={`mcp-${tenantId}`} tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
            {tab === "tools" && <ToolsPanel key={`tools-${tenantId}`} tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
            {tab === "models" && <ModelsPanel key={`models-${tenantId}`} tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
            {tab === "traces" && <TracesPanel key={`traces-${tenantId}`} tenantId={tenantId} initialTraceId={inspectTraceId} />}
            {tab === "vault" && <VaultPanel key={`vault-${tenantId}`} tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
            {tab === "iam" && (
              <IamPanel
                key={`iam-${tenantId}`}
                tenantId={tenantId}
                currentTenant={(me?.tenants || []).find((x: any) => x.id === tenantId) || null}
                isPlatformAdmin={Boolean(me?.is_platform_admin)}
                onSwitchTenant={handleSwitchTenant}
                onTenantsChanged={(switchToId?: string) => loadMe(switchToId)}
              />
            )}

            {tab === "billing" && (
              <BillingPanel
                key={`billing-${tenantId}`}
                tenantId={tenantId}
                onInspectTrace={(traceId) => {
                  setInspectTraceId(traceId);
                  setTab("traces");
                }}
              />
            )}

            {eeNavItems.map((item) =>
              tab === item.id ? (
                <React.Fragment key={`ee-${item.id}-${tenantId}`}>
                  {item.render({
                    tenantId,
                    isPlatformAdmin: Boolean(me?.is_platform_admin),
                    onInspectTrace: (traceId) => {
                      setInspectTraceId(traceId);
                      setTab("traces");
                    },
                    onNavigate: (nextTab) => setTab(nextTab),
                  })}
                </React.Fragment>
              ) : null,
            )}
          </>
        )}
      </main>
    </div>
  );
}
