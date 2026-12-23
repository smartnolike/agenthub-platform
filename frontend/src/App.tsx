import React, { useEffect, useState } from "react";
import {
  Activity,
  Bot,
  Box,
  Cpu,
  CreditCard,
  LogOut,
  MessageSquare,
  Shield,
  Sparkles,
  Wrench,
} from "lucide-react";
import { AgentsPanel } from "./features/agents/AgentsPanel";
import { ChatPanel } from "./features/chat/ChatPanel";
import { IamPanel } from "./features/iam/IamPanel";
import { ModelsPanel } from "./features/models/ModelsPanel";
import { SkillsPanel } from "./features/skills/SkillsPanel";
import { ToolsMcpPanel } from "./features/tools/ToolsMcpPanel";
import { TracesPanel } from "./features/traces/TracesPanel";
import { apiFetch, clearAuth, getAuth, setAuth } from "./lib/api";

type Tab = "chat" | "agents" | "skills" | "tools" | "models" | "traces" | "billing" | "iam";

export default function App() {
  const [token, setToken] = useState(getAuth().token);
  const [tenantId, setTenantId] = useState(getAuth().tenantId);
  const [me, setMe] = useState<any>(null);
  const [tab, setTab] = useState<Tab>("chat");
  const [inspectTraceId, setInspectTraceId] = useState<string | null>(null);

  const [email, setEmail] = useState("admin@agenthub.local");
  const [password, setPassword] = useState("Admin123!ChangeMe");
  const [error, setError] = useState("");
  const [billing, setBilling] = useState<any>(null);

  async function loadMe() {
    try {
      const data = await apiFetch("/auth/me");
      setMe(data);
      if (!tenantId && data.tenants?.length > 0) {
        const firstId = data.tenants[0].id;
        setTenantId(firstId);
        setAuth(token, firstId);
      }
    } catch {
      clearAuth();
      setToken("");
    }
  }

  useEffect(() => {
    if (token) loadMe();
  }, [token]);

  useEffect(() => {
    if (!token || !tenantId) return;
    if (tab === "billing") {
      apiFetch("/billing/summary").then(setBilling).catch((e) => setError(e.message));
    }
  }, [token, tenantId, tab]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const res = await apiFetch("/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      setAuth(res.access_token);
      setToken(res.access_token);
    } catch (err: any) {
      setError(err.message);
    }
  }

  if (!token) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-950 px-4 relative overflow-hidden">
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
              <h1 className="text-lg font-semibold text-white tracking-tight">AgentHub Platform</h1>
              <p className="text-xs text-zinc-400">企业级多租户 Agent 基础设施控制台</p>
            </div>
          </div>

          {error && (
            <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800/80 rounded-xl p-3">{error}</div>
          )}

          <div className="space-y-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">企业邮箱</label>
              <input
                className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none transition"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1.5">密码</label>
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
            登录控制台
          </button>
        </form>
      </div>
    );
  }

  const navGroups: { title: string; items: { id: Tab; label: string; icon: React.ReactNode }[] }[] = [
    {
      title: "工作区",
      items: [{ id: "chat", label: "对话工作台", icon: <MessageSquare className="w-4 h-4" /> }],
    },
    {
      title: "编排与资产",
      items: [
        { id: "agents", label: "Agent Hub", icon: <Bot className="w-4 h-4" /> },
        { id: "skills", label: "Skill 市场", icon: <Sparkles className="w-4 h-4" /> },
        { id: "tools", label: "Tools & MCP", icon: <Wrench className="w-4 h-4" /> },
        { id: "models", label: "模型网关", icon: <Cpu className="w-4 h-4" /> },
      ],
    },
    {
      title: "观测与治理",
      items: [
        { id: "traces", label: "Trace 链式观测", icon: <Activity className="w-4 h-4" /> },
        { id: "billing", label: "配额与计费", icon: <CreditCard className="w-4 h-4" /> },
        { id: "iam", label: "IAM 与多租户", icon: <Shield className="w-4 h-4" /> },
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
            <div className="text-sm font-semibold text-white leading-tight">AgentHub</div>
            <div className="text-[10px] text-zinc-500">Enterprise Control Plane</div>
          </div>
        </div>

        {/* Workspace / Tenant Switcher */}
        <div className="mb-5 px-1">
          <label className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500 block mb-1.5 px-1">
            当前租户空间
          </label>
          <select
            className="w-full bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded-xl px-2.5 py-2 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500 transition"
            value={tenantId}
            onChange={(e) => {
              setTenantId(e.target.value);
              setAuth(token, e.target.value);
            }}
          >
            {(me?.tenants || []).map((t: any) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.role})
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

        {/* User Footer */}
        <div className="pt-3 mt-3 border-t border-zinc-800/80 flex items-center justify-between px-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-zinc-200 truncate">{me?.display_name || "Admin"}</div>
            <div className="text-[10px] text-zinc-500 truncate">{me?.email}</div>
          </div>
          <button
            onClick={() => {
              clearAuth();
              setToken("");
            }}
            className="text-zinc-500 hover:text-rose-400 p-1.5 rounded-lg hover:bg-zinc-900 transition"
            title="退出登录"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 p-6 overflow-auto bg-[radial-gradient(ellipse_at_top_right,_rgba(99,102,241,0.06),_transparent_50%)]">
        {tab === "chat" && (
          <ChatPanel
            tenantId={tenantId}
            onInspectTrace={(traceId) => {
              setInspectTraceId(traceId);
              setTab("traces");
            }}
          />
        )}
        {tab === "agents" && <AgentsPanel tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
        {tab === "skills" && <SkillsPanel tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
        {tab === "tools" && <ToolsMcpPanel tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
        {tab === "models" && <ModelsPanel tenantId={tenantId} isPlatformAdmin={Boolean(me?.is_platform_admin)} />}
        {tab === "traces" && <TracesPanel tenantId={tenantId} initialTraceId={inspectTraceId} />}
        {tab === "iam" && (
          <IamPanel
            tenantId={tenantId}
            isPlatformAdmin={Boolean(me?.is_platform_admin)}
            onTenantsChanged={loadMe}
          />
        )}

        {tab === "billing" && (
          <div className="space-y-5">
            <div>
              <h2 className="text-xl font-semibold text-white">配额与计费概览</h2>
              <p className="text-xs text-zinc-400 mt-0.5">实时追踪当前租户月度预算、Token 消耗与成本利用率</p>
            </div>
            {billing && (
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5">
                  <div className="text-xs text-zinc-400">当前账期</div>
                  <div className="text-2xl font-semibold mt-1.5 text-white font-mono">{billing.month}</div>
                </div>
                <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5">
                  <div className="text-xs text-zinc-400">已用费用 / 月度预算</div>
                  <div className="text-2xl font-semibold mt-1.5 text-emerald-400 font-mono">
                    ${billing.total_cost_usd.toFixed(4)}
                    <span className="text-sm text-zinc-500"> / ${billing.monthly_budget_usd}</span>
                  </div>
                </div>
                <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5">
                  <div className="text-xs text-zinc-400">总请求次数</div>
                  <div className="text-2xl font-semibold mt-1.5 text-white font-mono">{billing.total_requests}</div>
                </div>
                <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5">
                  <div className="text-xs text-zinc-400">总 Token (In / Out)</div>
                  <div className="text-2xl font-semibold mt-1.5 text-indigo-300 font-mono">
                    {billing.total_input_tokens} / {billing.total_output_tokens}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
