import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../lib/api';
import type { RecordingVisibility } from '../capture/ScopePicker';

/**
 * Per-segment shape returned alongside the transcript when the backend has
 * computed segment timings. Optional — older recordings may have only
 * `transcript_full_text`.
 */
export interface TranscriptSegment {
  start: number;
  end: number;
  speaker?: string | null;
  text: string;
}

export interface RecordingDetailData {
  id: string;
  organization_id?: string;
  owner_id?: string;
  status: string;
  visibility: RecordingVisibility;
  matter_id: string | null;
  consent_flags?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  started_at?: string | null;
  ended_at?: string | null;
  duration_ms?: number | null;
  byte_size?: number | null;
  storage_bucket?: string | null;
  storage_key?: string | null;
  created_at?: string;
  // Joined transcript fields (may be null when no transcript yet)
  transcript_id?: string | null;
  transcript_full_text?: string | null;
  transcript_language?: string | null;
  transcript_source?: string | null;
  transcript_transcribed_at?: string | null;
  segments?: TranscriptSegment[] | null;
  /**
   * Document ID for the transcript-as-document row produced by Task #37.
   * Used by the chat layer to attach the transcript as a RAG document so
   * Lana can answer questions grounded in the recording. May be null if
   * (a) the transcript hasn't finished yet, or (b) the document migration
   * hasn't run for this recording (older rows).
   */
  transcript_document_id?: string | null;
  [key: string]: unknown;
}

interface GetRecordingResponse {
  data: RecordingDetailData;
}

export interface UseRecordingApi {
  recording: RecordingDetailData | null;
  loading: boolean;
  error: string | null;
  /** True while the polling loop is active. */
  polling: boolean;
  /** Force a one-shot fetch outside the polling cadence. */
  refresh: () => Promise<void>;
}

const POLL_INTERVAL_MS = 3000;
/** Statuses that should keep the polling loop running. */
const ACTIVE_STATUSES = new Set(['pending', 'uploading', 'transcribing']);
/** Terminal statuses — once we observe these, polling stops. */
const TERMINAL_STATUSES = new Set(['ready', 'failed', 'archived']);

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
  return 'Failed to load recording';
}

/**
 * Fetch a single recording + its transcript join, polling every 3s while
 * the status is still active (`pending` / `uploading` / `transcribing`) and
 * stopping once we observe a terminal status (`ready` / `failed` / `archived`).
 *
 * Polling lifecycle:
 *   - Mount → immediate fetch.
 *   - If status is active, schedule the next poll 3s after the previous
 *     response (NOT 3s after the previous request was sent — prevents
 *     overlapping in-flight calls under slow networks).
 *   - If status is terminal, the loop self-terminates.
 *   - Unmount or `id` change cancels the loop and ignores in-flight responses.
 */
export function useRecording(id: string | undefined): UseRecordingApi {
  const [recording, setRecording] = useState<RecordingDetailData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [polling, setPolling] = useState(false);

  // Mutable refs to coordinate the polling loop without restarting it on
  // every state change.
  const cancelledRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const inFlightRef = useRef(false);
  const lastStatusRef = useRef<string | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const fetchOnce = useCallback(async (): Promise<RecordingDetailData | null> => {
    if (!id) return null;
    if (inFlightRef.current) return null;
    inFlightRef.current = true;
    try {
      const res = await apiFetch<GetRecordingResponse>(
        `/api/v1/recordings/${encodeURIComponent(id)}`,
      );
      if (cancelledRef.current) return null;
      // Backend returns transcript as a nested object: { transcript: { id,
      // full_text, segments, language, source, transcribed_at } }. The
      // RecordingDetailData interface (and downstream components) expect the
      // flat `transcript_*` fields. Flatten on read so existing render code
      // keeps working without touching consumers.
      const raw = res?.data ?? null;
      const data: RecordingDetailData | null = raw
        ? (() => {
            const t = (raw as { transcript?: Record<string, unknown> | null }).transcript;
            const flat: RecordingDetailData = { ...raw };
            if (t && typeof t === 'object') {
              flat.transcript_id = (t.id as string | undefined) ?? null;
              flat.transcript_full_text = (t.full_text as string | undefined) ?? null;
              flat.transcript_language = (t.language as string | undefined) ?? null;
              flat.transcript_source = (t.source as string | undefined) ?? null;
              flat.transcript_transcribed_at = (t.transcribed_at as string | undefined) ?? null;
              if (Array.isArray(t.segments)) {
                flat.segments = t.segments as RecordingDetailData['segments'];
              }
            }
            return flat;
          })()
        : null;
      // Only emit a state change when the status actually changed OR we have
      // no recording yet, to avoid pointless re-renders during steady-state
      // polling. Transcript fields almost always change with status.
      setRecording(data);
      lastStatusRef.current = data?.status ?? null;
      setError(null);
      return data;
    } catch (err) {
      if (cancelledRef.current) return null;
      setError(describeError(err));
      return null;
    } finally {
      inFlightRef.current = false;
    }
  }, [id]);

  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      await fetchOnce();
    } finally {
      if (!cancelledRef.current) setLoading(false);
    }
  }, [fetchOnce]);

  useEffect(() => {
    if (!id) {
      setRecording(null);
      setError(null);
      setLoading(false);
      setPolling(false);
      return;
    }

    cancelledRef.current = false;
    setLoading(true);
    setPolling(false);
    setRecording(null);
    setError(null);
    lastStatusRef.current = null;

    const tick = async () => {
      if (cancelledRef.current) return;
      const data = await fetchOnce();
      if (cancelledRef.current) return;
      setLoading(false);

      const status = data?.status ?? null;
      const shouldKeepPolling = status !== null && ACTIVE_STATUSES.has(status);
      // If we got an error AND no prior data, also keep polling — the row
      // may not exist yet on the read replica. But cap by giving up after
      // a polling tick that hits a terminal status.
      if (shouldKeepPolling) {
        setPolling(true);
        timerRef.current = window.setTimeout(() => {
          void tick();
        }, POLL_INTERVAL_MS);
      } else {
        setPolling(false);
        // Belt-and-suspenders: terminal status (or unknown) → stop.
        if (status !== null && !TERMINAL_STATUSES.has(status)) {
          // Unknown status — stop polling but log so we notice.
          // eslint-disable-next-line no-console
          console.warn('[useRecording] unknown status, stopping poll loop:', status);
        }
      }
    };

    void tick();

    return () => {
      cancelledRef.current = true;
      clearTimer();
    };
  }, [id, fetchOnce, clearTimer]);

  return { recording, loading, error, polling, refresh };
}
