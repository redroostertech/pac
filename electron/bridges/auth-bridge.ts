// Owned by Task #5 (SSO auth) — extended by Task #13 to expose the two-step
// org-discovery / login surface, and by Task #15 to expose the "Login with
// Lana" handshake against the loopback bridge in lana-ai-client.
// Task #6 must not edit this file.
// Renderer-facing IPC surface for the auth handlers in handlers/auth-handler.ts.
// Exposed to the renderer via `window.lana.auth` (see preload.ts).

import { ipcRenderer } from 'electron';

export interface AuthLoginSuccess {
  ok: true;
  user: unknown;
}

export interface AuthLoginFailure {
  ok: false;
  status: number;
  message: string;
  mfaRequired?: boolean;
}

export type AuthLoginResult = AuthLoginSuccess | AuthLoginFailure;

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

export interface DiscoverOrgSuccess {
  ok: true;
  server: SavedServer;
}

export interface DiscoverOrgFailure {
  ok: false;
  status: number;
  message: string;
}

export type DiscoverOrgResult = DiscoverOrgSuccess | DiscoverOrgFailure;

export const authBridge = {
  discoverOrg(orgId: string, serverUrl: string): Promise<DiscoverOrgResult> {
    return ipcRenderer.invoke('auth:discover-org', { orgId, serverUrl }) as Promise<DiscoverOrgResult>;
  },
  getSavedServer(): Promise<SavedServer | null> {
    return ipcRenderer.invoke('auth:get-saved-server') as Promise<SavedServer | null>;
  },
  clearServer(): Promise<{ ok: true }> {
    return ipcRenderer.invoke('auth:clear-server') as Promise<{ ok: true }>;
  },
  login(email: string, password: string, mfaToken?: string | null): Promise<AuthLoginResult> {
    return ipcRenderer.invoke('auth:login', {
      email,
      password,
      mfaToken: mfaToken ?? null,
    }) as Promise<AuthLoginResult>;
  },
  getToken(): Promise<string | null> {
    return ipcRenderer.invoke('auth:get-token') as Promise<string | null>;
  },
  isAuthenticated(): Promise<boolean> {
    return ipcRenderer.invoke('auth:is-authenticated') as Promise<boolean>;
  },
  signout(): Promise<{ ok: true }> {
    return ipcRenderer.invoke('auth:signout') as Promise<{ ok: true }>;
  },
  isLanaBridgeAvailable(): Promise<boolean> {
    return ipcRenderer.invoke('auth:lana-bridge-available') as Promise<boolean>;
  },
  loginWithLana(): Promise<AuthLoginResult> {
    return ipcRenderer.invoke('auth:login-with-lana') as Promise<AuthLoginResult>;
  },
} as const;

export type AuthBridge = typeof authBridge;
