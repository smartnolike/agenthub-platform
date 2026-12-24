import type { Lang } from "./i18n";

export type SecretCategory = "llm_api_key" | "mcp_auth" | "tool_auth" | "github_pat" | "general";

export interface SecretCategoryMeta {
  id: SecretCategory;
  label: string;
  shortLabel: string;
  badgeClass: string;
  placeholder: string;
}

const SECRET_CATEGORIES_BY_LANG: Record<Lang, SecretCategoryMeta[]> = {
  zh: [
    {
      id: "llm_api_key",
      label: "模型密钥 / GCP SA",
      shortLabel: "模型密钥",
      badgeClass: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
      placeholder: "sk-... 或粘贴 GCP Service Account JSON",
    },
    {
      id: "mcp_auth",
      label: "MCP 服务鉴权",
      shortLabel: "MCP 鉴权",
      badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
      placeholder: "Bearer Token 或 API Key",
    },
    {
      id: "tool_auth",
      label: "自定义 Tool 鉴权",
      shortLabel: "Tool 鉴权",
      badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/30",
      placeholder: "第三方 HTTP API Token / Key",
    },
    {
      id: "github_pat",
      label: "GitHub PAT",
      shortLabel: "GitHub PAT",
      badgeClass: "bg-violet-500/15 text-violet-300 border-violet-500/30",
      placeholder: "ghp_... 或 github_pat_...",
    },
    {
      id: "general",
      label: "通用凭据",
      shortLabel: "通用",
      badgeClass: "bg-zinc-800 text-zinc-300 border-zinc-700",
      placeholder: "输入密钥或 Token",
    },
  ],
  en: [
    {
      id: "llm_api_key",
      label: "LLM API Key / GCP SA",
      shortLabel: "LLM Key",
      badgeClass: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
      placeholder: "sk-... or paste GCP Service Account JSON",
    },
    {
      id: "mcp_auth",
      label: "MCP Server Auth",
      shortLabel: "MCP Auth",
      badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
      placeholder: "Bearer Token or API Key",
    },
    {
      id: "tool_auth",
      label: "Custom Tool Auth",
      shortLabel: "Tool Auth",
      badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/30",
      placeholder: "Third-party HTTP API Token / Key",
    },
    {
      id: "github_pat",
      label: "GitHub PAT",
      shortLabel: "GitHub PAT",
      badgeClass: "bg-violet-500/15 text-violet-300 border-violet-500/30",
      placeholder: "ghp_... or github_pat_...",
    },
    {
      id: "general",
      label: "General Secret",
      shortLabel: "General",
      badgeClass: "bg-zinc-800 text-zinc-300 border-zinc-700",
      placeholder: "Enter API key or token",
    },
  ],
};

export const SECRET_CATEGORIES = SECRET_CATEGORIES_BY_LANG.zh;

export function getSecretCategories(lang: Lang = "zh"): SecretCategoryMeta[] {
  return SECRET_CATEGORIES_BY_LANG[lang] || SECRET_CATEGORIES_BY_LANG.zh;
}

export function getSecretCategoryMeta(category?: string, lang: Lang = "zh"): SecretCategoryMeta {
  const list = getSecretCategories(lang);
  return list.find((c) => c.id === category) || list[list.length - 1];
}

export function sortSecretsByPreferredCategory(secrets: any[], preferred: SecretCategory) {
  const matched = secrets.filter((s) => s.category === preferred);
  const others = secrets.filter((s) => s.category !== preferred);
  return { matched, others };
}
