const API_BASE = "/api/v1";

export interface AuthState {
  token: string;
  tenantId: string;
}

type AuthExpiredListener = () => void;
type TokenRefreshedListener = (newToken: string) => void;

const authExpiredListeners = new Set<AuthExpiredListener>();
const tokenRefreshedListeners = new Set<TokenRefreshedListener>();

export function subscribeAuthExpired(fn: AuthExpiredListener): () => void {
  authExpiredListeners.add(fn);
  return () => authExpiredListeners.delete(fn);
}

export function subscribeTokenRefreshed(fn: TokenRefreshedListener): () => void {
  tokenRefreshedListeners.add(fn);
  return () => tokenRefreshedListeners.delete(fn);
}

function notifyAuthExpired() {
  authExpiredListeners.forEach((fn) => fn());
}

function notifyTokenRefreshed(newToken: string) {
  tokenRefreshedListeners.forEach((fn) => fn(newToken));
}

export function getAuth(): AuthState {
  return {
    token: localStorage.getItem("aghub_token") || "",
    tenantId: localStorage.getItem("aghub_tenant_id") || "",
  };
}

export function setAuth(token: string, tenantId?: string) {
  localStorage.setItem("aghub_token", token);
  if (tenantId !== undefined) {
    if (tenantId) localStorage.setItem("aghub_tenant_id", tenantId);
    else localStorage.removeItem("aghub_tenant_id");
  }
}

export function clearAuth() {
  localStorage.removeItem("aghub_token");
  localStorage.removeItem("aghub_tenant_id");
}

/** Decode JWT `exp` claim (Unix seconds) safely without external dependencies. */
export function decodeJwtExp(token: string): number | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const payload = JSON.parse(atob(padded));
    return typeof payload?.exp === "number" ? payload.exp : null;
  } catch {
    return null;
  }
}

export function isTokenExpiringSoon(token: string, leewaySeconds = 120): boolean {
  const exp = decodeJwtExp(token);
  if (exp === null) return false;
  return Date.now() / 1000 >= exp - leewaySeconds;
}

let inFlightRefresh: Promise<string | null> | null = null;

/**
 * Refresh the short-lived access token using the HttpOnly `agenthub_refresh` cookie.
 * Concurrent calls share a single in-flight request (single-flight deduplication).
 */
export async function refreshAccessToken(): Promise<string | null> {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    try {
      const resp = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        credentials: "include",
      });
      if (!resp.ok) {
        clearAuth();
        notifyAuthExpired();
        return null;
      }
      const data = await resp.json();
      const newToken: string | undefined = data?.access_token;
      if (!newToken) {
        clearAuth();
        notifyAuthExpired();
        return null;
      }
      setAuth(newToken);
      notifyTokenRefreshed(newToken);
      return newToken;
    } catch {
      return null;
    } finally {
      inFlightRefresh = null;
    }
  })();

  return inFlightRefresh;
}

export async function logoutSession(): Promise<void> {
  try {
    await fetch(`${API_BASE}/auth/logout`, {
      method: "POST",
      credentials: "include",
    });
  } catch {
    // Best-effort server-side revocation
  } finally {
    clearAuth();
  }
}

function buildAuthHeaders(init: RequestInit, token: string, tenantId: string): Record<string, string> {
  const headers: Record<string, string> = {};
  if (init.headers) {
    if (init.headers instanceof Headers) {
      init.headers.forEach((v, k) => {
        headers[k] = v;
      });
    } else if (Array.isArray(init.headers)) {
      for (const [k, v] of init.headers) headers[k] = v;
    } else {
      Object.assign(headers, init.headers);
    }
  }
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (tenantId) headers["X-Tenant-ID"] = tenantId;
  return headers;
}

/**
 * Low-level authenticated fetch for SSE streams, binary downloads, and JSON API calls.
 * Proactively refreshes tokens nearing expiry and retries once automatically on HTTP 401.
 */
export async function apiRawFetch(
  url: string,
  init: RequestInit = {},
  options?: { skipAuthRefresh?: boolean },
): Promise<Response> {
  const skipRefresh = Boolean(options?.skipAuthRefresh);
  let { token, tenantId } = getAuth();

  if (!skipRefresh && token && isTokenExpiringSoon(token, 120)) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      token = refreshed;
    }
  }

  const doFetch = (activeToken: string) =>
    fetch(url, {
      ...init,
      credentials: "include",
      headers: buildAuthHeaders(init, activeToken, tenantId),
    });

  let resp = await doFetch(token);

  if (resp.status === 401 && !skipRefresh) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      resp = await doFetch(refreshed);
    }
  }

  return resp;
}

export async function apiFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string>),
  };
  if (!(init.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  const skipAuthRefresh = path === "/auth/login" || path === "/auth/refresh" || path === "/auth/logout";
  const resp = await apiRawFetch(`${API_BASE}${path}`, { ...init, headers }, { skipAuthRefresh });
  if (!resp.ok) {
    const err = await resp.json().catch(() => ({ error: { message: resp.statusText } }));
    throw new Error(err?.error?.message || `HTTP ${resp.status}`);
  }
  return resp.json();
}
