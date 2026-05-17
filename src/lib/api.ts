const DEFAULT_API_URL = 'http://localhost:8080';

/**
 * Resolve the API base URL. Order:
 *   1. Saved server descriptor from main (Task #13 two-step login).
 *   2. `VITE_API_URL` env var (useful for `npm run dev` against a local backend).
 *   3. Hardcoded `localhost:8080` fallback so the login screen itself can render
 *      before discovery has run.
 *
 * Returns synchronously when `window.lana` isn't available (e.g., SSR/tests).
 */
export async function getApiBaseUrl(): Promise<string> {
  if (typeof window !== 'undefined' && window.lana?.auth) {
    try {
      const saved = await window.lana.auth.getSavedServer();
      if (saved && typeof saved.url === 'string' && saved.url.length > 0) {
        return saved.url;
      }
    } catch {
      // fall through to env / default
    }
  }
  const envUrl = import.meta.env?.['VITE_API_URL'];
  return envUrl ?? DEFAULT_API_URL;
}

export class ApiError extends Error {
  constructor(public status: number, public body: unknown, message?: string) {
    super(message ?? `API error ${status}`);
    this.name = 'ApiError';
  }
}

/**
 * Resolve the bearer token for the current request.
 *
 * Tokens live in Electron `safeStorage` (see electron/handlers/auth-handler.ts);
 * the renderer fetches them per-request through the IPC bridge instead of
 * holding a long-lived copy in JS memory or localStorage.
 */
async function resolveToken(): Promise<string | null> {
  if (typeof window === 'undefined' || !window.lana?.auth) return null;
  try {
    return await window.lana.auth.getToken();
  } catch {
    return null;
  }
}

export async function apiFetch<T = unknown>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const base = await getApiBaseUrl();
  const url = `${base}${path}`;
  const headers = new Headers(init.headers);
  if (!headers.has('Authorization')) {
    const token = await resolveToken();
    if (token) headers.set('Authorization', `Bearer ${token}`);
  }
  if (init.body && !headers.has('Content-Type') && !(init.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, { ...init, headers });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(res.status, body);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
