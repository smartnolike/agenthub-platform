import React, { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Loader2,
  Receipt,
  Settings2,
  ShieldCheck,
} from "lucide-react";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";

interface BillingPanelProps {
  tenantId: string;
  onInspectTrace: (traceId: string) => void;
}

export function BillingPanel({ tenantId, onInspectTrace }: BillingPanelProps) {
  const { tr } = useI18n();
  const [summary, setSummary] = useState<any>(null);
  const [quota, setQuota] = useState<any>(null);
  const [groupBy, setGroupBy] = useState<"model" | "agent">("model");
  const [breakdown, setBreakdown] = useState<any[]>([]);
  const [ledger, setLedger] = useState<any[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerOffset, setLedgerOffset] = useState(0);
  const [ledgerPageSize, setLedgerPageSize] = useState(15);
  const [loadingLedger, setLoadingLedger] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Edit Quota Modal
  const [showQuotaModal, setShowQuotaModal] = useState(false);
  const [qBudget, setQBudget] = useState("100");
  const [qSoftRatio, setQSoftRatio] = useState("0.80");
  const [qHardLimit, setQHardLimit] = useState(true);
  const [qRpm, setQRpm] = useState(60);
  const [qConcurrent, setQConcurrent] = useState(10);
  const [qSandboxes, setQSandboxes] = useState(5);

  async function loadAll() {
    if (!tenantId) return;
    setError("");
    try {
      const [sumRes, qRes] = await Promise.all([
        apiFetch("/billing/summary"),
        apiFetch("/billing/quota"),
      ]);
      setSummary(sumRes);
      setQuota(qRes);
      setQBudget(String(qRes.monthly_budget_usd));
      setQSoftRatio(String(qRes.soft_alert_ratio));
      setQHardLimit(Boolean(qRes.hard_limit_enabled));
      setQRpm(qRes.rpm_limit);
      setQConcurrent(qRes.max_concurrent_runs);
      setQSandboxes(qRes.max_sandboxes);

      // Admin-only breakdown & ledger (gracefully fallback for member role)
      try {
        const [bRes, lRes] = await Promise.all([
          apiFetch(`/billing/breakdown?group_by=${groupBy}`),
          apiFetch(`/billing/ledger?limit=${ledgerPageSize}&offset=${ledgerOffset}`),
        ]);
        setBreakdown(bRes.items || []);
        setLedger(lRes.items || []);
        setLedgerTotal(Number(lRes.total ?? (lRes.items || []).length));
      } catch {
        setBreakdown([]);
        setLedger([]);
        setLedgerTotal(0);
      }
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function loadLedgerPage(nextOffset: number, nextLimit: number = ledgerPageSize) {
    if (!tenantId) return;
    setLoadingLedger(true);
    try {
      const lRes = await apiFetch(`/billing/ledger?limit=${nextLimit}&offset=${nextOffset}`);
      setLedger(lRes.items || []);
      setLedgerTotal(Number(lRes.total ?? (lRes.items || []).length));
      setLedgerOffset(nextOffset);
      setLedgerPageSize(nextLimit);
    } catch {
      // ignore for non-admin
    } finally {
      setLoadingLedger(false);
    }
  }

  useEffect(() => {
    setLedgerOffset(0);
  }, [tenantId]);

  useEffect(() => {
    loadAll();
  }, [tenantId, groupBy]);

  async function handleSaveQuota(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await apiFetch("/billing/quota", {
        method: "PUT",
        body: JSON.stringify({
          monthly_budget_usd: Number(qBudget),
          soft_alert_ratio: Number(qSoftRatio),
          hard_limit_enabled: qHardLimit,
          rpm_limit: Number(qRpm),
          max_concurrent_runs: Number(qConcurrent),
          max_sandboxes: Number(qSandboxes),
        }),
      });
      setShowQuotaModal(false);
      setNotice(tr("租户配额与熔断策略已更新", "Tenant quota and circuit-breaker policy updated"));
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    }
  }

  const ratio = summary?.utilization_ratio || 0;
  const pct = Math.min(100, Math.round(ratio * 100));
  const softRatio = quota?.soft_alert_ratio ?? 0.8;
  const barColor =
    ratio >= 1
      ? "bg-rose-500"
      : ratio >= softRatio
      ? "bg-amber-500"
      : "bg-emerald-500";

  const maxCost = Math.max(...breakdown.map((b) => Number(b.total_cost_usd || 0)), 0.00001);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white flex items-center gap-2">
            <CreditCard className="w-5 h-5 text-emerald-400" /> {tr("配额与计费中心", "Quotas & Billing")}
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            {tr(
              "Redis 实时限流与月度预算硬熔断 · PostgreSQL 不可变账单流水与多维成本分账",
              "Real-time Redis rate limiting & monthly budget caps · Immutable PostgreSQL ledger & cost attribution",
            )}
          </p>
        </div>
        <button
          onClick={() => setShowQuotaModal(true)}
          className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-xl transition"
        >
          <Settings2 className="w-3.5 h-3.5" /> {tr("配置配额策略", "Configure Quotas")}
        </button>
      </div>

      <Toast message={notice} type="success" onClose={() => setNotice("")} />
      {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

      {/* Top KPI Cards + Budget Progress */}
      {summary && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="md:col-span-2 bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs text-zinc-400">
                {tr(`当月已用费用 / 月度预算（${summary.month}）`, `Monthly Spend / Budget (${summary.month})`)}
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-zinc-950 border border-zinc-800 text-zinc-300">
                {quota?.hard_limit_enabled ? (
                  <>
                    <ShieldCheck className="w-3 h-3 text-emerald-400" /> {tr("硬熔断已开启", "Hard Limit On")}
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3 h-3 text-amber-400" /> {tr("仅告警不熔断", "Soft Alert Only")}
                  </>
                )}
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <div className="text-2xl font-semibold font-mono text-white">
                ${Number(summary.total_cost_usd || 0).toFixed(4)}
                <span className="text-sm text-zinc-500 font-normal"> / ${summary.monthly_budget_usd}</span>
              </div>
              <span className="text-xs font-mono text-zinc-400">{pct}%</span>
            </div>
            <div className="h-2 bg-zinc-950 rounded-full overflow-hidden border border-zinc-800">
              <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />
            </div>
            {quota && (
              <div className="flex flex-wrap gap-3 text-[11px] text-zinc-500 pt-1">
                <span>
                  {tr("RPM 上限:", "RPM Limit:")} <strong className="text-zinc-300">{quota.rpm_limit}/min</strong>
                </span>
                <span>
                  {tr("最大并发 Run:", "Max Concurrent Runs:")} <strong className="text-zinc-300">{quota.max_concurrent_runs}</strong>
                </span>
                <span>
                  {tr("最大 Sandbox:", "Max Sandboxes:")} <strong className="text-zinc-300">{quota.max_sandboxes}</strong>
                </span>
              </div>
            )}
          </div>

          <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5 flex flex-col justify-between">
            <div className="text-xs text-zinc-400">{tr("总调用次数", "Total Requests")}</div>
            <div className="text-3xl font-semibold font-mono text-white mt-2">{summary.total_requests}</div>
            <div className="text-[11px] text-zinc-500 mt-2">
              {tr("覆盖对话 LLM / Embedding / Rerank 实时计量", "Metered across Chat LLM, Embedding & Rerank calls")}
            </div>
          </div>

          <div className="bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5 flex flex-col justify-between">
            <div className="text-xs text-zinc-400">{tr("累计 Token (In / Out)", "Total Tokens (In / Out)")}</div>
            <div className="text-xl font-semibold font-mono text-indigo-300 mt-2">
              {Number(summary.total_input_tokens || 0).toLocaleString()}
              <span className="text-zinc-600"> / </span>
              {Number(summary.total_output_tokens || 0).toLocaleString()}
            </div>
            <div className="text-[11px] text-zinc-500 mt-2">
              {tr("自动按模型单价核算成本", "Automatically priced by model token rates")}
            </div>
          </div>
        </div>
      )}

      {/* Breakdown & Ledger */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Cost Breakdown (5 cols) */}
        <div className="lg:col-span-5 bg-zinc-900/70 border border-zinc-800 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-indigo-400" /> {tr("成本分账聚合", "Cost Attribution")}
            </h3>
            <div className="flex bg-zinc-950 border border-zinc-800 rounded-lg p-0.5 text-[11px]">
              <button
                onClick={() => setGroupBy("model")}
                className={`px-2.5 py-1 rounded-md transition ${groupBy === "model" ? "bg-indigo-600 text-white" : "text-zinc-400"}`}
              >
                {tr("按模型", "By Model")}
              </button>
              <button
                onClick={() => setGroupBy("agent")}
                className={`px-2.5 py-1 rounded-md transition ${groupBy === "agent" ? "bg-indigo-600 text-white" : "text-zinc-400"}`}
              >
                {tr("按 Agent", "By Agent")}
              </button>
            </div>
          </div>

          <div className="space-y-3">
            {breakdown.map((item) => {
              const w = Math.max(4, Math.round((Number(item.total_cost_usd || 0) / maxCost) * 100));
              const mtype = item.model_type;
              const pillCls =
                mtype === "embedding"
                  ? "bg-sky-500/15 text-sky-300 border-sky-500/30"
                  : mtype === "rerank"
                    ? "bg-violet-500/15 text-violet-300 border-violet-500/30"
                    : "bg-indigo-500/15 text-indigo-300 border-indigo-500/30";
              return (
                <div key={item.key} className="space-y-1">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {mtype && (
                        <span className={`text-[9px] px-1.5 py-0.5 rounded border font-mono uppercase shrink-0 ${pillCls}`}>
                          {mtype === "embedding" ? "Emb" : mtype === "rerank" ? "Rerank" : "Chat"}
                        </span>
                      )}
                      <span className="font-mono text-zinc-200 truncate max-w-[160px]" title={item.key}>
                        {item.label || item.key}
                      </span>
                    </div>
                    <span className="font-mono text-emerald-400 shrink-0">
                      ${Number(item.total_cost_usd || 0).toFixed(5)}{" "}
                      <span className="text-zinc-500">({tr(`${item.requests}次`, `${item.requests} req`)})</span>
                    </span>
                  </div>
                  <div className="h-1.5 bg-zinc-950 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        mtype === "embedding"
                          ? "bg-sky-500/80"
                          : mtype === "rerank"
                            ? "bg-violet-500/80"
                            : "bg-indigo-500/80"
                      }`}
                      style={{ width: `${w}%` }}
                    />
                  </div>
                </div>
              );
            })}
            {breakdown.length === 0 && (
              <div className="text-xs text-zinc-500 text-center py-8">
                {tr("暂无分账统计数据（需 tenant_admin 权限）", "No breakdown data yet (requires tenant_admin role)")}
              </div>
            )}
          </div>
        </div>

        {/* Immutable Ledger (7 cols) */}
        <div className="lg:col-span-7 bg-zinc-900/70 border border-zinc-800 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-zinc-100 flex items-center gap-2">
              <Receipt className="w-4 h-4 text-amber-400" /> {tr("不可变账单流水", "Immutable Usage Ledger")}
              <span className="text-[11px] font-mono font-normal text-zinc-400">
                ({tr(`共 ${ledgerTotal} 条`, `${ledgerTotal} total`)})
              </span>
            </h3>
            <div className="flex items-center gap-2 text-[11px] text-zinc-400">
              <span>{tr("每页", "Rows")}</span>
              <select
                className="bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 text-[11px] text-zinc-200 focus:outline-none focus:border-indigo-500"
                value={ledgerPageSize}
                onChange={(e) => loadLedgerPage(0, Number(e.target.value))}
              >
                {[10, 15, 30, 50].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left text-xs">
              <thead className="bg-zinc-950/70 text-zinc-400 border-b border-zinc-800">
                <tr>
                  <th className="px-4 py-2.5">{tr("模型", "Model")}</th>
                  <th className="px-4 py-2.5">Tokens (In/Out)</th>
                  <th className="px-4 py-2.5">{tr("费用 (USD)", "Cost (USD)")}</th>
                  <th className="px-4 py-2.5 text-right">{tr("链路追踪", "Trace")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/60">
                {loadingLedger ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-zinc-400">
                      <span className="inline-flex items-center gap-2">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                        {tr("加载中...", "Loading...")}
                      </span>
                    </td>
                  </tr>
                ) : (
                  ledger.map((row) => {
                    const mtype = row.model_type || "chat";
                    const pillCls =
                      mtype === "embedding"
                        ? "bg-sky-500/15 text-sky-300 border-sky-500/30"
                        : mtype === "rerank"
                          ? "bg-violet-500/15 text-violet-300 border-violet-500/30"
                          : "bg-indigo-500/15 text-indigo-300 border-indigo-500/30";
                    return (
                      <tr key={row.id} className="hover:bg-zinc-800/30">
                        <td className="px-4 py-2.5 font-mono text-zinc-200">
                          <div className="flex items-center gap-1.5">
                            <span className={`text-[9px] px-1.5 py-0.5 rounded border font-mono uppercase shrink-0 ${pillCls}`}>
                              {mtype === "embedding" ? "Emb" : mtype === "rerank" ? "Rerank" : "Chat"}
                            </span>
                            <span className="truncate max-w-[180px]" title={row.model_name}>{row.model_name}</span>
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-zinc-400">
                          {row.input_tokens} / {row.output_tokens}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-emerald-400">
                          ${Number(row.total_cost_usd || 0).toFixed(6)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {row.has_trace === false ? (
                            <span className="text-[10px] text-zinc-500 font-mono">
                              {tr("知识库操作", "KB / Sync")}
                            </span>
                          ) : (
                            <button
                              onClick={() => onInspectTrace(row.trace_id)}
                              className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300"
                            >
                              <Activity className="w-3 h-3" /> Trace
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
                {!loadingLedger && ledger.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-zinc-500">
                      {tr("暂无账单流水记录", "No ledger records yet")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {ledgerTotal > ledgerPageSize && (
            <div className="px-4 py-2.5 border-t border-zinc-800 bg-zinc-950/40 flex items-center justify-between text-[11px] text-zinc-400">
              <span className="font-mono">
                {ledgerOffset + 1}–{Math.min(ledgerOffset + ledgerPageSize, ledgerTotal)} / {ledgerTotal}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={loadingLedger || ledgerOffset <= 0}
                  onClick={() => loadLedgerPage(Math.max(0, ledgerOffset - ledgerPageSize))}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs transition"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> {tr("上一页", "Prev")}
                </button>
                <span className="font-mono text-zinc-500">
                  {Math.floor(ledgerOffset / ledgerPageSize) + 1} / {Math.max(1, Math.ceil(ledgerTotal / ledgerPageSize))}
                </span>
                <button
                  type="button"
                  disabled={loadingLedger || ledgerOffset + ledgerPageSize >= ledgerTotal}
                  onClick={() => loadLedgerPage(ledgerOffset + ledgerPageSize)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs transition"
                >
                  {tr("下一页", "Next")} <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Edit Quota Modal */}
      <Modal
        open={showQuotaModal}
        title={tr("配置租户配额与熔断策略", "Configure Tenant Quota & Limits")}
        subtitle={tr(
          "修改后实时生效，Redis 限流器与月度预算守卫将立即按新策略执行",
          "Takes effect immediately for Redis rate limiters and monthly budget guards",
        )}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowQuotaModal(false);
        }}
      >
        <form onSubmit={handleSaveQuota} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {tr("月度费用预算上限 (USD)", "Monthly Budget Cap (USD)")}
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-sm text-white"
                value={qBudget}
                onChange={(e) => setQBudget(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {tr("软告警阈值 (0.0 ~ 1.0)", "Soft Alert Ratio (0.0 ~ 1.0)")}
              </label>
              <input
                type="number"
                step="0.05"
                min="0"
                max="1"
                required
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-sm text-white"
                value={qSoftRatio}
                onChange={(e) => setQSoftRatio(e.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("RPM 限流 (/分)", "RPM Limit (/min)")}</label>
              <input
                type="number"
                min="1"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-sm text-white"
                value={qRpm}
                onChange={(e) => setQRpm(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("最大并发 Run", "Max Concurrent Runs")}</label>
              <input
                type="number"
                min="1"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-sm text-white"
                value={qConcurrent}
                onChange={(e) => setQConcurrent(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("最大沙箱数", "Max Sandboxes")}</label>
              <input
                type="number"
                min="1"
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-sm text-white"
                value={qSandboxes}
                onChange={(e) => setQSandboxes(Number(e.target.value))}
              />
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-zinc-200 bg-zinc-950 border border-zinc-800 rounded-xl p-3 cursor-pointer">
            <input type="checkbox" checked={qHardLimit} onChange={(e) => setQHardLimit(e.target.checked)} />
            {tr(
              "开启月度预算硬熔断（达到 100% 预算上限时自动拦截新请求并返回 HTTP 429）",
              "Enable monthly budget hard limit (reject new runs with HTTP 429 at 100% budget)",
            )}
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowQuotaModal(false)} className="px-4 py-2 text-xs rounded-xl bg-zinc-800">
              {tr("取消", "Cancel")}
            </button>
            <button type="submit" className="px-4 py-2 text-xs font-medium rounded-xl bg-indigo-600 hover:bg-indigo-500">
              {tr("保存策略", "Save Policy")}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
