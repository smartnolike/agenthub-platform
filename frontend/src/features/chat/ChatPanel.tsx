import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Activity,
  AlertCircle,
  Bot,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  Compass,
  Copy,
  Cpu,
  Download,
  FileSearch,
  FileText,
  Image as ImageIcon,
  Lightbulb,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Paperclip,
  Pencil,
  Plus,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  User,
  Wrench,
  X,
} from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { apiFetch, apiRawFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";

function MarkdownMessage({ content }: { content: string }) {
  const { tr } = useI18n();
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  return (
    <div className="prose-agent space-y-2.5 text-sm leading-relaxed text-zinc-100">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => <h1 className="text-base font-bold text-white mt-3 mb-1">{children}</h1>,
          h2: ({ children }) => <h2 className="text-[15px] font-semibold text-white mt-3 mb-1">{children}</h2>,
          h3: ({ children }) => <h3 className="text-sm font-semibold text-zinc-100 mt-2 mb-1">{children}</h3>,
          p: ({ children }) => <p className="leading-relaxed">{children}</p>,
          ul: ({ children }) => <ul className="list-disc pl-5 space-y-1 text-zinc-200">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal pl-5 space-y-1 text-zinc-200">{children}</ol>,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-indigo-500/60 pl-3 py-0.5 text-zinc-400 italic">
              {children}
            </blockquote>
          ),
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer" className="text-indigo-400 hover:underline">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto my-2 rounded-xl border border-zinc-800">
              <table className="w-full text-left text-xs border-collapse">{children}</table>
            </div>
          ),
          thead: ({ children }) => <thead className="bg-zinc-950 text-zinc-300 border-b border-zinc-800">{children}</thead>,
          th: ({ children }) => <th className="px-3 py-2 font-semibold">{children}</th>,
          td: ({ children }) => <td className="px-3 py-2 border-t border-zinc-800/60 text-zinc-300">{children}</td>,
          code: ({ className, children, ...props }) => {
            const match = /language-(\w+)/.exec(className || "");
            const raw = String(children).replace(/\n$/, "");
            const isBlock = Boolean(match) || raw.includes("\n");
            if (!isBlock) {
              return (
                <code className="bg-zinc-950 border border-zinc-800 text-indigo-300 px-1.5 py-0.5 rounded text-xs font-mono" {...props}>
                  {children}
                </code>
              );
            }
            const lang = match?.[1] || "code";
            const isCopied = copiedCode === raw;
            return (
              <div className="my-2 rounded-xl overflow-hidden border border-zinc-800 bg-zinc-950">
                <div className="flex items-center justify-between px-3 py-1.5 bg-zinc-900/90 border-b border-zinc-800 text-[10px] text-zinc-400">
                  <span className="font-mono uppercase">{lang}</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(raw);
                      setCopiedCode(raw);
                      setTimeout(() => setCopiedCode(null), 1500);
                    }}
                    className="inline-flex items-center gap-1 hover:text-white transition"
                  >
                    {isCopied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    {isCopied ? tr("已复制", "Copied") : tr("复制", "Copy")}
                  </button>
                </div>
                <pre className="p-3 overflow-x-auto text-xs font-mono text-zinc-200 leading-relaxed">
                  <code>{raw}</code>
                </pre>
              </div>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

interface ArtifactItem {
  id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  description?: string | null;
  download_url: string;
}

interface ApprovalActionRequest {
  name: string;
  args: Record<string, any>;
  description?: string;
}

interface ApprovalReviewConfig {
  action_name: string;
  allowed_decisions: string[];
}

interface PendingApproval {
  run_id: string;
  trace_id?: string | null;
  thread_id?: string;
  assistant_message_id?: string | null;
  interrupt_id: string;
  action_requests: ApprovalActionRequest[];
  review_configs: ApprovalReviewConfig[];
}

interface ApprovalDecision {
  type: "approve" | "edit" | "reject";
  edited_action?: { name: string; args: Record<string, any> };
  message?: string;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  steps?: any[];
  artifacts?: ArtifactItem[];
  trace_id?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number };
  latency_ms?: number | null;
  streaming?: boolean;
}

interface StepSummary {
  key: string;
  kind: "skill" | "tool" | "subagent" | "approval";
  name: string;
  status: "running" | "done" | "error";
  latencyMs?: number | null;
}

function isStepError(output: any): boolean {
  if (!output) return false;
  const text =
    typeof output === "string"
      ? output
      : typeof output?.content === "string"
        ? output.content
        : "";
  return (
    text.includes("[MCP Tool Error]") ||
    text.includes("[Tool Execution Error") ||
    text.includes("validation error for")
  );
}

function summarizeSteps(
  steps: any[],
  tr: (zhText: string, enText: string) => string,
  isStreaming?: boolean,
): StepSummary[] {
  const result: StepSummary[] = [];
  const bySpanId = new Map<string, StepSummary>();

  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    if (st.type === "approval.resolved") {
      const decisions = Array.isArray(st.decisions) ? st.decisions : [];
      const actions = Array.isArray(st.action_requests) ? st.action_requests : [];
      const label = actions.map((a: any) => a.name).join(", ") || tr("工具审批", "Tool Approval");
      const allRejected = decisions.length > 0 && decisions.every((d: any) => d.type === "reject");
      const anyEdited = decisions.some((d: any) => d.type === "edit");
      const tag = allRejected
        ? tr("已拒绝", "Rejected")
        : anyEdited
          ? tr("已修改并批准", "Edited & Approved")
          : tr("已批准", "Approved");
      result.push({
        key: `approval-${i}`,
        kind: "approval",
        name: `${tag}: ${label}`,
        status: allRejected ? "error" : "done",
      });
      continue;
    }
    const name = st.tool_name || st.skill_slug || st.subagent_name || st.name || st.type;
    const kind: StepSummary["kind"] =
      st.type === "skill.loaded" || name === "load_skill" || name === "read_skill_file"
        ? "skill"
        : st.type === "subagent.spawned"
          ? "subagent"
          : "tool";

    if (st.type === "tool.started") {
      const entry: StepSummary = {
        key: st.span_id || `step-${i}-${name}`,
        kind,
        name,
        status: isStreaming ? "running" : "done",
      };
      result.push(entry);
      if (st.span_id) bySpanId.set(st.span_id, entry);
    } else if (st.type === "tool.completed") {
      const existing =
        (st.span_id ? bySpanId.get(st.span_id) : undefined) ||
        result.find((r) => r.name === name && r.status === "running");
      const nextStatus: StepSummary["status"] = isStepError(st.output) ? "error" : "done";
      if (existing) {
        existing.status = nextStatus;
        existing.latencyMs = st.latency_ms ?? existing.latencyMs;
      } else {
        result.push({
          key: st.span_id || `step-${i}-${name}`,
          kind,
          name,
          status: nextStatus,
          latencyMs: st.latency_ms ?? null,
        });
      }
    } else {
      result.push({
        key: st.span_id || `step-${i}-${name}`,
        kind,
        name,
        status: "done",
        latencyMs: st.latency_ms ?? null,
      });
    }
  }
  return result;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function ArtifactCard({ item }: { item: ArtifactItem }) {
  const { tr } = useI18n();
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const isImage = item.mime_type?.startsWith("image/");

  async function fetchBlob(): Promise<Blob> {
    const resp = await apiRawFetch(item.download_url);
    if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
    return resp.blob();
  }

  async function handleDownload() {
    setLoading(true);
    try {
      const blob = await fetchBlob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = item.filename;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setLoading(false);
    }
  }

  async function handleTogglePreview() {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
      return;
    }
    setLoading(true);
    try {
      const blob = await fetchBlob();
      setPreviewUrl(URL.createObjectURL(blob));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="bg-zinc-950/80 border border-zinc-800 rounded-xl p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300 shrink-0">
            {isImage ? <ImageIcon className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-medium text-zinc-100 truncate">{item.filename}</div>
            <div className="text-[10px] text-zinc-500 font-mono">
              {formatBytes(item.size_bytes)} · {item.mime_type}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {isImage && (
            <button
              type="button"
              disabled={loading}
              onClick={handleTogglePreview}
              className="text-[11px] px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 transition"
            >
              {previewUrl ? tr("收起", "Hide") : tr("预览", "Preview")}
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={handleDownload}
            className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium transition"
          >
            <Download className="w-3 h-3" /> {tr("下载", "Download")}
          </button>
        </div>
      </div>
      {previewUrl && (
        <img
          src={previewUrl}
          alt={item.filename}
          className="rounded-lg max-h-72 object-contain border border-zinc-800 bg-zinc-900"
        />
      )}
    </div>
  );
}

function ApprovalRequestCard({
  approval,
  submitting,
  onSubmit,
}: {
  approval: PendingApproval;
  submitting: boolean;
  onSubmit: (decisions: ApprovalDecision[]) => void;
}) {
  const { tr } = useI18n();
  const actions = approval.action_requests || [];
  const [modes, setModes] = useState<("approve" | "edit" | "reject")[]>(() => actions.map(() => "approve"));
  const [editedArgsText, setEditedArgsText] = useState<string[]>(() =>
    actions.map((a) => JSON.stringify(a.args || {}, null, 2)),
  );
  const [rejectReasons, setRejectReasons] = useState<string[]>(() => actions.map(() => ""));
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    setModes(actions.map(() => "approve"));
    setEditedArgsText(actions.map((a) => JSON.stringify(a.args || {}, null, 2)));
    setRejectReasons(actions.map(() => ""));
    setLocalError("");
  }, [approval.interrupt_id, approval.run_id, actions.length]);

  function buildAndSubmit(overrideMode?: "approve" | "reject") {
    setLocalError("");
    const decisions: ApprovalDecision[] = [];
    for (let i = 0; i < actions.length; i++) {
      const mode = overrideMode || modes[i] || "approve";
      if (mode === "approve") {
        decisions.push({ type: "approve" });
      } else if (mode === "reject") {
        decisions.push({
          type: "reject",
          ...(rejectReasons[i]?.trim() ? { message: rejectReasons[i].trim() } : {}),
        });
      } else {
        let parsed: Record<string, any>;
        try {
          parsed = JSON.parse(editedArgsText[i] || "{}");
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            throw new Error(tr("参数必须是 JSON 对象", "Arguments must be a JSON object"));
          }
        } catch (err: any) {
          setLocalError(
            tr(
              `工具「${actions[i].name}」修改后的参数不是合法 JSON：${err.message}`,
              `Edited arguments for "${actions[i].name}" are not valid JSON: ${err.message}`,
            ),
          );
          return;
        }
        decisions.push({
          type: "edit",
          edited_action: { name: actions[i].name, args: parsed },
        });
      }
    }
    onSubmit(decisions);
  }

  return (
    <div className="bg-amber-500/10 border border-amber-500/40 rounded-2xl p-4 space-y-3 shadow-lg">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-amber-300 text-xs font-semibold">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>{tr("工具执行需要人工审批后继续", "Human Approval Required to Continue")}</span>
          <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/20 border border-amber-500/30 font-mono">
            {tr(`${actions.length} 项待审批`, `${actions.length} pending`)}
          </span>
        </div>
        <span className="text-[10px] font-mono text-zinc-400">LangGraph HITL Interrupt</span>
      </div>

      {localError && (
        <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-lg px-3 py-2">
          {localError}
        </div>
      )}

      <div className="space-y-2.5">
        {actions.map((act, idx) => {
          const allowed = approval.review_configs?.[idx]?.allowed_decisions || ["approve", "edit", "reject"];
          const mode = modes[idx] || "approve";
          return (
            <div key={`${act.name}-${idx}`} className="bg-zinc-950/85 border border-zinc-800 rounded-xl p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Wrench className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span className="text-xs font-mono font-semibold text-zinc-100 truncate">{act.name}</span>
                </div>
                <div className="inline-flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded-lg p-0.5 text-[11px]">
                  {allowed.includes("approve") && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setModes((prev) => prev.map((m, i) => (i === idx ? "approve" : m)))}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md transition ${
                        mode === "approve"
                          ? "bg-emerald-600/25 text-emerald-300 border border-emerald-500/40 font-medium"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <Check className="w-3 h-3" /> {tr("批准", "Approve")}
                    </button>
                  )}
                  {allowed.includes("edit") && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setModes((prev) => prev.map((m, i) => (i === idx ? "edit" : m)))}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md transition ${
                        mode === "edit"
                          ? "bg-indigo-600/25 text-indigo-300 border border-indigo-500/40 font-medium"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <Pencil className="w-3 h-3" /> {tr("修改参数", "Edit Args")}
                    </button>
                  )}
                  {allowed.includes("reject") && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => setModes((prev) => prev.map((m, i) => (i === idx ? "reject" : m)))}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md transition ${
                        mode === "reject"
                          ? "bg-rose-600/25 text-rose-300 border border-rose-500/40 font-medium"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <X className="w-3 h-3" /> {tr("拒绝", "Reject")}
                    </button>
                  )}
                </div>
              </div>

              {mode === "edit" ? (
                <div className="space-y-1">
                  <div className="text-[10px] text-indigo-300">
                    {tr("编辑工具入参（JSON 对象）：", "Edit tool arguments (JSON object):")}
                  </div>
                  <textarea
                    rows={4}
                    className="w-full bg-zinc-900 border border-indigo-500/40 rounded-lg p-2 text-xs font-mono text-zinc-100 focus:outline-none focus:border-indigo-400"
                    value={editedArgsText[idx] || "{}"}
                    onChange={(e) =>
                      setEditedArgsText((prev) => prev.map((txt, i) => (i === idx ? e.target.value : txt)))
                    }
                  />
                </div>
              ) : (
                <pre className="bg-zinc-900/90 border border-zinc-800/80 rounded-lg p-2.5 text-[11px] font-mono text-zinc-300 overflow-x-auto max-h-40">
                  {JSON.stringify(act.args || {}, null, 2)}
                </pre>
              )}

              {mode === "reject" && (
                <input
                  type="text"
                  className="w-full bg-zinc-900 border border-rose-500/40 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-rose-400"
                  placeholder={tr("可选：填写拒绝理由（将反馈给模型，避免重复尝试）", "Optional: reason for rejection (fed back to the model)")}
                  value={rejectReasons[idx] || ""}
                  onChange={(e) =>
                    setRejectReasons((prev) => prev.map((r, i) => (i === idx ? e.target.value : r)))
                  }
                />
              )}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <button
          type="button"
          disabled={submitting}
          onClick={() => buildAndSubmit("reject")}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium bg-zinc-900 hover:bg-rose-950/70 text-rose-300 border border-rose-500/40 transition disabled:opacity-50"
        >
          <X className="w-3.5 h-3.5" /> {tr("全部拒绝", "Reject All")}
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={() => buildAndSubmit()}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-zinc-950 transition shadow-sm disabled:opacity-50"
        >
          {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
          {modes.every((m) => m === "approve")
            ? tr("批准并继续执行", "Approve & Continue")
            : modes.every((m) => m === "reject")
              ? tr("确认拒绝", "Confirm Rejection")
              : tr("提交审批决策", "Submit Decisions")}
        </button>
      </div>
    </div>
  );
}

interface ChatPanelProps {
  tenantId: string;
  initialAgentId?: string | null;
  onInspectTrace: (traceId: string) => void;
}

export function ChatPanel({ tenantId, initialAgentId, onInspectTrace }: ChatPanelProps) {
  const { tr } = useI18n();
  const [agents, setAgents] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState(initialAgentId || "");
  const [modelOverride, setModelOverride] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState<"off" | "low" | "medium" | "high">("medium");
  const [threads, setThreads] = useState<any[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [runMode, setRunMode] = useState<"published" | "draft">("published");

  const [input, setInput] = useState("");
  const [pendingAttachments, setPendingAttachments] = useState<
    Array<ArtifactItem & { preview_url?: string }>
  >([]);
  const [uploadingAttachments, setUploadingAttachments] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [sending, setSending] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [error, setError] = useState("");
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [deleteTargetThread, setDeleteTargetThread] = useState<any | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  async function uploadFiles(fileList: FileList | File[]) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    const remainingSlots = 5 - pendingAttachments.length;
    if (remainingSlots <= 0) {
      setError(tr("单条消息最多上传 5 个附件", "Maximum 5 attachments allowed per message"));
      return;
    }
    const toUpload = incoming.slice(0, remainingSlots);
    if (incoming.length > remainingSlots) {
      setError(tr("单条消息最多上传 5 个附件，已截取前几个文件", "Maximum 5 attachments per message; extra files were skipped"));
    } else {
      setError("");
    }

    setUploadingAttachments(true);
    try {
      const uploaded: Array<ArtifactItem & { preview_url?: string }> = [];
      for (const file of toUpload) {
        if (file.size > 20 * 1024 * 1024) {
          throw new Error(
            tr(`文件「${file.name}」超过 20 MB 限制`, `File "${file.name}" exceeds the 20 MB limit`),
          );
        }
        const fd = new FormData();
        fd.append("file", file);
        const resp = await apiRawFetch("/api/v1/attachments/upload", {
          method: "POST",
          body: fd,
        });
        if (!resp.ok) {
          const err = await resp.json().catch(() => ({ error: { message: resp.statusText } }));
          throw new Error(err?.error?.message || `Upload failed (HTTP ${resp.status})`);
        }
        const meta: ArtifactItem = await resp.json();
        const isImg = (meta.mime_type || "").startsWith("image/") && meta.mime_type !== "image/svg+xml";
        uploaded.push({
          ...meta,
          preview_url: isImg ? URL.createObjectURL(file) : undefined,
        });
      }
      setPendingAttachments((prev) => [...prev, ...uploaded]);
    } catch (e: any) {
      setError(e.message || tr("附件上传失败", "Attachment upload failed"));
    } finally {
      setUploadingAttachments(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function removePendingAttachment(id: string) {
    setPendingAttachments((prev) => {
      const target = prev.find((a) => a.id === id);
      if (target?.preview_url) URL.revokeObjectURL(target.preview_url);
      return prev.filter((a) => a.id !== id);
    });
  }

  function handlePasteFiles(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const items = Array.from(e.clipboardData?.items || []);
    const files: File[] = [];
    for (const item of items) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      uploadFiles(files);
    }
  }

  async function loadSidebar() {
    if (!tenantId) return;
    try {
      const [aRes, tRes, mRes] = await Promise.all([
        apiFetch("/agents"),
        apiFetch("/threads"),
        apiFetch("/models/resolved?capability=chat"),
      ]);
      const aItems = aRes.items || [];
      setAgents(aItems);
      setThreads(tRes.items || []);
      setModels(mRes.items || []);
      if (initialAgentId && aItems.some((a: any) => a.id === initialAgentId)) {
        setSelectedAgentId(initialAgentId);
      } else if (aItems.length > 0 && !selectedAgentId) {
        setSelectedAgentId(aItems[0].id);
      }
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function openThread(threadId: string) {
    handleStop();
    setActiveThreadId(threadId);
    setPendingApproval(null);
    setError("");
    try {
      const res = await apiFetch(`/threads/${threadId}/messages`);
      setMessages(res.items || []);
      setPendingApproval(res.pending_approval || null);
      if (res.agent_id) setSelectedAgentId(res.agent_id);
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function confirmDeleteThread() {
    if (!deleteTargetThread) return;
    const threadId = deleteTargetThread.id;
    setDeleteTargetThread(null);
    try {
      await apiFetch(`/threads/${threadId}`, { method: "DELETE" });
      if (activeThreadId === threadId) {
        setActiveThreadId(null);
        setMessages([]);
        setPendingApproval(null);
      }
      await loadSidebar();
    } catch (err: any) {
      setError(err.message);
    }
  }

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 60), 220)}px`;
  }, [input]);

  function handlePickStarterPrompt(promptText: string) {
    setInput(promptText);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
  }

  function handleCopyMessage(msgId: string, content: string) {
    navigator.clipboard.writeText(content);
    setCopiedMsgId(msgId);
    setTimeout(() => {
      setCopiedMsgId((prev) => (prev === msgId ? null : prev));
    }, 1500);
  }

  useEffect(() => {
    handleStop();
    setActiveThreadId(null);
    setMessages([]);
    setPendingApproval(null);
    setSelectedAgentId("");
    setModelOverride("");
    loadSidebar();
  }, [tenantId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, pendingApproval]);

  function startNewChat() {
    handleStop();
    setActiveThreadId(null);
    setMessages([]);
    setPendingApproval(null);
    setError("");
  }

  function handleStop() {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }

  async function consumeRunSse(resp: Response, asstMsgId: string, initialThreadId: string | null) {
    let newThreadId = initialThreadId;
    const reader = resp.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() || "";

      for (const block of blocks) {
        const lines = block.split("\n");
        let evType = "";
        let dataStr = "";
        for (const line of lines) {
          if (line.startsWith("event:")) evType = line.slice(6).trim();
          if (line.startsWith("data:")) dataStr += line.slice(5).trim();
        }
        if (!dataStr) continue;
        let payload: any;
        try {
          payload = JSON.parse(dataStr);
        } catch {
          continue;
        }

        if (evType === "run.started" || evType === "run.resumed") {
          if (payload.thread_id && !newThreadId) {
            newThreadId = payload.thread_id;
            setActiveThreadId(payload.thread_id);
          }
          setMessages((prev) =>
            prev.map((m) => (m.id === asstMsgId ? { ...m, trace_id: payload.trace_id || m.trace_id } : m)),
          );
        } else if (evType === "llm.delta") {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === asstMsgId ? { ...m, content: m.content + (payload.delta || "") } : m,
            ),
          );
        } else if (evType === "artifact.created") {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === asstMsgId ? { ...m, artifacts: [...(m.artifacts || []), payload] } : m,
            ),
          );
        } else if (["tool.started", "tool.completed", "skill.loaded", "subagent.spawned"].includes(evType)) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === asstMsgId
                ? { ...m, steps: [...(m.steps || []), { type: evType, ...payload }] }
                : m,
            ),
          );
        } else if (evType === "run.interrupted") {
          setPendingApproval({
            run_id: payload.run_id,
            trace_id: payload.trace_id,
            thread_id: payload.thread_id || newThreadId || undefined,
            assistant_message_id: asstMsgId,
            interrupt_id: payload.interrupt_id || "",
            action_requests: payload.action_requests || [],
            review_configs: payload.review_configs || [],
          });
          setMessages((prev) =>
            prev.map((m) =>
              m.id === asstMsgId
                ? {
                    ...m,
                    trace_id: payload.trace_id || m.trace_id,
                    usage: payload.usage || m.usage,
                    latency_ms: payload.latency_ms ?? m.latency_ms,
                    streaming: false,
                  }
                : m,
            ),
          );
        } else if (evType === "run.failed") {
          setPendingApproval(null);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === asstMsgId
                ? { ...m, content: m.content + `\n\n[Error] ${payload.error}`, streaming: false }
                : m,
            ),
          );
        } else if (evType === "run.completed") {
          setPendingApproval(null);
          setMessages((prev) =>
            prev.map((m) =>
              m.id === asstMsgId
                ? {
                    ...m,
                    trace_id: payload.trace_id || m.trace_id,
                    usage: payload.usage,
                    latency_ms: payload.latency_ms,
                    streaming: false,
                  }
                : m,
            ),
          );
        }
      }
    }
    setMessages((prev) => prev.map((m) => (m.id === asstMsgId ? { ...m, streaming: false } : m)));
  }

  async function handleSend() {
    const text = input.trim();
    if ((!text && pendingAttachments.length === 0) || !selectedAgentId || sending || uploadingAttachments || pendingApproval) {
      return;
    }
    setError("");
    setInput("");
    const attachmentsToSend = pendingAttachments.map(({ preview_url: _p, ...rest }) => rest);
    pendingAttachments.forEach((a) => {
      if (a.preview_url) URL.revokeObjectURL(a.preview_url);
    });
    setPendingAttachments([]);
    setSending(true);

    const userMsgId = `local-u-${Date.now()}`;
    const asstMsgId = `local-a-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: text, artifacts: attachmentsToSend },
      { id: asstMsgId, role: "assistant", content: "", steps: [], artifacts: [], streaming: true },
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const resp = await apiRawFetch(`/api/v1/agents/${selectedAgentId}/runs/stream`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          thread_id: activeThreadId,
          mode: runMode,
          model_override: modelOverride || null,
          reasoning_effort: reasoningEffort,
          input: { message: text, attachments: attachmentsToSend },
        }),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: { message: resp.statusText } }));
        throw new Error(err?.error?.message || `HTTP ${resp.status}`);
      }

      await consumeRunSse(resp, asstMsgId, activeThreadId);
      await loadSidebar();
    } catch (e: any) {
      if (e?.name === "AbortError") {
        const stoppedNote = tr("*(已手动停止生成)*", "*(Generation stopped by user)*");
        setMessages((prev) =>
          prev.map((m) =>
            m.id === asstMsgId
              ? { ...m, content: m.content ? `${m.content}\n\n${stoppedNote}` : stoppedNote, streaming: false }
              : m,
          ),
        );
      } else {
        setError(e.message);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === asstMsgId
              ? { ...m, content: tr(`请求失败: ${e.message}`, `Request failed: ${e.message}`), streaming: false }
              : m,
          ),
        );
      }
    } finally {
      abortRef.current = null;
      setSending(false);
    }
  }

  async function handleSubmitApproval(decisions: ApprovalDecision[]) {
    if (!pendingApproval || sending) return;
    const currentApproval = pendingApproval;
    setError("");
    setSending(true);
    setPendingApproval(null);

    // Find target assistant message to continue streaming into
    const lastAsst = [...messages].reverse().find((m) => m.role === "assistant");
    const targetMsgId =
      (currentApproval.assistant_message_id &&
        messages.some((m) => m.id === currentApproval.assistant_message_id) &&
        currentApproval.assistant_message_id) ||
      lastAsst?.id ||
      `local-a-${Date.now()}`;

    const approvalStep = {
      type: "approval.resolved",
      decisions,
      action_requests: currentApproval.action_requests,
    };

    if (messages.some((m) => m.id === targetMsgId)) {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === targetMsgId
            ? {
                ...m,
                content: m.content && !m.content.endsWith("\n") ? `${m.content}\n\n` : m.content,
                steps: [...(m.steps || []), approvalStep],
                streaming: true,
              }
            : m,
        ),
      );
    } else {
      setMessages((prev) => [
        ...prev,
        {
          id: targetMsgId,
          role: "assistant",
          content: "",
          steps: [approvalStep],
          artifacts: [],
          trace_id: currentApproval.trace_id,
          streaming: true,
        },
      ]);
    }

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const resp = await apiRawFetch(`/api/v1/runs/${currentApproval.run_id}/resume`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ decisions }),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: { message: resp.statusText } }));
        throw new Error(err?.error?.message || `HTTP ${resp.status}`);
      }

      await consumeRunSse(resp, targetMsgId, activeThreadId);
      await loadSidebar();
    } catch (e: any) {
      if (e?.name === "AbortError") {
        const stoppedNote = tr("*(已手动停止生成)*", "*(Generation stopped by user)*");
        setMessages((prev) =>
          prev.map((m) =>
            m.id === targetMsgId
              ? { ...m, content: m.content ? `${m.content}\n\n${stoppedNote}` : stoppedNote, streaming: false }
              : m,
          ),
        );
      } else {
        setError(e.message);
        setPendingApproval(currentApproval);
        setMessages((prev) =>
          prev.map((m) => (m.id === targetMsgId ? { ...m, streaming: false } : m)),
        );
      }
    } finally {
      abortRef.current = null;
      setSending(false);
    }
  }

  const currentAgent = agents.find((a) => a.id === selectedAgentId);

  const starterPrompts = [
    {
      icon: Compass,
      title: tr("了解当前能力", "Explore capabilities"),
      prompt: tr(
        "介绍一下你的核心能力，以及当前挂载了哪些工具或技能？",
        "What are your core capabilities, and which tools or skills do you have access to?",
      ),
    },
    {
      icon: Lightbulb,
      title: tr("拆解复杂任务", "Plan a task"),
      prompt: tr(
        "帮我拆解一个复杂任务，给出清晰的执行步骤和关键注意事项。",
        "Help me break down a complex task into clear steps and key considerations.",
      ),
    },
    {
      icon: FileSearch,
      title: tr("提炼要点与待办", "Summarize & extract"),
      prompt: tr(
        "帮我整理并提炼一段资料的核心结论、风险点与下一步行动清单。",
        "Summarize key takeaways, risks, and action items from a piece of content.",
      ),
    },
    {
      icon: Code2,
      title: tr("代码审查与优化", "Code & debug"),
      prompt: tr(
        "协助我审查一段代码或报错信息，指出潜在问题并给出优化方案。",
        "Help me review a code snippet or error log, identify issues, and suggest improvements.",
      ),
    },
  ];

  return (
    <div className="h-[calc(100vh-4.5rem)] flex bg-zinc-900/40 border border-zinc-800/80 rounded-2xl overflow-hidden shadow-xl">
      {/* Left: Thread History Sidebar */}
      {sidebarOpen && (
        <div className="w-64 border-r border-zinc-800/80 bg-zinc-950/70 flex flex-col p-3 shrink-0">
          <button
            type="button"
            onClick={startNewChat}
            className="w-full flex items-center justify-center gap-1.5 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 hover:border-indigo-400/50 text-xs font-semibold py-2.5 rounded-xl mb-4 transition"
          >
            <Plus className="w-4 h-4" /> {tr("新建对话", "New Chat")}
          </button>

          <div className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500 px-2 mb-2">
            {tr("历史会话", "Threads")} ({threads.length})
          </div>

          <div className="flex-1 overflow-y-auto space-y-0.5">
            {threads.map((t) => (
              <div
                key={t.id}
                onClick={() => openThread(t.id)}
                className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg cursor-pointer text-xs transition ${
                  activeThreadId === t.id
                    ? "bg-zinc-800/90 text-white font-medium"
                    : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <MessageSquare className="w-3.5 h-3.5 shrink-0 opacity-60" />
                  <span className="truncate">{t.title || tr("未命名对话", "Untitled Chat")}</span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDeleteTargetThread(t);
                  }}
                  className="opacity-0 group-hover:opacity-100 text-zinc-500 hover:text-rose-400 p-0.5 transition"
                  title={tr("删除会话", "Delete thread")}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
            {threads.length === 0 && (
              <div className="text-xs text-zinc-600 text-center py-10">{tr("暂无历史会话", "No conversations yet")}</div>
            )}
          </div>
        </div>
      )}

      {/* Right: Main Chat Workspace */}
      <div className="flex-1 flex flex-col min-w-0 bg-gradient-to-b from-zinc-950/30 to-zinc-950/80">
        {/* Top Bar: Agent Selector */}
        <div className="px-5 py-3 border-b border-zinc-800/80 bg-zinc-950/50 backdrop-blur flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen((prev) => !prev)}
              className="w-8 h-8 rounded-lg border border-zinc-800 bg-zinc-900/80 hover:bg-zinc-800 text-zinc-400 hover:text-zinc-100 flex items-center justify-center transition shrink-0"
              title={sidebarOpen ? tr("收起历史会话", "Hide history") : tr("展开历史会话", "Show history")}
            >
              {sidebarOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
            </button>
            <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
              <Bot className="w-4 h-4" />
            </div>
            <select
              className="bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-100 focus:outline-none focus:border-indigo-500"
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
            >
              {agents.length === 0 && <option value="">{tr("请先在 Agent Hub 创建 Agent", "Create an Agent in Agent Hub first")}</option>}
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.harness_type})
                </option>
              ))}
            </select>
            {currentAgent && (
              <span className="hidden sm:inline-flex text-[11px] px-2.5 py-0.5 rounded-full bg-zinc-900 border border-zinc-800 text-zinc-400">
                {currentAgent.scope} · v{currentAgent.latest_version_number}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-zinc-500 hidden sm:inline">{tr("版本", "Mode")}</span>
            <div className="inline-flex items-center bg-zinc-900 border border-zinc-800 rounded-xl p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setRunMode("published")}
                className={`px-2.5 py-1 rounded-lg transition font-medium border ${
                  runMode === "published"
                    ? "bg-indigo-600/25 text-indigo-300 border-indigo-500/40"
                    : "text-zinc-400 hover:text-zinc-200 border-transparent"
                }`}
              >
                {tr("发布版", "Published")}
              </button>
              <button
                type="button"
                onClick={() => setRunMode("draft")}
                className={`px-2.5 py-1 rounded-lg transition font-medium border ${
                  runMode === "draft"
                    ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                    : "text-zinc-400 hover:text-zinc-200 border-transparent"
                }`}
              >
                {tr("草稿态", "Draft")}
              </button>
            </div>
          </div>
        </div>

        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
          {error && (
            <div className="max-w-4xl mx-auto text-xs text-rose-300 bg-rose-950/50 border border-rose-800/80 rounded-xl p-3">
              {error}
            </div>
          )}

          {messages.length === 0 && (
            <div className="min-h-full flex flex-col items-center justify-center py-8">
              <div className="max-w-3xl w-full mx-auto flex flex-col items-center text-center space-y-6">
                <div className="space-y-3 flex flex-col items-center">
                  <div className="w-14 h-14 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300 shadow-sm">
                    <Bot className="w-7 h-7" />
                  </div>
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-semibold text-zinc-100">
                      {currentAgent
                        ? tr(`你好，我是 ${currentAgent.name}`, `Hi, I'm ${currentAgent.name}`)
                        : tr("请选择或创建一个 Agent", "Select or create an Agent")}
                    </h2>
                    <p className="text-xs sm:text-sm max-w-xl text-zinc-400 leading-relaxed">
                      {currentAgent?.description
                        ? currentAgent.description
                        : currentAgent
                          ? tr(
                              "告诉我你想处理的任务或问题，我会结合已配置的工具与技能为你提供帮助。",
                              "Tell me what you'd like to accomplish — I'll combine my configured tools and skills to help.",
                            )
                          : tr(
                              "当前租户下还没有可用 Agent，请先前往左侧 Agent Hub 创建一个 Agent。",
                              "No agents are available in this tenant yet. Create one in Agent Hub first.",
                            )}
                    </p>
                  </div>

                  {currentAgent && (
                    <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                      <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-zinc-900 border border-zinc-800 text-zinc-400 font-mono">
                        {currentAgent.harness_type}
                      </span>
                      <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-zinc-900 border border-zinc-800 text-zinc-400">
                        {currentAgent.scope === "global" ? tr("全局共享", "Global") : tr("租户专属", "Tenant")} · v
                        {currentAgent.latest_version_number}
                      </span>
                      <span
                        className={`text-[11px] px-2.5 py-0.5 rounded-full border ${
                          runMode === "draft"
                            ? "bg-amber-500/15 border-amber-500/30 text-amber-300"
                            : "bg-indigo-500/15 border-indigo-500/30 text-indigo-300"
                        }`}
                      >
                        {runMode === "draft" ? tr("草稿调试模式", "Draft Mode") : tr("线上发布版", "Published")}
                      </span>
                    </div>
                  )}
                </div>

                {currentAgent && (
                  <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 text-left">
                    {starterPrompts.map((item) => {
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.title}
                          type="button"
                          onClick={() => handlePickStarterPrompt(item.prompt)}
                          className="group flex items-start gap-3 p-3.5 rounded-2xl bg-zinc-900/75 hover:bg-zinc-900/90 border border-zinc-800/90 hover:border-indigo-500/40 transition text-left"
                        >
                          <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/25 flex items-center justify-center text-indigo-300 shrink-0 mt-0.5">
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0 space-y-1">
                            <div className="text-xs font-semibold text-zinc-100 group-hover:text-indigo-300 transition">
                              {item.title}
                            </div>
                            <div className="text-[11px] text-zinc-400 line-clamp-2 leading-relaxed">
                              {item.prompt}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="max-w-4xl mx-auto space-y-6">
            {messages.map((msg) => {
              const isUser = msg.role === "user";
              const stepsOpen = Boolean(expandedSteps[msg.id]);
              return (
                <div key={msg.id} className={`group flex gap-3.5 ${isUser ? "justify-end" : "justify-start"}`}>
                  {!isUser && (
                    <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300 shrink-0 mt-0.5">
                      <Bot className="w-4 h-4" />
                    </div>
                  )}

                  <div className={`max-w-[85%] space-y-2 ${isUser ? "items-end" : "items-start"}`}>
                    {!isUser && msg.steps && msg.steps.length > 0 && (() => {
                      const items = summarizeSteps(msg.steps, tr, msg.streaming);
                      const runningStep = items.find((it) => it.status === "running");
                      const isExpanded = stepsOpen || Boolean(runningStep);
                      return (
                        <div className="bg-zinc-900/90 border border-zinc-800 rounded-xl overflow-hidden">
                          <button
                            onClick={() => setExpandedSteps((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))}
                            className="w-full flex items-center justify-between gap-3 px-3 py-2 text-[11px] text-zinc-300 hover:bg-zinc-800/60 transition"
                          >
                            <span className="flex items-center gap-1.5 min-w-0">
                              {runningStep ? (
                                <Loader2 className="w-3 h-3 text-indigo-400 animate-spin shrink-0" />
                              ) : (
                                <Wrench className="w-3 h-3 text-amber-400 shrink-0" />
                              )}
                              <span className="truncate">
                                {runningStep
                                  ? tr(`正在调用 ${runningStep.name}...`, `Calling ${runningStep.name}...`)
                                  : tr(`已调用 ${items.length} 个工具 / Skill`, `Invoked ${items.length} tool(s) / skill(s)`)}
                              </span>
                            </span>
                            {isExpanded ? (
                              <ChevronDown className="w-3.5 h-3.5 shrink-0 text-zinc-500" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 shrink-0 text-zinc-500" />
                            )}
                          </button>
                          {isExpanded && (
                            <div className="px-3 pb-2.5 pt-2 border-t border-zinc-800/80 flex flex-wrap gap-1.5">
                              {items.map((st) => (
                                <span
                                  key={st.key}
                                  className="inline-flex items-center gap-1.5 text-[11px] bg-zinc-950 border border-zinc-800/80 rounded-lg px-2.5 py-1 font-mono text-zinc-200"
                                >
                                  {st.kind === "skill" ? (
                                    <Sparkles className="w-3 h-3 text-emerald-400 shrink-0" />
                                  ) : st.kind === "approval" ? (
                                    <ShieldCheck className="w-3 h-3 text-amber-400 shrink-0" />
                                  ) : (
                                    <Wrench className="w-3 h-3 text-amber-400 shrink-0" />
                                  )}
                                  <span>{st.name}</span>
                                  {st.status === "running" ? (
                                    <Loader2 className="w-3 h-3 text-indigo-400 animate-spin shrink-0" />
                                  ) : st.status === "error" ? (
                                    <AlertCircle className="w-3 h-3 text-rose-400 shrink-0" />
                                  ) : (
                                    <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
                                  )}
                                  {st.latencyMs != null && st.status !== "running" && (
                                    <span className="text-[10px] text-zinc-500">
                                      {st.latencyMs >= 1000
                                        ? `${(st.latencyMs / 1000).toFixed(1)}s`
                                        : `${st.latencyMs}ms`}
                                    </span>
                                  )}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {isUser && msg.artifacts && msg.artifacts.length > 0 && (
                      <div className="space-y-1.5 pb-0.5">
                        {msg.artifacts.map((art) => (
                          <ArtifactCard key={art.id} item={art} />
                        ))}
                      </div>
                    )}

                    {(!isUser || msg.content) && (
                      <div
                        className={`rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                          isUser
                            ? "bg-indigo-600 text-white rounded-tr-sm shadow-md shadow-indigo-600/20 whitespace-pre-wrap"
                            : "bg-zinc-900/90 border border-zinc-800 text-zinc-100 rounded-tl-sm"
                        }`}
                      >
                        {isUser ? (
                          msg.content
                        ) : msg.content ? (
                          <MarkdownMessage content={msg.content} />
                        ) : msg.streaming ? (
                          <span className="text-zinc-400">{tr("思考中...", "Thinking...")}</span>
                        ) : pendingApproval ? (
                          <span className="text-amber-300/90 text-xs">
                            {tr("已暂停，等待下方人工审批确认后继续执行...", "Paused — awaiting your approval below to resume...")}
                          </span>
                        ) : null}
                        {msg.streaming && <span className="inline-block w-1.5 h-4 ml-1 bg-indigo-400 animate-pulse align-middle" />}
                      </div>
                    )}

                    {isUser && msg.content && (
                      <div className="flex justify-end px-1 text-[11px] text-zinc-500">
                        <button
                          type="button"
                          onClick={() => handleCopyMessage(msg.id, msg.content)}
                          className={`inline-flex items-center gap-1 transition ${
                            copiedMsgId === msg.id
                              ? "opacity-100 text-emerald-400"
                              : "opacity-0 group-hover:opacity-100 text-zinc-400 hover:text-zinc-100"
                          }`}
                          title={tr("复制消息", "Copy message")}
                        >
                          {copiedMsgId === msg.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span>{tr("已复制", "Copied")}</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>{tr("复制", "Copy")}</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}

                    {/* Published Sandbox Artifacts */}
                    {!isUser && msg.artifacts && msg.artifacts.length > 0 && (
                      <div className="space-y-1.5 pt-0.5">
                        {msg.artifacts.map((art) => (
                          <ArtifactCard key={art.id} item={art} />
                        ))}
                      </div>
                    )}

                    {!isUser && !msg.streaming && (msg.content || msg.trace_id || msg.latency_ms) && (
                      <div className="flex flex-wrap items-center gap-3 px-1 text-[11px] text-zinc-500">
                        {msg.content && (
                          <button
                            type="button"
                            onClick={() => handleCopyMessage(msg.id, msg.content)}
                            className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100 transition"
                            title={tr("复制完整回复", "Copy response")}
                          >
                            {copiedMsgId === msg.id ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-400">{tr("已复制", "Copied")}</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>{tr("复制", "Copy")}</span>
                              </>
                            )}
                          </button>
                        )}
                        {msg.latency_ms != null && <span className="font-mono">{msg.latency_ms} ms</span>}
                        {msg.usage && (
                          <span className="font-mono">
                            {msg.usage.input_tokens || 0} → {msg.usage.output_tokens || 0} tok
                          </span>
                        )}
                        {msg.trace_id && (
                          <button
                            type="button"
                            onClick={() => onInspectTrace(msg.trace_id!)}
                            className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 font-medium"
                          >
                            <Activity className="w-3 h-3" /> {tr("链式 Trace", "Inspect Trace")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {isUser && (
                    <div className="w-8 h-8 rounded-xl bg-zinc-800 border border-zinc-700 flex items-center justify-center text-zinc-300 shrink-0 mt-0.5">
                      <User className="w-4 h-4" />
                    </div>
                  )}
                </div>
              );
            })}
            {pendingApproval && (
              <ApprovalRequestCard
                approval={pendingApproval}
                submitting={sending}
                onSubmit={handleSubmitApproval}
              />
            )}
          </div>
          <div ref={bottomRef} />
        </div>

        {/* Bottom Floating Composer with Attachments, Auto-grow, Model Override & Thinking Level Pills */}
        <div className="px-6 pb-5 pt-2">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              if (!dragOver) setDragOver(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setDragOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer?.files?.length) {
                uploadFiles(e.dataTransfer.files);
              }
            }}
            className={`max-w-4xl mx-auto bg-zinc-900/95 border rounded-2xl px-3.5 pt-3 pb-2.5 transition shadow-lg ${
              dragOver
                ? "border-indigo-400 ring-2 ring-indigo-500/30"
                : "border-zinc-800 focus-within:border-indigo-500/70 focus-within:ring-2 focus-within:ring-indigo-500/20"
            }`}
          >
            {pendingAttachments.length > 0 && (
              <div className="flex flex-wrap gap-2 pb-2.5 mb-2 border-b border-zinc-800/70">
                {pendingAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="group/att relative flex items-center gap-2 bg-zinc-950 border border-zinc-800 rounded-xl px-2.5 py-1.5 max-w-[230px]"
                  >
                    {att.preview_url ? (
                      <img
                        src={att.preview_url}
                        alt={att.filename}
                        className="w-8 h-8 rounded-lg object-cover border border-zinc-800 shrink-0"
                      />
                    ) : (
                      <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/25 flex items-center justify-center text-indigo-300 shrink-0">
                        <FileText className="w-4 h-4" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-medium text-zinc-200 truncate">{att.filename}</div>
                      <div className="text-[10px] text-zinc-500">{formatBytes(att.size_bytes)}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => removePendingAttachment(att.id)}
                      className="p-0.5 rounded-md text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 transition shrink-0"
                      title={tr("移除附件", "Remove attachment")}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) uploadFiles(e.target.files);
              }}
            />

            <textarea
              ref={textareaRef}
              rows={2}
              disabled={Boolean(pendingApproval)}
              style={{ minHeight: "60px", maxHeight: "220px" }}
              className="w-full bg-transparent px-1 py-0.5 text-sm leading-relaxed text-zinc-100 placeholder-zinc-500 focus:outline-none resize-none overflow-y-auto disabled:opacity-50"
              placeholder={
                pendingApproval
                  ? tr("请先完成上方工具执行的人工审批后再继续对话...", "Complete the tool approval above before sending a new message...")
                  : tr(
                      "输入你想问的问题或要执行的任务...（支持粘贴截图或拖拽文件，Enter 发送）",
                      "Ask anything or describe a task... (Paste screenshots or drop files, Enter to send)",
                    )
              }
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onPaste={handlePasteFiles}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSend();
                }
              }}
            />

            {/* Bottom Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 mt-1.5 border-t border-zinc-800/70">
              <div className="flex flex-wrap items-center gap-2">
                {/* Attachment Upload Button */}
                <button
                  type="button"
                  disabled={uploadingAttachments || Boolean(pendingApproval) || pendingAttachments.length >= 5}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 rounded-lg px-2.5 py-1 text-[11px] text-zinc-300 hover:text-zinc-100 disabled:opacity-40 transition"
                  title={tr("上传图片或文档（支持 PDF / Word / Excel / CSV / 代码，单文件 ≤ 20MB）", "Upload image or document (PDF / Word / Excel / CSV / code, max 20 MB)")}
                >
                  {uploadingAttachments ? (
                    <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin" />
                  ) : (
                    <Paperclip className="w-3.5 h-3.5 text-indigo-400" />
                  )}
                  <span>{tr("附件", "Attach")}</span>
                  {pendingAttachments.length > 0 && (
                    <span className="text-[10px] px-1 rounded bg-indigo-500/20 text-indigo-300 font-mono">
                      {pendingAttachments.length}
                    </span>
                  )}
                </button>

                {/* Model Override Pill */}
                <div className="inline-flex items-center gap-1.5 bg-zinc-950 border border-zinc-800 rounded-lg px-2.5 py-1 text-[11px] text-zinc-300">
                  <Cpu className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <select
                    className="bg-transparent focus:outline-none text-zinc-200 max-w-[200px]"
                    value={modelOverride}
                    onChange={(e) => setModelOverride(e.target.value)}
                    title={tr("临时覆盖本次对话使用的模型", "Override the model for this turn")}
                  >
                    <option value="">{tr("Agent 默认模型", "Agent Default Model")}</option>
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.display_name} ({m.alias})
                      </option>
                    ))}
                  </select>
                </div>

                {/* Thinking / Reasoning Effort Pill */}
                <div className="inline-flex items-center gap-1 bg-zinc-950 border border-zinc-800 rounded-lg p-0.5 text-[11px]">
                  <span className="inline-flex items-center gap-1 px-1.5 text-zinc-400">
                    <Brain className="w-3 h-3 text-violet-400" /> {tr("思考", "Think")}
                  </span>
                  {(["off", "low", "medium", "high"] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setReasoningEffort(lvl)}
                      className={`px-2 py-0.5 rounded-md capitalize transition ${
                        reasoningEffort === lvl
                          ? "bg-violet-600/30 text-violet-200 border border-violet-500/40 font-medium"
                          : "text-zinc-500 hover:text-zinc-300"
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2.5">
                <span className="hidden md:inline text-[11px] text-zinc-500 select-none">
                  Enter ↵
                </span>
                {sending ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    className="flex items-center gap-1.5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium px-4 py-1.5 rounded-xl transition shadow-sm"
                  >
                    <Square className="w-3 h-3 fill-current" /> {tr("停止生成", "Stop")}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={
                      (!input.trim() && pendingAttachments.length === 0) ||
                      uploadingAttachments ||
                      !selectedAgentId ||
                      Boolean(pendingApproval)
                    }
                    onClick={handleSend}
                    className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium px-4 py-1.5 rounded-xl transition shadow-sm"
                  >
                    <Send className="w-3.5 h-3.5" /> {tr("发送", "Send")}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(deleteTargetThread)}
        title={tr("删除历史会话", "Delete Conversation")}
        description={tr(
          `确定要删除会话「${deleteTargetThread?.title || "未命名对话"}」吗？删除后聊天记录将无法恢复。`,
          `Are you sure you want to delete "${deleteTargetThread?.title || "Untitled Chat"}"? This action cannot be undone.`,
        )}
        onConfirm={confirmDeleteThread}
        onCancel={() => setDeleteTargetThread(null)}
      />
    </div>
  );
}
