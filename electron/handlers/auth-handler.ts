// Owned by Task #5 (SSO auth) — extended by Task #13 to add the two-step
// org-discovery / login flow that mirrors lana-ai-client/src/login.html, and
// extended by Task #15 to add the "Login with Lana" bridge handshake.
// Task #6 must not edit this file.
//
// Registers ipcMain handlers for the renderer auth bridge:
//   auth:discover-org           -> POST hosted discovery endpoint, persist resolved server
//   auth:get-saved-server       -> returns the persisted server descriptor (or null)
//   auth:clear-server           -> wipes the persisted server descriptor
//   auth:login                  -> POST {savedServer}/api/v1/auth/login (+ /me), persist token
//   auth:get-token              -> returns the in-memory (or freshly decrypted) token, or null
//   auth:signout                -> clears in-memory token and removes the encrypted blob on disk
//   auth:is-authenticated       -> boolean shortcut for the renderer
//   auth:lana-bridge-available  -> probes lana-ai-client's loopback bridge (Task #15)
//   auth:login-with-lana        -> exchanges the running lana-ai-client session for a token (Task #15)
//
// Tokens AND server descriptors are encrypted at rest with Electron `safeStorage`
// and written to `userData/auth.bin` and `userData/server.bin` respectively. If
// `safeStorage.isEncryptionAvailable()` returns false we fall back to in-memory
// only and emit a single warning, per task spec.

import { app, ipcMain, safeStorage } from 'electron';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const DEFAULT_API_URL = 'http://localhost:8080';
const TOKEN_FILE = 'auth.bin';
const SERVER_FILE = 'server.bin';
const HOSTED_DISCOVERY_URL = 'https://www.redroostertec.com/lana-ai/v1/discovery';
const LANA_BRIDGE_HOST = '127.0.0.1';
const LANA_BRIDGE_PORT = 7890;
const LANA_BRIDGE_HEALTH_PATH = '/lana-bridge/health';
const LANA_BRIDGE_REQUEST_TOKEN_PATH = '/lana-bridge/companion/request-token';
const LANA_BRIDGE_HEALTH_TIMEOUT_MS = 1000;
// The consent dialog in lana-ai-client blocks the response, so allow plenty of
// time for the user to read and answer the prompt.
const LANA_BRIDGE_REQUEST_TIMEOUT_MS = 120_000;

interface LoginResult {
  ok: true;
  user: unknown;
}

interface LoginError {
  ok: false;
  status: number;
  message: string;
  mfaRequired?: boolean;
}

type LoginResponse = LoginResult | LoginError;

interface LoginRequestBody {
  email: string;
  password: string;
  mfaToken?: string | null;
}

export interface SavedServer {
  url: string;
  orgId: string;
  orgName: string | null;
  domain: string | null;
  host: string | null;
  port: number | string | null;
  isSecure: boolean;
  version: string | null;
  apiVersion: string | null;
  tier: string | null;
  rateLimit: number | null;
  enabledApps: string[];
}

interface DiscoverOrgRequestBody {
  orgId: string;
  serverUrl: string;
}

interface DiscoverOrgSuccess {
  ok: true;
  server: SavedServer;
}

interface DiscoverOrgFailure {
  ok: false;
  status: number;
  message: string;
}

type DiscoverOrgResponse = DiscoverOrgSuccess | DiscoverOrgFailure;

let cachedToken: string | null = null;
let cachedServer: SavedServer | null = null;
let safeStorageWarned = false;

function getApiBaseUrl(): string {
  if (cachedServer && typeof cachedServer.url === 'string' && cachedServer.url.length > 0) {
    return cachedServer.url;
  }
  return process.env['LANA_API_URL'] ?? DEFAULT_API_URL;
}

function tokenFilePath(): string {
  return path.join(app.getPath('userData'), TOKEN_FILE);
}

function serverFilePath(): string {
  return path.join(app.getPath('userData'), SERVER_FILE);
}

function safeStorageOk(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function warnSafeStorageOnce(context: string): void {
  if (safeStorageWarned) return;
  safeStorageWarned = true;
  // eslint-disable-next-line no-console
  console.warn(
    `[auth-handler] safeStorage encryption unavailable; ${context} will be held in-memory only.`,
  );
}

async function persistToken(token: string): Promise<void> {
  if (!safeStorageOk()) {
    warnSafeStorageOnce('token');
    return;
  }
  const encrypted = safeStorage.encryptString(token);
  await fs.mkdir(path.dirname(tokenFilePath()), { recursive: true });
  await fs.writeFile(tokenFilePath(), encrypted, { mode: 0o600 });
}

async function loadPersistedToken(): Promise<string | null> {
  if (!safeStorageOk()) return null;
  try {
    const encrypted = await fs.readFile(tokenFilePath());
    return safeStorage.decryptString(encrypted);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    // eslint-disable-next-line no-console
    console.warn('[auth-handler] failed to read persisted token', err);
    return null;
  }
}

async function clearPersistedToken(): Promise<void> {
  try {
    await fs.unlink(tokenFilePath());
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      // eslint-disable-next-line no-console
      console.warn('[auth-handler] failed to remove persisted token', err);
    }
  }
}

async function persistServer(server: SavedServer): Promise<void> {
  if (!safeStorageOk()) {
    warnSafeStorageOnce('server descriptor');
    return;
  }
  const encrypted = safeStorage.encryptString(JSON.stringify(server));
  await fs.mkdir(path.dirname(serverFilePath()), { recursive: true });
  await fs.writeFile(serverFilePath(), encrypted, { mode: 0o600 });
}

async function loadPersistedServer(): Promise<SavedServer | null> {
  if (!safeStorageOk()) return null;
  try {
    const encrypted = await fs.readFile(serverFilePath());
    const json = safeStorage.decryptString(encrypted);
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object') return null;
    const candidate = parsed as Partial<SavedServer>;
    if (typeof candidate.url !== 'string' || typeof candidate.orgId !== 'string') return null;
    return {
      url: candidate.url,
      orgId: candidate.orgId,
      orgName: typeof candidate.orgName === 'string' ? candidate.orgName : null,
      domain: typeof candidate.domain === 'string' ? candidate.domain : null,
      host: typeof candidate.host === 'string' ? candidate.host : null,
      port:
        typeof candidate.port === 'number' || typeof candidate.port === 'string'
          ? candidate.port
          : null,
      isSecure: candidate.isSecure === true,
      version: typeof candidate.version === 'string' ? candidate.version : null,
      apiVersion: typeof candidate.apiVersion === 'string' ? candidate.apiVersion : null,
      tier: typeof candidate.tier === 'string' ? candidate.tier : null,
      rateLimit: typeof candidate.rateLimit === 'number' ? candidate.rateLimit : null,
      enabledApps: Array.isArray(candidate.enabledApps)
        ? candidate.enabledApps.filter((x): x is string => typeof x === 'string')
        : [],
    };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    // eslint-disable-next-line no-console
    console.warn('[auth-handler] failed to read persisted server', err);
    return null;
  }
}

async function clearPersistedServer(): Promise<void> {
  try {
    await fs.unlink(serverFilePath());
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      // eslint-disable-next-line no-console
      console.warn('[auth-handler] failed to remove persisted server', err);
    }
  }
}

function extractDomain(url: string): string {
  let domain = url.trim();
  domain = domain.replace(/^https?:\/\//, '');
  const colonIdx = domain.indexOf(':');
  if (colonIdx >= 0) domain = domain.slice(0, colonIdx);
  const slashIdx = domain.indexOf('/');
  if (slashIdx >= 0) domain = domain.slice(0, slashIdx);
  return domain;
}

interface DiscoveryResponseShape {
  status?: unknown;
  error?: unknown;
  details?: unknown;
  domain?: unknown;
  server?: {
    org_id?: unknown;
    org_name?: unknown;
    version?: unknown;
    api_version?: unknown;
  };
  discovery?: {
    static_ip?: unknown;
    port?: unknown;
    is_secure_ssl?: unknown;
  };
  tier?: unknown;
  rate_limit?: unknown;
  enabled_apps?: unknown;
}

async function resolveOrganization(orgId: string, serverUrl: string): Promise<SavedServer> {
  const domain = extractDomain(serverUrl);
  const res = await fetch(HOSTED_DISCOVERY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ org_id: orgId, domain }),
  });

  let data: DiscoveryResponseShape | null = null;
  try {
    data = (await res.json()) as DiscoveryResponseShape;
  } catch {
    data = null;
  }

  if (res.status === 400) {
    const detailList =
      data && Array.isArray(data.details)
        ? (data.details as unknown[]).filter((x): x is string => typeof x === 'string').join(', ')
        : '';
    const fallback = typeof data?.error === 'string' ? data.error : 'Validation error';
    const err = new Error(`Invalid request: ${detailList || fallback}`) as Error & { status?: number };
    err.status = 400;
    throw err;
  }
  if (res.status === 404) {
    const message = typeof data?.error === 'string' ? data.error : 'Organization not found or inactive';
    const err = new Error(message) as Error & { status?: number };
    err.status = 404;
    throw err;
  }
  if (res.status === 500) {
    const err = new Error('Discovery service error. Please try again later.') as Error & {
      status?: number;
    };
    err.status = 500;
    throw err;
  }
  if (!res.ok || data?.status !== 'healthy') {
    const message = typeof data?.error === 'string' ? data.error : 'Organization not available';
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const discovery = data.discovery ?? {};
  const server = data.server ?? {};
  const isSecure = discovery.is_secure_ssl === true;
  const protocol = isSecure ? 'https' : 'http';
  const staticIp = typeof discovery.static_ip === 'string' ? discovery.static_ip : '';
  const port =
    typeof discovery.port === 'number' || typeof discovery.port === 'string' ? discovery.port : '';
  if (!staticIp || port === '') {
    throw new Error('Discovery response missing host/port');
  }
  const apiUrl = `${protocol}://${staticIp}:${port}`;

  return {
    url: apiUrl,
    orgId: typeof server.org_id === 'string' ? server.org_id : orgId,
    orgName: typeof server.org_name === 'string' ? server.org_name : null,
    domain: typeof data.domain === 'string' ? data.domain : domain,
    host: staticIp,
    port,
    isSecure,
    version: typeof server.version === 'string' ? server.version : null,
    apiVersion: typeof server.api_version === 'string' ? server.api_version : null,
    tier: typeof data.tier === 'string' ? data.tier : 'standard',
    rateLimit: typeof data.rate_limit === 'number' ? data.rate_limit : 100,
    enabledApps: Array.isArray(data.enabled_apps)
      ? (data.enabled_apps as unknown[]).filter((x): x is string => typeof x === 'string')
      : [],
  };
}

async function postLogin(
  email: string,
  password: string,
  mfaToken: string | null,
): Promise<{ token: string; user: unknown }> {
  const url = `${getApiBaseUrl()}/api/v1/auth/login`;
  const payload: Record<string, unknown> = { email, password };
  if (mfaToken && mfaToken.length > 0) {
    payload['mfa_token'] = mfaToken;
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    // Mirror lana-ai-client/src/js/api.js error-extraction order:
    //   result.error?.message || result.detail || result.message
    let message = '';
    if (typeof body === 'object' && body !== null) {
      const b = body as { error?: { message?: unknown }; detail?: unknown; message?: unknown };
      if (b.error && typeof b.error === 'object' && typeof b.error.message === 'string') {
        message = b.error.message;
      } else if (typeof b.detail === 'string') {
        message = b.detail;
      } else if (typeof b.message === 'string') {
        message = b.message;
      }
    }
    if (!message) message = `Login failed (${res.status})`;
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  const data = (await res.json()) as { token?: unknown; user?: unknown };
  if (typeof data.token !== 'string' || data.token.length === 0) {
    throw new Error('Login response missing token');
  }
  return { token: data.token, user: data.user ?? null };
}

async function fetchMe(token: string): Promise<unknown> {
  const url = `${getApiBaseUrl()}/api/v1/auth/me`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const err = new Error(`Token verification failed (${res.status})`) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// Hydrate cache lazily on first access from disk.
let hydrated = false;
async function ensureHydrated(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  if (!cachedToken) {
    cachedToken = await loadPersistedToken();
  }
  if (!cachedServer) {
    cachedServer = await loadPersistedServer();
  }
}

ipcMain.handle(
  'auth:discover-org',
  async (_event, payload: DiscoverOrgRequestBody): Promise<DiscoverOrgResponse> => {
    if (
      !payload ||
      typeof payload.orgId !== 'string' ||
      typeof payload.serverUrl !== 'string' ||
      payload.orgId.trim().length === 0 ||
      payload.serverUrl.trim().length === 0
    ) {
      return { ok: false, status: 400, message: 'Organization ID and server URL are required' };
    }
    const orgId = payload.orgId.trim().toLowerCase();
    const trimmedUrl = payload.serverUrl.trim();
    try {
      // Bypass hosted discovery when the user provides a fully-qualified URL
      // (http:// or https://). This is the dev-mode override path: lana-ai-client
      // requires a separate "API Override" field for this; we treat any explicit
      // protocol prefix in the Server URL field as the same intent.
      if (/^https?:\/\//i.test(trimmedUrl)) {
        const parsed = new URL(trimmedUrl);
        const server: SavedServer = {
          url: trimmedUrl.replace(/\/$/, ''),
          orgId,
          orgName: orgId,
          domain: parsed.hostname,
          host: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? '443' : '80'),
          isSecure: parsed.protocol === 'https:',
          version: null,
          apiVersion: null,
          tier: null,
          rateLimit: null,
          enabledApps: [],
        };
        cachedServer = server;
        await persistServer(server);
        return { ok: true, server };
      }
      const server = await resolveOrganization(orgId, trimmedUrl);
      cachedServer = server;
      await persistServer(server);
      return { ok: true, server };
    } catch (err) {
      const status = (err as { status?: number }).status ?? 0;
      const message = err instanceof Error ? err.message : 'Discovery failed';
      return { ok: false, status, message };
    }
  },
);

ipcMain.handle('auth:get-saved-server', async (): Promise<SavedServer | null> => {
  await ensureHydrated();
  return cachedServer;
});

ipcMain.handle('auth:clear-server', async (): Promise<{ ok: true }> => {
  cachedServer = null;
  hydrated = true;
  await clearPersistedServer();
  return { ok: true };
});

ipcMain.handle('auth:login', async (_event, payload: LoginRequestBody): Promise<LoginResponse> => {
  if (!payload || typeof payload.email !== 'string' || typeof payload.password !== 'string') {
    return { ok: false, status: 400, message: 'Email and password are required' };
  }
  await ensureHydrated();
  const mfaToken =
    typeof payload.mfaToken === 'string' && payload.mfaToken.length > 0 ? payload.mfaToken : null;
  try {
    const { token } = await postLogin(payload.email, payload.password, mfaToken);
    // Verify the token before treating the session as authenticated.
    const me = await fetchMe(token);
    cachedToken = token;
    await persistToken(token);
    // /auth/me now includes user.organization_name. When the saved server's
    // orgName is missing or equals the orgId (e.g., the discovery-bypass path
    // we use for local dev), upgrade it to the friendly name so the org banner
    // reads "RedRooster Technologies" instead of "redrooster".
    try {
      const meUser = (me as { user?: { organization_name?: unknown } } | null)?.user;
      const orgName =
        meUser && typeof meUser.organization_name === 'string' && meUser.organization_name.length > 0
          ? meUser.organization_name
          : null;
      if (orgName && cachedServer && (!cachedServer.orgName || cachedServer.orgName === cachedServer.orgId)) {
        cachedServer = { ...cachedServer, orgName };
        await persistServer(cachedServer);
      }
    } catch {
      // Best-effort orgName upgrade; never block login on it.
    }
    return { ok: true, user: me };
  } catch (err) {
    const status = (err as { status?: number }).status ?? 0;
    const message = err instanceof Error ? err.message : 'Login failed';
    const mfaRequired = message === 'MFA token required';
    return { ok: false, status, message, mfaRequired };
  }
});

ipcMain.handle('auth:get-token', async (): Promise<string | null> => {
  await ensureHydrated();
  return cachedToken;
});

ipcMain.handle('auth:is-authenticated', async (): Promise<boolean> => {
  await ensureHydrated();
  return cachedToken !== null;
});

ipcMain.handle('auth:signout', async (): Promise<{ ok: true }> => {
  cachedToken = null;
  hydrated = true;
  await clearPersistedToken();
  return { ok: true };
});

// ---------------------------------------------------------------------------
// Task #15 — "Login with Lana" bridge handshake
// ---------------------------------------------------------------------------

interface LanaBridgeServerDescriptor {
  url: string;
  orgId: string;
  orgName: string | null;
  version: string | null;
  apiVersion: string | null;
}

interface LanaBridgeTokenResponse {
  token?: unknown;
  server?: {
    url?: unknown;
    orgId?: unknown;
    orgName?: unknown;
    version?: unknown;
    apiVersion?: unknown;
  };
}

interface LanaBridgeErrorBody {
  error?: unknown;
}

interface LanaBridgeRawResponse {
  statusCode: number;
  body: string;
}

function lanaBridgePost(
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<LanaBridgeRawResponse> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(
      {
        host: LANA_BRIDGE_HOST,
        port: LANA_BRIDGE_PORT,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload).toString(),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function lanaBridgeHealthCheck(timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const req = http.request(
      {
        host: LANA_BRIDGE_HOST,
        port: LANA_BRIDGE_PORT,
        path: LANA_BRIDGE_HEALTH_PATH,
        method: 'GET',
        timeout: timeoutMs,
      },
      (res) => {
        // Drain the response so the socket can close cleanly.
        res.on('data', () => undefined);
        res.on('end', () => {
          finish(typeof res.statusCode === 'number' && res.statusCode >= 200 && res.statusCode < 300);
        });
        res.on('error', () => finish(false));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      finish(false);
    });
    req.on('error', () => finish(false));
    req.end();
  });
}

function parseBridgeError(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as LanaBridgeErrorBody;
    if (typeof parsed.error === 'string') return parsed.error;
  } catch {
    // ignore malformed bodies
  }
  return null;
}

function parseBridgeServer(
  raw: LanaBridgeTokenResponse['server'],
): LanaBridgeServerDescriptor | null {
  if (!raw || typeof raw !== 'object') return null;
  if (typeof raw.url !== 'string' || typeof raw.orgId !== 'string') return null;
  return {
    url: raw.url,
    orgId: raw.orgId,
    orgName: typeof raw.orgName === 'string' ? raw.orgName : null,
    version: typeof raw.version === 'string' ? raw.version : null,
    apiVersion: typeof raw.apiVersion === 'string' ? raw.apiVersion : null,
  };
}

function bridgeServerToSavedServer(server: LanaBridgeServerDescriptor): SavedServer {
  let host: string | null = null;
  let port: number | string | null = null;
  let isSecure = false;
  let domain: string | null = null;
  try {
    const parsed = new URL(server.url);
    host = parsed.hostname || null;
    port = parsed.port || (parsed.protocol === 'https:' ? 443 : 80);
    isSecure = parsed.protocol === 'https:';
    domain = parsed.hostname || null;
  } catch {
    // Leave the optional fields null if the URL is unparseable; the renderer
    // only relies on url/orgId/orgName for display.
  }
  return {
    url: server.url,
    orgId: server.orgId,
    orgName: server.orgName,
    domain,
    host,
    port,
    isSecure,
    version: server.version,
    apiVersion: server.apiVersion,
    tier: null,
    rateLimit: null,
    enabledApps: [],
  };
}

function bridgeErrorToMessage(kind: string, status: number): string {
  switch (kind) {
    case 'not_signed_in':
      return 'Sign in to Lana Client first, then try again';
    case 'denied':
      return 'Access denied in Lana Client';
    case 'unknown_app':
      return "This app isn't recognized by Lana Client";
    case 'connection_refused':
      return "Lana Client isn't running";
    case 'timeout':
      return "Lana Client didn't respond — try again";
    default:
      if (status === 401) return 'Sign in to Lana Client first, then try again';
      if (status === 403) return 'Access denied in Lana Client';
      if (status === 400) return "This app isn't recognized by Lana Client";
      return "Couldn't reach Lana Client";
  }
}

ipcMain.handle('auth:lana-bridge-available', async (): Promise<boolean> => {
  try {
    return await lanaBridgeHealthCheck(LANA_BRIDGE_HEALTH_TIMEOUT_MS);
  } catch {
    return false;
  }
});

ipcMain.handle('auth:login-with-lana', async (): Promise<LoginResponse> => {
  await ensureHydrated();
  let raw: LanaBridgeRawResponse;
  try {
    raw = await lanaBridgePost(
      LANA_BRIDGE_REQUEST_TOKEN_PATH,
      { app: 'lana-companion', client_version: app.getVersion() },
      LANA_BRIDGE_REQUEST_TIMEOUT_MS,
    );
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const msg = err instanceof Error ? err.message : String(err);
    if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
      return { ok: false, status: 0, message: bridgeErrorToMessage('connection_refused', 0) };
    }
    if (code === 'ETIMEDOUT' || msg === 'timeout') {
      return { ok: false, status: 0, message: bridgeErrorToMessage('timeout', 0) };
    }
    return { ok: false, status: 0, message: bridgeErrorToMessage('other', 0) };
  }

  if (raw.statusCode !== 200) {
    const errKind = parseBridgeError(raw.body);
    return {
      ok: false,
      status: raw.statusCode,
      message: bridgeErrorToMessage(errKind ?? 'other', raw.statusCode),
    };
  }

  let parsed: LanaBridgeTokenResponse;
  try {
    parsed = JSON.parse(raw.body) as LanaBridgeTokenResponse;
  } catch {
    return { ok: false, status: 200, message: "Couldn't reach Lana Client" };
  }
  if (typeof parsed.token !== 'string' || parsed.token.length === 0) {
    return { ok: false, status: 200, message: "Couldn't reach Lana Client" };
  }
  const bridgeServer = parseBridgeServer(parsed.server);
  if (!bridgeServer) {
    return { ok: false, status: 200, message: "Couldn't reach Lana Client" };
  }

  const savedServer = bridgeServerToSavedServer(bridgeServer);

  // Stage the resolved server BEFORE the /me call so getApiBaseUrl() resolves
  // to the bridge-supplied URL rather than the previously cached one.
  cachedServer = savedServer;

  let me: unknown;
  try {
    me = await fetchMe(parsed.token);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Token verification failed';
    const status = (err as { status?: number }).status ?? 0;
    return { ok: false, status, message };
  }

  cachedToken = parsed.token;
  // Persist both — failure to persist is non-fatal (in-memory still works),
  // mirroring how the existing /login handler treats safeStorage outages.
  try {
    await persistServer(savedServer);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[auth-handler] failed to persist server from bridge', err);
  }
  try {
    await persistToken(parsed.token);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn('[auth-handler] failed to persist token from bridge', err);
  }
  return { ok: true, user: me };
});

export {};
