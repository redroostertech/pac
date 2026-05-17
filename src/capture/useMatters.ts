import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../lib/api';

/**
 * Shape of a Core `client_matters` row as surfaced by GET /api/v1/matters and
 * POST /api/v1/matters. Only the fields the picker actually consumes are
 * declared; the row carries many more columns (visibility, timestamps, etc.)
 * that we keep loose under `[k: string]: unknown` so this hook stays decoupled
 * from Core schema churn.
 *
 * IMPORTANT: `id` is the UUID FK target for `recordings.matter_id`. The
 * `matter_id` field is the friendly business identifier (e.g. `MATT-XXXXX`).
 * Always submit `id` (UUID) when scoping a recording to a matter.
 */
export interface Matter {
  /** UUID — the FK target for `recordings.matter_id`. */
  id: string;
  /** Friendly business id like `MATT-12345`. NOT the FK. */
  matter_id: string;
  name: string;
  client_name: string | null;
  status?: string;
  visibility?: string;
  [key: string]: unknown;
}

interface MattersListResponse {
  matters: Matter[];
  total?: number;
  pagination?: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
}

interface MattersSearchResponse {
  query: string;
  matters: Matter[];
  count: number;
}

interface CreateMatterResponse {
  matter: Matter;
}

export interface CreateMatterInput {
  name: string;
  description?: string | null;
  client_name?: string | null;
}

export interface UseMattersApi {
  matters: Matter[];
  loading: boolean;
  error: string | null;
  /** Re-fetch the default list. */
  refresh: () => Promise<void>;
  /**
   * Server-side typeahead via /matters/search. Falls through to the client-side
   * `matters` cache when `q` is too short to query the API (the search endpoint
   * requires q.length >= 2). Returns the matters that should be shown.
   */
  search: (q: string) => Promise<Matter[]>;
  /** Create a new matter and append it to the local cache. */
  create: (input: CreateMatterInput) => Promise<Matter>;
}

const DEFAULT_LIST_LIMIT = 50;

function describeError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.body && typeof err.body === 'object') {
      const body = err.body as { error?: string; message?: string };
      if (typeof body.error === 'string' && body.error) return body.error;
      if (typeof body.message === 'string' && body.message) return body.message;
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return 'Unexpected error';
}

/**
 * Small data hook for the matter scope picker. Wraps `apiFetch` so the
 * presentational components (ScopePicker / MatterPicker) stay dumb.
 *
 * Loads the org's recent matters on mount; provides `search()` for
 * server-side typeahead and `create()` for the inline "+ New matter" flow.
 */
export function useMatters(): UseMattersApi {
  const [matters, setMatters] = useState<Matter[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Lets us safely no-op state updates if the consumer unmounts mid-request.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<MattersListResponse>(
        `/api/v1/matters?limit=${DEFAULT_LIST_LIMIT}&sort_by=updated_at&sort_order=desc`,
      );
      if (!mountedRef.current) return;
      setMatters(Array.isArray(res?.matters) ? res.matters : []);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(describeError(err));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  // Initial load.
  useEffect(() => {
    void refresh();
  }, [refresh]);

  const search = useCallback(
    async (q: string): Promise<Matter[]> => {
      const trimmed = q.trim();
      // Search endpoint requires q.length >= 2; fall back to a client-side
      // filter against the cached list for shorter queries.
      if (trimmed.length < 2) {
        if (!trimmed) return matters;
        const lower = trimmed.toLowerCase();
        return matters.filter((m) => {
          const name = (m.name ?? '').toLowerCase();
          const friendly = (m.matter_id ?? '').toLowerCase();
          const client = (m.client_name ?? '').toLowerCase();
          return name.includes(lower) || friendly.includes(lower) || client.includes(lower);
        });
      }
      try {
        const res = await apiFetch<MattersSearchResponse>(
          `/api/v1/matters/search?q=${encodeURIComponent(trimmed)}&limit=25`,
        );
        return Array.isArray(res?.matters) ? res.matters : [];
      } catch (err) {
        if (mountedRef.current) setError(describeError(err));
        return [];
      }
    },
    [matters],
  );

  const create = useCallback(
    async (input: CreateMatterInput): Promise<Matter> => {
      setError(null);
      const body: Record<string, unknown> = {
        name: input.name,
      };
      if (input.description) body.description = input.description;
      if (input.client_name) body.client_name = input.client_name;

      const res = await apiFetch<CreateMatterResponse>('/api/v1/matters', {
        method: 'POST',
        body: JSON.stringify(body),
      });

      const created = res?.matter;
      if (!created || typeof created.id !== 'string') {
        throw new Error('Create matter response missing UUID id field.');
      }
      if (mountedRef.current) {
        setMatters((prev) => [created, ...prev]);
      }
      return created;
    },
    [],
  );

  return { matters, loading, error, refresh, search, create };
}
