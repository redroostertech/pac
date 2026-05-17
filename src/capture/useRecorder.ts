import { useCallback, useEffect, useRef, useState } from 'react';
import type { RecordingScope } from './ScopePicker';

/**
 * Capture lifecycle state:
 *   idle      — no active session
 *   starting  — user has consented, awaiting permission grants
 *   recording — MediaRecorder is producing chunks
 *   paused    — MediaRecorder.pause() in effect
 *   stopping  — flush in progress, awaiting final dataavailable
 *   error     — last attempt failed; see `error`
 */
export type RecorderState =
  | 'idle'
  | 'starting'
  | 'recording'
  | 'paused'
  | 'stopping'
  | 'error';

/**
 * Consent flags persisted alongside the recording. Mirrors the shape that
 * downstream upload (Task #7) and the @meet backend will expect on the
 * recording row.
 */
export interface ConsentFlags {
  screen: boolean;
  mic: boolean;
  system_audio: boolean;
  attendees_notified: boolean;
}

export interface RecordedChunk {
  index: number;
  blob: Blob;
  /** ms since recording start at which this chunk was emitted */
  timestampMs: number;
}

export interface RecorderSessionMeta {
  /** Local-only id (uuid-ish) used to correlate chunks before upload. */
  sessionId: string;
  startedAt: number; // epoch ms
  consent: ConsentFlags;
  mimeType: string;
  /**
   * Visibility + matter scoping chosen via the ConsentModal's ScopePicker.
   * Forwarded to the upload pipeline (Task #7) so chunks land against the
   * correct recording row. UUID `matter_id` only — friendly id is metadata
   * for the client UI.
   */
  scope: RecordingScope;
  /**
   * Backend-issued recording row id, set when the caller created the row
   * (POST /api/v1/recordings) before invoking start(). Null until the upload
   * task wires it in; future POST /api/v1/recordings/:id/chunks calls will
   * key off this value.
   */
  recordingId: string | null;
}

export interface StartOptions {
  consent: ConsentFlags;
  /**
   * Required scope for the recording. Captured at consent time and stamped
   * onto `RecorderSessionMeta` so downstream consumers (chunk uploader,
   * active-session UI) have it without a second round-trip.
   */
  scope: RecordingScope;
  /**
   * Backend-issued recording UUID from POST /api/v1/recordings. Threaded
   * through to the session so Task #7's chunk upload pipeline can post to
   * /recordings/:id/chunks. Optional today because no upload code exists yet.
   */
  recordingId?: string | null;
  /**
   * Invoked for every chunk MediaRecorder emits (every `timeslice` ms +
   * one final flush). The upload task (Task #7) will plug in here.
   */
  onChunk?: (chunk: RecordedChunk, session: RecorderSessionMeta) => void;
  /**
   * Optional override, defaults to 5000ms (5s chunks per task spec).
   */
  timesliceMs?: number;
}

export interface UseRecorderApi {
  state: RecorderState;
  error: string | null;
  durationMs: number;
  chunks: RecordedChunk[];
  session: RecorderSessionMeta | null;
  /**
   * The single combined MediaStream the recorder is currently capturing from
   * (screen video + screen/system audio + mic audio), or null when no session
   * is active. Exposed so adjacent consumers (e.g. live STT — see
   * `useRecorderAudioFrames`) can tap the SAME audio that's being recorded
   * without acquiring their own microphone via a second `getUserMedia` call,
   * which would (a) double-prompt for permissions and (b) miss the screen's
   * system audio (the other side of the meeting). This is mirrored from
   * `combinedStreamRef.current` into React state so consumers re-render when
   * the recorder lifecycle creates or tears down the stream.
   *
   * Additive: existing return-shape fields are unchanged.
   */
  combinedStream: MediaStream | null;
  start: (opts: StartOptions) => Promise<void>;
  stop: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  /** Forget the last session's chunks. Caller is responsible for upload first. */
  reset: () => void;
}

const DEFAULT_TIMESLICE_MS = 5000;

function pickMimeType(): string {
  // Prefer vp9+opus; fall back through the chain.
  const candidates = [
    'video/webm; codecs=vp9,opus',
    'video/webm; codecs=vp8,opus',
    'video/webm',
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c)) return c;
  }
  return 'video/webm';
}

function newSessionId(): string {
  // Cheap uuid-ish for local correlation. Real recording id comes from the
  // backend at upload time (Task #7).
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function consentRequiresConfirmation(consent: ConsentFlags): boolean {
  return consent.screen && consent.mic && consent.system_audio && consent.attendees_notified;
}

/**
 * React hook that owns the entire capture pipeline:
 *   1. getDisplayMedia({video,audio}) — screen + (on macOS) system audio
 *   2. getUserMedia({audio}) — microphone
 *   3. combine into a single MediaStream
 *   4. MediaRecorder with 5s timeslice -> Blob[] chunks + onChunk callback
 *   5. graceful stop / pause / resume / cleanup
 *
 * Permission denial (e.g. user cancels the system picker) lands the recorder
 * in `idle` with `error` populated rather than throwing.
 */
export function useRecorder(): UseRecorderApi {
  const [state, setState] = useState<RecorderState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [durationMs, setDurationMs] = useState(0);
  const [chunks, setChunks] = useState<RecordedChunk[]>([]);
  const [session, setSession] = useState<RecorderSessionMeta | null>(null);
  // Mirrors `combinedStreamRef.current` for consumers that need to react to
  // stream lifecycle (creation on start, teardown on stop). Refs alone don't
  // trigger re-renders, so STT or visualiser hooks that key effects on the
  // stream identity wouldn't notice changes without this.
  const [combinedStream, setCombinedStream] = useState<MediaStream | null>(null);

  // Refs for things we don't want triggering re-renders.
  const recorderRef = useRef<MediaRecorder | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const combinedStreamRef = useRef<MediaStream | null>(null);
  const startedAtRef = useRef<number>(0);
  const pausedAccumMsRef = useRef<number>(0);
  const pausedAtRef = useRef<number | null>(null);
  const tickRef = useRef<number | null>(null);
  const chunkIndexRef = useRef<number>(0);
  const sessionRef = useRef<RecorderSessionMeta | null>(null);
  const onChunkRef = useRef<StartOptions['onChunk'] | null>(null);

  // Keep durationMs ticking while recording.
  useEffect(() => {
    if (state !== 'recording') {
      if (tickRef.current !== null) {
        window.clearInterval(tickRef.current);
        tickRef.current = null;
      }
      return;
    }
    tickRef.current = window.setInterval(() => {
      const now = Date.now();
      setDurationMs(now - startedAtRef.current - pausedAccumMsRef.current);
    }, 250);
    return () => {
      if (tickRef.current !== null) {
        window.clearInterval(tickRef.current);
        tickRef.current = null;
      }
    };
  }, [state]);

  const teardownStreams = useCallback(() => {
    for (const s of [screenStreamRef.current, micStreamRef.current, combinedStreamRef.current]) {
      if (!s) continue;
      for (const track of s.getTracks()) {
        try {
          track.stop();
        } catch {
          /* swallow */
        }
      }
    }
    screenStreamRef.current = null;
    micStreamRef.current = null;
    combinedStreamRef.current = null;
    setCombinedStream(null);
    recorderRef.current = null;
  }, []);

  const start = useCallback(
    async (opts: StartOptions): Promise<void> => {
      if (state === 'recording' || state === 'starting' || state === 'paused') {
        return;
      }
      if (!consentRequiresConfirmation(opts.consent)) {
        setError('Cannot start: full consent (screen, mic, system audio, attendees notified) is required.');
        setState('error');
        return;
      }

      setError(null);
      setState('starting');
      setDurationMs(0);
      setChunks([]);
      chunkIndexRef.current = 0;
      pausedAccumMsRef.current = 0;
      pausedAtRef.current = null;
      onChunkRef.current = opts.onChunk ?? null;

      let screenStream: MediaStream | null = null;
      let micStream: MediaStream | null = null;

      try {
        // 1) Screen + (on macOS) system audio. The main-process handler is
        //    what actually gates this; we just call the standard API.
        screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });

        // 2) Microphone. Independent permission grant.
        try {
          micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch (micErr) {
          // Mic denial is non-fatal but worth surfacing — user might still
          // want screen-only capture. Per spec we treat it as fatal because
          // the consent flags promised mic; flip to error.
          throw new Error(
            `Microphone permission denied: ${(micErr as Error).message ?? micErr}`,
          );
        }

        // 3) Combine: video from screen + audio from screen (system) and mic.
        const combined = new MediaStream([
          ...screenStream.getVideoTracks(),
          ...screenStream.getAudioTracks(),
          ...micStream.getAudioTracks(),
        ]);

        screenStreamRef.current = screenStream;
        micStreamRef.current = micStream;
        combinedStreamRef.current = combined;
        // Publish the new stream so adjacent consumers (live STT) can attach.
        setCombinedStream(combined);

        // If the user stops sharing via the OS UI, fold that into stop().
        const primaryVideo = screenStream.getVideoTracks()[0];
        if (primaryVideo) {
          primaryVideo.addEventListener('ended', () => {
            // Best-effort stop; safe to call even if already stopping/idle.
            void stopInternal();
          });
        }

        const mimeType = pickMimeType();
        const recorder = new MediaRecorder(combined, { mimeType });
        recorderRef.current = recorder;

        const sessionMeta: RecorderSessionMeta = {
          sessionId: newSessionId(),
          startedAt: Date.now(),
          consent: opts.consent,
          mimeType,
          scope: opts.scope,
          recordingId: opts.recordingId ?? null,
        };
        sessionRef.current = sessionMeta;
        setSession(sessionMeta);

        recorder.addEventListener('dataavailable', (ev) => {
          const blob = (ev as BlobEvent).data;
          if (!blob || blob.size === 0) return;
          const chunk: RecordedChunk = {
            index: chunkIndexRef.current++,
            blob,
            timestampMs: Date.now() - startedAtRef.current,
          };
          setChunks((prev) => [...prev, chunk]);
          const cb = onChunkRef.current;
          if (cb && sessionRef.current) {
            try {
              cb(chunk, sessionRef.current);
            } catch (cbErr) {
              // eslint-disable-next-line no-console
              console.warn('[useRecorder] onChunk callback threw', cbErr);
            }
          }
        });

        recorder.addEventListener('error', (ev) => {
          // eslint-disable-next-line no-console
          console.error('[useRecorder] MediaRecorder error', ev);
          setError('MediaRecorder error.');
          setState('error');
          teardownStreams();
        });

        recorder.addEventListener('stop', () => {
          teardownStreams();
          setState('idle');
        });

        startedAtRef.current = Date.now();
        recorder.start(opts.timesliceMs ?? DEFAULT_TIMESLICE_MS);
        setState('recording');
      } catch (err) {
        // Clean up any partial streams we acquired.
        for (const s of [screenStream, micStream]) {
          if (s) for (const t of s.getTracks()) try { t.stop(); } catch { /* swallow */ }
        }
        screenStreamRef.current = null;
        micStreamRef.current = null;
        combinedStreamRef.current = null;
        setCombinedStream(null);
        recorderRef.current = null;
        sessionRef.current = null;
        setSession(null);

        const message = err instanceof Error ? err.message : 'Capture failed';
        // The DOMException name for picker cancellation is 'NotAllowedError'
        // or 'AbortError' depending on platform; treat both as soft denials.
        const name = (err as { name?: string }).name;
        if (name === 'NotAllowedError' || name === 'AbortError') {
          setError('Capture cancelled or permission denied.');
        } else {
          setError(message);
        }
        setState('error');
      }
    },
    [state, teardownStreams],
  );

  // Internal stop that doesn't change the public `state` until the recorder's
  // `stop` event fires, to keep the chunk-flush race honest.
  const stopInternal = useCallback(async (): Promise<void> => {
    const recorder = recorderRef.current;
    if (!recorder) {
      teardownStreams();
      setState('idle');
      return;
    }
    if (recorder.state === 'inactive') {
      teardownStreams();
      setState('idle');
      return;
    }
    setState('stopping');
    try {
      // Force a final dataavailable before stop so the last chunk lands.
      if (typeof recorder.requestData === 'function') {
        try { recorder.requestData(); } catch { /* swallow */ }
      }
      recorder.stop();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[useRecorder] recorder.stop threw', err);
      teardownStreams();
      setState('idle');
    }
  }, [teardownStreams]);

  const stop = useCallback(async (): Promise<void> => {
    await stopInternal();
  }, [stopInternal]);

  const pause = useCallback((): void => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'recording') return;
    try {
      recorder.pause();
      pausedAtRef.current = Date.now();
      setState('paused');
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[useRecorder] recorder.pause threw', err);
    }
  }, []);

  const resume = useCallback((): void => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'paused') return;
    try {
      if (pausedAtRef.current !== null) {
        pausedAccumMsRef.current += Date.now() - pausedAtRef.current;
        pausedAtRef.current = null;
      }
      recorder.resume();
      setState('recording');
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[useRecorder] recorder.resume threw', err);
    }
  }, []);

  const reset = useCallback((): void => {
    if (state === 'recording' || state === 'paused' || state === 'stopping') return;
    setChunks([]);
    setSession(null);
    setDurationMs(0);
    setError(null);
    chunkIndexRef.current = 0;
    sessionRef.current = null;
  }, [state]);

  // On unmount, flush everything.
  useEffect(() => {
    return () => {
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try { recorder.stop(); } catch { /* swallow */ }
      }
      teardownStreams();
    };
  }, [teardownStreams]);

  return {
    state,
    error,
    durationMs,
    chunks,
    session,
    combinedStream,
    start,
    stop,
    pause,
    resume,
    reset,
  };
}
