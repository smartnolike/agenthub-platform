import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Activity,
  Bot,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  Plus,
  Send,
  Sparkles,
  Square,
  Trash2,
  User,
  Wrench,
} from "lucide-react";
import { apiFetch, getAuth } from "../../lib/api";

function MarkdownMessage({ content }: { content: string }) {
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
                    {isCopied ? "已复制" : "复制"}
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function ArtifactCard({ item }: { item: ArtifactItem }) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const isImage = item.mime_type?.startsWith("image/");

  async function fetchBlob(): Promise<Blob> {
    const { token, tenantId } = getAuth();
    const resp = await fetch(item.download_url, {
      headers: { Authorization: `Bearer ${token}`, "X-Tenant-ID": tenantId },
    });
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
              {previewUrl ? "收起" : "预览"}
            </button>
          )}
          <button
            type="button"
            disabled={loading}
            onClick={handleDownload}
            className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium transition"
          >
            <Download className="w-3 h-3" /> 下载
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

interface ChatPanelProps {
  tenantId: string;
  onInspectTrace: (traceId: string) => void;
}

export function ChatPanel({ tenantId, onInspectTrace }: ChatPanelProps) {
  const [agents, setAgents] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [selectedAgentId, setSelectedAgentId] = useState("");
  const [modelOverride, setModelOverride] = useState("");
  const [reasoningEffort, setReasoningEffort] = useState<"off" | "low" | "medium" | "high">("medium");
  const [threads, setThreads] = useState<any[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [runMode, setRunMode] = useState<"published" | "draft">("published");

  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  async function loadSidebar() {
    if (!tenantId) return;
    try {
      const [aRes, tRes, mRes] = await Promise.all([
        apiFetch("/agents"),
        apiFetch("/threads"),
        apiFetch("/models/resolved"),
      ]);
      const aItems = aRes.items || [];
      setAgents(aItems);
      setThreads(tRes.items || []);
      setModels(mRes.items || []);
      if (aItems.length > 0 && !selectedAgentId) {
        setSelectedAgentId(aItems[0].id);
      }
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function openThread(threadId: string) {
    setActiveThreadId(threadId);
    setError("");
    try {
      const res = await apiFetch(`/threads/${threadId}/messages`);
      setMessages(res.items || []);
      if (res.agent_id) setSelectedAgentId(res.agent_id);
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function handleDeleteThread(e: React.MouseEvent, threadId: string) {
    e.stopPropagation();
    try {
      await apiFetch(`/threads/${threadId}`, { method: "DELETE" });
      if (activeThreadId === threadId) {
        setActiveThreadId(null);
        setMessages([]);
      }
      await loadSidebar();
    } catch (err: any) {
      setError(err.message);
    }
  }

  useEffect(() => {
    setActiveThreadId(null);
    setMessages([]);
    setSelectedAgentId("");
    setModelOverride("");
    loadSidebar();
  }, [tenantId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  function startNewChat() {
    setActiveThreadId(null);
    setMessages([]);
    setError("");
  }

  function handleStop() {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }

  async function handleSend() {
    const text = input.trim();
    if (!text || !selectedAgentId || sending) return;
    setError("");
    setInput("");
    setSending(true);

    const userMsgId = `local-u-${Date.now()}`;
    const asstMsgId = `local-a-${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      { id: userMsgId, role: "user", content: text },
      { id: asstMsgId, role: "assistant", content: "", steps: [], artifacts: [], streaming: true },
    ]);

    const { token, tenantId: tid } = getAuth();
    let newThreadId = activeThreadId;
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const resp = await fetch(`/api/v1/agents/${selectedAgentId}/runs/stream`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Tenant-ID": tid,
        },
        body: JSON.stringify({
          thread_id: activeThreadId,
          mode: runMode,
          model_override: modelOverride || null,
          reasoning_effort: reasoningEffort,
          input: { message: text },
        }),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: { message: resp.statusText } }));
        throw new Error(err?.error?.message || `HTTP ${resp.status}`);
      }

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

          if (evType === "run.started") {
            if (payload.thread_id && !newThreadId) {
              newThreadId = payload.thread_id;
              setActiveThreadId(payload.thread_id);
            }
            setMessages((prev) =>
              prev.map((m) => (m.id === asstMsgId ? { ...m, trace_id: payload.trace_id } : m)),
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
          } else if (evType === "run.failed") {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === asstMsgId
                  ? { ...m, content: m.content + `\n\n[Error] ${payload.error}`, streaming: false }
                  : m,
              ),
            );
          } else if (evType === "run.completed") {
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
      await loadSidebar();
    } catch (e: any) {
      if (e?.name === "AbortError") {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === asstMsgId
              ? { ...m, content: m.content ? `${m.content}\n\n*(已手动停止生成)*` : "*(已手动停止生成)*", streaming: false }
              : m,
          ),
        );
      } else {
        setError(e.message);
        setMessages((prev) =>
          prev.map((m) => (m.id === asstMsgId ? { ...m, content: `请求失败: ${e.message}`, streaming: false } : m)),
        );
      }
    } finally {
      abortRef.current = null;
      setSending(false);
    }
  }

  const currentAgent = agents.find((a) => a.id === selectedAgentId);

  return (
    <div className="h-[calc(100vh-4.5rem)] flex bg-zinc-900/40 border border-zinc-800/80 rounded-2xl overflow-hidden shadow-xl">
      {/* Left: Thread History Sidebar */}
      <div className="w-64 border-r border-zinc-800/80 bg-zinc-950/70 flex flex-col p-3 shrink-0">
        <button
          onClick={startNewChat}
          className="w-full flex items-center justify-center gap-1.5 bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold py-2 rounded-xl mb-4 transition shadow-sm"
        >
          <Plus className="w-4 h-4" /> 新建对话
        </button>

        <div className="text-[10px] font-semibold uppercase tracking-widest text-zinc-500 px-2 mb-2">
          历史会话 ({threads.length})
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
                <span className="truncate">{t.title || "未命名对话"}</span>
              </div>
              <button
                onClick={(e) => handleDeleteThread(e, t.id)}
                className="opacity-0 group-hover:opacity-100 text-zinc-500 hover:text-rose-400 p-0.5"
                title="删除会话"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
          {threads.length === 0 && (
            <div className="text-xs text-zinc-600 text-center py-10">暂无历史会话</div>
          )}
        </div>
      </div>

      {/* Right: Main Chat Workspace */}
      <div className="flex-1 flex flex-col min-w-0 bg-gradient-to-b from-zinc-950/30 to-zinc-950/80">
        {/* Top Bar: Agent Selector */}
        <div className="px-5 py-3 border-b border-zinc-800/80 bg-zinc-950/50 backdrop-blur flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
              <Bot className="w-4 h-4" />
            </div>
            <select
              className="bg-zinc-900 border border-zinc-800 hover:border-zinc-700 rounded-lg px-3 py-1.5 text-sm font-medium text-zinc-100 focus:outline-none focus:border-indigo-500"
              value={selectedAgentId}
              onChange={(e) => setSelectedAgentId(e.target.value)}
            >
              {agents.length === 0 && <option value="">请先在 Agent Hub 创建 Agent</option>}
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.harness_type})
                </option>
              ))}
            </select>
            {currentAgent && (
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-800 text-zinc-400">
                {currentAgent.scope} · v{currentAgent.latest_version_number}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="text-zinc-500">版本:</span>
            <select
              className="bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1 text-xs text-zinc-200"
              value={runMode}
              onChange={(e) => setRunMode(e.target.value as "published" | "draft")}
            >
              <option value="published">线上发布版 (published)</option>
              <option value="draft">草稿调试态 (draft)</option>
            </select>
          </div>
        </div>

        {/* Messages Stream */}
        <div className="flex-1 overflow-y-auto px-6 py-6 space-y-6">
          {error && (
            <div className="max-w-3xl mx-auto text-xs text-rose-300 bg-rose-950/50 border border-rose-800/80 rounded-xl p-3">
              {error}
            </div>
          )}

          {messages.length === 0 && (
            <div className="h-full flex flex-col items-center justify-center text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-indigo-500/20 to-violet-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-300 shadow-lg shadow-indigo-500/10">
                <Bot className="w-7 h-7" />
              </div>
              <div className="space-y-1">
                <div className="text-base font-semibold text-zinc-100">
                  {currentAgent ? `与「${currentAgent.name}」开始对话` : "请选择或先创建一个 Agent"}
                </div>
                <p className="text-xs max-w-md text-zinc-400 leading-relaxed">
                  下方可随时临时切换逻辑模型或调整思考深度（Thinking Effort），每条回复均可一键直达 Langfuse 风格链式 Trace 瀑布流。
                </p>
              </div>
            </div>
          )}

          <div className="max-w-3xl mx-auto space-y-6">
            {messages.map((msg) => {
              const isUser = msg.role === "user";
              const stepsOpen = Boolean(expandedSteps[msg.id]);
              return (
                <div key={msg.id} className={`flex gap-3.5 ${isUser ? "justify-end" : "justify-start"}`}>
                  {!isUser && (
                    <div className="w-8 h-8 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300 shrink-0 mt-0.5">
                      <Bot className="w-4 h-4" />
                    </div>
                  )}

                  <div className={`max-w-[82%] space-y-2 ${isUser ? "items-end" : "items-start"}`}>
                    {!isUser && msg.steps && msg.steps.length > 0 && (
                      <div className="bg-zinc-900/90 border border-zinc-800 rounded-xl overflow-hidden">
                        <button
                          onClick={() => setExpandedSteps((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))}
                          className="w-full flex items-center justify-between px-3 py-2 text-[11px] text-zinc-300 hover:bg-zinc-800/60"
                        >
                          <span className="flex items-center gap-1.5">
                            <Wrench className="w-3 h-3 text-amber-400" />
                            执行过程（{msg.steps.length} 个 Skill / Tool 事件）
                          </span>
                          {stepsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        </button>
                        {stepsOpen && (
                          <div className="px-3 pb-2.5 space-y-1.5 border-t border-zinc-800/80 pt-2">
                            {msg.steps.map((st, i) => (
                              <div key={i} className="text-[11px] bg-zinc-950 rounded-lg p-2 font-mono text-zinc-300 border border-zinc-800/60">
                                <div className="flex items-center gap-1.5 text-amber-300">
                                  {st.type === "skill.loaded" ? <Sparkles className="w-3 h-3 text-emerald-400" /> : <Wrench className="w-3 h-3" />}
                                  <span>{st.type}</span>
                                  <span className="text-zinc-400">{st.tool_name || st.skill_slug || st.subagent_name}</span>
                                </div>
                                {st.output && <div className="text-zinc-400 mt-1 truncate">{String(st.output)}</div>}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}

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
                        <span className="text-zinc-400">思考中...</span>
                      ) : null}
                      {msg.streaming && <span className="inline-block w-1.5 h-4 ml-1 bg-indigo-400 animate-pulse align-middle" />}
                    </div>

                    {/* Published Sandbox Artifacts */}
                    {!isUser && msg.artifacts && msg.artifacts.length > 0 && (
                      <div className="space-y-1.5 pt-0.5">
                        {msg.artifacts.map((art) => (
                          <ArtifactCard key={art.id} item={art} />
                        ))}
                      </div>
                    )}

                    {!isUser && !msg.streaming && (msg.trace_id || msg.latency_ms) && (
                      <div className="flex items-center gap-3 px-1 text-[11px] text-zinc-500">
                        {msg.latency_ms != null && <span className="font-mono">{msg.latency_ms} ms</span>}
                        {msg.usage && (
                          <span className="font-mono">
                            {msg.usage.input_tokens || 0} → {msg.usage.output_tokens || 0} tok
                          </span>
                        )}
                        {msg.trace_id && (
                          <button
                            onClick={() => onInspectTrace(msg.trace_id!)}
                            className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 font-medium"
                          >
                            <Activity className="w-3 h-3" /> 链式 Trace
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
          </div>
          <div ref={bottomRef} />
        </div>

        {/* Bottom Composer with Model Override & Thinking Level Pills */}
        <div className="p-4 border-t border-zinc-800/80 bg-zinc-950/60">
          <div className="max-w-3xl mx-auto bg-zinc-900/90 border border-zinc-800 focus-within:border-indigo-500/80 rounded-2xl p-2.5 transition shadow-lg">
            <textarea
              rows={2}
              className="w-full bg-transparent px-2 py-1 text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none resize-none"
              placeholder="输入消息...（Enter 发送，Shift + Enter 换行）"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSend();
                }
              }}
            />

            {/* Bottom Controls Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 mt-1 border-t border-zinc-800/80">
              <div className="flex flex-wrap items-center gap-2">
                {/* Model Override Pill */}
                <div className="inline-flex items-center gap-1.5 bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 text-[11px] text-zinc-300">
                  <Cpu className="w-3.5 h-3.5 text-indigo-400" />
                  <select
                    className="bg-transparent focus:outline-none text-zinc-200 max-w-[160px]"
                    value={modelOverride}
                    onChange={(e) => setModelOverride(e.target.value)}
                    title="临时覆盖本次对话使用的模型"
                  >
                    <option value="">Agent 默认模型</option>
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
                    <Brain className="w-3 h-3 text-violet-400" /> 思考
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

              {sending ? (
                <button
                  type="button"
                  onClick={handleStop}
                  className="flex items-center gap-1.5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium px-4 py-1.5 rounded-xl transition shadow-sm"
                >
                  <Square className="w-3 h-3 fill-current" /> 停止生成
                </button>
              ) : (
                <button
                  disabled={!input.trim() || !selectedAgentId}
                  onClick={handleSend}
                  className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium px-4 py-1.5 rounded-xl transition shadow-sm"
                >
                  <Send className="w-3.5 h-3.5" /> 发送
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
