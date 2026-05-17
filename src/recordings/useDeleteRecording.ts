import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../lib/api';

/**
 * Public API of the {@link useDeleteRecording} hook.
 *
 * - `deleting` is true between the initial dispatch of `deleteRecording()` and
 *   its resolution; callers can use it to disable Cancel/Delete buttons.
 * - `error` holds the human-readable error from the most recent failed call,
 *   or null after a fresh `deleteRecording()` call (we clear it eagerly so
 *   stale messages don't appear on retry).
 * - `deleteRecording(id)` resolves to `true` on success (HTTP 204 — recording
 *   was removed OR was already gone, both treated as success) and to `false`
 *   on a non-204 / thrown error. Errors are also surfaced via `error`.
 *   The hook never re-throws so callers can use `if (await del(id)) { … }`.
 */
export interface UseDeleteRecordingApi {
  deleting: boolean;
  error: string | null;
  deleteRecording: (recordingId: string) => Promise<boolean>;
  clearError: () => void;
}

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
  return 'Failed to delete recording';
}

/**
 * Wraps `DELETE /api/v1/recordings/:id`.
 *
 * The backend returns 204 for both "recording was just deleted by this call"
 * and "recording was already gone" — they're both the desired-end-state, so
 * the hook treats them the same. Cross-org access also surfaces as 204
 * (see RecordingsController#delete) so we never expose row-existence by
 * 404-vs-204 timing.
 */
export function useDeleteRecording(): UseDeleteRecordingApi {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Guard against unmount-during-fetch state updates.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Mounted lifecycle is per-component; consumers can mount multiple
  // dialogs/buttons that each call `useDeleteRecording()` and they won't
  // share state. That's intentional — the hook is purely about this one
  // delete dispatch.

  const deleteRecording = useCallback(async (recordingId: string): Promise<boolean> => {
    if (!recordingId) {
      setError('recording id is required');
      return false;
    }
    setDeleting(true);
    setError(null);
    try {
      // apiFetch returns undefined for 204 — that's success.
      await apiFetch<void>(`/api/v1/recordings/${encodeURIComponent(recordingId)}`, {
        method: 'DELETE',
      });
      return true;
    } catch (err) {
      if (mountedRef.current) {
        setError(describeError(err));
      }
      return false;
    } finally {
      if (mountedRef.current) {
        setDeleting(false);
      }
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { deleting, error, deleteRecording, clearError };
}
