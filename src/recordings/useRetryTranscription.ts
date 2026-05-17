import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../lib/api';

/**
 * Public API of the {@link useRetryTranscription} hook.
 *
 * Mirrors the shape of {@link useDeleteRecording} so consumers can wire a
 * retry button next to the existing delete button without learning a new
 * idiom: `retrying` is the in-flight flag, `error` is the last failure
 * message (cleared on every fresh dispatch), `retry(id)` resolves to true
 * on a 200 from the backend and false on any error path, and `clearError`
 * lets the caller dismiss stale messages without firing a new request.
 *
 * The endpoint (Task #33) returns the same payload shape as the original
 * finalize call:
 *   200: { data: { recording, transcript } }
 *   409: { error: 'recording not in retryable state', status: <current> }
 *   404: { error: 'no media to transcribe' | 'recording not found' }
 *   500: { error: '...' }
 *
 * The hook does not surface the new recording payload directly — callers
 * typically re-fetch via the existing `useRecording.refresh()` so the
 * polling lifecycle, transcript flattening, and segment wiring all reuse a
 * single code path.
 */
export interface UseRetryTranscriptionApi {
  retrying: boolean;
  error: string | null;
  retry: (recordingId: string) => Promise<boolean>;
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
  return 'Failed to retry transcription';
}

/**
 * Wraps `POST /api/v1/recordings/:id/retry-transcribe` (Task #33).
 *
 * The endpoint accepts an empty body and is allowed when the recording's
 * status is `failed` or `ready` (re-transcribing a ready recording lets the
 * user swap models later). All client-side gating (visibility of the
 * triggering button) lives in the consumer; this hook will faithfully
 * forward whatever the backend says, so a stale UI cache that fires a
 * retry against a transcribing recording surfaces the backend's 409 in
 * `error` rather than silently swallowing it.
 */
export function useRetryTranscription(): UseRetryTranscriptionApi {
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Guard against unmount-during-fetch state updates — same lifecycle
  // pattern as useDeleteRecording so consumers can rely on it.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const retry = useCallback(async (recordingId: string): Promise<boolean> => {
    if (!recordingId) {
      setError('recording id is required');
      return false;
    }
    setRetrying(true);
    setError(null);
    try {
      // Empty JSON body — apiFetch will set Content-Type when a body is
      // provided. We don't read the response shape: the consumer refreshes
      // via useRecording so the existing flatten / poll logic owns it.
      await apiFetch<{ data?: unknown }>(
        `/api/v1/recordings/${encodeURIComponent(recordingId)}/retry-transcribe`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      );
      return true;
    } catch (err) {
      if (mountedRef.current) {
        setError(describeError(err));
      }
      return false;
    } finally {
      if (mountedRef.current) {
        setRetrying(false);
      }
    }
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { retrying, error, retry, clearError };
}
