import React, { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  GitBranch,
  History,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { ConfirmModal } from "../../components/ConfirmModal";
import { Modal } from "../../components/Modal";
import { Toast } from "../../components/Toast";
import { apiFetch } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { sortSecretsByPreferredCategory } from "../../lib/secrets";

interface SkillsPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
}

function formatFileSize(bytes?: number) {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function SkillsPanel({ tenantId, isPlatformAdmin }: SkillsPanelProps) {
  const { tr } = useI18n();
  const [skills, setSkills] = useState<any[]>([]);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Full-width Skill Detail View state
  const [detailSkill, setDetailSkill] = useState<any | null>(null);
  const [versionsData, setVersionsData] = useState<{ published_version_id: string | null; items: any[] }>({
    published_version_id: null,
    items: [],
  });
  const [selectedVersionId, setSelectedVersionId] = useState<string>("");
  const [selectedFilePath, setSelectedFilePath] = useState<string>("SKILL.md");
  const [fileContent, setFileContent] = useState<string>("");
  const [fileFrontmatter, setFileFrontmatter] = useState<Record<string, any>>({});
  const [loadingFile, setLoadingFile] = useState(false);
  const [renderMode, setRenderMode] = useState<"rendered" | "source">("rendered");
  const [copiedContent, setCopiedContent] = useState(false);
  const [showNewVerForm, setShowNewVerForm] = useState(false);

  // Modals
  const [showInlineModal, setShowInlineModal] = useState(false);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showGithubModal, setShowGithubModal] = useState(false);
  const [ghModalTab, setGhModalTab] = useState<"batch" | "single">("batch");
  const [syncingSkillId, setSyncingSkillId] = useState<string | null>(null);
  const [confirmDeleteSkill, setConfirmDeleteSkill] = useState<any>(null);

  // Inline Skill Form
  const [inScope, setInScope] = useState("tenant");
  const [inSlug, setInSlug] = useState("");
  const [inName, setInName] = useState("");
  const [inDesc, setInDesc] = useState("");
  const [inContent, setInContent] = useState("");
  const [inVerLabel, setInVerLabel] = useState("1.0.0");

  // Upload Progressive Skill Form
  const [upScope, setUpScope] = useState("tenant");
  const [upSlug, setUpSlug] = useState("");
  const [upName, setUpName] = useState("");
  const [upVerLabel, setUpVerLabel] = useState("1.0.0");
  const [upFile, setUpFile] = useState<File | null>(null);

  // GitHub Single Import Form
  const [ghScope, setGhScope] = useState("tenant");
  const [ghUrl, setGhUrl] = useState("");
  const [ghBranch, setGhBranch] = useState("");
  const [ghSubpath, setGhSubpath] = useState("");
  const [ghKind, setGhKind] = useState("progressive");
  const [ghSlug, setGhSlug] = useState("");
  const [ghSecretId, setGhSecretId] = useState("");

  // GitHub Monorepo Batch Sync Form
  const [bScope, setBScope] = useState("tenant");
  const [bUrl, setBUrl] = useState("");
  const [bBranch, setBBranch] = useState("");
  const [bRootSubpath, setBRootSubpath] = useState("skills");
  const [bSecretId, setBSecretId] = useState("");
  const [discovering, setDiscovering] = useState(false);
  const [discoveredRepo, setDiscoveredRepo] = useState<any | null>(null);
  const [selectedSubpaths, setSelectedSubpaths] = useState<Record<string, boolean>>({});
  const [batchResult, setBatchResult] = useState<any | null>(null);

  // New inline version form inside Detail View
  const [newVerLabel, setNewVerLabel] = useState("");
  const [newVerContent, setNewVerContent] = useState("");
  const [newVerLog, setNewVerLog] = useState("");

  async function loadSkills() {
    setError("");
    try {
      const params = new URLSearchParams();
      if (query.trim()) params.set("q", query.trim());
      if (kindFilter) params.set("kind", kindFilter);
      const [sRes, secRes] = await Promise.all([
        apiFetch(`/skills?${params.toString()}`),
        apiFetch("/secrets"),
      ]);
      setSkills(sRes.items || []);
      setSecrets(secRes.items || []);
    } catch (e: any) {
      setError(e.message);
    }
  }

  useEffect(() => {
    if (tenantId) loadSkills();
  }, [tenantId, kindFilter]);

  const { matched: ghSecrets, others: otherSecrets } = useMemo(
    () => sortSecretsByPreferredCategory(secrets, "github_pat"),
    [secrets],
  );

  async function loadVersionFile(skillId: string, versionId: string, path: string | null) {
    setLoadingFile(true);
    try {
      const url = path
        ? `/skills/${skillId}/versions/${versionId}/files?path=${encodeURIComponent(path)}`
        : `/skills/${skillId}/versions/${versionId}/files`;
      const res = await apiFetch(url);
      if (path) {
        setSelectedFilePath(res.path || path);
        setFileContent(res.content || "");
      } else {
        setSelectedFilePath("SKILL.md");
        setFileContent(res.inline_content || "");
        setFileFrontmatter(res.frontmatter || {});
      }
    } catch (e: any) {
      setFileContent(tr(`[读取文件失败] ${e.message}`, `[Failed to read file] ${e.message}`));
    } finally {
      setLoadingFile(false);
    }
  }

  async function openSkillDetail(skill: any, preferredVersionId?: string) {
    setError("");
    setShowNewVerForm(false);
    try {
      const [detail, vData] = await Promise.all([
        apiFetch(`/skills/${skill.id}`),
        apiFetch(`/skills/${skill.id}/versions`),
      ]);
      setDetailSkill(detail);
      setVersionsData(vData);
      const targetVerId =
        preferredVersionId || vData.published_version_id || vData.items?.[0]?.id || "";
      setSelectedVersionId(targetVerId);
      const maxVer = Math.max(
        detail.latest_version_number || 1,
        ...(vData.items || []).map((v: any) => Number(v.version_number || 0)),
      );
      setNewVerLabel(`1.${maxVer}.0`);

      if (targetVerId) {
        const verObj = (vData.items || []).find((v: any) => v.id === targetVerId);
        setFileFrontmatter(verObj?.frontmatter || {});
        await loadVersionFile(detail.id, targetVerId, null);
      }
    } catch (e: any) {
      setError(e.message);
    }
  }

  async function handleSelectVersion(verId: string) {
    if (!detailSkill) return;
    setSelectedVersionId(verId);
    const verObj = (versionsData.items || []).find((v: any) => v.id === verId);
    setFileFrontmatter(verObj?.frontmatter || {});
    await loadVersionFile(detailSkill.id, verId, null);
  }

  async function handleCreateInline(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await apiFetch("/skills", {
        method: "POST",
        body: JSON.stringify({
          scope: inScope,
          slug: inSlug.trim(),
          name: inName.trim(),
          description: inDesc.trim(),
          content: inContent,
          version_label: inVerLabel.trim() || "1.0.0",
        }),
      });
      setShowInlineModal(false);
      setInSlug("");
      setInName("");
      setInDesc("");
      setInContent("");
      setNotice(tr("纯指令 Skill 创建成功", "Inline skill created"));
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUploadSkill(e: React.FormEvent) {
    e.preventDefault();
    if (!upFile) return;
    setSubmitting(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("file", upFile);
      fd.append("scope", upScope);
      fd.append("slug", upSlug.trim());
      if (upName.trim()) fd.append("name", upName.trim());
      fd.append("version_label", upVerLabel.trim() || "1.0.0");

      await apiFetch("/skills/upload", { method: "POST", body: fd });
      setShowUploadModal(false);
      setUpSlug("");
      setUpName("");
      setUpFile(null);
      setNotice(tr("渐进式 Skill 包上传解析成功", "Progressive skill bundle uploaded and parsed"));
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGithubImport(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const res = await apiFetch("/skills/import-github", {
        method: "POST",
        body: JSON.stringify({
          scope: ghScope,
          github_repo_url: ghUrl.trim(),
          github_branch: ghBranch.trim() || null,
          github_subpath: ghSubpath.trim() || null,
          github_secret_id: ghSecretId || null,
          kind: ghKind,
          slug: ghSlug.trim() || null,
        }),
      });
      setShowGithubModal(false);
      setGhUrl("");
      setGhSubpath("");
      setGhSlug("");
      setNotice(
        tr(
          `GitHub Skill 导入成功 (commit: ${res.commit_sha?.slice(0, 8)})`,
          `GitHub skill imported (commit: ${res.commit_sha?.slice(0, 8)})`,
        ),
      );
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDiscoverRepo(e: React.FormEvent) {
    e.preventDefault();
    setDiscovering(true);
    setError("");
    setDiscoveredRepo(null);
    setBatchResult(null);
    try {
      const res = await apiFetch("/skills/github/discover", {
        method: "POST",
        body: JSON.stringify({
          scope: bScope,
          github_repo_url: bUrl.trim(),
          github_branch: bBranch.trim() || null,
          root_subpath: bRootSubpath.trim(),
          github_secret_id: bSecretId || null,
        }),
      });
      setDiscoveredRepo(res);
      const initialChecked: Record<string, boolean> = {};
      for (const item of res.items || []) {
        initialChecked[item.subpath] = item.sync_state !== "up_to_date";
      }
      setSelectedSubpaths(initialChecked);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setDiscovering(false);
    }
  }

  async function handleBatchSync() {
    if (!discoveredRepo) return;
    const chosen = (discoveredRepo.items || []).filter((it: any) => selectedSubpaths[it.subpath]);
    if (chosen.length === 0) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await apiFetch("/skills/github/batch-sync", {
        method: "POST",
        body: JSON.stringify({
          scope: bScope,
          github_repo_url: discoveredRepo.repo_url,
          github_branch: discoveredRepo.branch,
          root_subpath: discoveredRepo.root_subpath,
          github_secret_id: bSecretId || null,
          items: chosen.map((it: any) => ({
            subpath: it.subpath,
            slug: it.slug,
            kind: it.kind,
          })),
        }),
      });
      setBatchResult(res);
      setNotice(
        tr(
          `批量同步完成：新增 ${res.created}、更新 ${res.updated}、跳过 ${res.skipped}${res.failed ? `、失败 ${res.failed}` : ""}`,
          `Batch sync complete: ${res.created} created, ${res.updated} updated, ${res.skipped} skipped${res.failed ? `, ${res.failed} failed` : ""}`,
        ),
      );
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePublishNewVersion(e: React.FormEvent) {
    e.preventDefault();
    if (!detailSkill) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await apiFetch(`/skills/${detailSkill.id}/versions`, {
        method: "POST",
        body: JSON.stringify({
          version_label: newVerLabel.trim(),
          content: newVerContent,
          changelog: newVerLog.trim() || null,
        }),
      });
      setNewVerContent("");
      setNewVerLog("");
      setShowNewVerForm(false);
      setNotice(tr(`已发布新版本 ${newVerLabel}`, `Published version ${newVerLabel}`));
      await openSkillDetail(detailSkill, res.version_id);
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSyncGithub(skill: any) {
    setSyncingSkillId(skill.id);
    setError("");
    try {
      const res = await apiFetch(`/skills/${skill.id}/sync-github`, { method: "POST" });
      setNotice(tr(`已从 GitHub 同步发布新版本 ${res.version_label}`, `Synced from GitHub as version ${res.version_label}`));
      await loadSkills();
      if (detailSkill?.id === skill.id) {
        await openSkillDetail(skill, res.version_id);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSyncingSkillId(null);
    }
  }

  async function handleRollback(versionId: string) {
    if (!detailSkill) return;
    setError("");
    try {
      const res = await apiFetch(`/skills/${detailSkill.id}/rollback`, {
        method: "POST",
        body: JSON.stringify({ version_id: versionId }),
      });
      setNotice(tr(`Skill 已回滚至版本 ${res.version_label}`, `Skill rolled back to version ${res.version_label}`));
      await openSkillDetail(detailSkill, versionId);
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function executeDeleteSkill() {
    if (!confirmDeleteSkill) return;
    const skill = confirmDeleteSkill;
    setConfirmDeleteSkill(null);
    setError("");
    try {
      await apiFetch(`/skills/${skill.id}`, { method: "DELETE" });
      setNotice(tr(`Skill「${skill.name}」已删除`, `Skill "${skill.name}" deleted`));
      if (detailSkill?.id === skill.id) setDetailSkill(null);
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    }
  }

  // ==================== Full-Width GitHub-style Skill Detail View ====================
  if (detailSkill) {
    const activeVersion =
      (versionsData.items || []).find((v: any) => v.id === selectedVersionId) || versionsData.items?.[0] || null;
    const isPublishedVersion = activeVersion?.id === versionsData.published_version_id;
    const manifest: any[] = activeVersion?.file_manifest || [];
    const isMarkdownFile = selectedFilePath.toLowerCase().endsWith(".md");
    const frontmatterEntries = Object.entries(fileFrontmatter || {});

    // Group manifest files into top-level vs folders
    const folders: Record<string, any[]> = {};
    const rootFiles: any[] = [];
    for (const f of manifest) {
      const parts = String(f.path || "").split("/");
      if (parts.length > 1) {
        const dir = parts.slice(0, -1).join("/");
        if (!folders[dir]) folders[dir] = [];
        folders[dir].push(f);
      } else {
        rootFiles.push(f);
      }
    }

    return (
      <div className="space-y-5">
        {/* Top Breadcrumb & Actions Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setDetailSkill(null)}
              className="inline-flex items-center gap-1.5 text-xs bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 px-3 py-1.5 rounded-xl transition shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" /> {tr("返回 Skill 市场", "Back to Skill Market")}
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg font-semibold text-white truncate">{detailSkill.name}</h2>
                <span className="text-[11px] font-mono text-indigo-300 bg-indigo-500/10 border border-indigo-500/30 px-2 py-0.5 rounded-full">
                  {detailSkill.slug}
                </span>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full border ${
                    detailSkill.kind === "progressive"
                      ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                      : "bg-amber-500/15 text-amber-300 border-amber-500/30"
                  }`}
                >
                  {detailSkill.kind === "progressive" ? tr("渐进式技能包", "Progressive Bundle") : tr("纯指令型", "Inline Prompt")}
                </span>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-800 text-zinc-400">
                  {detailSkill.scope}
                </span>
              </div>
              <p className="text-xs text-zinc-400 mt-0.5">{detailSkill.description}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Version Switcher */}
            <select
              className="bg-zinc-900 border border-zinc-700 rounded-xl px-3 py-1.5 text-xs text-zinc-100 font-mono"
              value={selectedVersionId}
              onChange={(e) => handleSelectVersion(e.target.value)}
            >
              {(versionsData.items || []).map((v: any) => (
                <option key={v.id} value={v.id}>
                  #{v.version_number} ({v.version_label})
                  {v.id === versionsData.published_version_id ? tr(" · 当前生效", " · Active") : ""}
                </option>
              ))}
            </select>

            {(detailSkill.scope === "tenant" || isPlatformAdmin) && !isPublishedVersion && activeVersion && (
              <button
                onClick={() => handleRollback(activeVersion.id)}
                className="inline-flex items-center gap-1.5 text-xs bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 px-3 py-1.5 rounded-xl transition"
              >
                <RotateCcw className="w-3.5 h-3.5" /> {tr("设为生效版", "Set as Active")}
              </button>
            )}

            {(detailSkill.scope === "tenant" || isPlatformAdmin) && detailSkill.source_type === "github" && (
              <button
                onClick={() => handleSyncGithub(detailSkill)}
                disabled={syncingSkillId === detailSkill.id}
                className="inline-flex items-center gap-1.5 text-xs bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-xl transition disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingSkillId === detailSkill.id ? "animate-spin" : ""}`} />
                {tr("同步 GitHub", "Sync GitHub")}
              </button>
            )}

            {(detailSkill.scope === "tenant" || isPlatformAdmin) && detailSkill.kind === "inline" && (
              <button
                onClick={() => {
                  setNewVerContent(fileContent);
                  setShowNewVerForm((v) => !v);
                }}
                className="inline-flex items-center gap-1.5 text-xs bg-indigo-600 hover:bg-indigo-500 text-white px-3 py-1.5 rounded-xl transition"
              >
                <Plus className="w-3.5 h-3.5" /> {tr("发布新版", "Publish Version")}
              </button>
            )}
          </div>
        </div>

        <Toast message={notice} type="success" onClose={() => setNotice("")} />
        {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

        {/* Source Meta Strip */}
        {(detailSkill.github_repo_url || activeVersion?.commit_sha || activeVersion?.changelog) && (
          <div className="bg-zinc-900/70 border border-zinc-800 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-zinc-400">
              {detailSkill.github_repo_url && (
                <a
                  href={detailSkill.github_repo_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 text-indigo-300 hover:underline font-mono"
                >
                  <GitBranch className="w-3.5 h-3.5" />
                  {detailSkill.github_repo_url.replace(/^https?:\/\/github\.com\//, "")}
                  {detailSkill.github_branch ? `@${detailSkill.github_branch}` : ""}
                  {detailSkill.github_subpath ? ` / ${detailSkill.github_subpath}` : ""}
                </a>
              )}
              {activeVersion?.commit_sha && (
                <span className="font-mono text-[11px] bg-zinc-950 border border-zinc-800 px-2 py-0.5 rounded text-zinc-300">
                  commit {activeVersion.commit_sha.slice(0, 8)}
                </span>
              )}
            </div>
            <div className="text-[11px] text-zinc-400">{activeVersion?.changelog || tr("无变更说明", "No changelog")}</div>
          </div>
        )}

        {/* Inline Publish New Version Drawer */}
        {showNewVerForm && detailSkill.kind === "inline" && (
          <form onSubmit={handlePublishNewVersion} className="bg-zinc-900 border border-indigo-500/40 rounded-2xl p-4 space-y-3">
            <div className="text-xs font-semibold text-indigo-300">
              {tr("发布新版本（生成不可变快照并切换为当前生效）", "Publish New Version (Creates immutable snapshot and activates it)")}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input
                required
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-white font-mono"
                placeholder={tr("版本标签如 1.1.0", "Version label e.g. 1.1.0")}
                value={newVerLabel}
                onChange={(e) => setNewVerLabel(e.target.value)}
              />
              <input
                className="bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs text-white"
                placeholder={tr("Changelog 变更说明", "Changelog notes")}
                value={newVerLog}
                onChange={(e) => setNewVerLog(e.target.value)}
              />
            </div>
            <textarea
              required
              rows={8}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono text-white"
              placeholder={tr("输入新版 Skill 正文（支持 Markdown）...", "Enter new Skill content (Markdown supported)...")}
              value={newVerContent}
              onChange={(e) => setNewVerContent(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewVerForm(false)}
                className="px-3 py-1.5 text-xs rounded-lg bg-zinc-800 text-zinc-200"
              >
                {tr("取消", "Cancel")}
              </button>
              <button
                disabled={submitting}
                type="submit"
                className="bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-4 py-1.5 rounded-lg"
              >
                {submitting ? tr("发布中...", "Publishing...") : tr("发布新版本", "Publish Version")}
              </button>
            </div>
          </form>
        )}

        {/* Two-Column GitHub-style File Browser + Rich Markdown / Code Viewer */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left: File Tree + Bound Agents + Version History */}
          <div className="lg:col-span-3 space-y-4">
            <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl overflow-hidden">
              <div className="px-3.5 py-2.5 bg-zinc-950/70 border-b border-zinc-800 flex items-center justify-between text-xs font-semibold text-zinc-200">
                <span className="flex items-center gap-1.5">
                  <FolderOpen className="w-3.5 h-3.5 text-amber-400" /> {tr("文件目录", "Files")}
                </span>
                <span className="text-[10px] font-mono text-zinc-500">{Math.max(1, manifest.length)} files</span>
              </div>
              <div className="p-2 space-y-1 max-h-[360px] overflow-y-auto">
                {/* Always provide SKILL.md entry */}
                {manifest.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => activeVersion && loadVersionFile(detailSkill.id, activeVersion.id, null)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs font-mono transition ${
                      selectedFilePath === "SKILL.md"
                        ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                        : "text-zinc-300 hover:bg-zinc-800/70"
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <FileText className="w-3.5 h-3.5 text-amber-400 shrink-0" /> SKILL.md
                    </span>
                  </button>
                ) : (
                  <>
                    {rootFiles.map((f) => {
                      const active = selectedFilePath === f.path;
                      return (
                        <button
                          key={f.path}
                          type="button"
                          onClick={() =>
                            activeVersion &&
                            loadVersionFile(
                              detailSkill.id,
                              activeVersion.id,
                              f.path.toLowerCase() === "skill.md" ? null : f.path,
                            )
                          }
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs font-mono transition ${
                            active
                              ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                              : "text-zinc-300 hover:bg-zinc-800/70"
                          }`}
                        >
                          <span className="flex items-center gap-2 truncate">
                            {f.is_script ? (
                              <FileCode2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            ) : (
                              <FileText className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            )}
                            <span className="truncate">{f.path}</span>
                          </span>
                          <span className="text-[10px] text-zinc-500 shrink-0">{formatFileSize(f.size)}</span>
                        </button>
                      );
                    })}

                    {Object.entries(folders).map(([dir, dirFiles]) => (
                      <div key={dir} className="pt-1">
                        <div className="px-2 py-1 text-[10px] font-mono uppercase tracking-wider text-zinc-500 flex items-center gap-1.5">
                          <FolderOpen className="w-3 h-3 text-zinc-500" /> {dir}/
                        </div>
                        <div className="pl-2 space-y-0.5 border-l border-zinc-800 ml-2.5">
                          {dirFiles.map((f) => {
                            const active = selectedFilePath === f.path;
                            const fname = f.path.split("/").pop();
                            return (
                              <button
                                key={f.path}
                                type="button"
                                onClick={() => activeVersion && loadVersionFile(detailSkill.id, activeVersion.id, f.path)}
                                className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs font-mono transition ${
                                  active
                                    ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                                    : "text-zinc-300 hover:bg-zinc-800/70"
                                }`}
                              >
                                <span className="flex items-center gap-1.5 truncate">
                                  {f.is_script ? (
                                    <FileCode2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                  ) : (
                                    <FileText className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                                  )}
                                  <span className="truncate">{fname}</span>
                                </span>
                                <span className="text-[10px] text-zinc-500 shrink-0">{formatFileSize(f.size)}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>

            {/* Bound Agents Card */}
            <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <Bot className="w-3.5 h-3.5 text-indigo-400" /> {tr("引用该 Skill 的 Agents", "Bound Agents")} (
                {detailSkill.bound_agents?.length || 0})
              </div>
              {(detailSkill.bound_agents || []).length > 0 ? (
                <div className="space-y-1.5">
                  {detailSkill.bound_agents.map((ag: any) => (
                    <div
                      key={ag.agent_id}
                      className="bg-zinc-950/70 border border-zinc-800 rounded-lg px-2.5 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="text-zinc-200 truncate">{ag.name}</span>
                      <span className="text-[10px] font-mono text-zinc-500 shrink-0">
                        {ag.pinned_version_id ? tr("已锁定版本", "Pinned") : tr("跟随最新", "Latest")}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-[11px] text-zinc-500">{tr("暂无 Agent 绑定此 Skill", "No agents bound to this skill")}</div>
              )}
            </div>

            {/* Version Timeline */}
            <div className="bg-zinc-900/75 border border-zinc-800 rounded-2xl p-3.5 space-y-2">
              <div className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-amber-400" /> {tr("版本历史", "Version History")} ({versionsData.items.length})
              </div>
              <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                {versionsData.items.map((v) => {
                  const isAct = v.id === versionsData.published_version_id;
                  const isViewing = v.id === selectedVersionId;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => handleSelectVersion(v.id)}
                      className={`w-full text-left p-2 rounded-xl border text-xs transition ${
                        isViewing
                          ? "bg-indigo-500/15 border-indigo-500/40"
                          : "bg-zinc-950/60 border-zinc-800/80 hover:border-zinc-700"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-mono font-medium text-zinc-100">
                          #{v.version_number} {v.version_label}
                        </span>
                        {isAct && (
                          <span className="text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-1.5 py-0.5 rounded">
                            {tr("生效", "Active")}
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-zinc-500 truncate mt-0.5">{v.changelog || tr("无说明", "No notes")}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Right: File Content Viewer */}
          <div className="lg:col-span-9 bg-zinc-900/75 border border-zinc-800 rounded-2xl overflow-hidden">
            {/* Viewer Header */}
            <div className="px-4 py-2.5 bg-zinc-950/80 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-mono text-zinc-200">
                {isMarkdownFile ? (
                  <FileText className="w-4 h-4 text-amber-400" />
                ) : (
                  <FileCode2 className="w-4 h-4 text-emerald-400" />
                )}
                <span>{selectedFilePath}</span>
                {activeVersion && <span className="text-[10px] text-zinc-500">({activeVersion.version_label})</span>}
              </div>

              <div className="flex items-center gap-2">
                {isMarkdownFile && (
                  <div className="inline-flex bg-zinc-900 border border-zinc-800 rounded-lg p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setRenderMode("rendered")}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition ${
                        renderMode === "rendered"
                          ? "bg-indigo-600/30 text-indigo-200 font-medium"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <Eye className="w-3 h-3" /> {tr("渲染预览", "Preview")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenderMode("source")}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition ${
                        renderMode === "source"
                          ? "bg-indigo-600/30 text-indigo-200 font-medium"
                          : "text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      <Code2 className="w-3 h-3" /> {tr("源码", "Source")}
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(fileContent).catch(() => {});
                    setCopiedContent(true);
                    setTimeout(() => setCopiedContent(false), 1500);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-zinc-300 px-2.5 py-1 rounded-lg transition"
                >
                  {copiedContent ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  {copiedContent ? tr("已复制", "Copied") : tr("复制", "Copy")}
                </button>
              </div>
            </div>

            {/* Frontmatter Badges when viewing SKILL.md */}
            {selectedFilePath.toLowerCase() === "skill.md" && frontmatterEntries.length > 0 && (
              <div className="px-5 py-3 bg-zinc-950/40 border-b border-zinc-800/80 flex flex-wrap gap-2">
                {frontmatterEntries.map(([k, v]) => (
                  <div
                    key={k}
                    className="inline-flex items-center gap-1.5 text-[11px] bg-zinc-900 border border-zinc-800 rounded-lg px-2.5 py-1"
                  >
                    <span className="font-mono text-zinc-500">{k}:</span>
                    <span className="text-zinc-200 max-w-md truncate">
                      {typeof v === "string" ? v : JSON.stringify(v)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* Viewer Body */}
            <div className="p-6 min-h-[420px] max-h-[680px] overflow-y-auto">
              {loadingFile ? (
                <div className="flex items-center justify-center gap-2 py-20 text-xs text-zinc-400">
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-400" /> {tr("加载文件内容...", "Loading file...")}
                </div>
              ) : isMarkdownFile && renderMode === "rendered" ? (
                <div className="space-y-3 text-sm leading-relaxed text-zinc-200 max-w-none">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      h1: ({ children }) => <h1 className="text-xl font-bold text-white border-b border-zinc-800 pb-2 mt-2 mb-3">{children}</h1>,
                      h2: ({ children }) => <h2 className="text-base font-semibold text-white mt-5 mb-2">{children}</h2>,
                      h3: ({ children }) => <h3 className="text-sm font-semibold text-indigo-200 mt-4 mb-1.5">{children}</h3>,
                      p: ({ children }) => <p className="leading-relaxed text-zinc-300">{children}</p>,
                      ul: ({ children }) => <ul className="list-disc pl-5 space-y-1 text-zinc-300">{children}</ul>,
                      ol: ({ children }) => <ol className="list-decimal pl-5 space-y-1 text-zinc-300">{children}</ol>,
                      blockquote: ({ children }) => (
                        <blockquote className="border-l-2 border-indigo-500/70 pl-3 py-1 text-zinc-400 italic bg-zinc-950/40 rounded-r-lg">
                          {children}
                        </blockquote>
                      ),
                      table: ({ children }) => (
                        <div className="overflow-x-auto my-3 rounded-xl border border-zinc-800">
                          <table className="w-full text-left text-xs border-collapse">{children}</table>
                        </div>
                      ),
                      thead: ({ children }) => <thead className="bg-zinc-950 text-zinc-300 border-b border-zinc-800">{children}</thead>,
                      th: ({ children }) => <th className="px-3 py-2 font-semibold">{children}</th>,
                      td: ({ children }) => <td className="px-3 py-2 border-t border-zinc-800/60 text-zinc-300">{children}</td>,
                      code: ({ className, children, ...props }) => {
                        const raw = String(children).replace(/\n$/, "");
                        const isBlock = Boolean(className) || raw.includes("\n");
                        if (!isBlock) {
                          return (
                            <code className="bg-zinc-950 border border-zinc-800 text-indigo-300 px-1.5 py-0.5 rounded text-xs font-mono" {...props}>
                              {children}
                            </code>
                          );
                        }
                        return (
                          <pre className="my-2.5 p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 overflow-x-auto text-xs font-mono text-zinc-200 leading-relaxed">
                            <code>{raw}</code>
                          </pre>
                        );
                      },
                    }}
                  >
                    {fileContent || tr("*(空正文)*", "*(Empty content)*")}
                  </ReactMarkdown>
                </div>
              ) : (
                <div className="font-mono text-xs leading-6 text-zinc-200 overflow-x-auto">
                  {(fileContent || "").split("\n").map((line, i) => (
                    <div key={i} className="flex gap-4 hover:bg-zinc-800/40 px-2 rounded">
                      <span className="w-8 text-right text-zinc-600 select-none shrink-0">{i + 1}</span>
                      <span className="whitespace-pre-wrap break-all">{line || " "}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== Skill Market List View ====================
  const selectedBatchCount = Object.values(selectedSubpaths).filter(Boolean).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">
            {tr("Skill 市场（纯指令 & 渐进式）", "Skill Market (Inline & Progressive)")}
          </h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            {tr(
              "支持纯指令 Prompt、渐进式 SKILL.md 资源包上传、GitHub 仓库目录批量同步与类 GitHub 文件预览",
              "Manage inline prompts, progressive SKILL.md bundles, GitHub monorepo batch sync, and GitHub-style file previews",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowInlineModal(true)}
            className="flex items-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium px-3 py-2 rounded-lg"
          >
            <Plus className="w-3.5 h-3.5 text-amber-400" /> {tr("纯指令 Skill", "Inline Skill")}
          </button>
          <button
            onClick={() => setShowUploadModal(true)}
            className="flex items-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium px-3 py-2 rounded-lg"
          >
            <Upload className="w-3.5 h-3.5 text-emerald-400" /> {tr("上传 Skill 包", "Upload Bundle")}
          </button>
          <button
            onClick={() => {
              setDiscoveredRepo(null);
              setBatchResult(null);
              setShowGithubModal(true);
            }}
            className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3.5 py-2 rounded-lg"
          >
            <GitBranch className="w-3.5 h-3.5" /> {tr("从 GitHub 导入 / 同步", "Import / Sync GitHub")}
          </button>
        </div>
      </div>

      {/* Stats Strip */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3">
          <div className="text-[11px] text-zinc-500">{tr("纯指令型 (inline)", "Inline Skills")}</div>
          <div className="text-xl font-semibold font-mono text-amber-300 mt-0.5">
            {skills.filter((s) => s.kind === "inline").length}
          </div>
        </div>
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3">
          <div className="text-[11px] text-zinc-500">{tr("渐进式技能包 (progressive)", "Progressive Bundles")}</div>
          <div className="text-xl font-semibold font-mono text-emerald-300 mt-0.5">
            {skills.filter((s) => s.kind === "progressive").length}
          </div>
        </div>
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3">
          <div className="text-[11px] text-zinc-500">{tr("GitHub 仓库同步", "GitHub Synced")}</div>
          <div className="text-xl font-semibold font-mono text-indigo-300 mt-0.5">
            {skills.filter((s) => s.source_type === "github").length}
          </div>
        </div>
      </div>

      {/* Search & Filter */}
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
          <input
            className="w-full bg-zinc-900 border border-zinc-800 rounded-lg pl-9 pr-3 py-2 text-xs text-white"
            placeholder={tr("搜索 Skill 名称 / slug / 描述...", "Search skill name, slug, or description...")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && loadSkills()}
          />
        </div>
        <select
          className="bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-200"
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
        >
          <option value="">{tr("全部形态", "All Kinds")}</option>
          <option value="inline">{tr("纯指令型 (inline)", "Inline (inline)")}</option>
          <option value="progressive">{tr("渐进式 (progressive)", "Progressive (progressive)")}</option>
        </select>
        <button onClick={loadSkills} className="bg-zinc-800 hover:bg-zinc-700 text-xs px-3 py-2 rounded-lg">
          {tr("筛选", "Filter")}
        </button>
      </div>

      <Toast message={notice} type="success" onClose={() => setNotice("")} />
      {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

      {/* Skill Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {skills.map((s) => (
          <div
            key={s.id}
            className="bg-zinc-900/80 border border-zinc-800 hover:border-indigo-500/40 rounded-2xl p-4 flex flex-col justify-between space-y-3 transition"
          >
            <div>
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => openSkillDetail(s)}
                  className="flex items-center gap-1.5 text-left group min-w-0"
                >
                  <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="font-semibold text-sm text-white group-hover:text-indigo-300 transition truncate">
                    {s.name}
                  </span>
                </button>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded font-medium shrink-0 ${
                    s.kind === "progressive"
                      ? "bg-emerald-950 text-emerald-300 border border-emerald-800/60"
                      : "bg-amber-950 text-amber-300 border border-amber-800/60"
                  }`}
                >
                  {s.kind}
                </span>
              </div>
              <div className="text-[11px] font-mono text-zinc-500 mt-1">
                {s.slug} · {s.scope} · v{s.latest_version_number}
              </div>
              <p className="text-xs text-zinc-400 mt-2 line-clamp-2">{s.description}</p>
            </div>

            <div className="pt-2.5 border-t border-zinc-800/80 flex items-center justify-between gap-2">
              <button
                onClick={() => openSkillDetail(s)}
                className="inline-flex items-center gap-1.5 text-xs bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-3 py-1.5 rounded-lg transition"
              >
                <Eye className="w-3.5 h-3.5 text-indigo-400" /> {tr("详情与文件预览", "Details & Files")}
              </button>

              <div className="flex items-center gap-1">
                {(s.scope === "tenant" || isPlatformAdmin) && s.source_type === "github" && (
                  <button
                    onClick={() => handleSyncGithub(s)}
                    disabled={syncingSkillId === s.id}
                    className="text-zinc-400 hover:text-emerald-300 hover:bg-emerald-500/10 p-1.5 rounded-lg transition"
                    title={tr("从 GitHub 拉取最新 Commit", "Pull latest commit from GitHub")}
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingSkillId === s.id ? "animate-spin" : ""}`} />
                  </button>
                )}
                {(s.scope === "tenant" || isPlatformAdmin) && (
                  <button
                    onClick={() => setConfirmDeleteSkill(s)}
                    className="text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 p-1.5 rounded-lg transition"
                    title={tr("删除 Skill", "Delete Skill")}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
        {skills.length === 0 && (
          <div className="col-span-full bg-zinc-900/50 border border-dashed border-zinc-800 rounded-xl p-10 text-center text-xs text-zinc-500">
            {tr(
              "暂无 Skill，可点击右上角创建纯指令 Skill、上传渐进式压缩包，或从 GitHub 仓库批量同步。",
              "No skills yet. Create an inline skill, upload a progressive bundle, or batch sync from GitHub above.",
            )}
          </div>
        )}
      </div>

      {/* Modal 1: Create Inline Skill */}
      <Modal
        open={showInlineModal}
        title={tr("新建纯指令型 Skill (inline)", "New Inline Skill")}
        subtitle={tr("运行时自动注入 Agent System Prompt", "Automatically injected into the Agent System Prompt at runtime")}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowInlineModal(false);
        }}
      >
        <form onSubmit={handleCreateInline} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("Slug 标识", "Slug")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
                placeholder="sql-style-guide"
                value={inSlug}
                onChange={(e) => setInSlug(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("名称", "Name")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
                placeholder={tr("SQL 编码规范", "SQL Style Guide")}
                value={inName}
                onChange={(e) => setInName(e.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("初始版本", "Initial Version")}</label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={inVerLabel} onChange={(e) => setInVerLabel(e.target.value)} />
            </div>
            {isPlatformAdmin && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
                <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={inScope} onChange={(e) => setInScope(e.target.value)}>
                  <option value="tenant">{tr("租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                  <option value="global">{tr("全局共享 (global)", "Global Shared (global)")}</option>
                </select>
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("简介", "Description")}</label>
            <input
              required
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm"
              placeholder={tr("说明该 Skill 适用场景", "Describe when the agent should use this skill")}
              value={inDesc}
              onChange={(e) => setInDesc(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("指令正文 (Markdown)", "Instructions (Markdown)")}</label>
            <textarea
              required
              rows={6}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono"
              placeholder={tr("编写详细 SOP、规范与输出约束...", "Write SOP, conventions, and output rules...")}
              value={inContent}
              onChange={(e) => setInContent(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowInlineModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
              {tr("取消", "Cancel")}
            </button>
            <button disabled={submitting} type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">
              {tr("创建 Skill", "Create Skill")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 2: Upload Progressive Skill */}
      <Modal
        open={showUploadModal}
        title={tr("上传渐进式 Skill 包 (progressive)", "Upload Progressive Skill Bundle")}
        subtitle={tr("支持包含 SKILL.md + references/ + scripts/ 的 .zip / .tar.gz / .md", "Supports .zip, .tar.gz, or .md bundles with SKILL.md, references/, and scripts/")}
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowUploadModal(false);
        }}
      >
        <form onSubmit={handleUploadSkill} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("Slug 标识", "Slug")}</label>
              <input
                required
                className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
                placeholder="k8s-troubleshoot"
                value={upSlug}
                onChange={(e) => setUpSlug(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">
                {tr("显示名称（留空从 SKILL.md 解析）", "Display Name (Leave blank to parse from SKILL.md)")}
              </label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={upName} onChange={(e) => setUpName(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">{tr("版本标签", "Version Label")}</label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={upVerLabel} onChange={(e) => setUpVerLabel(e.target.value)} />
            </div>
            {isPlatformAdmin && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
                <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={upScope} onChange={(e) => setUpScope(e.target.value)}>
                  <option value="tenant">{tr("租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                  <option value="global">{tr("全局共享 (global)", "Global Shared (global)")}</option>
                </select>
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{tr("选择文件 (.zip / .tar.gz / .md)", "Choose File (.zip / .tar.gz / .md)")}</label>
            <input
              required
              type="file"
              accept=".zip,.tar.gz,.tgz,.md"
              onChange={(e) => setUpFile(e.target.files?.[0] || null)}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs text-zinc-300"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowUploadModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
              {tr("取消", "Cancel")}
            </button>
            <button
              disabled={submitting || !upFile}
              type="submit"
              className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-40"
            >
              {submitting ? tr("解析上传中...", "Uploading & Parsing...") : tr("上传并解析", "Upload & Parse")}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 3: GitHub Import (Monorepo Batch Sync + Single Import) */}
      <Modal
        open={showGithubModal}
        title={tr("从 GitHub 导入 / 批量同步 Skill", "Import / Batch Sync Skills from GitHub")}
        subtitle={tr(
          "支持扫描整个仓库指定分支下 skills/ 目录批量导入更新，也支持单个 Skill 子目录导入",
          "Scan a monorepo skills/ directory for idempotent batch sync, or import a single skill subdirectory",
        )}
        maxWidth="max-w-3xl"
        error={error}
        onClearError={() => setError("")}
        onClose={() => {
          setError("");
          setShowGithubModal(false);
        }}
      >
        <div className="space-y-4">
          <div className="inline-flex bg-zinc-950 border border-zinc-800 rounded-xl p-1 text-xs">
            <button
              type="button"
              onClick={() => setGhModalTab("batch")}
              className={`px-3.5 py-1.5 rounded-lg transition font-medium ${
                ghModalTab === "batch"
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {tr("仓库目录批量同步 (Monorepo)", "Monorepo Batch Sync")}
            </button>
            <button
              type="button"
              onClick={() => setGhModalTab("single")}
              className={`px-3.5 py-1.5 rounded-lg transition font-medium ${
                ghModalTab === "single"
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              {tr("单个 Skill 导入", "Single Skill Import")}
            </button>
          </div>

          {ghModalTab === "batch" ? (
            <div className="space-y-4">
              <form onSubmit={handleDiscoverRepo} className="space-y-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">{tr("GitHub 仓库 URL", "GitHub Repository URL")}</label>
                  <input
                    required
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                    placeholder="https://github.com/org/agent-skills"
                    value={bUrl}
                    onChange={(e) => setBUrl(e.target.value)}
                  />
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">
                      {tr("分支（留空自动识别默认分支）", "Branch (Blank = auto-detect default)")}
                    </label>
                    <input
                      className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                      placeholder={tr("留空自动检测 (main / master)", "Auto-detect (main / master)")}
                      value={bBranch}
                      onChange={(e) => setBBranch(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">{tr("扫描根目录（默认 skills）", "Root Path (Default: skills)")}</label>
                    <input
                      className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono text-white"
                      placeholder="skills"
                      value={bRootSubpath}
                      onChange={(e) => setBRootSubpath(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">{tr("私有库 PAT（可选）", "Private Repo PAT (Optional)")}</label>
                    <select
                      className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-white"
                      value={bSecretId}
                      onChange={(e) => setBSecretId(e.target.value)}
                    >
                      <option value="">{tr("公开仓库", "Public repository")}</option>
                      {ghSecrets.length > 0 && (
                        <optgroup label={tr("推荐：GitHub PAT", "Recommended: GitHub PAT")}>
                          {ghSecrets.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({s.scope})
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {otherSecrets.length > 0 && (
                        <optgroup label={tr("其他凭据", "Other Secrets")}>
                          {otherSecrets.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.name} ({s.scope})
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-3">
                  {isPlatformAdmin ? (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-zinc-400">{tr("导入作用域：", "Import Scope:")}</span>
                      <select
                        className="bg-zinc-950 border border-zinc-700 rounded-lg px-2.5 py-1 text-xs text-white"
                        value={bScope}
                        onChange={(e) => setBScope(e.target.value)}
                      >
                        <option value="tenant">{tr("租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                        <option value="global">{tr("全局共享 (global)", "Global Shared (global)")}</option>
                      </select>
                    </div>
                  ) : (
                    <div />
                  )}
                  <button
                    disabled={discovering}
                    type="submit"
                    className="inline-flex items-center gap-1.5 bg-zinc-800 hover:bg-indigo-600 text-white text-xs font-medium px-4 py-2 rounded-lg transition disabled:opacity-50"
                  >
                    {discovering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                    {discovering
                      ? tr("正在扫描仓库目录...", "Scanning repository...")
                      : tr("第 1 步：扫描所有 SKILL.md", "Step 1: Scan SKILL.md Files")}
                  </button>
                </div>
              </form>

              {/* Discovered Checklist */}
              {discoveredRepo && (
                <div className="bg-zinc-950/90 border border-zinc-800 rounded-xl p-3.5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-white">
                        {tr(`发现 ${discoveredRepo.items?.length || 0} 个 Skill`, `Found ${discoveredRepo.items?.length || 0} skills`)}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-400 bg-zinc-900 border border-zinc-800 px-2 py-0.5 rounded">
                        {discoveredRepo.branch} @ {discoveredRepo.commit_sha?.slice(0, 8)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          const all: Record<string, boolean> = {};
                          for (const it of discoveredRepo.items || []) all[it.subpath] = true;
                          setSelectedSubpaths(all);
                        }}
                        className="text-indigo-300 hover:underline"
                      >
                        {tr("全选", "Select All")}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedSubpaths({})}
                        className="text-zinc-400 hover:underline"
                      >
                        {tr("清空", "Clear")}
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
                    {(discoveredRepo.items || []).map((it: any) => {
                      const checked = Boolean(selectedSubpaths[it.subpath]);
                      return (
                        <label
                          key={it.subpath}
                          className={`flex items-start justify-between gap-3 p-2.5 rounded-xl border cursor-pointer transition ${
                            checked
                              ? "bg-indigo-500/10 border-indigo-500/40"
                              : "bg-zinc-900/50 border-zinc-800/80 hover:border-zinc-700"
                          }`}
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                setSelectedSubpaths((prev) => ({ ...prev, [it.subpath]: !prev[it.subpath] }))
                              }
                              className="mt-0.5 rounded border-zinc-600"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-medium text-white">{it.name}</span>
                                <span className="text-[10px] font-mono text-zinc-500">{it.subpath}</span>
                                <span className="text-[10px] text-zinc-500">{it.file_count} files</span>
                              </div>
                              <div className="text-[11px] text-zinc-400 line-clamp-1 mt-0.5">{it.description}</div>
                            </div>
                          </div>

                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full border shrink-0 ${
                              it.sync_state === "new"
                                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                                : it.sync_state === "update"
                                  ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                                  : "bg-zinc-800 text-zinc-400 border-zinc-700"
                            }`}
                          >
                            {it.sync_state === "new"
                              ? tr("新增", "New")
                              : it.sync_state === "update"
                                ? tr("有更新", "Update")
                                : tr("已是最新", "Up to date")}
                          </span>
                        </label>
                      );
                    })}
                  </div>

                  {batchResult && (
                    <div className="bg-emerald-950/40 border border-emerald-500/30 rounded-xl p-3 text-xs text-emerald-200 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>
                        {tr(
                          `同步完成：新增 ${batchResult.created} · 更新 ${batchResult.updated} · 跳过 ${batchResult.skipped}${batchResult.failed ? ` · 失败 ${batchResult.failed}` : ""}`,
                          `Synced: ${batchResult.created} created · ${batchResult.updated} updated · ${batchResult.skipped} skipped${batchResult.failed ? ` · ${batchResult.failed} failed` : ""}`,
                        )}
                      </span>
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setShowGithubModal(false)}
                      className="px-4 py-2 text-xs rounded-lg bg-zinc-800 text-zinc-200"
                    >
                      {tr("关闭", "Close")}
                    </button>
                    <button
                      type="button"
                      disabled={submitting || selectedBatchCount === 0}
                      onClick={handleBatchSync}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-40"
                    >
                      {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                      {submitting
                        ? tr("批量同步中...", "Syncing...")
                        : tr(`第 2 步：批量同步已选 (${selectedBatchCount})`, `Step 2: Sync Selected (${selectedBatchCount})`)}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleGithubImport} className="space-y-3.5">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">GitHub URL</label>
                <input
                  required
                  className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm font-mono"
                  placeholder="https://github.com/org/repo/tree/master/skills/my-skill"
                  value={ghUrl}
                  onChange={(e) => setGhUrl(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">
                    {tr("分支（可选，URL 已含则留空）", "Branch (Optional if in URL)")}
                  </label>
                  <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder={tr("留空自动检测 (main / master)", "Auto-detect (main / master)")} value={ghBranch} onChange={(e) => setGhBranch(e.target.value)} />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">{tr("子目录（可选）", "Subpath (Optional)")}</label>
                  <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="skills/sql-audit" value={ghSubpath} onChange={(e) => setGhSubpath(e.target.value)} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">{tr("Skill 形态", "Skill Kind")}</label>
                  <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={ghKind} onChange={(e) => setGhKind(e.target.value)}>
                    <option value="progressive">{tr("渐进式 (progressive)", "Progressive (progressive)")}</option>
                    <option value="inline">{tr("纯指令型 (inline)", "Inline (inline)")}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">{tr("Slug（留空自动推导）", "Slug (Auto-derived if blank)")}</label>
                  <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={ghSlug} onChange={(e) => setGhSlug(e.target.value)} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">{tr("私有库 PAT 凭据（可选）", "Private Repo PAT (Optional)")}</label>
                  <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={ghSecretId} onChange={(e) => setGhSecretId(e.target.value)}>
                    <option value="">{tr("公开仓库（无需 Token）", "Public repository (No token)")}</option>
                    {ghSecrets.length > 0 && (
                      <optgroup label={tr("推荐：GitHub PAT", "Recommended: GitHub PAT")}>
                        {ghSecrets.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.scope})
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {otherSecrets.length > 0 && (
                      <optgroup label={tr("其他凭据", "Other Secrets")}>
                        {otherSecrets.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.scope})
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>
                </div>
                {isPlatformAdmin && (
                  <div>
                    <label className="block text-xs text-zinc-400 mb-1">{tr("作用域", "Scope")}</label>
                    <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={ghScope} onChange={(e) => setGhScope(e.target.value)}>
                      <option value="tenant">{tr("租户私有 (tenant)", "Tenant Private (tenant)")}</option>
                      <option value="global">{tr("全局共享 (global)", "Global Shared (global)")}</option>
                    </select>
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowGithubModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">
                  {tr("取消", "Cancel")}
                </button>
                <button disabled={submitting} type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white">
                  {submitting ? tr("正在拉取解析...", "Importing...") : tr("开始导入", "Import Skill")}
                </button>
              </div>
            </form>
          )}
        </div>
      </Modal>

      <ConfirmModal
        open={Boolean(confirmDeleteSkill)}
        title={tr("确认删除 Skill？", "Delete Skill?")}
        description={tr(
          `将停用 Skill「${confirmDeleteSkill?.name}」，历史版本快照仍保留在审计存储中。`,
          `This will disable skill "${confirmDeleteSkill?.name}". Historical version snapshots remain preserved for auditing.`,
        )}
        confirmText={tr("确认删除", "Delete")}
        onConfirm={executeDeleteSkill}
        onCancel={() => setConfirmDeleteSkill(null)}
      />
    </div>
  );
}
