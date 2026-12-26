import React from "react";

export type NavGroupKey = "workspace" | "orchestration" | "governance";

export interface EnterpriseNavContext {
  tenantId: string;
  isPlatformAdmin: boolean;
  onInspectTrace: (traceId: string) => void;
  onNavigate: (tabId: string) => void;
}

export interface EnterpriseNavItem {
  id: string;
  group: NavGroupKey;
  label: (tr: (zh: string, en: string) => string) => string;
  icon: React.ReactNode;
  render: (ctx: EnterpriseNavContext) => React.ReactNode;
}

interface EnterpriseModuleExports {
  getEnterpriseNavItems?: () => EnterpriseNavItem[];
}

// Auto-discovers optional `frontend/src/ee/index.ts(x)` in enterprise builds; empty in community edition.
const eeModules = import.meta.glob<EnterpriseModuleExports>("../ee/index.{ts,tsx}", { eager: true });

export function getEnterpriseNavItems(): EnterpriseNavItem[] {
  const items: EnterpriseNavItem[] = [];
  for (const mod of Object.values(eeModules)) {
    if (typeof mod?.getEnterpriseNavItems === "function") {
      items.push(...mod.getEnterpriseNavItems());
    }
  }
  return items;
}
