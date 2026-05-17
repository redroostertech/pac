import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, getApiBaseUrl } from '../lib/api';

export type RealtimeSttStatus =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'error'
  | 'closed';

export interface FinalSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface UseRealtimeSttOptions {
  /**
   * When set, the hook acquires a voice token, opens the WebSocket against
   * `/api/v1/recordings/realtime?recording_id=…` and sends the `hello` frame.
   * Set to null to tear down.
   */
  recordingId: string | null;
  /**
   * If false, the hook stays idle even if a recordingId is provided. Used by
   * the active-session view to wait until MediaRecorder is actually running
   * before opening the gateway, and to close the socket on stop.
   */
  enabled: boolean;
}

export interface UseRealtimeSttApi {
  status: RealtimeSttStatus;
  /** Latest interim partial text (may overwrite as the engine refines). */
  partial: string;
  /** Final, locked-in segments accumulated over the session. */
  finalSegments: FinalSegment[];
  error: string | null;
  /** True if the WebSocket buffer is large enough that we're dropping frames. */
  highLatency: boolean;
  /**
   * Diagnostics — surfaced under the LISTENING badge so when the panel
   * stalls we can see whether audio is actually flowing.
   */
  framesSent: number;
  bytesSent: number;
  lastRmsLevel: number | null;
  /** epoch ms of the last partial_transcript message from the server */
  lastPartialAt: number | null;
  /**
   * Send a single PCM frame (16-bit LE, 16 kHz mono). The hook base64-encodes
   * + wraps in the contract envelope and ships it. No-op when not connected.
   */
  sendAudio: (pcm: ArrayBuffer, framesMs: number) => void;
  /** Push the latest mic/system-audio RMS into the diagnostic readout. */
  setLastRms: (rms: number) => void;
  pause: () => void;
  resume: () => void;
  /** Send {type:"stop"} and close the socket. Idempotent. */
  stop: () => void;
}

interface VoiceTokenResponse {
  data?: {
    token?: string;
    expires_in_ms?: number;
  };
}

interface ServerHello {
  type: 'ready';
}
interface ServerPartial {
  type: 'partial_transcript';
  text: string;
  audio_ms?: number;
}
interface ServerFinal {
  type: 'final_segment';
  segment: { start_ms: number; end_ms: number; text: string };
}
interface ServerError {
  type: 'error';
  code?: string;
  message?: string;
}
interface ServerDone {
  type: 'done';
}

type ServerMessage = ServerHello | ServerPartial | ServerFinal | ServerError | ServerDone;

const SAMPLE_RATE = 16000;
const CHANNELS = 1;
const MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MB
const RECONNECT_DELAY_MS = 1000;

function deriveWsUrl(httpBase: string, recordingId: string, voiceToken: string): string {
  // http://host:port  -> ws://host:port
  // https://host:port -> wss://host:port
  const wsBase = httpBase.replace(/^http(s?):\/\//i, (_m, s) => `ws${s ?? ''}://`);
  const trimmed = wsBase.replace(/\/$/, '');
  const params = new URLSearchParams({
    voice_token: voiceToken,
    recording_id: recordingId,
  });
  return `${trimmed}/api/v1/recordings/realtime?${params.toString()}`;
}

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // Chunked btoa to avoid blowing the JS string limits on long buffers.
  let binary = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, i + CHUNK);
    // Build the binary string one char at a time. Spread/apply on a typed
    // array trips strict-mode lib typing in some TS versions; the explicit
    // loop is portable and just as fast for our 3.2 KB frames.
    for (let j = 0; j < slice.length; j++) {
      binary += String.fromCharCode(slice[j] as number);
    }
  }
  return btoa(binary);
}

function isServerMessage(value: unknown): value is ServerMessage {
  if (!value || typeof value !== 'object') return false;
  const t = (value as { type?: unknown }).type;
  return typeof t === 'string';
}

/**
 * Realtime STT WebSocket client.
 *
 * Token flow:
 *   1. POST /api/v1/voice/realtime-token (Bearer) -> short-lived token
 *   2. Open ws(s)://api/v1/recordings/realtime?voice_token=…&recording_id=…
 *   3. Send hello: { type:'hello', recording_id, sample_rate:16000, channels:1 }
 *   4. On each PCM frame from useRecorderAudioFrames, send { type:'audio', pcm_base64, frames_ms }
 *   5. On unmount or stop(), send { type:'stop' } and close.
 *
 * Reconnect: one transient retry after RECONNECT_DELAY_MS, then surfaces an
 * error and stays closed.
 */
export function useRealtimeStt({ recordingId, enabled }: UseRealtimeSttOptions): UseRealtimeSttApi {
  const [status, setStatus] = useState<RealtimeSttStatus>('idle');
  const [partial, setPartial] = useState('');
  const [finalSegments, setFinalSegments] = useState<FinalSegment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [highLatency, setHighLatency] = useState(false);
  const [framesSent, setFramesSent] = useState(0);
  const [bytesSent, setBytesSent] = useState(0);
  const [lastRmsLevel, setLastRmsLevel] = useState<number | null>(null);
  const [lastPartialAt, setLastPartialAt] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const isReadyRef = useRef(false);
  const isPausedRef = useRef(false);
  const stopSentRef = useRef(false);
  const closedByUsRef = useRef(false);
  const reconnectAttemptedRef = useRef(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const generationRef = useRef(0);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const teardownSocket = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    isReadyRef.current = false;
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // swallow
      }
    }
  }, []);

  const connect = useCallback(
    async (recId: string, generation: number): Promise<void> => {
      try {
        // Pre-fetch the short-lived voice_token. We mirror @voice's
        // realtime-token response shape: { data: { token, expires_in_ms } }.
        const tokenRes = await apiFetch<VoiceTokenResponse>('/api/v1/voice/realtime-token', {
          method: 'POST',
        });
        if (generation !== generationRef.current) return;
        const voiceToken = tokenRes?.data?.token;
        if (!voiceToken || typeof voiceToken !== 'string') {
          throw new Error('Realtime token response missing token');
        }
        const httpBase = await getApiBaseUrl();
        if (generation !== generationRef.current) return;
        const url = deriveWsUrl(httpBase, recId, voiceToken);

        const ws = new WebSocket(url);
        wsRef.current = ws;
        ws.binaryType = 'arraybuffer';

        ws.onopen = () => {
          if (generation !== generationRef.current) {
            try {
              ws.close();
            } catch {
              // swallow
            }
            return;
          }
          // Send the hello envelope per shared contract.
          try {
            ws.send(
              JSON.stringify({
                type: 'hello',
                recording_id: recId,
                sample_rate: SAMPLE_RATE,
                channels: CHANNELS,
              }),
            );
          } catch (sendErr) {
            // eslint-disable-next-line no-console
            console.warn('[useRealtimeStt] failed to send hello', sendErr);
          }
        };

        ws.onmessage = (ev) => {
          if (generation !== generationRef.current) return;
          if (typeof ev.data !== 'string') return;
          let msg: unknown;
          try {
            msg = JSON.parse(ev.data);
          } catch {
            return;
          }
          if (!isServerMessage(msg)) return;
          switch (msg.type) {
            case 'ready':
              isReadyRef.current = true;
              setStatus('ready');
              setError(null);
              break;
            case 'partial_transcript':
              setPartial(msg.text ?? '');
              setLastPartialAt(Date.now());
              break;
            case 'final_segment': {
              const seg = msg.segment;
              if (!seg || typeof seg.text !== 'string') break;
              setFinalSegments((prev) => [
                ...prev,
                {
                  startMs: typeof seg.start_ms === 'number' ? seg.start_ms : 0,
                  endMs: typeof seg.end_ms === 'number' ? seg.end_ms : 0,
                  text: seg.text,
                },
              ]);
              // The next partial replaces this — clear so we don't duplicate
              // text visually until the engine emits the next interim.
              setPartial('');
              break;
            }
            case 'error': {
              const message = msg.message ?? msg.code ?? 'Realtime STT error';
              setError(message);
              setStatus('error');
              break;
            }
            case 'done':
              setStatus('closed');
              break;
          }
        };

        ws.onerror = () => {
          if (generation !== generationRef.current) return;
          // The browser doesn't surface the actual error; we'll see the
          // useful detail (if any) via onclose's code/reason.
        };

        ws.onclose = (ev) => {
          if (generation !== generationRef.current) return;
          isReadyRef.current = false;
          if (closedByUsRef.current) {
            setStatus('closed');
            return;
          }
          // Transient close: try one reconnect, then give up.
          if (!reconnectAttemptedRef.current) {
            reconnectAttemptedRef.current = true;
            setStatus('connecting');
            clearReconnectTimer();
            reconnectTimerRef.current = window.setTimeout(() => {
              reconnectTimerRef.current = null;
              if (generation !== generationRef.current) return;
              void connect(recId, generation);
            }, RECONNECT_DELAY_MS);
            return;
          }
          const reason = ev.reason || `WebSocket closed (${ev.code})`;
          setError(reason);
          setStatus('error');
        };
      } catch (err) {
        if (generation !== generationRef.current) return;
        const message = err instanceof Error ? err.message : 'Failed to connect to realtime STT';
        setError(message);
        setStatus('error');
      }
    },
    [clearReconnectTimer],
  );

  // Effect: open when enabled+recordingId, close otherwise. Generation token
  // makes rapid toggles safe — async work that resolves after a regen sees
  // its captured generation differ and bails before mutating refs.
  useEffect(() => {
    if (!enabled || !recordingId) {
      // Tear down.
      const gen = ++generationRef.current;
      void gen;
      closedByUsRef.current = true;
      stopSentRef.current = false;
      reconnectAttemptedRef.current = false;
      isPausedRef.current = false;
      clearReconnectTimer();
      teardownSocket();
      setStatus('idle');
      setPartial('');
      setHighLatency(false);
      setFramesSent(0);
      setBytesSent(0);
      setLastRmsLevel(null);
      setLastPartialAt(null);
      return;
    }

    // Fresh session: reset the per-session state.
    const generation = ++generationRef.current;
    closedByUsRef.current = false;
    stopSentRef.current = false;
    reconnectAttemptedRef.current = false;
    isPausedRef.current = false;
    setStatus('connecting');
    setError(null);
    setPartial('');
    setFinalSegments([]);
    setHighLatency(false);
    setFramesSent(0);
    setBytesSent(0);
    setLastRmsLevel(null);
    setLastPartialAt(null);

    void connect(recordingId, generation);

    return () => {
      // Component is unmounting OR enabled/recordingId changed.
      generationRef.current += 1;
      closedByUsRef.current = true;
      clearReconnectTimer();
      // Best-effort send of {type:'stop'} so the server can finalise.
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN && !stopSentRef.current) {
        try {
          ws.send(JSON.stringify({ type: 'stop' }));
          stopSentRef.current = true;
        } catch {
          // swallow
        }
      }
      teardownSocket();
    };
  }, [enabled, recordingId, connect, clearReconnectTimer, teardownSocket]);

  const sendAudio = useCallback((pcm: ArrayBuffer, framesMs: number) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !isReadyRef.current) return;
    if (isPausedRef.current) return;
    // Backpressure: if the socket buffer is huge, drop the frame and surface
    // the warning rather than blocking the audio thread.
    if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      setHighLatency(true);
      return;
    }
    if (ws.bufferedAmount === 0) {
      setHighLatency(false);
    }
    try {
      const pcm_base64 = bufferToBase64(pcm);
      const payload = JSON.stringify({ type: 'audio', pcm_base64, frames_ms: framesMs });
      ws.send(payload);
      // Diagnostics: count frames + raw PCM bytes (the on-the-wire JSON
      // envelope is larger due to base64 + JSON overhead, but PCM bytes are
      // what users intuit when they ask "is audio flowing?").
      setFramesSent((prev) => prev + 1);
      setBytesSent((prev) => prev + pcm.byteLength);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[useRealtimeStt] sendAudio failed', err);
    }
  }, []);

  const setLastRms = useCallback((rms: number) => {
    // Guard against NaN/Infinity from a misbehaving worklet.
    if (!Number.isFinite(rms) || rms < 0) return;
    setLastRmsLevel(rms);
  }, []);

  const pause = useCallback(() => {
    isPausedRef.current = true;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'pause' }));
      } catch {
        // swallow
      }
    }
  }, []);

  const resume = useCallback(() => {
    isPausedRef.current = false;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'resume' }));
      } catch {
        // swallow
      }
    }
  }, []);

  const stop = useCallback(() => {
    if (stopSentRef.current) return;
    stopSentRef.current = true;
    closedByUsRef.current = true;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'stop' }));
      } catch {
        // swallow
      }
    }
    clearReconnectTimer();
    teardownSocket();
    setStatus('closed');
  }, [clearReconnectTimer, teardownSocket]);

  return {
    status,
    partial,
    finalSegments,
    error,
    highLatency,
    framesSent,
    bytesSent,
    lastRmsLevel,
    lastPartialAt,
    sendAudio,
    setLastRms,
    pause,
    resume,
    stop,
  };
}
