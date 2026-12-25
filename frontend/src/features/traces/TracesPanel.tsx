import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Code2,
  Coins,
  Eye,
  GitBranch,
  GitCompare,
  Layers,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Wrench,
  XCircle,
} from "lucide-react";
import { Modal } from "../../components/Modal";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";

interface TracesPanelProps {
  tenantId: string;
  initialTraceId?: string | null;
}

interface SpanNode {
  id: string;
  parent_span_id: string | null;
  span_type: string;
  name: string;
  status: string;
  model_name?: string | null;
  input_payload?: any;
  output_payload?: any;
  has_offloaded_payload?: boolean;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  latency_ms?: number | null;
  error_detail?: any;
  attributes?: Record<string, any>;
  started_at: string;
  ended_at?: string | null;
  children: SpanNode[];
  depth: number;
}

const SPAN_STYLE: Record<string, { bar: string; badge: string; icon: React.ReactNode; label: string }> = {
  agent_loop: {
    bar: "bg-violet-500/80",
    badge: "bg-violet-500/15 text-violet-300 border-violet-500/30",
    icon: <Layers className="w-3.5 h-3.5 text-violet-400" />,
    label: "LOOP",
  },
  llm_generation: {
    bar: "bg-indigo-500/85",
    badge: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
    icon: <Brain className="w-3.5 h-3.5 text-indigo-400" />,
    label: "LLM",
  },
  tool_call: {
    bar: "bg-amber-500/85",
    badge: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    icon: <Wrench className="w-3.5 h-3.5 text-amber-400" />,
    label: "TOOL",
  },
  mcp_call: {
    bar: "bg-orange-500/85",
    badge: "bg-orange-500/15 text-orange-300 border-orange-500/30",
    icon: <Wrench className="w-3.5 h-3.5 text-orange-400" />,
    label: "MCP",
  },
  skill_load: {
    bar: "bg-emerald-500/85",
    badge: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    icon: <Sparkles className="w-3.5 h-3.5 text-emerald-400" />,
    label: "SKILL",
  },
  subagent: {
    bar: "bg-pink-500/85",
    badge: "bg-pink-500/15 text-pink-300 border-pink-500/30",
    icon: <GitBranch className="w-3.5 h-3.5 text-pink-400" />,
    label: "SUBAGENT",
  },
  human_approval: {
    bar: "bg-amber-400/90",
    badge: "bg-amber-500/20 text-amber-300 border-amber-500/40",
    icon: <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />,
    label: "APPROVAL",
  },
  knowledge_retrieval: {
    bar: "bg-sky-500/85",
    badge: "bg-sky-500/15 text-sky-300 border-sky-500/30",
    icon: <BookOpen className="w-3.5 h-3.5 text-sky-400" />,
    label: "RAG",
  },
};

function buildSpanTree(spans: any[], collapsedIds: Record<string, boolean> = {}): SpanNode[] {
  const map = new Map<string, SpanNode>();
  spans.forEach((s) => map.set(s.id, { ...s, children: [], depth: 0 }));

  const roots: SpanNode[] = [];
  map.forEach((node) => {
    if (node.parent_span_id && map.has(node.parent_span_id)) {
      map.get(node.parent_span_id)!.children.push(node);
    } else {
      roots.push(node);
    }
  });

  const flat: SpanNode[] = [];
  function walk(nodes: SpanNode[], depth: number) {
    for (const n of nodes) {
      n.depth = depth;
      flat.push(n);
      if (!collapsedIds[n.id]) {
        walk(n.children, depth + 1);
      }
    }
  }
  walk(roots, 0);
  return flat;
}

const ROLE_BADGE_STYLE: Record<string, string> = {
  system: "bg-violet-500/15 text-violet-300 border border-violet-500/30",
  user: "bg-sky-500/15 text-sky-300 border border-sky-500/30",
  assistant: "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30",
  tool: "bg-amber-500/15 text-amber-300 border border-amber-500/30",
};

function formatTime(iso?: string | null, dateLocale = "zh-CN"): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(dateLocale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function FormattedPayloadCard({
  title,
  payload,
  accent,
  fallbackText,
  fallbackLabel,
}: {
  title: string;
  payload: any;
  accent: string;
  fallbackText?: string | null;
  fallbackLabel?: string;
}) {
  const isEmpty =
    payload === null ||
    payload === undefined ||
    payload === "" ||
    (typeof payload === "object" && !Array.isArray(payload) && Object.keys(payload).length === 0);

  if (isEmpty) {
    if (fallbackText) {
      return (
        <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className={`text-[11px] font-semibold uppercase tracking-wider ${accent}`}>{title}</span>
            {fallbackLabel && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800/80 text-zinc-400">{fallbackLabel}</span>
            )}
          </div>
          <div className="text-xs text-zinc-200 whitespace-pre-wrap leading-relaxed">{fallbackText}</div>
        </div>
      );
    }
    return (
      <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3.5">
        <div className={`text-[11px] font-semibold uppercase tracking-wider mb-1.5 ${accent}`}>{title}</div>
        <div className="text-xs text-zinc-500 italic">No payload recorded</div>
      </div>
    );
  }

  // Pretty render chat messages array if present
  if (Array.isArray(payload.messages)) {
    return (
      <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className={`text-[11px] font-semibold uppercase tracking-wider ${accent}`}>{title}</span>
          <span className="text-[10px] font-mono text-zinc-500">{payload.messages.length} messages</span>
        </div>
        {payload.messages.map((m: any, idx: number) => {
          const role = String(m.role || "message").toLowerCase();
          const roleClass = ROLE_BADGE_STYLE[role] || "bg-zinc-800 text-zinc-300";
          const contentText =
            typeof m.content === "string"
              ? m.content
              : m.content != null
                ? JSON.stringify(m.content, null, 2)
                : "";
          return (
            <div key={idx} className="bg-zinc-900/80 border border-zinc-800 rounded-lg p-2.5 text-xs space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className={`inline-block text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded ${roleClass}`}>
                  {role}
                </span>
                {m.name && <span className="text-[10px] font-mono text-zinc-400">{m.name}</span>}
                {m.tool_call_id && (
                  <span className="text-[10px] font-mono text-zinc-500">call_id: {m.tool_call_id}</span>
                )}
              </div>
              {contentText && (
                <div className="text-zinc-200 whitespace-pre-wrap break-words leading-relaxed max-h-60 overflow-y-auto">
                  {contentText}
                </div>
              )}
              {Array.isArray(m.tool_calls) && m.tool_calls.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  {m.tool_calls.map((tc: any, tcIdx: number) => (
                    <div key={tcIdx} className="bg-zinc-950/80 border border-amber-500/30 rounded-md p-2 font-mono text-[11px]">
                      <div className="text-amber-300 font-semibold">→ {tc.name || "tool_call"}</div>
                      <pre className="text-zinc-300 whitespace-pre-wrap break-all mt-1 text-[10px]">
                        {typeof tc.args === "object" ? JSON.stringify(tc.args, null, 2) : String(tc.args ?? "")}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  // Plain string payload
  if (typeof payload === "string") {
    return (
      <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3.5 space-y-2">
        <div className={`text-[11px] font-semibold uppercase tracking-wider ${accent}`}>{title}</div>
        <div className="text-xs text-zinc-200 whitespace-pre-wrap break-words leading-relaxed">{payload}</div>
      </div>
    );
  }

  // Structured object with content and/or tool_calls (e.g. LLM output or agent_loop output)
  if (typeof payload === "object" && !Array.isArray(payload) && ("content" in payload || "tool_calls" in payload)) {
    const extraEntries = Object.entries(payload).filter(([k]) => k !== "content" && k !== "tool_calls");
    return (
      <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3.5 space-y-2.5">
        <div className={`text-[11px] font-semibold uppercase tracking-wider ${accent}`}>{title}</div>
        {payload.content ? (
          <div className="text-xs text-zinc-200 whitespace-pre-wrap break-words leading-relaxed max-h-80 overflow-y-auto">
            {typeof payload.content === "string" ? payload.content : JSON.stringify(payload.content, null, 2)}
          </div>
        ) : null}
        {Array.isArray(payload.tool_calls) && payload.tool_calls.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-400">
              Tool Calls ({payload.tool_calls.length})
            </div>
            {payload.tool_calls.map((tc: any, idx: number) => (
              <div key={idx} className="bg-zinc-900/80 border border-amber-500/30 rounded-lg p-2.5 font-mono text-[11px]">
                <div className="text-amber-300 font-semibold">{tc.name || "tool_call"}</div>
                <pre className="text-zinc-300 whitespace-pre-wrap break-all mt-1 text-[10px]">
                  {typeof tc.args === "object" ? JSON.stringify(tc.args, null, 2) : String(tc.args ?? "")}
                </pre>
              </div>
            ))}
          </div>
        )}
        {extraEntries.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-1 border-t border-zinc-800/70">
            {extraEntries.map(([k, v]) => (
              <div key={k} className="bg-zinc-900/60 border border-zinc-800/70 rounded-lg px-2.5 py-1.5 text-xs">
                <div className="text-[10px] font-mono text-zinc-400">{k}</div>
                <div className="text-zinc-200 font-mono text-[11px] whitespace-pre-wrap break-all mt-0.5">
                  {typeof v === "object" ? JSON.stringify(v, null, 2) : String(v)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // Pretty key-value view
  return (
    <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3.5 space-y-2">
      <div className={`text-[11px] font-semibold uppercase tracking-wider ${accent}`}>{title}</div>
      <div className="space-y-1.5">
        {Object.entries(payload).map(([k, v]) => (
          <div key={k} className="bg-zinc-900/60 border border-zinc-800/70 rounded-lg px-2.5 py-2 text-xs">
            <div className="text-[10px] font-mono text-zinc-400 mb-0.5">{k}</div>
            <div className="text-zinc-200 font-mono whitespace-pre-wrap break-all max-h-60 overflow-y-auto">
              {typeof v === "object" ? JSON.stringify(v, null, 2) : String(v)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function AttributesGridCard({
  span,
  trace,
}: {
  span: SpanNode;
  trace: any;
}) {
  const { tr, dateLocale } = useI18n();
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [span.id]);

  const mergedEntries: [string, any][] = [];
  const seen = new Set<string>();

  const pushEntry = (key: string, val: any) => {
    if (val === undefined || val === null || val === "" || seen.has(key)) return;
    if (Array.isArray(val) && val.length === 0) return;
    seen.add(key);
    mergedEntries.push([key, val]);
  };

  Object.entries(span.attributes || {}).forEach(([k, v]) => pushEntry(k, v));
  Object.entries(trace?.metadata || {}).forEach(([k, v]) => pushEntry(k, v));

  pushEntry("span.type", span.span_type);
  pushEntry("span.status", span.status);
  pushEntry("span.started_at", formatTime(span.started_at, dateLocale));
  pushEntry("span.ended_at", formatTime(span.ended_at, dateLocale));
  if (span.parent_span_id) pushEntry("span.parent_id", span.parent_span_id);
  if (trace?.id) pushEntry("trace.id", trace.id);
  if (trace?.harness_type) pushEntry("harness.type", trace.harness_type);
  if (trace?.thread_id) pushEntry("thread.id", trace.thread_id);
  if (trace?.agent_version_id) pushEntry("agent.version_id", trace.agent_version_id);

  const COLLAPSE_LIMIT = 6;
  const hasMore = mergedEntries.length > COLLAPSE_LIMIT;
  const visibleEntries = expanded || !hasMore ? mergedEntries : mergedEntries.slice(0, COLLAPSE_LIMIT);
  const hiddenCount = mergedEntries.length - COLLAPSE_LIMIT;

  return (
    <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3.5 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-violet-400">
          Metadata & Attributes
        </span>
        <div className="flex items-center gap-2">
          <span className="text-[10px] font-mono text-zinc-500">{mergedEntries.length} fields</span>
          {hasMore && (
            <button
              type="button"
              onClick={() => setExpanded((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-400 hover:text-indigo-300 transition"
            >
              {expanded ? (
                <>
                  <ChevronDown className="w-3 h-3" /> {tr("收起", "Collapse")}
                </>
              ) : (
                <>
                  <ChevronRight className="w-3 h-3" /> {tr(`展开全部 (+${hiddenCount})`, `Show all (+${hiddenCount})`)}
                </>
              )}
            </button>
          )}
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        {visibleEntries.map(([k, v]) => (
          <div key={k} className="bg-zinc-900/60 border border-zinc-800/70 rounded-lg px-2.5 py-1.5 text-xs">
            <div className="text-[10px] font-mono text-zinc-400 truncate" title={k}>{k}</div>
            {Array.isArray(v) ? (
              <div className="flex flex-wrap gap-1 mt-1">
                {v.map((item, i) => (
                  <span
                    key={i}
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-800/90 text-zinc-200 border border-zinc-700/70"
                  >
                    {typeof item === "object" ? JSON.stringify(item) : String(item)}
                  </span>
                ))}
              </div>
            ) : (
              <div className="text-zinc-200 font-mono text-[11px] break-all mt-0.5">
                {typeof v === "object" ? JSON.stringify(v) : String(v)}
              </div>
            )}
          </div>
        ))}
      </div>
      {hasMore && !expanded && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="w-full py-1.5 rounded-lg bg-zinc-900/70 hover:bg-zinc-800/70 border border-zinc-800/80 text-[11px] text-zinc-400 hover:text-zinc-200 transition"
        >
          {tr(`展开其余 ${hiddenCount} 项属性`, `Show ${hiddenCount} more fields`)}
        </button>
      )}
    </div>
  );
}

export function TracesPanel({ tenantId, initialTraceId }: TracesPanelProps) {
  const { tr } = useI18n();
  const [traces, setTraces] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [selectedDetail, setSelectedDetail] = useState<any>(null);
  const [selectedSpan, setSelectedSpan] = useState<SpanNode | null>(null);
  const [inspectorTab, setInspectorTab] = useState<"preview" | "json">("preview");
  const [collapsedIds, setCollapsedIds] = useState<Record<string, boolean>>({});
  const [offloadedData, setOffloadedData] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  // Version Compare Modal
  const [showCompare, setShowCompare] = useState(false);
  const [cmpAgents, setCmpAgents] = useState<any[]>([]);
  const [cmpAgentId, setCmpAgentId] = useState("");
  const [cmpVersions, setCmpVersions] = useState<any[]>([]);
  const [cmpV1, setCmpV1] = useState("");
  const [cmpV2, setCmpV2] = useState("");
  const [cmpResult, setCmpResult] = useState<any>(null);

  async function openCompareModal() {
    setShowCompare(true);
    setCmpResult(null);
    const res = await apiFetch("/agents");
    const items = res.items || [];
    setCmpAgents(items);
    if (items.length > 0) {
      await handleCompareAgentChange(items[0].id);
    }
  }

  async function handleCompareAgentChange(agentId: string) {
    setCmpAgentId(agentId);
    setCmpResult(null);
    const vRes = await apiFetch(`/agents/${agentId}/versions`);
    const vItems = vRes.items || [];
    setCmpVersions(vItems);
    setCmpV1(vItems[0]?.id || "");
    setCmpV2(vItems[1]?.id || vItems[0]?.id || "");
  }

  async function runCompare() {
    if (!cmpAgentId || !cmpV1 || !cmpV2) return;
    const res = await apiFetch(`/traces/compare?agent_id=${cmpAgentId}&v1=${cmpV1}&v2=${cmpV2}`);
    setCmpResult(res);
  }

  async function loadTraces() {
    if (!tenantId) return;
    setLoading(true);
    try {
      const qs = statusFilter ? `?status=${statusFilter}` : "";
      const res = await apiFetch(`/traces${qs}`);
      const items = res.items || [];
      setTraces(items);
      if (initialTraceId) {
        await selectTrace(initialTraceId);
      } else if (items.length > 0 && !selectedDetail) {
        await selectTrace(items[0].id);
      }
    } finally {
      setLoading(false);
    }
  }

  async function selectTrace(traceId: string) {
    setOffloadedData(null);
    const detail = await apiFetch(`/traces/${traceId}`);
    setSelectedDetail(detail);
    const flat = buildSpanTree(detail.spans || []);
    setSelectedSpan(flat[0] || null);
  }

  useEffect(() => {
    setSelectedDetail(null);
    setSelectedSpan(null);
    loadTraces();
  }, [tenantId, statusFilter, initialTraceId]);

  const filteredTraces = useMemo(() => {
    if (!search.trim()) return traces;
    const q = search.toLowerCase();
    return traces.filter(
      (t) =>
        t.name?.toLowerCase().includes(q) ||
        t.input_preview?.toLowerCase().includes(q) ||
        t.id?.toLowerCase().includes(q),
    );
  }, [traces, search]);

  const flatSpans = useMemo(
    () => buildSpanTree(selectedDetail?.spans || [], collapsedIds),
    [selectedDetail, collapsedIds],
  );

  // Compute waterfall timing scale
  const timelineMeta = useMemo(() => {
    if (!selectedDetail?.trace) return { startMs: 0, totalMs: 100 };
    const startMs = new Date(selectedDetail.trace.started_at).getTime();
    const totalMs = Math.max(
      selectedDetail.trace.latency_ms || 0,
      ...flatSpans.map((s) => s.latency_ms || 0),
      100,
    );
    return { startMs, totalMs };
  }, [selectedDetail, flatSpans]);

  async function loadOffloadedPayload() {
    if (!selectedDetail?.trace || !selectedSpan) return;
    const data = await apiFetch(`/traces/${selectedDetail.trace.id}/spans/${selectedSpan.id}/payload`);
    setOffloadedData(data);
  }

  return (
    <div className="h-[calc(100vh-4.5rem)] flex flex-col gap-4">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100 flex items-center gap-2">
            <Activity className="w-5 h-5 text-indigo-400" /> {tr("Trace 链式观测台", "Trace Explorer")}
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            {tr(
              "类 Langfuse 调用链树形视图 · 时间轴瀑布流 · Token 与精确成本透视",
              "Langfuse-style call tree · Waterfall timeline · Token usage & cost attribution",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-2.5" />
            <input
              className="bg-zinc-900 border border-zinc-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-zinc-100 w-52 focus:outline-none focus:border-indigo-500"
              placeholder={tr("搜索 Trace 名称 / 输入...", "Search trace name or input...")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <select
            className="bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-300"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">{tr("全部状态", "All Statuses")}</option>
            <option value="ok">{tr("成功 (ok)", "Success (ok)")}</option>
            <option value="error">{tr("异常 (error)", "Error (error)")}</option>
          </select>
          <button
            onClick={openCompareModal}
            className="flex items-center gap-1.5 bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-xs px-3 py-1.5 rounded-lg text-indigo-300"
          >
            <GitCompare className="w-3.5 h-3.5" /> {tr("版本对比", "Compare Versions")}
          </button>
          <button
            onClick={loadTraces}
            className="flex items-center gap-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs px-3 py-1.5 rounded-lg text-zinc-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> {tr("刷新", "Refresh")}
          </button>
        </div>
      </div>

      {/* 3-Pane Langfuse Workbench */}
      <div className="flex-1 grid grid-cols-12 gap-3 min-h-0">
        {/* Pane 1: Trace List (3 cols) */}
        <div className="col-span-12 lg:col-span-3 bg-zinc-900/60 border border-zinc-800/80 rounded-2xl flex flex-col min-h-0 overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-zinc-800/80 text-[11px] font-medium text-zinc-400 flex justify-between">
            <span>TRACES ({filteredTraces.length})</span>
            <span>{tr("最新优先", "Newest first")}</span>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/60">
            {filteredTraces.map((t) => {
              const active = selectedDetail?.trace?.id === t.id;
              return (
                <div
                  key={t.id}
                  onClick={() => selectTrace(t.id)}
                  className={`p-3 cursor-pointer transition ${
                    active ? "bg-indigo-500/10 border-l-2 border-l-indigo-400" : "hover:bg-zinc-800/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-zinc-100 truncate flex items-center gap-1.5">
                      {t.status === "ok" ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                      )}
                      <span className="truncate">{t.name}</span>
                    </span>
                    <span className="text-[10px] font-mono text-zinc-400 shrink-0">{t.latency_ms ?? 0}ms</span>
                  </div>
                  <div className="text-[11px] text-zinc-400 truncate mt-1">{t.input_preview || "(empty)"}</div>
                  <div className="flex items-center gap-2 mt-2 text-[10px] text-zinc-500 font-mono">
                    <span>
                      {t.total_input_tokens}→{t.total_output_tokens} tok
                    </span>
                    <span>·</span>
                    <span className="text-emerald-400/90">${Number(t.total_cost_usd || 0).toFixed(6)}</span>
                  </div>
                </div>
              );
            })}
            {filteredTraces.length === 0 && (
              <div className="p-8 text-center text-xs text-zinc-500">
                {tr("暂无 Trace，去「对话工作台」发一条消息即可生成。", "No traces yet. Send a message in Chat Workbench to generate one.")}
              </div>
            )}
          </div>
        </div>

        {/* Pane 2: Call Chain Tree + Waterfall Timeline (4 cols) */}
        <div className="col-span-12 lg:col-span-4 bg-zinc-900/60 border border-zinc-800/80 rounded-2xl flex flex-col min-h-0 overflow-hidden">
          {selectedDetail?.trace ? (
            <>
              <div className="px-4 py-3 border-b border-zinc-800/80 bg-zinc-950/40">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-zinc-100 truncate">{selectedDetail.trace.name}</span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                    {selectedDetail.trace.harness_type}
                  </span>
                </div>
                <div className="flex items-center gap-3 mt-1.5 text-[11px] text-zinc-400 font-mono">
                  <span className="flex items-center gap-1">
                    <Clock className="w-3 h-3" /> {selectedDetail.trace.latency_ms ?? 0}ms
                  </span>
                  <span>{selectedDetail.trace.total_input_tokens + selectedDetail.trace.total_output_tokens} tok</span>
                  <span className="text-emerald-400">${Number(selectedDetail.trace.total_cost_usd || 0).toFixed(6)}</span>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
                {flatSpans.map((span, idx) => {
                  const st = SPAN_STYLE[span.span_type] || SPAN_STYLE.tool_call;
                  const isSel = selectedSpan?.id === span.id;
                  const dur = Math.max(span.latency_ms || 12, 8);
                  const rawOffset = Math.max(0, new Date(span.started_at).getTime() - timelineMeta.startMs);
                  const offsetPct = Math.min(75, (rawOffset / timelineMeta.totalMs) * 100 || idx * 8);
                  const widthPct = Math.max(10, Math.min(100 - offsetPct, (dur / timelineMeta.totalMs) * 100));
                  const hasChildren = span.children.length > 0;
                  const isCollapsed = collapsedIds[span.id];

                  return (
                    <div
                      key={span.id}
                      onClick={() => {
                        setSelectedSpan(span);
                        setOffloadedData(null);
                      }}
                      className={`group rounded-xl p-2 cursor-pointer transition border ${
                        isSel
                          ? "bg-indigo-500/15 border-indigo-500/50"
                          : "bg-transparent border-transparent hover:bg-zinc-800/50"
                      }`}
                      style={{ marginLeft: `${span.depth * 18}px` }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {hasChildren ? (
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setCollapsedIds((p) => ({ ...p, [span.id]: !p[span.id] }));
                              }}
                              className="text-zinc-500 hover:text-zinc-200"
                            >
                              {isCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            </button>
                          ) : (
                            <span className="w-3.5 h-3.5 flex items-center justify-center text-zinc-700">└</span>
                          )}
                          {st.icon}
                          <span className="text-xs font-medium text-zinc-100 truncate">{span.name}</span>
                        </div>
                        <span className={`text-[9px] font-semibold px-1.5 py-0.5 rounded border shrink-0 ${st.badge}`}>
                          {st.label}
                        </span>
                      </div>

                      {/* Waterfall Gantt Bar */}
                      <div className="mt-2 flex items-center gap-2">
                        <div className="flex-1 h-2 bg-zinc-950 rounded-full overflow-hidden relative border border-zinc-800/80">
                          <div
                            className={`h-full rounded-full ${st.bar}`}
                            style={{ marginLeft: `${offsetPct}%`, width: `${widthPct}%` }}
                          />
                        </div>
                        <span className="text-[10px] font-mono text-zinc-400 w-12 text-right shrink-0">
                          {span.latency_ms ?? 0}ms
                        </span>
                      </div>
                    </div>
                  );
                })}
                {flatSpans.length === 0 && (
                  <div className="text-xs text-zinc-500 text-center py-8">{tr("该 Trace 暂无 Span 节点", "No spans in this trace")}</div>
                )}
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-xs text-zinc-500">
              {tr("选择左侧 Trace 查看调用链", "Select a trace on the left to inspect its call chain")}
            </div>
          )}
        </div>

        {/* Pane 3: Span Inspector (5 cols) */}
        <div className="col-span-12 lg:col-span-5 bg-zinc-900/60 border border-zinc-800/80 rounded-2xl flex flex-col min-h-0 overflow-hidden">
          {selectedSpan ? (
            <>
              {/* Inspector Header */}
              <div className="px-4 py-3 border-b border-zinc-800/80 bg-zinc-950/40 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-white truncate">{selectedSpan.name}</div>
                  <div className="text-[10px] font-mono text-zinc-500 mt-0.5">span_id: {selectedSpan.id}</div>
                </div>
                <div className="flex bg-zinc-900 border border-zinc-800 rounded-lg p-0.5 text-[11px]">
                  <button
                    onClick={() => setInspectorTab("preview")}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-md transition ${
                      inspectorTab === "preview" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Eye className="w-3 h-3" /> Preview
                  </button>
                  <button
                    onClick={() => setInspectorTab("json")}
                    className={`flex items-center gap-1 px-2.5 py-1 rounded-md transition ${
                      inspectorTab === "json" ? "bg-indigo-600 text-white" : "text-zinc-400 hover:text-zinc-200"
                    }`}
                  >
                    <Code2 className="w-3 h-3" /> Raw JSON
                  </button>
                </div>
              </div>

              {/* Metrics Strip */}
              <div className="grid grid-cols-4 gap-2 px-4 py-2.5 border-b border-zinc-800/60 bg-zinc-950/20 text-[11px]">
                <div className="bg-zinc-950/60 border border-zinc-800/70 rounded-lg px-2.5 py-1.5">
                  <div className="text-zinc-500 text-[10px]">{tr("延迟", "Latency")}</div>
                  <div className="font-mono text-zinc-100 font-medium">{selectedSpan.latency_ms ?? 0} ms</div>
                </div>
                <div className="bg-zinc-950/60 border border-zinc-800/70 rounded-lg px-2.5 py-1.5">
                  <div className="text-zinc-500 text-[10px]">Tokens (In/Out)</div>
                  <div className="font-mono text-zinc-100 font-medium">
                    {selectedSpan.input_tokens} / {selectedSpan.output_tokens}
                  </div>
                </div>
                <div className="bg-zinc-950/60 border border-zinc-800/70 rounded-lg px-2.5 py-1.5">
                  <div className="text-zinc-500 text-[10px] flex items-center gap-1">
                    <Coins className="w-2.5 h-2.5" /> {tr("费用", "Cost")}
                  </div>
                  <div className="font-mono text-emerald-400 font-medium">${Number(selectedSpan.cost_usd || 0).toFixed(6)}</div>
                </div>
                <div className="bg-zinc-950/60 border border-zinc-800/70 rounded-lg px-2.5 py-1.5">
                  <div className="text-zinc-500 text-[10px]">{tr("模型 / 类型", "Model / Type")}</div>
                  <div className="font-mono text-indigo-300 font-medium truncate">
                    {selectedSpan.model_name || selectedSpan.span_type}
                  </div>
                </div>
              </div>

              {/* Inspector Body */}
              <div className="flex-1 overflow-y-auto p-4 space-y-3">
                {selectedSpan.has_offloaded_payload && !offloadedData && (
                  <button
                    onClick={loadOffloadedPayload}
                    className="w-full text-xs bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-indigo-300 py-2 rounded-xl"
                  >
                    {tr(
                      "该 Span Payload 超过 64KB 已卸载至对象存储，点击加载完整内容",
                      "Payload exceeded 64KB and was offloaded to object storage — click to load full content",
                    )}
                  </button>
                )}

                {inspectorTab === "preview" ? (
                  <>
                    <FormattedPayloadCard
                      title="Input"
                      payload={offloadedData?.input ?? selectedSpan.input_payload}
                      accent="text-sky-400"
                      fallbackText={!selectedSpan.parent_span_id ? selectedDetail?.trace?.input_preview : null}
                      fallbackLabel={tr("来自 Trace 输入摘要", "From Trace input preview")}
                    />
                    <FormattedPayloadCard
                      title="Output"
                      payload={offloadedData?.output ?? selectedSpan.output_payload}
                      accent="text-emerald-400"
                    />
                    {selectedSpan.error_detail && (
                      <FormattedPayloadCard
                        title="Error Detail"
                        payload={selectedSpan.error_detail}
                        accent="text-rose-400"
                      />
                    )}
                    <AttributesGridCard span={selectedSpan} trace={selectedDetail?.trace} />
                  </>
                ) : (
                  <pre className="bg-zinc-950 border border-zinc-800 rounded-xl p-3.5 text-[11px] font-mono text-zinc-300 overflow-x-auto leading-relaxed">
                    {JSON.stringify(
                      {
                        ...selectedSpan,
                        ...(offloadedData ? { offloaded: offloadedData } : {}),
                        children: undefined,
                      },
                      null,
                      2,
                    )}
                  </pre>
                )}
              </div>
            </>
          ) : (
            <div className="flex-1 flex items-center justify-center text-xs text-zinc-500">
              {tr("点击中间调用链任意节点查看详细 I/O 与指标", "Select any span in the call tree to inspect I/O and metrics")}
            </div>
          )}
        </div>
      </div>

      {/* Version Compare Modal */}
      <Modal
        open={showCompare}
        title={tr("Agent 版本性能与成本对比 (v1 vs v2)", "Agent Version Comparison (v1 vs v2)")}
        subtitle={tr(
          "基于历史 Trace 自动聚合对比两个不可变发布版本的延迟、Token 与单次均价",
          "Compare latency, token volume, and average cost per run across two immutable releases",
        )}
        maxWidth="max-w-2xl"
        onClose={() => setShowCompare(false)}
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("选择 Agent", "Select Agent")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white"
                value={cmpAgentId}
                onChange={(e) => handleCompareAgentChange(e.target.value)}
              >
                {cmpAgents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("基准版本 A", "Baseline Version A")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white"
                value={cmpV1}
                onChange={(e) => setCmpV1(e.target.value)}
              >
                {cmpVersions.map((v) => (
                  <option key={v.id} value={v.id}>
                    #{v.version_number} ({v.version_label})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("对比版本 B", "Target Version B")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-white"
                value={cmpV2}
                onChange={(e) => setCmpV2(e.target.value)}
              >
                {cmpVersions.map((v) => (
                  <option key={v.id} value={v.id}>
                    #{v.version_number} ({v.version_label})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              disabled={!cmpV1 || !cmpV2}
              onClick={runCompare}
              className="bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-medium px-4 py-2 rounded-xl"
            >
              {tr("开始对比", "Compare")}
            </button>
          </div>

          {cmpResult && (
            <div className="grid grid-cols-2 gap-4 pt-2">
              {(
                [
                  { label: tr("版本 A", "Version A"), data: cmpResult.v1, accent: "border-indigo-500/40" },
                  { label: tr("版本 B", "Version B"), data: cmpResult.v2, accent: "border-emerald-500/40" },
                ] as const
              ).map((side) => (
                <div key={side.label} className={`bg-zinc-950 border ${side.accent} rounded-xl p-4 space-y-2 text-xs`}>
                  <div className="font-semibold text-white">{side.label}</div>
                  <div className="flex justify-between text-zinc-400">
                    <span>{tr("总运行次数", "Total Runs")}</span>
                    <span className="font-mono text-white">{side.data.runs}</span>
                  </div>
                  <div className="flex justify-between text-zinc-400">
                    <span>{tr("平均延迟", "Avg Latency")}</span>
                    <span className="font-mono text-white">{side.data.avg_latency_ms} ms</span>
                  </div>
                  <div className="flex justify-between text-zinc-400">
                    <span>{tr("单次平均费用", "Avg Cost / Run")}</span>
                    <span className="font-mono text-emerald-400">${side.data.avg_cost_usd}</span>
                  </div>
                  <div className="flex justify-between text-zinc-400">
                    <span>{tr("累计 Tokens", "Total Tokens")}</span>
                    <span className="font-mono text-indigo-300">
                      {side.data.total_input_tokens} / {side.data.total_output_tokens}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
