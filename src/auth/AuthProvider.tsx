import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  AuthLoginResult,
  DiscoverOrgResult,
  SavedServer,
} from '../types/lana-bridge';
import { apiFetch } from '../lib/api';

export type AuthStatus =
  | 'unknown'
  | 'no-server'
  | 'unauthenticated'
  | 'authenticated';

export interface LoginWithLanaResult {
  ok: boolean;
  message?: string;
}

export interface AuthContextValue {
  status: AuthStatus;
  user: unknown;
  server: SavedServer | null;
  error: string | null;
  busy: boolean;
  /**
   * True when the lana-ai-client loopback bridge responds to the health probe.
   * Polled on mount and every 30s thereafter; the interval is cleared on unmount.
   */
  lanaBridgeAvailable: boolean;
  discover: (orgId: string, serverUrl: string) => Promise<DiscoverOrgResult>;
  clearServer: () => Promise<void>;
  login: (
    email: string,
    password: string,
    mfaToken?: string | null,
  ) => Promise<AuthLoginResult>;
  /**
   * Exchanges a running lana-ai-client session for a companion token via the
   * loopback bridge. On success the provider transitions to 'authenticated'
   * and the bridge-supplied server is mirrored into local state.
   */
  loginWithLana: () => Promise<LoginWithLanaResult>;
  signout: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthProviderProps {
  children: ReactNode;
}

const LANA_BRIDGE_PROBE_INTERVAL_MS = 30_000;

export function AuthProvider({ children }: AuthProviderProps) {
  const [status, setStatus] = useState<AuthStatus>('unknown');
  const [user, setUser] = useState<unknown>(null);
  const [server, setServer] = useState<SavedServer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [lanaBridgeAvailable, setLanaBridgeAvailable] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Poll the lana-ai-client loopback bridge so the "Login with Lana" button can
  // toggle its enabled state without the user having to retry. The probe is
  // cheap (loopback HEAD-equivalent with a 1s timeout in the main process).
  useEffect(() => {
    let cancelled = false;
    const probe = async (): Promise<void> => {
      try {
        const ok = await window.lana.auth.isLanaBridgeAvailable();
        if (!cancelled && mounted.current) setLanaBridgeAvailable(ok);
      } catch {
        if (!cancelled && mounted.current) setLanaBridgeAvailable(false);
      }
    };
    void probe();
    const interval = setInterval(() => {
      void probe();
    }, LANA_BRIDGE_PROBE_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  // Initial bootstrap: hydrate saved server AND token state from main.
  // - server + token  -> 'authenticated'
  // - server only     -> 'unauthenticated' (Step 2 will render directly)
  // - no server       -> 'no-server' (Step 1 renders)
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [savedServer, isAuthed] = await Promise.all([
          window.lana.auth.getSavedServer(),
          window.lana.auth.isAuthenticated(),
        ]);
        if (cancelled) return;
        setServer(savedServer);
        if (!savedServer) {
          setStatus('no-server');
        } else if (isAuthed) {
          setStatus('authenticated');
          // Hydrate the user payload from /me so consumers (e.g. the sidebar
          // user drawer) have name/email/etc. on first paint. The live login
          // path already does this via the bridge's response; reload paths
          // didn't, leaving `user` null. Best-effort: leave user null on
          // failure rather than degrade the authenticated session.
          try {
            const me = await apiFetch<unknown>('/api/v1/auth/me');
            if (!cancelled) setUser(me);
          } catch {
            // ignore — drawer falls back to its placeholders
          }
        } else {
          setStatus('unauthenticated');
        }
      } catch {
        if (cancelled) return;
        setServer(null);
        setStatus('no-server');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const discover = useCallback(
    async (orgId: string, serverUrl: string): Promise<DiscoverOrgResult> => {
      setBusy(true);
      setError(null);
      try {
        const result = await window.lana.auth.discoverOrg(orgId, serverUrl);
        if (!mounted.current) return result;
        if (result.ok) {
          setServer(result.server);
          setStatus('unauthenticated');
          setError(null);
        } else {
          setError(result.message);
        }
        return result;
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [],
  );

  const clearServer = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      await window.lana.auth.clearServer();
    } finally {
      if (mounted.current) {
        setServer(null);
        setError(null);
        setStatus('no-server');
        setBusy(false);
      }
    }
  }, []);

  const login = useCallback(
    async (
      email: string,
      password: string,
      mfaToken?: string | null,
    ): Promise<AuthLoginResult> => {
      setBusy(true);
      setError(null);
      try {
        const result = await window.lana.auth.login(email, password, mfaToken ?? null);
        if (!mounted.current) return result;
        if (result.ok) {
          setUser(result.user);
          setStatus('authenticated');
          setError(null);
        } else {
          setStatus('unauthenticated');
          setError(result.message);
        }
        return result;
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [],
  );

  const loginWithLana = useCallback(async (): Promise<LoginWithLanaResult> => {
    setBusy(true);
    setError(null);
    try {
      const result = await window.lana.auth.loginWithLana();
      if (!mounted.current) {
        return result.ok ? { ok: true } : { ok: false, message: result.message };
      }
      if (result.ok) {
        setUser(result.user);
        // Mirror the bridge-supplied server into local state so SignInForm
        // and the rest of the app see the same descriptor that was just
        // persisted in the main process.
        try {
          const fresh = await window.lana.auth.getSavedServer();
          if (mounted.current && fresh) setServer(fresh);
        } catch {
          // Non-fatal: the next bootstrap will hydrate it.
        }
        if (mounted.current) {
          setStatus('authenticated');
          setError(null);
        }
        return { ok: true };
      }
      setError(result.message);
      return { ok: false, message: result.message };
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, []);

  const signout = useCallback(async () => {
    setBusy(true);
    try {
      await window.lana.auth.signout();
    } finally {
      if (mounted.current) {
        setUser(null);
        setError(null);
        // Keep saved server so the user can sign back in without rediscovering.
        setStatus(server ? 'unauthenticated' : 'no-server');
        setBusy(false);
      }
    }
  }, [server]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      server,
      error,
      busy,
      lanaBridgeAvailable,
      discover,
      clearServer,
      login,
      loginWithLana,
      signout,
    }),
    [
      status,
      user,
      server,
      error,
      busy,
      lanaBridgeAvailable,
      discover,
      clearServer,
      login,
      loginWithLana,
      signout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
