import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Cpu,
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  XCircle,
} from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch, apiRawFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";

interface KnowledgePanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
}

type DetailTab = "documents" | "chunks" | "hit_test";

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fileTypeIcon(ft: string) {
  if (ft === "xlsx") return <FileSpreadsheet className="w-4 h-4 text-emerald-400" />;
  if (ft === "pdf") return <FileText className="w-4 h-4 text-rose-400" />;
  if (ft === "docx") return <FileText className="w-4 h-4 text-sky-400" />;
  return <FileText className="w-4 h-4 text-indigo-400" />;
}

export function KnowledgePanel({ tenantId, isPlatformAdmin }: KnowledgePanelProps) {
  const { tr } = useI18n();
  const [kbs, setKbs] = useState<any[]>([]);
  const [models, setModels] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [scopeFilter, setScopeFilter] = useState<"" | "tenant" | "global">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Active KB workspace
  const [activeKb, setActiveKb] = useState<any | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>("documents");
  const [documents, setDocuments] = useState<any[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number; filename: string } | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [reindexingId, setReindexingId] = useState<string | null>(null);
  const [reindexingAll, setReindexingAll] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Chunk Inspector state
  const [inspectDocId, setInspectDocId] = useState<string>("");
  const [chunkQuery, setChunkQuery] = useState("");
  const [chunksData, setChunksData] = useState<{ total: number; offset: number; limit: number; items: any[] }>({
    total: 0,
    offset: 0,
    limit: 25,
    items: [],
  });
  const [selectedChunkId, setSelectedChunkId] = useState<string>("");
  const [copiedChunkId, setCopiedChunkId] = useState<string | null>(null);
  const [loadingChunks, setLoadingChunks] = useState(false);

  // Hit Testing state
  const [hitQuery, setHitQuery] = useState("");
  const [hitMode, setHitMode] = useState<"hybrid" | "vector" | "keyword">("hybrid");
  const [hitTopK, setHitTopK] = useState(5);
  const [hitThreshold, setHitThreshold] = useState(0);
  const [hitEnableRerank, setHitEnableRerank] = useState(true);
  const [hitRerankModelId, setHitRerankModelId] = useState("");
  const [hitLoading, setHitLoading] = useState(false);
  const [hitResult, setHitResult] = useState<{ hits: any[]; stats: any } | null>(null);

  // Create / Edit KB Modal
  const [showKbModal, setShowKbModal] = useState(false);
  const [editingKb, setEditingKb] = useState<any | null>(null);
  const [kbScope, setKbScope] = useState("tenant");
  const [kbSlug, setKbSlug] = useState("");
  const [kbName, setKbName] = useState("");
  const [kbDesc, setKbDesc] = useState("");
  const [kbEmbedModelId, setKbEmbedModelId] = useState("");
  const [kbRerankModelId, setKbRerankModelId] = useState("");
  const [kbChunkSize, setKbChunkSize] = useState(800);
  const [kbChunkOverlap, setKbChunkOverlap] = useState(120);
  const [kbDefaultTopK, setKbDefaultTopK] = useState(5);
  const [kbDefaultMode, setKbDefaultMode] = useState<"hybrid" | "vector" | "keyword">("hybrid");
  const [kbDefaultThreshold, setKbDefaultThreshold] = useState(0);
  const [savingKb, setSavingKb] = useState(false);

  // Confirm delete modal
  const [confirmDelete, setConfirmDelete] = useState<{ kind: "kb" | "doc"; item: any } | null>(null);

  const embeddingModels = useMemo(
    () => models.filter((m) => (m.capabilities || []).some((c: string) => c.toLowerCase() === "embedding")),
    [models],
  );
  const rerankModels = useMemo(
    () => models.filter((m) => (m.capabilities || []).some((c: string) => c.toLowerCase() === "rerank")),
    [models],
  );
  const scopedEmbeddingModels = useMemo(
    () => (kbScope === "global" ? embeddingModels.filter((m) => m.scope === "global") : embeddingModels),
    [embeddingModels, kbScope],
  );
  const scopedRerankModels = useMemo(
    () => (kbScope === "global" ? rerankModels.filter((m) => m.scope === "global") : rerankModels),
    [rerankModels, kbScope],
  );
  const modelById = useMemo(() => Object.fromEntries(models.map((m) => [m.id, m])), [models]);

  async function loadAll() {
    setError("");
    try {
      const [kbRes, mRes] = await Promise.all([apiFetch("/knowledge-bases"), apiFetch("/models/resolved")]);
      setKbs(kbRes.items || []);
      setModels(mRes.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    if (tenantId) {
      setActiveKb(null);
      loadAll();
    }
  }, [tenantId]);

  const filteredKbs = useMemo(() => {
    return kbs.filter((kb) => {
      if (scopeFilter && kb.scope !== scopeFilter) return false;
      if (search.trim()) {
        const q = search.toLowerCase();
        return (
          kb.name?.toLowerCase().includes(q) ||
          kb.slug?.toLowerCase().includes(q) ||
          (kb.description || "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [kbs, search, scopeFilter]);

  const canWriteKb = (kb: any) => kb && (kb.scope === "tenant" || isPlatformAdmin);

  async function openKbWorkspace(kb: any, initialTab: DetailTab = "documents") {
    setError("");
    try {
      const [detail, docRes] = await Promise.all([
        apiFetch(`/knowledge-bases/${kb.id}`),
        apiFetch(`/knowledge-bases/${kb.id}/documents`),
      ]);
      setActiveKb(detail);
      const docList = docRes.items || [];
      setDocuments(docList);
      setDetailTab(initialTab);
      setHitMode(detail.default_retrieval_mode || "hybrid");
      setHitTopK(detail.default_top_k || 5);
      setHitThreshold(Number(detail.default_score_threshold || 0));
      setHitRerankModelId(detail.default_rerank_model_id || "");
      setHitEnableRerank(Boolean(detail.default_rerank_model_id));
      setHitResult(null);
      if (docList.length > 0) {
        setInspectDocId(docList[0].id);
      } else {
        setInspectDocId("");
        setChunksData({ total: 0, offset: 0, limit: 25, items: [] });
      }
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function refreshActiveKb(kbId: string) {
    const [detail, docRes] = await Promise.all([
      apiFetch(`/knowledge-bases/${kbId}`),
      apiFetch(`/knowledge-bases/${kbId}/documents`),
    ]);
    setActiveKb(detail);
    setDocuments(docRes.items || []);
    await loadAll();
  }

  async function loadChunks(kbId: string, docId: string, offset = 0, q = chunkQuery) {
    if (!kbId || !docId) return;
    setLoadingChunks(true);
    setError("");
    try {
      const params = new URLSearchParams({ offset: String(offset), limit: "25" });
      if (q.trim()) params.set("q", q.trim());
      const res = await apiFetch(`/knowledge-bases/${kbId}/documents/${docId}/chunks?${params.toString()}`);
      const items = res.items || [];
      setChunksData({
        total: res.total || 0,
        offset: res.offset || 0,
        limit: res.limit || 25,
        items,
      });
      setSelectedChunkId((prev) => (items.some((c: any) => c.id === prev) ? prev : items[0]?.id || ""));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoadingChunks(false);
    }
  }

  useEffect(() => {
    if (activeKb && detailTab === "chunks" && inspectDocId) {
      loadChunks(activeKb.id, inspectDocId, 0, chunkQuery);
    }
  }, [activeKb?.id, detailTab, inspectDocId]);

  const hasPendingDocs = useMemo(
    () => documents.some((d) => d.status === "pending" || d.status === "processing"),
    [documents],
  );
  const outdatedDocsCount = useMemo(
    () => documents.filter((d) => d.is_outdated).length,
    [documents],
  );

  // Auto-poll while any document in the active KB is queued/processing asynchronously
  useEffect(() => {
    if (!activeKb?.id || !hasPendingDocs) return;
    let cancelled = false;
    const kbId = activeKb.id;
    const timer = window.setInterval(async () => {
      try {
        const [detail, docRes] = await Promise.all([
          apiFetch(`/knowledge-bases/${kbId}`),
          apiFetch(`/knowledge-bases/${kbId}/documents`),
        ]);
        if (cancelled) return;
        const nextDocs = docRes.items || [];
        setActiveKb(detail);
        setDocuments(nextDocs);
        if (!nextDocs.some((d: any) => d.status === "pending" || d.status === "processing")) {
          loadAll();
        }
      } catch {
        // Ignore transient polling errors
      }
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeKb?.id, hasPendingDocs]);

  function openCreateKbModal() {
    setEditingKb(null);
    setKbScope("tenant");
    setKbSlug("");
    setKbName("");
    setKbDesc("");
    setKbEmbedModelId(embeddingModels[0]?.id || "");
    setKbRerankModelId(rerankModels[0]?.id || "");
    setKbChunkSize(800);
    setKbChunkOverlap(120);
    setKbDefaultTopK(5);
    setKbDefaultMode("hybrid");
    setKbDefaultThreshold(0);
    setError("");
    setShowKbModal(true);
  }

  function openEditKbModal(kb: any) {
    setEditingKb(kb);
    setKbScope(kb.scope || "tenant");
    setKbSlug(kb.slug || "");
    setKbName(kb.name || "");
    setKbDesc(kb.description || "");
    setKbEmbedModelId(kb.embedding_model_id || "");
    setKbRerankModelId(kb.default_rerank_model_id || "");
    setKbChunkSize(kb.chunk_size || 800);
    setKbChunkOverlap(kb.chunk_overlap ?? 120);
    setKbDefaultTopK(kb.default_top_k || 5);
    setKbDefaultMode(kb.default_retrieval_mode || "hybrid");
    setKbDefaultThreshold(Number(kb.default_score_threshold || 0));
    setError("");
    setShowKbModal(true);
  }

  async function handleSaveKb(e: React.FormEvent) {
    e.preventDefault();
    setSavingKb(true);
    setError("");
    try {
      const payload = {
        name: kbName.trim(),
        description: kbDesc.trim() || null,
        embedding_model_id: kbEmbedModelId || null,
        default_rerank_model_id: kbRerankModelId || null,
        chunk_size: Number(kbChunkSize),
        chunk_overlap: Number(kbChunkOverlap),
        default_top_k: Number(kbDefaultTopK),
        default_retrieval_mode: kbDefaultMode,
        default_score_threshold: Number(kbDefaultThreshold),
      };
      if (editingKb) {
        await apiFetch(`/knowledge-bases/${editingKb.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
        setNotice(tr(`知识库「${payload.name}」配置已更新`, `Knowledge Base "${payload.name}" updated`));
        if (activeKb?.id === editingKb.id) {
          await refreshActiveKb(editingKb.id);
        } else {
          await loadAll();
        }
      } else {
        const created = await apiFetch("/knowledge-bases", {
          method: "POST",
          body: JSON.stringify({ scope: kbScope, slug: kbSlug.trim(), ...payload }),
        });
        setNotice(tr(`知识库「${created.name}」创建成功，可立即上传文档`, `Knowledge Base "${created.name}" created`));
        await loadAll();
        await openKbWorkspace(created, "documents");
      }
      setShowKbModal(false);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSavingKb(false);
    }
  }

  async function handleUploadFiles(files: FileList | File[] | null) {
    if (!activeKb || !files || files.length === 0) return;
    const fileList = Array.from(files);
    setUploading(true);
    setError("");
    let queuedCount = 0;
    let readyCount = 0;
    const skippedDuplicates: string[] = [];
    const failedMessages: string[] = [];
    try {
      for (let i = 0; i < fileList.length; i += 1) {
        const file = fileList[i];
        setUploadProgress({ current: i + 1, total: fileList.length, filename: file.name });
        const fd = new FormData();
        fd.append("file", file);
        try {
          const res = await apiFetch(`/knowledge-bases/${activeKb.id}/documents/upload?async_mode=true`, {
            method: "POST",
            body: fd,
          });
          if (res.status === "ready") readyCount += 1;
          else if (res.status === "pending" || res.status === "processing") queuedCount += 1;
          else failedMessages.push(`${file.name}: ${res.error_message || tr("解析失败", "Ingestion failed")}`);
        } catch (err: any) {
          const msg = String(err?.message || "");
          if (msg.toLowerCase().includes("identical document content already exists")) {
            skippedDuplicates.push(file.name);
          } else {
            failedMessages.push(`${file.name}: ${msg}`);
          }
        }
      }
      await refreshActiveKb(activeKb.id);
      const noticeParts: string[] = [];
      if (queuedCount > 0) {
        noticeParts.push(
          tr(`已上传 ${queuedCount} 份文档，正在后台自动切片与向量化`, `Uploaded ${queuedCount} document(s); indexing in background`),
        );
      }
      if (readyCount > 0) {
        noticeParts.push(tr(`已完成索引 ${readyCount} 份文档`, `Indexed ${readyCount} document(s)`));
      }
      if (skippedDuplicates.length > 0) {
        noticeParts.push(
          tr(
            `已跳过 ${skippedDuplicates.length} 份重复文档（${skippedDuplicates.slice(0, 3).join("、")}${skippedDuplicates.length > 3 ? "…" : ""}）`,
            `Skipped ${skippedDuplicates.length} duplicate(s): ${skippedDuplicates.slice(0, 3).join(", ")}${skippedDuplicates.length > 3 ? "..." : ""}`,
          ),
        );
      }
      if (noticeParts.length > 0) setNotice(noticeParts.join(" · "));
      if (failedMessages.length > 0) setError(failedMessages.join(" | "));
    } finally {
      setUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function handleDownloadDocument(doc: any) {
    if (!activeKb) return;
    setDownloadingId(doc.id);
    setError("");
    try {
      const resp = await apiRawFetch(`/api/v1/knowledge-bases/${activeKb.id}/documents/${doc.id}/download`);
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ error: { message: resp.statusText } }));
        throw new Error(err?.error?.message || `HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.filename || "document";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setDownloadingId(null);
    }
  }

  async function handleReindexDocument(doc: any) {
    if (!activeKb) return;
    setReindexingId(doc.id);
    setError("");
    try {
      const res = await apiFetch(`/knowledge-bases/${activeKb.id}/documents/${doc.id}/reindex?async_mode=true`, {
        method: "POST",
      });
      await refreshActiveKb(activeKb.id);
      if (res.status === "pending" || res.status === "processing") {
        setNotice(tr(`文档「${doc.filename}」已加入后台重建队列`, `Queued "${doc.filename}" for background reindex`));
      } else if (res.status === "ready") {
        setNotice(tr(`文档「${doc.filename}」已完成重新切片与索引（${res.chunk_count} 切片）`, `Reindexed "${doc.filename}" (${res.chunk_count} chunks)`));
      } else {
        setError(res.error_message || tr("重新索引失败", "Reindex failed"));
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setReindexingId(null);
    }
  }

  async function handleReindexAll() {
    if (!activeKb) return;
    setReindexingAll(true);
    setError("");
    try {
      const res = await apiFetch(`/knowledge-bases/${activeKb.id}/reindex?async_mode=true`, { method: "POST" });
      await refreshActiveKb(activeKb.id);
      if (res.status === "scheduled") {
        setNotice(
          tr(
            `已触发全库异步重建（共 ${res.total} 份文档），状态将自动刷新`,
            `Scheduled background reindex for ${res.total} document(s); status will update automatically`,
          ),
        );
      } else {
        setNotice(
          tr(
            `全库重建完成：成功 ${res.ready} 份，失败 ${res.failed} 份，共 ${res.chunk_count} 个切片`,
            `KB reindex complete: ${res.ready} ready, ${res.failed} failed (${res.chunk_count} total chunks)`,
          ),
        );
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setReindexingAll(false);
    }
  }

  async function executeConfirmDelete() {
    if (!confirmDelete) return;
    const { kind, item } = confirmDelete;
    setConfirmDelete(null);
    setError("");
    try {
      if (kind === "kb") {
        await apiFetch(`/knowledge-bases/${item.id}`, { method: "DELETE" });
        if (activeKb?.id === item.id) setActiveKb(null);
        setNotice(tr(`知识库「${item.name}」已删除`, `Knowledge Base "${item.name}" deleted`));
        await loadAll();
      } else if (activeKb) {
        await apiFetch(`/knowledge-bases/${activeKb.id}/documents/${item.id}`, { method: "DELETE" });
        if (inspectDocId === item.id) setInspectDocId("");
        setNotice(tr(`文档「${item.filename}」已删除`, `Document "${item.filename}" deleted`));
        await refreshActiveKb(activeKb.id);
      }
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function runHitTest(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!activeKb || !hitQuery.trim()) return;
    setHitLoading(true);
    setError("");
    try {
      const res = await apiFetch(`/knowledge-bases/${activeKb.id}/hit-test`, {
        method: "POST",
        body: JSON.stringify({
          query: hitQuery.trim(),
          top_k: Number(hitTopK),
          retrieval_mode: hitMode,
          enable_rerank: hitEnableRerank,
          rerank_model_id: hitEnableRerank ? hitRerankModelId || null : null,
          score_threshold: Number(hitThreshold),
        }),
      });
      setHitResult(res);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setHitLoading(false);
    }
  }

  const totalDocs = kbs.reduce((acc, k) => acc + (k.document_count || 0), 0);
  const totalChunks = kbs.reduce((acc, k) => acc + (k.chunk_count || 0), 0);

  return (
    <div className="space-y-6">
      {activeKb ? (
        /* ==================== Full-Width KB Detail Workspace ==================== */
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                onClick={() => setActiveKb(null)}
                className="inline-flex items-center gap-1.5 text-xs bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 px-3 py-1.5 rounded-xl transition shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> {tr("返回知识库", "Back to Knowledge")}
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-lg font-semibold text-white truncate">{activeKb.name}</h2>
                  <span className="text-[11px] font-mono text-zinc-400 bg-zinc-900 border border-zinc-800 px-2 py-0.5 rounded-full">
                    {activeKb.slug}
                  </span>
                  <span
                    className={`text-[10px] px-2 py-0.5 rounded-full border font-medium ${
                      activeKb.scope === "global"
                        ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
                        : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                    }`}
                  >
                    {activeKb.scope}
                  </span>
                </div>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {activeKb.description || tr("企业多租户知识库（混合检索 + Rerank）", "Enterprise multi-tenant Knowledge Base (Hybrid Search + Rerank)")}
                </p>
              </div>
            </div>

            {canWriteKb(activeKb) && (
              <div className="flex items-center gap-2">
                <button
                  onClick={handleReindexAll}
                  disabled={reindexingAll || documents.length === 0}
                  className="inline-flex items-center gap-1.5 text-xs bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-100 px-3 py-1.5 rounded-xl transition"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-emerald-400 ${reindexingAll ? "animate-spin" : ""}`} />
                  {reindexingAll ? tr("重建索引中...", "Reindexing...") : tr("全库重建索引", "Reindex All")}
                </button>
                <button
                  onClick={() => openEditKbModal(activeKb)}
                  className="inline-flex items-center gap-1.5 text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-3 py-1.5 rounded-xl transition"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-400" /> {tr("知识库设置", "KB Settings")}
                </button>
              </div>
            )}
          </div>

          <Toast message={notice} type="success" onClose={() => setNotice("")} />
          {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

          {/* Summary Strip */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-3.5 space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                <Database className="w-3.5 h-3.5 text-indigo-400" /> {tr("文档 / 切片", "Docs / Chunks")}
              </div>
              <div className="text-base font-semibold text-white">
                {activeKb.document_count} <span className="text-xs font-normal text-zinc-400">{tr("份文档", "docs")}</span> ·{" "}
                {activeKb.chunk_count} <span className="text-xs font-normal text-zinc-400">{tr("切片", "chunks")}</span>
              </div>
            </div>

            <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-3.5 space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-sky-400" /> {tr("Embedding 向量模型", "Embedding Model")}
              </div>
              <div className="text-xs font-medium text-white truncate">
                {activeKb.embedding_model_id && modelById[activeKb.embedding_model_id] ? (
                  <span className="text-sky-300">{modelById[activeKb.embedding_model_id].display_name}</span>
                ) : (
                  <span className="text-amber-300">{tr("未绑定（自动降级关键词检索）", "Unbound (Keyword fallback)")}</span>
                )}
              </div>
            </div>

            <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-3.5 space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-violet-400" /> {tr("默认 Rerank 模型", "Default Rerank")}
              </div>
              <div className="text-xs font-medium text-white truncate">
                {activeKb.default_rerank_model_id && modelById[activeKb.default_rerank_model_id] ? (
                  <span className="text-violet-300">{modelById[activeKb.default_rerank_model_id].display_name}</span>
                ) : (
                  <span className="text-zinc-400">{tr("未启用（仅 RRF 融合）", "Disabled (RRF only)")}</span>
                )}
              </div>
            </div>

            <div className="bg-zinc-900/80 border border-zinc-800 rounded-2xl p-3.5 space-y-1">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-emerald-400" /> {tr("切片与默认召回", "Chunking & Recall")}
              </div>
              <div className="text-xs text-zinc-300 font-mono">
                {activeKb.chunk_size}/{activeKb.chunk_overlap} · {activeKb.default_retrieval_mode} · K={activeKb.default_top_k}
              </div>
            </div>
          </div>

          {/* Workspace Tabs */}
          <div className="flex items-center gap-1.5 border-b border-zinc-800 pb-2">
            {(
              [
                { id: "documents", label: tr(`文档管理 (${documents.length})`, `Documents (${documents.length})`), icon: <FileText className="w-3.5 h-3.5" /> },
                { id: "chunks", label: tr("切片预览 (Chunk Inspector)", "Chunk Inspector"), icon: <Layers className="w-3.5 h-3.5" /> },
                { id: "hit_test", label: tr("召回测试 (Hit Testing)", "Hit Testing"), icon: <FlaskConical className="w-3.5 h-3.5" /> },
              ] as const
            ).map((tb) => {
              const active = detailTab === tb.id;
              return (
                <button
                  key={tb.id}
                  onClick={() => setDetailTab(tb.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium transition ${
                    active
                      ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                      : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900 border border-transparent"
                  }`}
                >
                  {tb.icon}
                  {tb.label}
                </button>
              );
            })}
          </div>

          {/* Outdated Index Warning Banner */}
          {outdatedDocsCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 bg-amber-500/10 border border-amber-500/30 rounded-2xl px-4 py-3">
              <div className="flex items-start gap-2.5 text-xs text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
                <div>
                  <div className="font-medium">
                    {tr(
                      `检测到 ${outdatedDocsCount} 份文档的向量模型或切片参数已过期`,
                      `${outdatedDocsCount} document(s) have an outdated embedding model or chunking config`,
                    )}
                  </div>
                  <div className="text-[11px] text-amber-200/80 mt-0.5">
                    {tr(
                      "更换 Embedding 模型或调整切片大小后，旧文档可能无法命中向量检索。建议立即重建索引以保持一致。",
                      "After changing the Embedding model or chunk size, older documents may be skipped by vector search. Reindex to stay consistent.",
                    )}
                  </div>
                </div>
              </div>
              {canWriteKb(activeKb) && (
                <button
                  type="button"
                  onClick={handleReindexAll}
                  disabled={reindexingAll || hasPendingDocs}
                  className="inline-flex items-center gap-1.5 text-xs font-medium bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-zinc-950 px-3 py-1.5 rounded-xl transition shrink-0"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${reindexingAll || hasPendingDocs ? "animate-spin" : ""}`} />
                  {tr("一键重建过期索引", "Reindex Outdated Now")}
                </button>
              )}
            </div>
          )}

          {/* Tab 1: Documents */}
          {detailTab === "documents" && (
            <div className="space-y-4">
              {canWriteKb(activeKb) && (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    handleUploadFiles(e.dataTransfer.files);
                  }}
                  className={`border-2 border-dashed rounded-2xl p-6 text-center transition ${
                    dragOver
                      ? "border-indigo-500 bg-indigo-500/10"
                      : "border-zinc-800 bg-zinc-900/50 hover:border-zinc-700"
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.docx,.xlsx,.md,.markdown,.txt"
                    className="hidden"
                    onChange={(e) => handleUploadFiles(e.target.files)}
                  />
                  <div className="flex flex-col items-center gap-2">
                    <div className="w-10 h-10 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-300">
                      {uploading ? <Loader2 className="w-5 h-5 animate-spin" /> : <Upload className="w-5 h-5" />}
                    </div>
                    <div className="text-sm font-medium text-white">
                      {uploading && uploadProgress
                        ? tr(
                            `正在上传 (${uploadProgress.current}/${uploadProgress.total})：${uploadProgress.filename}`,
                            `Uploading (${uploadProgress.current}/${uploadProgress.total}): ${uploadProgress.filename}`,
                          )
                        : tr("拖拽多个文档到此处，或点击批量上传", "Drag & drop multiple documents here, or click to upload")}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {tr(
                        "支持多文件批量上传（PDF、DOCX、XLSX、Markdown、TXT，单文件上限 25 MB），同内容自动去重、后台异步索引",
                        "Supports batch upload (PDF, DOCX, XLSX, Markdown, TXT · 25 MB max), SHA-256 deduplication & async indexing",
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => fileInputRef.current?.click()}
                      className="mt-1 inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium px-4 py-2 rounded-xl transition"
                    >
                      <Upload className="w-3.5 h-3.5" /> {tr("选择文件上传", "Choose Files")}
                    </button>
                  </div>
                </div>
              )}

              <div className="bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-zinc-950/70 border-b border-zinc-800 text-[11px] text-zinc-400 uppercase tracking-wider">
                      <tr>
                        <th className="px-4 py-3">{tr("文档名称", "Document")}</th>
                        <th className="px-4 py-3">{tr("状态", "Status")}</th>
                        <th className="px-4 py-3">{tr("索引模式", "Index Mode")}</th>
                        <th className="px-4 py-3">{tr("切片 / 字符", "Chunks / Chars")}</th>
                        <th className="px-4 py-3">{tr("大小", "Size")}</th>
                        <th className="px-4 py-3 text-right">{tr("操作", "Actions")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {documents.map((doc) => (
                        <tr
                          key={doc.id}
                          onClick={() => {
                            setInspectDocId(doc.id);
                            setDetailTab("chunks");
                          }}
                          className="group cursor-pointer hover:bg-indigo-500/10 transition"
                        >
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-2.5">
                              {fileTypeIcon(doc.file_type)}
                              <div className="min-w-0">
                                <div
                                  className="font-medium text-zinc-100 group-hover:text-indigo-300 truncate max-w-[260px] transition"
                                  title={doc.filename}
                                >
                                  {doc.filename}
                                </div>
                                {doc.error_message && (
                                  <div className="text-[11px] text-rose-400 truncate max-w-[300px]" title={doc.error_message}>
                                    {doc.error_message}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {doc.status === "ready" ? (
                                <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                  <CheckCircle2 className="w-3 h-3" /> {tr("就绪", "Ready")}
                                </span>
                              ) : doc.status === "failed" ? (
                                <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30">
                                  <XCircle className="w-3 h-3" /> {tr("失败", "Failed")}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                  <Loader2 className="w-3 h-3 animate-spin" />{" "}
                                  {doc.status === "processing" ? tr("索引中", "Indexing") : tr("排队中", "Queued")}
                                </span>
                              )}
                              {doc.is_outdated && (
                                <span
                                  className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30"
                                  title={tr("向量模型或切片参数已变更，建议重建索引", "Embedding model or chunking config changed; reindex recommended")}
                                >
                                  <AlertTriangle className="w-2.5 h-2.5" /> {tr("索引过期", "Outdated")}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-3">
                            {doc.metadata?.vector_indexed ? (
                              <span className="text-[11px] px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/30 font-mono">
                                {tr("向量 + 关键词", "Vector + KW")}
                                {doc.metadata?.embedding_dim ? ` (${doc.metadata.embedding_dim}d)` : ""}
                              </span>
                            ) : (
                              <span className="text-[11px] px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-400 border border-zinc-700">
                                {tr("仅关键词", "Keyword Only")}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 font-mono text-zinc-300">
                            {doc.chunk_count} / {(doc.char_count || 0).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-zinc-400">{formatBytes(doc.size_bytes)}</td>
                          <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  setInspectDocId(doc.id);
                                  setDetailTab("chunks");
                                }}
                                className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-indigo-600 text-[11px] text-zinc-200 hover:text-white transition"
                              >
                                {tr("切片预览", "Chunks")}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDownloadDocument(doc)}
                                disabled={downloadingId === doc.id}
                                className="p-1.5 rounded-lg bg-zinc-800 hover:bg-sky-600 text-sky-400 hover:text-white disabled:opacity-40 transition"
                                title={tr("下载原文件", "Download original file")}
                              >
                                {downloadingId === doc.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Download className="w-3.5 h-3.5" />
                                )}
                              </button>
                              {canWriteKb(activeKb) && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleReindexDocument(doc)}
                                    disabled={reindexingId === doc.id}
                                    className="p-1.5 rounded-lg bg-zinc-800 hover:bg-emerald-600 text-emerald-400 hover:text-white disabled:opacity-40 transition"
                                    title={tr("重新切片并索引", "Reindex document")}
                                  >
                                    <RefreshCw className={`w-3.5 h-3.5 ${reindexingId === doc.id ? "animate-spin" : ""}`} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDelete({ kind: "doc", item: doc })}
                                    className="p-1.5 rounded-lg bg-zinc-800 hover:bg-rose-600 text-zinc-400 hover:text-white transition"
                                    title={tr("删除文档", "Delete document")}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                      {documents.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-4 py-10 text-center text-zinc-500">
                            {tr("当前知识库还没有上传文档，在上方拖拽或选择文件即可开始入库。", "No documents uploaded yet. Drop or choose files above to ingest.")}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Tab 2: Chunk Inspector */}
          {detailTab === "chunks" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3 bg-zinc-900 border border-zinc-800 rounded-2xl p-3.5">
                <select
                  className="bg-zinc-950 border border-zinc-800 rounded-xl px-3 py-2 text-xs text-zinc-100 min-w-[220px]"
                  value={inspectDocId}
                  onChange={(e) => setInspectDocId(e.target.value)}
                >
                  {documents.length === 0 && <option value="">{tr("-- 暂无文档 --", "-- No documents --")}</option>}
                  {documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.filename} ({d.chunk_count} chunks)
                    </option>
                  ))}
                </select>
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-8 pr-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                    placeholder={tr("在切片正文中搜索关键字...", "Search inside chunk content...")}
                    value={chunkQuery}
                    onChange={(e) => setChunkQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && inspectDocId) loadChunks(activeKb.id, inspectDocId, 0, chunkQuery);
                    }}
                  />
                </div>
                <button
                  onClick={() => inspectDocId && loadChunks(activeKb.id, inspectDocId, 0, chunkQuery)}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3.5 py-2 rounded-xl transition"
                >
                  {tr("检索切片", "Filter")}
                </button>
                <span className="text-[11px] text-zinc-400 font-mono">
                  {tr(`共 ${chunksData.total} 个切片`, `${chunksData.total} chunks`)}
                </span>
              </div>

              {loadingChunks ? (
                <div className="flex items-center justify-center py-12 text-xs text-zinc-400 gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-400" /> {tr("正在加载切片...", "Loading chunks...")}
                </div>
              ) : chunksData.items.length === 0 ? (
                <div className="text-center py-12 text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-2xl">
                  {tr("没有匹配的切片数据", "No chunks found")}
                </div>
              ) : (() => {
                const selectedChunk =
                  chunksData.items.find((c) => c.id === selectedChunkId) || chunksData.items[0];
                const inspectDoc = documents.find((d) => d.id === inspectDocId);
                return (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    {/* Left: Selectable Chunk Metadata List */}
                    <div className="lg:col-span-5 bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden flex flex-col max-h-[640px]">
                      <div className="px-3.5 py-2.5 border-b border-zinc-800/80 flex items-center justify-between text-[11px] text-zinc-400 bg-zinc-950/40 shrink-0">
                        <span className="font-medium text-zinc-300">
                          {tr("切片列表", "Chunk List")}
                        </span>
                        <span className="font-mono">
                          {chunksData.offset + 1}–{Math.min(chunksData.offset + chunksData.limit, chunksData.total)} / {chunksData.total}
                        </span>
                      </div>

                      <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/60">
                        {chunksData.items.map((c) => {
                          const isSelected = selectedChunk?.id === c.id;
                          return (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => setSelectedChunkId(c.id)}
                              className={`w-full text-left px-3.5 py-3 transition border-l-2 ${
                                isSelected
                                  ? "bg-indigo-500/15 border-l-indigo-500"
                                  : "border-l-transparent hover:bg-zinc-800/50"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className={`text-[11px] font-mono font-semibold px-1.5 py-0.5 rounded ${
                                      isSelected
                                        ? "bg-indigo-600 text-white"
                                        : "bg-indigo-500/15 text-indigo-300"
                                    }`}
                                  >
                                    #{c.chunk_index}
                                  </span>
                                  <span className="text-[11px] text-zinc-400 font-mono truncate">
                                    {c.char_count} chars · ~{c.token_estimate} tok
                                  </span>
                                </div>
                                <span
                                  className={`text-[10px] px-1.5 py-0.5 rounded-full font-mono shrink-0 ${
                                    c.has_embedding
                                      ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                                      : "bg-zinc-800 text-zinc-400 border border-zinc-700"
                                  }`}
                                >
                                  {c.has_embedding ? `${c.embedding_dim}d` : tr("无向量", "KW")}
                                </span>
                              </div>

                              {(c.metadata?.page || c.metadata?.sheet || c.metadata?.section) && (
                                <div className="flex flex-wrap items-center gap-1 mb-1">
                                  {c.metadata?.page && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                                      P.{c.metadata.page}
                                    </span>
                                  )}
                                  {c.metadata?.sheet && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                                      {c.metadata.sheet}
                                    </span>
                                  )}
                                  {c.metadata?.section && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-300 max-w-[180px] truncate">
                                      § {c.metadata.section}
                                    </span>
                                  )}
                                </div>
                              )}

                              <p className="text-[11px] text-zinc-400 line-clamp-2 leading-relaxed">
                                {c.content}
                              </p>
                            </button>
                          );
                        })}
                      </div>

                      {chunksData.total > chunksData.limit && (
                        <div className="px-3 py-2.5 border-t border-zinc-800/80 bg-zinc-950/40 flex items-center justify-between shrink-0">
                          <button
                            type="button"
                            disabled={chunksData.offset <= 0}
                            onClick={() =>
                              loadChunks(activeKb.id, inspectDocId, Math.max(0, chunksData.offset - chunksData.limit))
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs transition"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" /> {tr("上一页", "Prev")}
                          </button>
                          <span className="text-[11px] text-zinc-500 font-mono">
                            {Math.floor(chunksData.offset / chunksData.limit) + 1} /{" "}
                            {Math.max(1, Math.ceil(chunksData.total / chunksData.limit))}
                          </span>
                          <button
                            type="button"
                            disabled={chunksData.offset + chunksData.limit >= chunksData.total}
                            onClick={() => loadChunks(activeKb.id, inspectDocId, chunksData.offset + chunksData.limit)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-xs transition"
                          >
                            {tr("下一页", "Next")} <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Right: Selected Chunk Content Inspector */}
                    <div className="lg:col-span-7 bg-zinc-900 border border-zinc-800 rounded-2xl overflow-hidden flex flex-col max-h-[640px]">
                      {selectedChunk ? (
                        <>
                          <div className="px-4 py-3 border-b border-zinc-800/80 bg-zinc-950/40 flex flex-wrap items-center justify-between gap-2 shrink-0">
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                                Chunk #{selectedChunk.chunk_index}
                              </span>
                              {inspectDoc && (
                                <span className="text-xs text-zinc-300 truncate max-w-[220px]" title={inspectDoc.filename}>
                                  {inspectDoc.filename}
                                </span>
                              )}
                              <span className="text-[11px] text-zinc-400 font-mono">
                                {selectedChunk.char_count} chars · ~{selectedChunk.token_estimate} tok
                              </span>
                            </div>

                            <div className="flex items-center gap-2">
                              <span
                                className={`text-[10px] px-2 py-0.5 rounded-full font-mono ${
                                  selectedChunk.has_embedding
                                    ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                                    : "bg-zinc-800 text-zinc-400 border border-zinc-700"
                                }`}
                              >
                                {selectedChunk.has_embedding
                                  ? `vector (${selectedChunk.embedding_dim}d)`
                                  : tr("仅关键词索引", "keyword only")}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(selectedChunk.content || "");
                                  setCopiedChunkId(selectedChunk.id);
                                  setTimeout(() => setCopiedChunkId(null), 1500);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[11px] text-zinc-200 transition"
                              >
                                {copiedChunkId === selectedChunk.id ? (
                                  <>
                                    <Check className="w-3 h-3 text-emerald-400" />
                                    <span className="text-emerald-400">{tr("已复制", "Copied")}</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3 h-3" />
                                    <span>{tr("复制内容", "Copy")}</span>
                                  </>
                                )}
                              </button>
                            </div>
                          </div>

                          {(selectedChunk.metadata?.page ||
                            selectedChunk.metadata?.sheet ||
                            selectedChunk.metadata?.section) && (
                            <div className="px-4 py-2 border-b border-zinc-800/60 flex flex-wrap items-center gap-1.5 text-[11px] shrink-0">
                              {selectedChunk.metadata?.page && (
                                <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                                  Page {selectedChunk.metadata.page}
                                </span>
                              )}
                              {selectedChunk.metadata?.sheet && (
                                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                                  Sheet: {selectedChunk.metadata.sheet}
                                </span>
                              )}
                              {selectedChunk.metadata?.section && (
                                <span className="px-2 py-0.5 rounded bg-violet-500/15 text-violet-300">
                                  § {selectedChunk.metadata.section}
                                </span>
                              )}
                            </div>
                          )}

                          <div className="flex-1 overflow-y-auto p-4">
                            <pre className="whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-100 bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-4 font-sans min-h-[260px]">
                              {selectedChunk.content}
                            </pre>
                          </div>
                        </>
                      ) : (
                        <div className="flex items-center justify-center h-64 text-xs text-zinc-500">
                          {tr("请在左侧选择一个切片查看完整正文", "Select a chunk on the left to inspect its full content")}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* Tab 3: Hit Testing */}
          {detailTab === "hit_test" && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left Query & Parameters */}
              <form
                onSubmit={runHitTest}
                className="lg:col-span-4 bg-zinc-900 border border-zinc-800 rounded-2xl p-4 space-y-4 h-fit"
              >
                <div>
                  <label className="block text-xs font-medium text-zinc-300 mb-1.5">
                    {tr("测试查询文本（Query）", "Test Query")}
                  </label>
                  <textarea
                    rows={4}
                    required
                    className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-xl px-3 py-2.5 text-xs text-zinc-100 focus:outline-none"
                    placeholder={tr("输入要测试召回的问题或关键词...", "Enter a question or keywords to test retrieval...")}
                    value={hitQuery}
                    onChange={(e) => setHitQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                        e.preventDefault();
                        void runHitTest();
                      }
                    }}
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">{tr("召回模式", "Retrieval Mode")}</label>
                    <select
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-2.5 py-2 text-xs text-zinc-100"
                      value={hitMode}
                      onChange={(e) => setHitMode(e.target.value as any)}
                    >
                      <option value="hybrid">{tr("混合检索 (Hybrid RRF)", "Hybrid (Vector + KW)")}</option>
                      <option value="vector">{tr("纯向量 (Vector)", "Vector Only")}</option>
                      <option value="keyword">{tr("纯关键词 (Keyword)", "Keyword Only")}</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] text-zinc-400 mb-1">Top-K</label>
                    <input
                      type="number"
                      min={1}
                      max={50}
                      className="w-full bg-zinc-950 border border-zinc-800 rounded-xl px-2.5 py-2 text-xs text-zinc-100"
                      value={hitTopK}
                      onChange={(e) => setHitTopK(Number(e.target.value))}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between text-[11px] text-zinc-400 mb-1">
                    <span>{tr("分数阈值 (Score Threshold)", "Score Threshold")}</span>
                    <span className="font-mono text-indigo-300">{hitThreshold.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    className="w-full accent-indigo-500"
                    value={hitThreshold}
                    onChange={(e) => setHitThreshold(Number(e.target.value))}
                  />
                </div>

                {/* Rerank Toggle Box */}
                <div className="rounded-xl bg-zinc-950/70 border border-zinc-800 p-3 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-xs font-medium text-zinc-100 flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-violet-400" /> {tr("启用 Cross-Encoder 重排", "Enable Rerank")}
                      </div>
                      <div className="text-[10px] text-zinc-500">
                        {tr("对比关闭与开启 Rerank 的排序与分数变化", "Compare RRF vs Cross-Encoder rerank scores")}
                      </div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={hitEnableRerank}
                      onClick={() => setHitEnableRerank((v) => !v)}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                        hitEnableRerank ? "bg-indigo-600" : "bg-zinc-700"
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow transition ${
                          hitEnableRerank ? "translate-x-4" : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>

                  {hitEnableRerank && (
                    <div>
                      <label className="block text-[10px] text-zinc-400 mb-1">{tr("Rerank 模型", "Rerank Model")}</label>
                      <select
                        className="w-full bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1.5 text-xs text-zinc-100"
                        value={hitRerankModelId}
                        onChange={(e) => setHitRerankModelId(e.target.value)}
                      >
                        <option value="">
                          {activeKb.default_rerank_model_id
                            ? tr("-- 使用知识库默认 Rerank 模型 --", "-- Use KB default rerank model --")
                            : tr("-- 未配置 Rerank 模型（请在模型网关添加）--", "-- No rerank model configured --")}
                        </option>
                        {rerankModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.display_name} ({m.model_id})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={hitLoading || !hitQuery.trim()}
                  className="w-full inline-flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white text-xs font-medium py-2.5 rounded-xl transition"
                >
                  {hitLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FlaskConical className="w-3.5 h-3.5" />}
                  {hitLoading ? tr("检索中...", "Searching...") : tr("执行召回测试", "Run Hit Test")}
                </button>
              </form>

              {/* Right Results Panel */}
              <div className="lg:col-span-8 space-y-3.5">
                {hitResult ? (
                  <>
                    {/* Diagnostics Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-zinc-900 border border-zinc-800 rounded-2xl px-4 py-3 text-[11px]">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-mono">
                          mode: {hitResult.stats?.effective_mode}
                        </span>
                        <span className="text-zinc-400">
                          vec: <b className="text-zinc-200">{hitResult.stats?.vector_candidates ?? 0}</b> · kw:{" "}
                          <b className="text-zinc-200">{hitResult.stats?.keyword_candidates ?? 0}</b>
                        </span>
                        {hitResult.stats?.rerank_applied ? (
                          <span className="px-2 py-0.5 rounded-md bg-violet-500/15 text-violet-300 border border-violet-500/30">
                            Rerank: {hitResult.stats?.rerank_model || "ON"}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-400">
                            {tr("Rerank 未生效 (RRF)", "Rerank Off (RRF)")}
                          </span>
                        )}
                      </div>
                      <span className="text-zinc-400 font-mono">
                        {hitResult.hits.length} {tr("条命中", "hits")} · {hitResult.stats?.latency_ms}ms
                      </span>
                    </div>

                    {/* Graceful Fallback Banners */}
                    {(hitResult.stats?.fallback_reason || hitResult.stats?.rerank_fallback) && (
                      <div className="flex items-start gap-2 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          {hitResult.stats?.fallback_reason && (
                            <div>
                              {tr("检索降级提示：", "Retrieval fallback: ")}
                              <code className="font-mono">{hitResult.stats.fallback_reason}</code>
                            </div>
                          )}
                          {hitResult.stats?.rerank_fallback && (
                            <div>
                              {tr("Rerank 调用异常，已自动无感回退至 RRF 排序：", "Rerank failed; gracefully fell back to RRF ranking: ")}
                              <span className="font-mono">{hitResult.stats.rerank_error}</span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Hit Cards */}
                    {hitResult.hits.map((h, idx) => (
                      <div key={h.chunk_id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-4 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="w-6 h-6 rounded-lg bg-indigo-600 text-white text-[11px] font-semibold flex items-center justify-center">
                              #{idx + 1}
                            </span>
                            <span className="text-xs font-medium text-white">{h.filename}</span>
                            <span className="text-[11px] font-mono text-zinc-400">Chunk #{h.chunk_index}</span>
                            {h.metadata?.page && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300">
                                Page {h.metadata.page}
                              </span>
                            )}
                            {h.metadata?.section && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 max-w-[200px] truncate">
                                § {h.metadata.section}
                              </span>
                            )}
                          </div>

                          {/* Score Breakdown Pills (RRF vs Rerank) */}
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                            <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                              Score: {Number(h.score).toFixed(4)}
                            </span>
                            {h.rerank_score !== null && h.rerank_score !== undefined && (
                              <span className="px-2 py-0.5 rounded-md bg-violet-500/15 text-violet-300 border border-violet-500/30">
                                Rerank: {Number(h.rerank_score).toFixed(4)}
                              </span>
                            )}
                            {h.rrf_score !== null && h.rrf_score !== undefined && (
                              <span className="px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                                RRF: {Number(h.rrf_score).toFixed(4)}
                              </span>
                            )}
                            {h.vector_score !== null && h.vector_score !== undefined && (
                              <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300">
                                Vec: {Number(h.vector_score).toFixed(3)}
                              </span>
                            )}
                            {h.keyword_score !== null && h.keyword_score !== undefined && (
                              <span className="px-2 py-0.5 rounded-md bg-zinc-800 text-zinc-300">
                                KW: {Number(h.keyword_score).toFixed(2)}
                              </span>
                            )}
                          </div>
                        </div>
                        <pre className="whitespace-pre-wrap break-words text-xs leading-relaxed text-zinc-200 bg-zinc-950/70 border border-zinc-800/80 rounded-xl p-3 font-sans">
                          {h.content}
                        </pre>
                      </div>
                    ))}

                    {hitResult.hits.length === 0 && (
                      <div className="text-center py-12 text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-2xl">
                        {tr("没有命中符合阈值条件的切片，可尝试降低 Score Threshold 或更换查询词。", "No chunks matched the query and threshold. Try lowering Score Threshold or adjusting the query.")}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex flex-col items-center justify-center py-16 text-center bg-zinc-900/40 border border-dashed border-zinc-800 rounded-2xl space-y-2">
                    <FlaskConical className="w-8 h-8 text-indigo-400/70" />
                    <div className="text-sm font-medium text-zinc-200">
                      {tr("三段式召回效果沙盒（Hybrid RRF → Cross-Encoder Rerank → Top-K）", "Three-Stage Retrieval Sandbox (Hybrid RRF → Cross-Encoder Rerank → Top-K)")}
                    </div>
                    <div className="text-xs text-zinc-400 max-w-md">
                      {tr(
                        "在左侧输入问题并点击「执行召回测试」，可实时对比 Vector、Keyword、RRF 与 Rerank 分数及命中切片内容。",
                        "Enter a query on the left and run Hit Testing to inspect Vector, Keyword, RRF, and Rerank scores side by side.",
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* ==================== Knowledge Base List View ==================== */
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-xl font-semibold text-white flex items-center gap-2.5">
                <span className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-500/25 to-sky-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-300">
                  <BookOpen className="w-4 h-4" />
                </span>
                {tr("企业知识库（Knowledge Base · RAG）", "Knowledge Bases (RAG)")}
              </h2>
              <p className="text-xs text-zinc-400 mt-1">
                {tr(
                  "支持 PDF / DOCX / XLSX / Markdown / TXT 文档切片与 pgvector 混合检索（RRF + Cross-Encoder Rerank），一键挂载给 Agent",
                  "Ingest PDF, DOCX, XLSX, Markdown, and TXT documents with pgvector Hybrid Search (RRF + Cross-Encoder Rerank) and bind directly to Agents",
                )}
              </p>
            </div>
            <button
              onClick={openCreateKbModal}
              className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3.5 py-2 rounded-xl transition shadow-md shadow-indigo-600/20"
            >
              <Plus className="w-3.5 h-3.5" /> {tr("新建知识库", "New Knowledge Base")}
            </button>
          </div>

          <Toast message={notice} type="success" onClose={() => setNotice("")} />
          {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

          {/* Search, Scope Filter & Quick Stats */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-xl pl-8 pr-3 py-2 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500"
                  placeholder={tr("搜索知识库名称或标识...", "Search knowledge bases...")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <div className="flex items-center gap-1 bg-zinc-900 border border-zinc-800 rounded-xl p-1 text-[11px]">
                {(
                  [
                    { id: "", label: tr("全部", "All") },
                    { id: "tenant", label: tr("租户私有", "Tenant") },
                    { id: "global", label: tr("全局共享", "Global") },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.id}
                    onClick={() => setScopeFilter(s.id)}
                    className={`px-2.5 py-1 rounded-lg transition ${
                      scopeFilter === s.id ? "bg-indigo-600 text-white font-medium" : "text-zinc-400 hover:text-zinc-100"
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-3 text-[11px] text-zinc-400">
              <span>
                {tr("知识库:", "KBs:")} <b className="text-zinc-200">{kbs.length}</b>
              </span>
              <span>
                {tr("文档:", "Docs:")} <b className="text-zinc-200">{totalDocs}</b>
              </span>
              <span>
                {tr("总切片:", "Chunks:")} <b className="text-zinc-200">{totalChunks}</b>
              </span>
            </div>
          </div>

          {/* KB Cards Grid */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredKbs.map((kb) => {
              const emb = kb.embedding_model_id ? modelById[kb.embedding_model_id] : null;
              const rr = kb.default_rerank_model_id ? modelById[kb.default_rerank_model_id] : null;
              return (
                <div
                  key={kb.id}
                  onClick={() => openKbWorkspace(kb, "documents")}
                  className="group cursor-pointer bg-zinc-900 hover:bg-zinc-900/90 border border-zinc-800 hover:border-indigo-500/40 rounded-2xl p-4 space-y-3 transition"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-white group-hover:text-indigo-300 transition truncate">
                        {kb.name}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 truncate">{kb.slug}</div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded-full border ${
                          kb.scope === "global"
                            ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
                            : "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                        }`}
                      >
                        {kb.scope}
                      </span>
                      {canWriteKb(kb) && (
                        <>
                          <button
                            onClick={() => openEditKbModal(kb)}
                            className="p-1 rounded text-zinc-400 hover:text-indigo-300"
                            title={tr("编辑配置", "Edit KB")}
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => setConfirmDelete({ kind: "kb", item: kb })}
                            className="p-1 rounded text-zinc-500 hover:text-rose-400"
                            title={tr("删除知识库", "Delete KB")}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <p className="text-xs text-zinc-400 line-clamp-2 min-h-[2rem]">
                    {kb.description || tr("暂无描述", "No description")}
                  </p>

                  <div className="flex flex-wrap gap-1.5 text-[10px]">
                    {emb ? (
                      <span className="px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300 border border-sky-500/30 truncate max-w-[170px]">
                        Emb: {emb.display_name}
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 border border-amber-500/30">
                        {tr("关键词检索模式", "Keyword-only")}
                      </span>
                    )}
                    {rr && (
                      <span className="px-2 py-0.5 rounded-md bg-violet-500/15 text-violet-300 border border-violet-500/30 truncate max-w-[150px]">
                        Rerank: {rr.display_name}
                      </span>
                    )}
                  </div>

                  <div className="pt-2.5 border-t border-zinc-800/80 flex items-center justify-between text-[11px] text-zinc-400">
                    <span>
                      <b className="text-zinc-200">{kb.document_count}</b> {tr("文档", "docs")} ·{" "}
                      <b className="text-zinc-200">{kb.chunk_count}</b> {tr("切片", "chunks")}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openKbWorkspace(kb, "hit_test");
                      }}
                      className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 font-medium"
                    >
                      <FlaskConical className="w-3 h-3" /> {tr("召回测试", "Hit Test")}
                    </button>
                  </div>
                </div>
              );
            })}
            {filteredKbs.length === 0 && (
              <div className="col-span-full text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-2xl p-10 text-center space-y-2">
                <BookOpen className="w-7 h-7 mx-auto text-zinc-600" />
                <div>
                  {tr(
                    "暂无知识库，点击右上角「新建知识库」上传 PDF / Word / Excel / Markdown 文档并开启 RAG 检索。",
                    "No knowledge bases yet. Click New Knowledge Base to upload PDF, DOCX, XLSX, Markdown, or TXT documents.",
                  )}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* Modal: Create / Edit Knowledge Base */}
      <Modal
        open={showKbModal}
        title={
          editingKb
            ? tr(`编辑知识库 — ${editingKb.name}`, `Edit Knowledge Base — ${editingKb.name}`)
            : tr("新建知识库（Knowledge Base）", "New Knowledge Base")
        }
        subtitle={tr(
          "可不绑定 Embedding 模型直接以关键词模式运行，后续绑定模型后点击「全库重建索引」即可升级为混合向量检索",
          "Works immediately in keyword-only mode without an embedding model; attach one anytime and Reindex All to upgrade to Hybrid Vector Search",
        )}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowKbModal(false);
        }}
      >
        <form onSubmit={handleSaveKb} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("知识库名称", "Name")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder={tr("如 研发规范与运维手册", "e.g. Engineering Runbooks")}
                value={kbName}
                onChange={(e) => setKbName(e.target.value)}
              />
            </div>
            {!editingKb ? (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("唯一标识 (slug)", "Slug")}</label>
                <input
                  required
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
                  placeholder="eng-runbooks"
                  value={kbSlug}
                  onChange={(e) => setKbSlug(e.target.value)}
                />
              </div>
            ) : (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("默认召回模式", "Default Retrieval Mode")}</label>
                <select
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  value={kbDefaultMode}
                  onChange={(e) => setKbDefaultMode(e.target.value as any)}
                >
                  <option value="hybrid">{tr("混合检索 (Hybrid RRF)", "Hybrid (Vector + KW)")}</option>
                  <option value="vector">{tr("纯向量 (Vector)", "Vector Only")}</option>
                  <option value="keyword">{tr("纯关键词 (Keyword)", "Keyword Only")}</option>
                </select>
              </div>
            )}
          </div>

          {!editingKb && isPlatformAdmin && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
                <select
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  value={kbScope}
                  onChange={(e) => {
                    const nextScope = e.target.value;
                    setKbScope(nextScope);
                    if (nextScope === "global") {
                      if (kbEmbedModelId && modelById[kbEmbedModelId]?.scope !== "global") {
                        setKbEmbedModelId("");
                      }
                      if (kbRerankModelId && modelById[kbRerankModelId]?.scope !== "global") {
                        setKbRerankModelId("");
                      }
                    }
                  }}
                >
                  <option value="tenant">{tr("当前租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                  <option value="global">{tr("平台全局共享 (global)", "Global Shared (global)")}</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("默认召回模式", "Default Retrieval Mode")}</label>
                <select
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                  value={kbDefaultMode}
                  onChange={(e) => setKbDefaultMode(e.target.value as any)}
                >
                  <option value="hybrid">{tr("混合检索 (Hybrid RRF)", "Hybrid (Vector + KW)")}</option>
                  <option value="vector">{tr("纯向量 (Vector)", "Vector Only")}</option>
                  <option value="keyword">{tr("纯关键词 (Keyword)", "Keyword Only")}</option>
                </select>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("描述（供 Agent 决定何时检索该知识库）", "Description (helps Agents decide when to search)")}</label>
            <textarea
              rows={2}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs"
              placeholder={tr("如 包含企业财务报销标准、差旅政策与审批流程...", "e.g. Contains finance reimbursement standards, travel policies, and approval workflows...")}
              value={kbDesc}
              onChange={(e) => setKbDesc(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("Embedding 向量模型（可选）", "Embedding Model (Optional)")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs"
                value={kbEmbedModelId}
                onChange={(e) => setKbEmbedModelId(e.target.value)}
              >
                <option value="">{tr("-- 不绑定（仅关键词检索）--", "-- None (Keyword-only fallback) --")}</option>
                {scopedEmbeddingModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.display_name} ({m.model_id})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("默认 Rerank 模型（可选）", "Default Rerank Model (Optional)")}</label>
              <select
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs"
                value={kbRerankModelId}
                onChange={(e) => setKbRerankModelId(e.target.value)}
              >
                <option value="">{tr("-- 不启用（仅 RRF 融合）--", "-- Disabled (RRF only) --")}</option>
                {scopedRerankModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.display_name} ({m.model_id})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">{tr("切片大小 (字符)", "Chunk Size")}</label>
              <input
                type="number"
                min={100}
                max={8000}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-2 text-xs"
                value={kbChunkSize}
                onChange={(e) => setKbChunkSize(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">{tr("重叠字符", "Overlap")}</label>
              <input
                type="number"
                min={0}
                max={4000}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-2 text-xs"
                value={kbChunkOverlap}
                onChange={(e) => setKbChunkOverlap(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">{tr("默认 Top-K", "Default Top-K")}</label>
              <input
                type="number"
                min={1}
                max={50}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-2 text-xs"
                value={kbDefaultTopK}
                onChange={(e) => setKbDefaultTopK(Number(e.target.value))}
              />
            </div>
            <div>
              <label className="block text-[11px] text-zinc-400 mb-1">{tr("默认阈值", "Threshold")}</label>
              <input
                type="number"
                step="0.05"
                min={0}
                max={1}
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-2 text-xs"
                value={kbDefaultThreshold}
                onChange={(e) => setKbDefaultThreshold(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setShowKbModal(false)}
              className="px-4 py-2 text-xs rounded-lg bg-zinc-800 hover:bg-zinc-700"
            >
              {tr("取消", "Cancel")}
            </button>
            <button
              type="submit"
              disabled={savingKb}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40"
            >
              {savingKb
                ? tr("保存中...", "Saving...")
                : editingKb
                  ? tr("保存修改", "Save Changes")
                  : tr("创建知识库", "Create Knowledge Base")}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        open={Boolean(confirmDelete)}
        title={
          confirmDelete?.kind === "kb"
            ? tr("确认删除知识库？", "Delete Knowledge Base?")
            : tr("确认删除文档？", "Delete Document?")
        }
        description={
          confirmDelete?.kind === "kb"
            ? tr(
                `将停用知识库「${confirmDelete.item.name}」，已关联该知识库的 Agent 将不再检索其中的文档。`,
                `Knowledge Base "${confirmDelete?.item?.name}" will be disabled and excluded from agent retrieval.`,
              )
            : tr(
                `将永久移除文档「${confirmDelete?.item?.filename}」及其全部切片与向量。`,
                `Document "${confirmDelete?.item?.filename}" and all its chunks & embeddings will be permanently deleted.`,
              )
        }
        confirmText={tr("确认删除", "Delete")}
        danger
        onCancel={() => setConfirmDelete(null)}
        onConfirm={executeConfirmDelete}
      />
    </div>
  );
}
