const API_BASE = "/api/v1";

export interface AuthState {
  token: string;
  tenantId: string;
}

export function getAuth(): AuthState {
  return {
    token: localStorage.getItem("aghub_token") || "",
    tenantId: localStorage.getItem("aghub_tenant_id") || "",
  };
}

export function setAuth(token: string, tenantId?: string) {
  localStorage.setItem("aghub_token", token);
  if (tenantId) localStorage.setItem("aghub_tenant_id", tenantId);
}

export function clearAuth() {
  localStorage.removeItem("aghub_token");
  localStorage.removeItem("aghub_tenant_id");
}

export async function apiFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const { token, tenantId } = getAuth();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string>),
  };
  if (!(init.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (tenantId) headers["X-Tenant-ID"] = tenantId;

  const resp = await fetch(`${API_BASE}${path}`, { ...init, headers });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: { message: resp.statusText } }));
    throw new Error(err?.error?.message || `HTTP ${resp.status}`);
  }
  return resp.json();
}
