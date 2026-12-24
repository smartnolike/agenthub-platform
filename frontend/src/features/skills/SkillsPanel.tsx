import React, { useEffect, useState } from "react";
import {
  Eye,
  FileText,
  GitBranch,
  History,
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

interface SkillsPanelProps {
  tenantId: string;
  isPlatformAdmin: boolean;
}

export function SkillsPanel({ tenantId, isPlatformAdmin }: SkillsPanelProps) {
  const [skills, setSkills] = useState<any[]>([]);
  const [secrets, setSecrets] = useState<any[]>([]);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Modals
  const [showInlineModal, setShowInlineModal] = useState(false);
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [showGithubModal, setShowGithubModal] = useState(false);
  const [versionSkill, setVersionSkill] = useState<any>(null);
  const [versionsData, setVersionsData] = useState<{ published_version_id: string | null; items: any[] }>({
    published_version_id: null,
    items: [],
  });
  const [previewFile, setPreviewFile] = useState<{ path: string; content: string } | null>(null);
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

  // GitHub Import Form
  const [ghScope, setGhScope] = useState("tenant");
  const [ghUrl, setGhUrl] = useState("");
  const [ghBranch, setGhBranch] = useState("");
  const [ghSubpath, setGhSubpath] = useState("");
  const [ghKind, setGhKind] = useState("progressive");
  const [ghSlug, setGhSlug] = useState("");
  const [ghSecretId, setGhSecretId] = useState("");

  // New inline version form inside version drawer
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

  async function openVersions(skill: any) {
    setVersionSkill(skill);
    setError("");
    try {
      const data = await apiFetch(`/skills/${skill.id}/versions`);
      setVersionsData(data);
      const maxVer = Math.max(
        skill.latest_version_number || 1,
        ...(data.items || []).map((v: any) => Number(v.version_number || 0)),
      );
      setNewVerLabel(`1.${maxVer}.0`);
    } catch (e: any) {
      setError(e.message);
    }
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
      setNotice("纯指令 Skill 创建成功");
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
      setNotice("渐进式 Skill 包上传解析成功");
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
      setNotice(`GitHub Skill 导入成功 (commit: ${res.commit_sha?.slice(0, 8)})`);
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePublishNewVersion(e: React.FormEvent) {
    e.preventDefault();
    if (!versionSkill) return;
    setSubmitting(true);
    setError("");
    try {
      await apiFetch(`/skills/${versionSkill.id}/versions`, {
        method: "POST",
        body: JSON.stringify({
          version_label: newVerLabel.trim(),
          content: newVerContent,
          changelog: newVerLog.trim() || null,
        }),
      });
      setNewVerContent("");
      setNewVerLog("");
      setNotice(`已发布新版本 ${newVerLabel}`);
      await openVersions(versionSkill);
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
      setNotice(`已从 GitHub 同步发布新版本 ${res.version_label}`);
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSyncingSkillId(null);
    }
  }

  async function executeDeleteSkill() {
    if (!confirmDeleteSkill) return;
    const skill = confirmDeleteSkill;
    setConfirmDeleteSkill(null);
    setError("");
    try {
      await apiFetch(`/skills/${skill.id}`, { method: "DELETE" });
      setNotice(`Skill「${skill.name}」已删除`);
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handlePreviewInline(versionId: string, label: string) {
    if (!versionSkill) return;
    try {
      const res = await apiFetch(`/skills/${versionSkill.id}/versions/${versionId}/files`);
      setPreviewFile({ path: `${versionSkill.slug} (${label})`, content: res.inline_content || "(空正文)" });
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handlePreviewFile(versionId: string, path: string) {
    if (!versionSkill) return;
    try {
      const res = await apiFetch(
        `/skills/${versionSkill.id}/versions/${versionId}/files?path=${encodeURIComponent(path)}`,
      );
      setPreviewFile({ path: res.path, content: res.content });
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleRollback(versionId: string) {
    if (!versionSkill) return;
    setError("");
    try {
      const res = await apiFetch(`/skills/${versionSkill.id}/rollback`, {
        method: "POST",
        body: JSON.stringify({ version_id: versionId }),
      });
      setNotice(`Skill 已回滚至版本 ${res.version_label}`);
      await openVersions(versionSkill);
      await loadSkills();
    } catch (err: any) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">Skill 市场（纯指令 & 渐进式）</h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            支持纯指令 Prompt、渐进式 SKILL.md 资源包上传、GitHub 仓库解析与版本一键回滚
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowInlineModal(true)}
            className="flex items-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium px-3 py-2 rounded-lg"
          >
            <Plus className="w-3.5 h-3.5 text-amber-400" /> 纯指令 Skill
          </button>
          <button
            onClick={() => setShowUploadModal(true)}
            className="flex items-center gap-1.5 bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-xs font-medium px-3 py-2 rounded-lg"
          >
            <Upload className="w-3.5 h-3.5 text-emerald-400" /> 上传 Skill 包
          </button>
          <button
            onClick={() => setShowGithubModal(true)}
            className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-2 rounded-lg"
          >
            <GitBranch className="w-3.5 h-3.5" /> 从 GitHub 导入
          </button>
        </div>
      </div>

      {/* Stats Strip */}
      <div className="grid grid-cols-3 gap-3">
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3">
          <div className="text-[11px] text-zinc-500">纯指令型 (inline)</div>
          <div className="text-xl font-semibold font-mono text-amber-300 mt-0.5">
            {skills.filter((s) => s.kind === "inline").length}
          </div>
        </div>
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3">
          <div className="text-[11px] text-zinc-500">渐进式技能包 (progressive)</div>
          <div className="text-xl font-semibold font-mono text-emerald-300 mt-0.5">
            {skills.filter((s) => s.kind === "progressive").length}
          </div>
        </div>
        <div className="bg-zinc-900/60 border border-zinc-800/80 rounded-2xl px-4 py-3">
          <div className="text-[11px] text-zinc-500">GitHub 仓库同步</div>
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
            placeholder="搜索 Skill 名称 / slug / 描述..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && loadSkills()}
          />
        </div>
        <select
          className="bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-xs text-zinc-200"
          value={kindFilter}
          onChange={(e) => setKindFilter(e.target.value)}
        >
          <option value="">全部形态</option>
          <option value="inline">纯指令型 (inline)</option>
          <option value="progressive">渐进式 (progressive)</option>
        </select>
        <button onClick={loadSkills} className="bg-zinc-800 hover:bg-zinc-700 text-xs px-3 py-2 rounded-lg">
          筛选
        </button>
      </div>

      <Toast message={notice} type="success" onClose={() => setNotice("")} />
      {error && <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-xl p-3">{error}</div>}

      {/* Skill Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {skills.map((s) => (
          <div key={s.id} className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 flex flex-col justify-between space-y-3">
            <div>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
                  <span className="font-medium text-sm text-white">{s.name}</span>
                </div>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded font-medium ${
                    s.kind === "progressive"
                      ? "bg-emerald-950 text-emerald-300 border border-emerald-800/60"
                      : "bg-amber-950 text-amber-300 border border-amber-800/60"
                  }`}
                >
                  {s.kind}
                </span>
              </div>
              <div className="text-[11px] text-zinc-500 mt-0.5 font-mono">{s.slug}</div>
              <p className="text-xs text-zinc-400 mt-2 line-clamp-2">{s.description}</p>
            </div>
            <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between text-[11px] text-zinc-500">
              <span>
                {s.scope} · {s.source_type} · v{s.latest_version_number}
              </span>
              <div className="flex items-center gap-1.5">
                {s.source_type === "github" && (
                  <button
                    disabled={syncingSkillId === s.id}
                    onClick={() => handleSyncGithub(s)}
                    className="flex items-center gap-1 text-emerald-300 hover:text-emerald-200 bg-emerald-950/50 px-2 py-1 rounded-md"
                    title="从 GitHub 同步最新 Commit"
                  >
                    <RefreshCw className={`w-3 h-3 ${syncingSkillId === s.id ? "animate-spin" : ""}`} /> 同步
                  </button>
                )}
                <button
                  onClick={() => {
                    setPreviewFile(null);
                    openVersions(s);
                  }}
                  className="flex items-center gap-1 text-indigo-300 hover:text-indigo-200 bg-indigo-950/50 px-2.5 py-1 rounded-md"
                >
                  <History className="w-3 h-3" /> 版本
                </button>
                <button
                  onClick={() => setConfirmDeleteSkill(s)}
                  className="text-zinc-500 hover:text-rose-400 p-1 rounded"
                  title="删除 Skill"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        ))}
        {skills.length === 0 && (
          <div className="col-span-full text-xs text-zinc-500 bg-zinc-900/50 border border-dashed border-zinc-800 rounded-xl p-8 text-center">
            暂无 Skill。你可以点击右上角新建纯指令 Skill、上传{" "}
            <code className="px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 font-mono">.zip</code>{" "}
            渐进式 Skill 包或直接从 GitHub 导入。
          </div>
        )}
      </div>

      {/* Modal 1: Inline Skill */}
      <Modal open={showInlineModal} title="新建纯指令型 Skill (inline)" subtitle="绑定给 Agent 后直接注入系统提示词" onClose={() => setShowInlineModal(false)}>
        <form onSubmit={handleCreateInline} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Slug（唯一标识）</label>
              <input required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="python-code-review" value={inSlug} onChange={(e) => setInSlug(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">显示名称</label>
              <input required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="Python 代码审查规范" value={inName} onChange={(e) => setInName(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">初始版本标签</label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={inVerLabel} onChange={(e) => setInVerLabel(e.target.value)} />
            </div>
            {isPlatformAdmin && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">作用域</label>
                <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={inScope} onChange={(e) => setInScope(e.target.value)}>
                  <option value="tenant">租户私有 (tenant)</option>
                  <option value="global">全局共享 (global)</option>
                </select>
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">触发描述</label>
            <input required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="审查 Python 代码安全性、类型注解和异步规范" value={inDesc} onChange={(e) => setInDesc(e.target.value)} />
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">指令正文 (Markdown)</label>
            <textarea required rows={6} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono" placeholder="# 审查清单&#10;1. 检查 SQL 注入风险..." value={inContent} onChange={(e) => setInContent(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowInlineModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">取消</button>
            <button disabled={submitting} type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed transition">
              {submitting ? "创建中..." : "创建并发布"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 2: Upload Progressive Skill */}
      <Modal open={showUploadModal} title="上传渐进式 Skill 包 (progressive)" subtitle="上传含 SKILL.md 及 references/、scripts/ 的 .zip / .tar.gz / .md 文件" onClose={() => setShowUploadModal(false)}>
        <form onSubmit={handleUploadSkill} className="space-y-3.5">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Slug（唯一标识）</label>
              <input required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="sql-audit-pack" value={upSlug} onChange={(e) => setUpSlug(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">版本标签</label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={upVerLabel} onChange={(e) => setUpVerLabel(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">名称（留空则从 SKILL.md 解析）</label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={upName} onChange={(e) => setUpName(e.target.value)} />
            </div>
            {isPlatformAdmin && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">作用域</label>
                <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={upScope} onChange={(e) => setUpScope(e.target.value)}>
                  <option value="tenant">租户私有 (tenant)</option>
                  <option value="global">全局共享 (global)</option>
                </select>
              </div>
            )}
          </div>
          <div>
            <label className="block text-xs text-zinc-400 mb-1">选择文件 (.zip / .tar.gz / .md)</label>
            <input
              required
              type="file"
              accept=".zip,.tar.gz,.tgz,.md"
              onChange={(e) => setUpFile(e.target.files?.[0] || null)}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs text-zinc-300"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowUploadModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">取消</button>
            <button disabled={submitting || !upFile} type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed transition">
              {submitting ? "解析上传中..." : "上传并解析"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 3: GitHub Import */}
      <Modal open={showGithubModal} title="从 GitHub 解析导入 Skill" subtitle="支持完整仓库或带 /tree/branch/subpath 的子目录链接，自动解析 SKILL.md 并记录 Commit" onClose={() => setShowGithubModal(false)}>
        <form onSubmit={handleGithubImport} className="space-y-3.5">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">GitHub URL</label>
            <input required className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="https://github.com/org/repo/tree/main/skills/my-skill" value={ghUrl} onChange={(e) => setGhUrl(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">分支（可选，URL 已含则留空）</label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="main" value={ghBranch} onChange={(e) => setGhBranch(e.target.value)} />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">子目录（可选）</label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" placeholder="skills/sql-audit" value={ghSubpath} onChange={(e) => setGhSubpath(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Skill 形态</label>
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={ghKind} onChange={(e) => setGhKind(e.target.value)}>
                <option value="progressive">渐进式 (progressive)</option>
                <option value="inline">纯指令型 (inline)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Slug（留空自动推导）</label>
              <input className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={ghSlug} onChange={(e) => setGhSlug(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">私有库 PAT 凭据（可选）</label>
              <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={ghSecretId} onChange={(e) => setGhSecretId(e.target.value)}>
                <option value="">公开仓库（无需 Token）</option>
                {secrets.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.scope})</option>
                ))}
              </select>
            </div>
            {isPlatformAdmin && (
              <div>
                <label className="block text-xs text-zinc-400 mb-1">作用域</label>
                <select className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-sm" value={ghScope} onChange={(e) => setGhScope(e.target.value)}>
                  <option value="tenant">租户私有 (tenant)</option>
                  <option value="global">全局共享 (global)</option>
                </select>
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShowGithubModal(false)} className="px-4 py-2 text-xs rounded-lg bg-zinc-800">取消</button>
            <button disabled={submitting} type="submit" className="px-4 py-2 text-xs font-medium rounded-lg bg-indigo-600 hover:bg-indigo-500">
              {submitting ? "正在拉取解析..." : "开始导入"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal 4: Skill Version History & Rollback */}
      <Modal
        open={Boolean(versionSkill)}
        title={`Skill 版本管理 — ${versionSkill?.name || ""}`}
        subtitle="每次变更生成不可变快照，支持一键回滚线上生效版本"
        maxWidth="max-w-2xl"
        onClose={() => setVersionSkill(null)}
      >
        <div className="space-y-5">
          <div className="space-y-2">
            {versionsData.items.map((v) => {
              const isActive = v.id === versionsData.published_version_id;
              return (
                <div
                  key={v.id}
                  className={`p-3 rounded-xl border flex items-center justify-between gap-3 ${
                    isActive ? "bg-indigo-950/30 border-indigo-500/60" : "bg-zinc-950 border-zinc-800"
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 text-xs font-medium">
                      <span className="text-white">#{v.version_number} ({v.version_label})</span>
                      {isActive && (
                        <span className="text-[10px] bg-emerald-600/20 text-emerald-300 border border-emerald-500/40 px-1.5 py-0.5 rounded">
                          当前生效
                        </span>
                      )}
                      {v.commit_sha && <span className="font-mono text-[10px] text-zinc-400">git:{v.commit_sha.slice(0, 8)}</span>}
                    </div>
                    <div className="text-[11px] text-zinc-400">{v.changelog || "无变更说明"}</div>
                    {v.file_manifest?.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1">
                        {v.file_manifest.slice(0, 8).map((f: any) => (
                          <button
                            type="button"
                            key={f.path}
                            onClick={() => handlePreviewFile(v.id, f.path)}
                            className="inline-flex items-center gap-1 text-[10px] bg-zinc-900 hover:bg-indigo-950 border border-zinc-800 hover:border-indigo-500/40 px-1.5 py-0.5 rounded text-zinc-300 transition"
                            title="点击预览文件内容"
                          >
                            <FileText className="w-2.5 h-2.5 text-indigo-400" /> {f.path}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handlePreviewInline(v.id, v.version_label)}
                      className="flex items-center gap-1 text-xs bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 px-2.5 py-1.5 rounded-lg text-zinc-300 transition"
                    >
                      <Eye className="w-3 h-3" /> 预览正文
                    </button>
                    {!isActive && (
                      <button
                        onClick={() => handleRollback(v.id)}
                        className="flex items-center gap-1 text-xs bg-zinc-800 hover:bg-indigo-600 px-2.5 py-1.5 rounded-lg transition"
                      >
                        <RotateCcw className="w-3 h-3" /> 回滚此版
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {previewFile && (
            <div className="bg-zinc-950 border border-indigo-500/40 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono text-indigo-300">{previewFile.path}</span>
                <button onClick={() => setPreviewFile(null)} className="text-zinc-500 hover:text-zinc-200 text-[11px]">关闭预览</button>
              </div>
              <pre className="text-[11px] font-mono text-zinc-300 overflow-x-auto max-h-56 whitespace-pre-wrap">
                {previewFile.content}
              </pre>
            </div>
          )}

          {versionSkill?.kind === "inline" && (
            <form onSubmit={handlePublishNewVersion} className="border-t border-zinc-800 pt-4 space-y-3">
              <div className="text-xs font-medium text-indigo-300">发布新版本</div>
              <div className="grid grid-cols-2 gap-3">
                <input required className="bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs" placeholder="版本标签如 1.1.0" value={newVerLabel} onChange={(e) => setNewVerLabel(e.target.value)} />
                <input className="bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5 text-xs" placeholder="Changelog 变更说明" value={newVerLog} onChange={(e) => setNewVerLog(e.target.value)} />
              </div>
              <textarea required rows={4} className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-xs font-mono" placeholder="输入新版 Skill 正文..." value={newVerContent} onChange={(e) => setNewVerContent(e.target.value)} />
              <div className="flex justify-end">
                <button disabled={submitting} type="submit" className="bg-indigo-600 hover:bg-indigo-500 text-xs font-medium px-3.5 py-1.5 rounded-lg">
                  发布新版本
                </button>
              </div>
            </form>
          )}
        </div>
      </Modal>
      <ConfirmModal
        open={Boolean(confirmDeleteSkill)}
        title="删除 Skill"
        description={`确定要删除 Skill「${confirmDeleteSkill?.name || ""}」吗？已发布 Agent 版本快照仍将保留历史记录。`}
        onConfirm={executeDeleteSkill}
        onCancel={() => setConfirmDeleteSkill(null)}
      />
    </div>
  );
}
