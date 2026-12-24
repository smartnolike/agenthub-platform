export type SecretCategory = "llm_api_key" | "mcp_auth" | "tool_auth" | "github_pat" | "general";

export const SECRET_CATEGORIES: {
  id: SecretCategory;
  label: string;
  shortLabel: string;
  badgeClass: string;
  placeholder: string;
}[] = [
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
];

export function getSecretCategoryMeta(category?: string) {
  return SECRET_CATEGORIES.find((c) => c.id === category) || SECRET_CATEGORIES[SECRET_CATEGORIES.length - 1];
}

export function sortSecretsByPreferredCategory(secrets: any[], preferred: SecretCategory) {
  const matched = secrets.filter((s) => s.category === preferred);
  const others = secrets.filter((s) => s.category !== preferred);
  return { matched, others };
}
