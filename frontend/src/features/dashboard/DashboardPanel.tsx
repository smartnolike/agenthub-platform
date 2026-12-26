import React, { useEffect, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  BookOpen,
  Bot,
  CheckCircle2,
  Clock,
  Coins,
  Cpu,
  LayoutDashboard,
  RefreshCw,
  Server,
  Sparkles,
  Terminal,
  Wrench,
  XCircle,
} from "lucide-react";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";

interface DashboardPanelProps {
  tenantId: string;
  onInspectTrace: (traceId: string) => void;
  onNavigate: (tab: "chat" | "agents" | "knowledge" | "skills" | "mcp" | "tools" | "models" | "traces" | "billing" | "vault" | "iam") => void;
}

export function DashboardPanel({ tenantId, onInspectTrace, onNavigate }: DashboardPanelProps) {
  const { tr } = useI18n();
  const [days, setDays] = useState<7 | 14 | 30>(7);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function loadOverview(windowDays: number = days) {
    if (!tenantId) return;
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch(`/dashboard/overview?days=${windowDays}`);
      setData(res);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadOverview(days);
  }, [tenantId, days]);

  const kpis = data?.kpis;
  const assets = data?.assets;
  const trend: any[] = data?.daily_trend || [];
  const topAgents: any[] = data?.top_agents || [];
  const modelUsage: any[] = data?.model_usage || [];
  const recentTraces: any[] = data?.recent_traces || [];

  const maxDailyRuns = Math.max(...trend.map((d) => d.runs || 0), 1);
  const maxAgentRuns = Math.max(...topAgents.map((a) => a.runs || 0), 1);
  const maxModelReqs = Math.max(...modelUsage.map((m) => m.requests || 0), 1);
  const budgetPct = Math.min(100, Math.round((kpis?.budget_utilization || 0) * 100));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white tracking-tight flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500/25 to-emerald-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-300">
              <LayoutDashboard className="w-4 h-4" />
            </span>
            {tr("监控大盘（Tenant Overview）", "Tenant Overview Dashboard")}
          </h2>
          <p className="text-xs text-zinc-400 mt-1">
            {tr(
              "实时观测当前租户的 Agent 调用量、成功率、延迟、Token 成本、模型分布与活跃沙箱状态",
              "Real-time visibility into tenant agent runs, success rates, latency, token spend, model usage, and active sandboxes",
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex bg-zinc-900 border border-zinc-800 rounded-xl p-0.5 text-xs">
            {([7, 14, 30] as const).map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`px-3 py-1 rounded-lg transition ${
                  days === d ? "bg-indigo-600 text-white font-medium" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {tr(`近 ${d} 天`, `Last ${d}d`)}
              </button>
            ))}
          </div>
          <button
            onClick={() => loadOverview(days)}
            className="flex items-center gap-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs px-3 py-2 rounded-xl text-zinc-200 transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> {tr("刷新", "Refresh")}
          </button>
        </div>
      </div>

      {error && (
        <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>
      )}

      {/* Row 1: 4 Primary KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-zinc-900/70 border border-zinc-800/90 rounded-2xl p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>{tr(`近 ${days} 天调用总次数`, `Total Runs (${days}d)`)}</span>
            <Activity className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="text-3xl font-semibold font-mono text-white">
            {kpis ? kpis.total_runs.toLocaleString() : "—"}
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="text-emerald-400 font-mono">
              {tr(`成功率 ${kpis?.success_rate ?? 100}%`, `Success ${kpis?.success_rate ?? 100}%`)}
            </span>
            <span className="text-zinc-600">·</span>
            <span className={kpis?.error_runs > 0 ? "text-rose-400 font-mono" : "text-zinc-500 font-mono"}>
              {tr(`异常 ${kpis?.error_runs ?? 0}`, `Errors ${kpis?.error_runs ?? 0}`)}
            </span>
          </div>
        </div>

        <div className="bg-zinc-900/70 border border-zinc-800/90 rounded-2xl p-5 space-y-2">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>{tr("平均响应延迟 / P95", "Avg Latency / P95")}</span>
            <Clock className="w-4 h-4 text-sky-400" />
          </div>
          <div className="text-3xl font-semibold font-mono text-white">
            {kpis ? `${Math.round(kpis.avg_latency_ms)}` : "—"}
            <span className="text-sm font-normal text-zinc-500 ml-1">ms</span>
          </div>
          <div className="text-[11px] text-zinc-400 font-mono">
            P95: <span className="text-sky-300">{kpis?.p95_latency_ms ?? 0} ms</span> · Tokens:{" "}
            <span className="text-zinc-300">{(kpis?.window_tokens ?? 0).toLocaleString()}</span>
          </div>
        </div>

        <div
          onClick={() => onNavigate("billing")}
          className="cursor-pointer bg-zinc-900/70 border border-zinc-800/90 hover:border-emerald-500/40 rounded-2xl p-5 space-y-2.5 transition"
        >
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>{tr(`本月费用 / 预算 (${kpis?.month || "—"})`, `Monthly Spend / Budget (${kpis?.month || "—"})`)}</span>
            <Coins className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="flex items-baseline justify-between">
            <div className="text-2xl font-semibold font-mono text-emerald-400">
              ${Number(kpis?.month_spend_usd || 0).toFixed(4)}
              <span className="text-xs text-zinc-500 font-normal"> / ${kpis?.month_budget_usd ?? 100}</span>
            </div>
            <span className="text-xs font-mono text-zinc-400">{budgetPct}%</span>
          </div>
          <div className="h-1.5 bg-zinc-950 rounded-full overflow-hidden border border-zinc-800">
            <div
              className={`h-full rounded-full ${
                budgetPct >= 95 ? "bg-rose-500" : budgetPct >= 80 ? "bg-amber-500" : "bg-emerald-500"
              }`}
              style={{ width: `${budgetPct}%` }}
            />
          </div>
        </div>

        <div className="bg-zinc-900/70 border border-zinc-800/90 rounded-2xl p-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>{tr("运行中沙箱（Sandbox）", "Active Sandboxes")}</span>
            <Terminal className="w-4 h-4 text-violet-400" />
          </div>
          <div className="text-3xl font-semibold font-mono text-white">
            {assets?.active_sandboxes ?? 0}
            <span className="text-sm font-normal text-zinc-500"> / {assets?.max_sandboxes ?? 5}</span>
          </div>
          <div className="text-[11px] text-zinc-400">
            {tr("已发布 Agent:", "Published Agents:")}{" "}
            <span className="text-indigo-300 font-mono">
              {assets?.published_agents ?? 0}/{assets?.total_agents ?? 0}
            </span>
          </div>
        </div>
      </div>

      {/* Row 2: Daily Trend Chart (8 cols) + Asset Summary Cards (4 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-8 bg-zinc-900/70 border border-zinc-800/90 rounded-2xl p-5 flex flex-col justify-between">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-white">
                {tr("每日调用量趋势（Runs & Errors）", "Daily Run Volume Trend (Runs & Errors)")}
              </h3>
              <p className="text-[11px] text-zinc-500 mt-0.5">
                {tr("悬停柱条查看当日请求数、Token 消耗与费用", "Hover over bars to inspect daily runs, token usage, and spend")}
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-zinc-400">
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-indigo-500" /> {tr("正常调用", "Success")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" /> {tr("异常", "Errors")}
              </span>
            </div>
          </div>

          <div className="h-44 flex items-end gap-1.5 pt-4 px-1">
            {trend.map((d) => {
              const totalH = Math.max(4, Math.round((d.runs / maxDailyRuns) * 100));
              const errH = d.runs > 0 ? Math.round((d.errors / d.runs) * totalH) : 0;
              return (
                <div
                  key={d.date}
                  className="flex-1 flex flex-col items-center gap-1.5 group h-full justify-end"
                  title={tr(
                    `${d.date}\n调用: ${d.runs} (异常 ${d.errors})\nTokens: ${d.tokens}\n费用: $${d.cost_usd.toFixed(5)}`,
                    `${d.date}\nRuns: ${d.runs} (Errors ${d.errors})\nTokens: ${d.tokens}\nCost: $${d.cost_usd.toFixed(5)}`,
                  )}
                >
                  <div className="text-[10px] font-mono text-zinc-500 opacity-0 group-hover:opacity-100 transition">
                    {d.runs}
                  </div>
                  <div
                    className="w-full max-w-[36px] flex flex-col justify-end rounded-t-md overflow-hidden bg-zinc-950/60"
                    style={{ height: `${totalH}%` }}
                  >
                    {errH > 0 && (
                      <div className="w-full bg-rose-500" style={{ height: `${Math.max(15, (errH / totalH) * 100)}%` }} />
                    )}
                    <div className="w-full flex-1 bg-gradient-to-t from-indigo-600/90 to-indigo-400/90 group-hover:from-indigo-500 group-hover:to-violet-400 transition" />
                  </div>
                  <div className="text-[10px] font-mono text-zinc-500 truncate">{d.date.slice(5)}</div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Platform Assets Quick Entry */}
        <div className="lg:col-span-4 bg-zinc-900/70 border border-zinc-800/90 rounded-2xl p-5 flex flex-col justify-between space-y-3">
          <h3 className="text-sm font-semibold text-white">{tr("租户可用资产总览", "Available Tenant Assets")}</h3>
          <div className="grid grid-cols-2 gap-2.5 flex-1">
            <button
              onClick={() => onNavigate("agents")}
              className="bg-zinc-950/70 hover:bg-zinc-900 border border-zinc-800 rounded-xl p-3 text-left transition group"
            >
              <div className="flex items-center justify-between text-indigo-400 mb-2">
                <Bot className="w-4 h-4" />
                <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition" />
              </div>
              <div className="text-lg font-semibold font-mono text-white">{assets?.total_agents ?? 0}</div>
              <div className="text-[11px] text-zinc-500">Agents</div>
            </button>

            <button
              onClick={() => onNavigate("skills")}
              className="bg-zinc-950/70 hover:bg-zinc-900 border border-zinc-800 rounded-xl p-3 text-left transition group"
            >
              <div className="flex items-center justify-between text-amber-400 mb-2">
                <Sparkles className="w-4 h-4" />
                <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition" />
              </div>
              <div className="text-lg font-semibold font-mono text-white">{assets?.skills ?? 0}</div>
              <div className="text-[11px] text-zinc-500">Skills</div>
            </button>

            <button
              onClick={() => onNavigate("tools")}
              className="bg-zinc-950/70 hover:bg-zinc-900 border border-zinc-800 rounded-xl p-3 text-left transition group"
            >
              <div className="flex items-center justify-between text-sky-400 mb-2">
                <Wrench className="w-4 h-4" />
                <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition" />
              </div>
              <div className="text-lg font-semibold font-mono text-white">{assets?.tools ?? 0}</div>
              <div className="text-[11px] text-zinc-500">Custom Tools</div>
            </button>

            <button
              onClick={() => onNavigate("mcp")}
              className="bg-zinc-950/70 hover:bg-zinc-900 border border-zinc-800 rounded-xl p-3 text-left transition group"
            >
              <div className="flex items-center justify-between text-emerald-400 mb-2">
                <Server className="w-4 h-4" />
                <ArrowUpRight className="w-3.5 h-3.5 opacity-0 group-hover:opacity-100 transition" />
              </div>
              <div className="text-lg font-semibold font-mono text-white">{assets?.mcp_servers ?? 0}</div>
              <div className="text-[11px] text-zinc-500">MCP Servers</div>
            </button>

            <button
              onClick={() => onNavigate("knowledge")}
              className="col-span-2 bg-zinc-950/70 hover:bg-zinc-900 border border-zinc-800 rounded-xl p-3 text-left transition group flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-violet-500/15 border border-violet-500/30 flex items-center justify-center text-violet-400 shrink-0">
                  <BookOpen className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white">
                    {tr("企业知识库 (RAG)", "Knowledge Bases (RAG)")}
                  </div>
                  <div className="text-[11px] text-zinc-500 font-mono truncate">
                    {assets?.knowledge_documents ?? 0} {tr("文档", "docs")} · {assets?.knowledge_chunks ?? 0}{" "}
                    {tr("切片", "chunks")}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-lg font-semibold font-mono text-white">{assets?.knowledge_bases ?? 0}</span>
                <ArrowUpRight className="w-3.5 h-3.5 text-violet-400 opacity-60 group-hover:opacity-100 transition" />
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* Row 3: Top Agents (4 cols) + Model Usage (4 cols) + Recent Traces (4 cols) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Top Agents */}
        <div className="lg:col-span-4 bg-zinc-900/70 border border-zinc-800/90 rounded-2xl p-5 space-y-3.5">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Bot className="w-4 h-4 text-indigo-400" /> {tr("Top 活跃 Agent", "Top Active Agents")}
          </h3>
          <div className="space-y-3">
            {topAgents.map((ag) => (
              <div key={ag.agent_id} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-zinc-200 font-medium truncate max-w-[150px]">{ag.name}</span>
                  <span className="font-mono text-zinc-400">
                    {tr(`${ag.runs}次`, `${ag.runs} runs`)} ·{" "}
                    <span className="text-zinc-500">{Math.round(ag.avg_latency_ms)}ms</span>
                  </span>
                </div>
                <div className="h-1.5 bg-zinc-950 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-500/85 rounded-full"
                    style={{ width: `${Math.max(6, Math.round((ag.runs / maxAgentRuns) * 100))}%` }}
                  />
                </div>
              </div>
            ))}
            {topAgents.length === 0 && (
              <div className="text-xs text-zinc-500 text-center py-6">{tr("暂无调用记录", "No run records yet")}</div>
            )}
          </div>
        </div>

        {/* Model Usage */}
        <div className="lg:col-span-4 bg-zinc-900/70 border border-zinc-800/90 rounded-2xl p-5 space-y-3.5">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Cpu className="w-4 h-4 text-emerald-400" /> {tr("模型调用与消耗分布", "Model Usage & Cost")}
          </h3>
          <div className="space-y-3">
            {modelUsage.map((m) => {
              const mtype = m.model_type || "chat";
              const typePill =
                mtype === "embedding"
                  ? "bg-sky-500/15 text-sky-300 border-sky-500/30"
                  : mtype === "rerank"
                    ? "bg-violet-500/15 text-violet-300 border-violet-500/30"
                    : "bg-indigo-500/15 text-indigo-300 border-indigo-500/30";
              return (
                <div key={m.model_name} className="space-y-1">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className={`text-[9px] px-1.5 py-0.5 rounded border font-mono uppercase shrink-0 ${typePill}`}>
                        {mtype === "embedding" ? "Emb" : mtype === "rerank" ? "Rerank" : "Chat"}
                      </span>
                      <span className="font-mono text-zinc-200 truncate max-w-[130px]" title={m.model_name}>
                        {m.model_name}
                      </span>
                    </div>
                    <span className="font-mono text-emerald-400 shrink-0">
                      {tr(`${m.requests}次`, `${m.requests} req`)} · ${m.cost_usd.toFixed(5)}
                    </span>
                  </div>
                  <div className="h-1.5 bg-zinc-950 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        mtype === "embedding"
                          ? "bg-sky-500/85"
                          : mtype === "rerank"
                            ? "bg-violet-500/85"
                            : "bg-emerald-500/85"
                      }`}
                      style={{ width: `${Math.max(6, Math.round((m.requests / maxModelReqs) * 100))}%` }}
                    />
                  </div>
                </div>
              );
            })}
            {modelUsage.length === 0 && (
              <div className="text-xs text-zinc-500 text-center py-6">{tr("暂无模型计费流水", "No model usage records yet")}</div>
            )}
          </div>
        </div>

        {/* Recent Traces Stream */}
        <div className="lg:col-span-4 bg-zinc-900/70 border border-zinc-800/90 rounded-2xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-violet-400" /> {tr("最近执行动态", "Recent Executions")}
            </h3>
            <button onClick={() => onNavigate("traces")} className="text-[11px] text-indigo-400 hover:text-indigo-300">
              {tr("查看全部 →", "View All →")}
            </button>
          </div>
          <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
            {recentTraces.map((t) => (
              <div
                key={t.id}
                onClick={() => onInspectTrace(t.id)}
                className="cursor-pointer bg-zinc-950/70 hover:bg-zinc-900 border border-zinc-800/80 hover:border-indigo-500/40 rounded-xl p-2.5 transition"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1.5 font-medium text-zinc-200 truncate">
                    {t.status === "ok" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    )}
                    <span className="truncate">{t.name}</span>
                  </span>
                  <span className="text-[10px] font-mono text-zinc-500 shrink-0">{t.latency_ms ?? 0}ms</span>
                </div>
                <div className="text-[11px] text-zinc-500 truncate mt-1">{t.input_preview || "(empty)"}</div>
              </div>
            ))}
            {recentTraces.length === 0 && (
              <div className="text-xs text-zinc-500 text-center py-6">
                {tr("去「对话工作台」发起首次对话即可看到实时动态", "Start your first run in Chat Workbench to see live activity")}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
