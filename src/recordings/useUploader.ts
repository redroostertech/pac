import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, ApiError } from '../lib/api';
import type { RecordedChunk } from '../capture/useRecorder';

/**
 * Phase of the upload pipeline:
 *   idle        — no recording bound; nothing to do
 *   uploading   — bound to a recordingId, queue is being drained as chunks arrive
 *   draining    — stop() was called; we're flushing remaining queued chunks before finalize
 *   finalizing  — POST /finalize is in flight
 *   done        — finalize returned successfully
 *   error       — terminal, queue paused (a chunk hit max retries OR finalize failed permanently)
 */
export type UploaderPhase =
  | 'idle'
  | 'uploading'
  | 'draining'
  | 'finalizing'
  | 'done'
  | 'error';

export interface UploaderState {
  phase: UploaderPhase;
  recordingId: string | null;
  uploadedCount: number;
  totalCount: number;
  bytesUploaded: number;
  inFlightCount: number;
  lastError: string | null;
}

export interface UseUploaderApi {
  state: UploaderState;
  /**
   * Bind the uploader to a backend-issued recording row. Safe to call once
   * per recording — subsequent calls with a different id reset state.
   */
  start: (recordingId: string) => void;
  /**
   * Enqueue a chunk produced by useRecorder.onChunk. The hook handles
   * upload, retry, and ordering internally (default concurrency 1).
   */
  enqueue: (chunk: RecordedChunk) => void;
  /**
   * Signal "no more chunks coming". Drains the queue, then POSTs /finalize.
   * Resolves when finalize returns (success or terminal error).
   */
  stop: () => Promise<void>;
  /** Reset back to idle. Caller is responsible for not losing in-flight work. */
  reset: () => void;
}

interface QueueItem {
  chunk: RecordedChunk;
  attempt: number; // 0..MAX_ATTEMPTS-1
}

interface ChunkUploadResponse {
  data?: {
    chunk_id?: string;
    index?: number;
  };
  message?: string;
}

interface FinalizeResponse {
  data?: {
    recording_id?: string;
    status?: string;
  };
  message?: string;
}

const MAX_ATTEMPTS = 3;
// 500ms, 1000ms, 2000ms (jittered ±20%).
const BACKOFF_BASE_MS = [500, 1000, 2000] as const;
const FINALIZE_TIMEOUT_MS = 60_000;
const DEFAULT_CONCURRENCY = 1;

function backoffFor(attempt: number): number {
  // attempt is 1-indexed by the time we're scheduling a retry.
  const idx = Math.min(attempt - 1, BACKOFF_BASE_MS.length - 1);
  const base = BACKOFF_BASE_MS[idx];
  const jitter = (Math.random() * 0.4 - 0.2) * base;
  return Math.max(0, Math.round(base + jitter));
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
  return 'Upload failed';
}

/** 4xx (other than 408/429) are treated as permanent. */
function isRetryable(err: unknown): boolean {
  if (err instanceof ApiError) {
    if (err.status === 408 || err.status === 429) return true;
    if (err.status >= 500 && err.status < 600) return true;
    return false;
  }
  // Network errors (TypeError from fetch), AbortError, etc. → retry.
  return true;
}

/**
 * Hook owning the chunked-upload state machine for a single recording.
 *
 * Concurrency: 1 in-flight by default. The backend's in-memory chunk buffer
 * is small; sequential uploads keep the contract simple and ordering stable.
 *
 * Retry: exponential backoff (500/1000/2000ms ±20% jitter), max 3 attempts
 * per chunk. 4xx (except 408/429) are permanent and surface immediately.
 *
 * On stop():
 *   1. Mark phase='draining'
 *   2. Wait for the queue to empty
 *   3. POST /:id/finalize (60s timeout)
 *   4. Phase → 'done' (success) or 'error'
 */
export function useUploader(concurrency: number = DEFAULT_CONCURRENCY): UseUploaderApi {
  const [state, setState] = useState<UploaderState>({
    phase: 'idle',
    recordingId: null,
    uploadedCount: 0,
    totalCount: 0,
    bytesUploaded: 0,
    inFlightCount: 0,
    lastError: null,
  });

  // We keep the queue + inFlight count in refs so the upload loop is not
  // bound to React render cycles. The state object above is purely the
  // observable view of these refs.
  const queueRef = useRef<QueueItem[]>([]);
  const inFlightRef = useRef<number>(0);
  const recordingIdRef = useRef<string | null>(null);
  const phaseRef = useRef<UploaderPhase>('idle');
  const drainResolversRef = useRef<Array<() => void>>([]);
  const stoppedRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const safeSetState = useCallback((updater: (prev: UploaderState) => UploaderState) => {
    if (!mountedRef.current) return;
    setState(updater);
  }, []);

  const setPhase = useCallback(
    (phase: UploaderPhase, error: string | null = null) => {
      phaseRef.current = phase;
      safeSetState((prev) => ({
        ...prev,
        phase,
        lastError: error ?? prev.lastError,
      }));
    },
    [safeSetState],
  );

  const notifyDrainedIfIdle = useCallback(() => {
    if (queueRef.current.length === 0 && inFlightRef.current === 0) {
      const resolvers = drainResolversRef.current;
      drainResolversRef.current = [];
      for (const r of resolvers) {
        try {
          r();
        } catch {
          /* swallow */
        }
      }
    }
  }, []);

  const uploadOne = useCallback(
    async (item: QueueItem): Promise<void> => {
      const recordingId = recordingIdRef.current;
      if (!recordingId) {
        // Nothing we can do — drop the item silently. Should not happen in
        // practice because enqueue() refuses chunks before start().
        return;
      }
      const fd = new FormData();
      // Hint to the backend what the file is, but DO NOT set Content-Type on
      // the FormData itself — fetch derives the multipart boundary.
      const filename = `chunk-${item.chunk.index.toString().padStart(6, '0')}.webm`;
      fd.append('chunk', item.chunk.blob, filename);
      fd.append('index', String(item.chunk.index));
      fd.append('timestamp_ms', String(item.chunk.timestampMs));

      await apiFetch<ChunkUploadResponse>(
        `/api/v1/recordings/${encodeURIComponent(recordingId)}/chunks`,
        {
          method: 'POST',
          body: fd,
        },
      );
    },
    [],
  );

  // The single pump: as long as we have queue capacity and an active phase,
  // pull items off the queue and upload them.
  const pumpRef = useRef<() => void>(() => {});
  pumpRef.current = () => {
    // Read once; phaseRef can be mutated by async retry/finalize callbacks
    // between iterations, but for one pass we want a stable view.
    const startPhase: UploaderPhase = phaseRef.current;
    if (startPhase === 'idle' || startPhase === 'error') return;
    while (
      inFlightRef.current < concurrency &&
      queueRef.current.length > 0 &&
      (phaseRef.current as UploaderPhase) !== 'error'
    ) {
      const item = queueRef.current.shift();
      if (!item) break;
      inFlightRef.current += 1;
      safeSetState((prev) => ({ ...prev, inFlightCount: inFlightRef.current }));

      void (async () => {
        try {
          await uploadOne(item);
          if (!mountedRef.current) return;
          safeSetState((prev) => ({
            ...prev,
            uploadedCount: prev.uploadedCount + 1,
            bytesUploaded: prev.bytesUploaded + item.chunk.blob.size,
          }));
        } catch (err) {
          const retryable = isRetryable(err);
          const nextAttempt = item.attempt + 1;
          if (retryable && nextAttempt < MAX_ATTEMPTS) {
            const delay = backoffFor(nextAttempt);
            // eslint-disable-next-line no-console
            console.warn(
              `[uploader] chunk ${item.chunk.index} failed (attempt ${nextAttempt}/${MAX_ATTEMPTS}), retrying in ${delay}ms`,
              err,
            );
            window.setTimeout(() => {
              if (!mountedRef.current) return;
              if (phaseRef.current === 'error') return;
              queueRef.current.unshift({ chunk: item.chunk, attempt: nextAttempt });
              pumpRef.current();
            }, delay);
            safeSetState((prev) => ({ ...prev, lastError: describeError(err) }));
          } else {
            // Permanent failure. Surface and halt the queue.
            // eslint-disable-next-line no-console
            console.error(
              `[uploader] chunk ${item.chunk.index} permanently failed after ${nextAttempt} attempt(s)`,
              err,
            );
            setPhase('error', describeError(err));
          }
        } finally {
          inFlightRef.current = Math.max(0, inFlightRef.current - 1);
          safeSetState((prev) => ({ ...prev, inFlightCount: inFlightRef.current }));
          // Try to keep the queue moving.
          pumpRef.current();
          notifyDrainedIfIdle();
        }
      })();
    }
  };

  const start = useCallback(
    (recordingId: string): void => {
      if (recordingIdRef.current === recordingId && phaseRef.current !== 'idle') {
        // Already started for this id; no-op.
        return;
      }
      // Reset internal state for a fresh run.
      queueRef.current = [];
      inFlightRef.current = 0;
      drainResolversRef.current = [];
      stoppedRef.current = false;
      recordingIdRef.current = recordingId;
      phaseRef.current = 'uploading';
      safeSetState(() => ({
        phase: 'uploading',
        recordingId,
        uploadedCount: 0,
        totalCount: 0,
        bytesUploaded: 0,
        inFlightCount: 0,
        lastError: null,
      }));
    },
    [safeSetState],
  );

  const enqueue = useCallback(
    (chunk: RecordedChunk): void => {
      if (!recordingIdRef.current) {
        // Caller hasn't bound a recording yet; drop on the floor with a warning
        // rather than buffering forever — Task #12 guarantees recordingId is
        // set before recorder.start().
        // eslint-disable-next-line no-console
        console.warn('[uploader] enqueue called before start(); dropping chunk', chunk.index);
        return;
      }
      if (phaseRef.current === 'error' || phaseRef.current === 'done') return;
      queueRef.current.push({ chunk, attempt: 0 });
      safeSetState((prev) => ({ ...prev, totalCount: prev.totalCount + 1 }));
      pumpRef.current();
    },
    [safeSetState],
  );

  const waitForDrain = useCallback((): Promise<void> => {
    if (queueRef.current.length === 0 && inFlightRef.current === 0) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      drainResolversRef.current.push(resolve);
    });
  }, []);

  const finalize = useCallback(async (): Promise<void> => {
    const recordingId = recordingIdRef.current;
    if (!recordingId) return;
    setPhase('finalizing');
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), FINALIZE_TIMEOUT_MS);
    try {
      await apiFetch<FinalizeResponse>(
        `/api/v1/recordings/${encodeURIComponent(recordingId)}/finalize`,
        {
          method: 'POST',
          body: JSON.stringify({}),
          signal: controller.signal,
        },
      );
      window.clearTimeout(timeoutId);
      setPhase('done');
    } catch (err) {
      window.clearTimeout(timeoutId);
      // eslint-disable-next-line no-console
      console.error('[uploader] finalize failed', err);
      setPhase('error', describeError(err));
    }
  }, [setPhase]);

  const stop = useCallback(async (): Promise<void> => {
    if (stoppedRef.current) return;
    stoppedRef.current = true;

    // If we never started, nothing to do.
    if (!recordingIdRef.current) return;

    // If the queue already errored, do not try to finalize over a bad upload.
    if (phaseRef.current === 'error') return;

    setPhase('draining');
    await waitForDrain();
    // Re-read after the await; the queue may have errored mid-drain.
    if ((phaseRef.current as UploaderPhase) === 'error') return;
    await finalize();
  }, [finalize, setPhase, waitForDrain]);

  const reset = useCallback((): void => {
    queueRef.current = [];
    inFlightRef.current = 0;
    drainResolversRef.current = [];
    stoppedRef.current = false;
    recordingIdRef.current = null;
    phaseRef.current = 'idle';
    safeSetState(() => ({
      phase: 'idle',
      recordingId: null,
      uploadedCount: 0,
      totalCount: 0,
      bytesUploaded: 0,
      inFlightCount: 0,
      lastError: null,
    }));
  }, [safeSetState]);

  return { state, start, enqueue, stop, reset };
}
