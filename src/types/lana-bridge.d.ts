// Global type augmentation for `window.lana`, the contextBridge surface defined in
// electron/preload.ts.
//
// This file declares ONLY the `auth` slice (Task #5, extended in Task #13). Task #6
// will add a parallel declaration for the `capture` slice in its own file. Because
// both extend the same `Window['lana']` interface via declaration merging, the two
// slices compose without either agent having to edit the other's file.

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

export interface LanaAuthBridge {
  discoverOrg(orgId: string, serverUrl: string): Promise<DiscoverOrgResult>;
  getSavedServer(): Promise<SavedServer | null>;
  clearServer(): Promise<{ ok: true }>;
  login(
    email: string,
    password: string,
    mfaToken?: string | null,
  ): Promise<AuthLoginResult>;
  getToken(): Promise<string | null>;
  isAuthenticated(): Promise<boolean>;
  signout(): Promise<{ ok: true }>;
  // Task #15 — "Login with Lana" via the lana-ai-client loopback bridge.
  isLanaBridgeAvailable(): Promise<boolean>;
  loginWithLana(): Promise<AuthLoginResult>;
}

declare global {
  interface LanaWindowApi {
    auth: LanaAuthBridge;
  }

  interface Window {
    lana: LanaWindowApi;
  }
}

export {};
