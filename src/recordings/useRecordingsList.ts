import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../lib/api';
import type { RecordingVisibility } from '../capture/ScopePicker';

/**
 * Slim list-row shape returned by GET /api/v1/recordings. The backend may
 * carry additional columns; we keep them under `[k: string]: unknown` so this
 * hook stays decoupled from @meet schema churn.
 */
export interface RecordingListItem {
  id: string;
  status: string;
  visibility: RecordingVisibility;
  matter_id: string | null;
  duration_ms?: number | null;
  byte_size?: number | null;
  started_at?: string | null;
  ended_at?: string | null;
  created_at?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

interface ListResponse {
  data: RecordingListItem[];
  pagination?: {
    total?: number;
    limit?: number;
    offset?: number;
    hasMore?: boolean;
  };
}

export interface UseRecordingsListApi {
  recordings: RecordingListItem[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

const DEFAULT_LIMIT = 50;

/**
 * Recording status values accepted by the backend list endpoint. Mirrors the
 * server enum (`pending|uploading|transcribing|ready|failed|archived`). Sent
 * to the API as a comma-separated list when more than one is requested.
 */
export type RecordingStatusFilter =
  | 'pending'
  | 'uploading'
  | 'transcribing'
  | 'ready'
  | 'failed'
  | 'archived';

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
  return 'Failed to load recordings';
}

export interface UseRecordingsListOptions {
  /** Page size. Defaults to 50, matching the server clamp. */
  limit?: number;
  /**
   * Optional server-side status filter. Accepts a single status or an array
   * of statuses; multiple statuses are joined with `,` and sent as one
   * `?status=` query param. Omit / pass `null` to disable filtering.
   *
   * The server validates these against its enum and returns 400 on any
   * unknown token; surface that 400 message via `error` if it happens.
   */
  status?: RecordingStatusFilter | RecordingStatusFilter[] | null;
}

/**
 * Loads the org's recordings list. Re-fetched explicitly via `refresh()`;
 * callers can call this from RecordingsList after a recording stops so the
 * just-finalized session shows up without waiting for a manual reload.
 *
 * Backwards-compatible: callers can still pass a numeric `limit` directly
 * (the original signature). The new options-object form supports
 * server-side status filtering added in Task #18.
 */
export function useRecordingsList(
  limitOrOptions: number | UseRecordingsListOptions = DEFAULT_LIMIT,
): UseRecordingsListApi {
  const opts: UseRecordingsListOptions =
    typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : (limitOrOptions || {});
  const limit = typeof opts.limit === 'number' ? opts.limit : DEFAULT_LIMIT;

  // Normalize status to a stable comma-joined string (or null) so the
  // useCallback dep array doesn't churn on array identity.
  const statusParam: string | null = (() => {
    if (opts.status == null) return null;
    if (Array.isArray(opts.status)) {
      return opts.status.length > 0 ? opts.status.join(',') : null;
    }
    return String(opts.status);
  })();

  const [recordings, setRecordings] = useState<RecordingListItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
      const params = new URLSearchParams();
      params.set('limit', String(limit));
      params.set('offset', '0');
      if (statusParam) params.set('status', statusParam);
      const res = await apiFetch<ListResponse>(
        `/api/v1/recordings?${params.toString()}`,
      );
      if (!mountedRef.current) return;
      setRecordings(Array.isArray(res?.data) ? res.data : []);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(describeError(err));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [limit, statusParam]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Cross-instance refresh signal. Other components (e.g. delete flow in
  // RecordingsList / RecordingDetail) dispatch `recordings:invalidate` after
  // a successful mutation; every mounted hook instance — including the
  // AppShell sidebar — re-fetches so the row drops out everywhere.
  // Hook-internal cache would be cleaner long-term, but a window event keeps
  // this change scoped without introducing a new shared store.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handler = () => {
      void refresh();
    };
    window.addEventListener('recordings:invalidate', handler);
    return () => window.removeEventListener('recordings:invalidate', handler);
  }, [refresh]);

  return { recordings, loading, error, refresh };
}

/**
 * Dispatch a global "recordings list is stale, refetch" signal. Every mounted
 * {@link useRecordingsList} hook instance subscribes to this event and will
 * re-fetch on the next tick. Safe to call from any component (delete flow,
 * post-finalize, etc.); a no-op outside the renderer (Node/SSR/tests).
 */
export function invalidateRecordingsList(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event('recordings:invalidate'));
}
