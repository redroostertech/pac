import { useCallback, useEffect, useRef, useState } from 'react';
import { useRecorderContext } from '../capture/RecorderProvider';

/**
 * Live PCM frame derived from the recorder's combined audio stream. Already
 * downsampled to 16 kHz mono, 16-bit signed little-endian, suitable for
 * forwarding straight into the realtime STT WebSocket as base64.
 *
 * `framesMs` is the wall-clock duration represented by the buffer. We target
 * ~100 ms frames (1600 samples at 16 kHz) per the WebSocket contract.
 */
export interface PcmFrame {
  /** 16-bit signed PCM, little-endian, mono, 16 kHz. */
  pcm: ArrayBuffer;
  framesMs: number;
}

export type RecorderAudioFramesStatus =
  | 'idle'
  | 'attaching'
  | 'running'
  | 'error'
  | 'stopped';

export interface UseRecorderAudioFramesOptions {
  /**
   * When true AND the recorder context exposes a combinedStream with at least
   * one audio track, attach an AudioContext + Worklet and start emitting
   * frames. Setting back to false (or losing the stream) tears the chain down.
   */
  enabled: boolean;
  /**
   * Per-frame callback. Invoked off the audio worklet message queue, so this
   * lands on the main thread. Avoid heavy work here; just enqueue + send.
   */
  onFrame: (frame: PcmFrame) => void;
  /**
   * Optional level meter. Worklet posts an RMS reading at most every ~200 ms
   * so the LISTENING badge can show audio is actually flowing.
   */
  onLevel?: (rms: number) => void;
}

export interface UseRecorderAudioFramesApi {
  status: RecorderAudioFramesStatus;
  error: string | null;
  /** Sample rate of the source AudioContext (typically 48000). */
  sourceSampleRate: number | null;
  /** Number of audio tracks currently being mixed (mic + system audio). */
  audioTrackCount: number;
}

const TARGET_SAMPLE_RATE = 16000;
const TARGET_FRAME_MS = 100;
const TARGET_FRAME_SAMPLES = (TARGET_SAMPLE_RATE * TARGET_FRAME_MS) / 1000; // 1600
const LEVEL_REPORT_INTERVAL_MS = 200;

/**
 * Inline AudioWorklet processor source. We register it via a Blob URL so we
 * don't need a separate built worklet file (Vite's worklet loader pipeline
 * isn't configured here, and we want zero new build steps).
 *
 * The processor:
 *   1. Reads the (typically 48 kHz) mono input. Multiple audio tracks on the
 *      source MediaStream are mixed by the WebAudio graph upstream of us;
 *      we just see one channel of pre-mixed PCM here.
 *   2. Decimates to ~16 kHz using a fractional resampler with integer-step
 *      averaging — adequate for STT, no need for full sinc interpolation.
 *   3. Buffers up TARGET_FRAME_SAMPLES (1600) samples = 100 ms.
 *   4. Posts the Int16 PCM buffer to the main thread.
 *   5. In parallel, computes a rolling RMS and posts a level message at
 *      most every LEVEL_REPORT_INTERVAL_MS so the UI can show audio flow.
 */
const WORKLET_SOURCE = `
class LanaRecorderPcmDownsampler extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.targetRate = opts.targetRate || ${TARGET_SAMPLE_RATE};
    this.frameSamples = opts.frameSamples || ${TARGET_FRAME_SAMPLES};
    this.levelIntervalMs = opts.levelIntervalMs || ${LEVEL_REPORT_INTERVAL_MS};
    this.ratio = sampleRate / this.targetRate;
    this.acc = 0;
    this.sumBuf = new Float32Array(this.frameSamples);
    this.sumIdx = 0;
    // RMS accumulator over the source samples (pre-decimation): we want the
    // meter to reflect the actual mic+system level, not the resampled signal.
    this.rmsAccum = 0;
    this.rmsCount = 0;
    this.lastLevelPostMs = 0;
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    const ch = channels[0];
    if (!ch) return true;

    for (let i = 0; i < ch.length; i++) {
      let s = ch[i];
      if (s > 1) s = 1;
      else if (s < -1) s = -1;
      this.rmsAccum += s * s;
      this.rmsCount += 1;

      this.acc += 1;
      if (this.acc >= this.ratio) {
        this.acc -= this.ratio;
        this.sumBuf[this.sumIdx++] = s;
        if (this.sumIdx >= this.frameSamples) {
          const pcm = new Int16Array(this.frameSamples);
          for (let j = 0; j < this.frameSamples; j++) {
            const v = this.sumBuf[j];
            pcm[j] = v < 0 ? Math.max(-32768, Math.round(v * 32768)) : Math.min(32767, Math.round(v * 32767));
          }
          this.port.postMessage({ type: 'frame', pcm: pcm.buffer }, [pcm.buffer]);
          this.sumIdx = 0;
        }
      }
    }

    // Throttled level report. currentTime is in seconds since the context start.
    const nowMs = currentTime * 1000;
    if (nowMs - this.lastLevelPostMs >= this.levelIntervalMs && this.rmsCount > 0) {
      const rms = Math.sqrt(this.rmsAccum / this.rmsCount);
      this.port.postMessage({ type: 'level', rms });
      this.rmsAccum = 0;
      this.rmsCount = 0;
      this.lastLevelPostMs = nowMs;
    }
    return true;
  }
}

registerProcessor('lana-recorder-pcm-downsampler', LanaRecorderPcmDownsampler);
`;

let cachedWorkletUrl: string | null = null;

function workletBlobUrl(): string {
  if (cachedWorkletUrl !== null) return cachedWorkletUrl;
  const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
  cachedWorkletUrl = URL.createObjectURL(blob);
  return cachedWorkletUrl;
}

interface WorkletFrameMessage {
  type: 'frame';
  pcm: ArrayBuffer;
}
interface WorkletLevelMessage {
  type: 'level';
  rms: number;
}
type WorkletMessage = WorkletFrameMessage | WorkletLevelMessage;

/**
 * Tap the recorder's already-acquired combined MediaStream (mic + system
 * audio + screen video), pull the AUDIO tracks only, and emit downsampled
 * 16 kHz mono Int16 PCM frames suitable for the realtime STT WebSocket.
 *
 * Why "tap the recorder" instead of `getUserMedia`:
 *   - `useRecorder` already prompts the user once for screen + system audio
 *     + microphone. Calling `getUserMedia` again here would either re-prompt
 *     (bad UX) or, more importantly, would only capture the user's mic and
 *     would MISS the screen's system audio — i.e. live transcription would
 *     never hear the other side of the meeting.
 *   - By feeding STT from the same combined stream MediaRecorder is recording,
 *     the live transcript is acoustically consistent with the file the
 *     backend will eventually transcribe.
 *
 * Lifecycle:
 *   enabled=true + combinedStream present  -> AudioContext + Worklet attach
 *   enabled=false OR combinedStream becomes null  -> teardown, status='stopped'
 *   combinedStream identity changes (new session)  -> teardown + reattach
 */
export function useRecorderAudioFrames(
  { enabled, onFrame, onLevel }: UseRecorderAudioFramesOptions,
): UseRecorderAudioFramesApi {
  const { combinedStream } = useRecorderContext();

  const [status, setStatus] = useState<RecorderAudioFramesStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [sourceSampleRate, setSourceSampleRate] = useState<number | null>(null);
  const [audioTrackCount, setAudioTrackCount] = useState<number>(0);

  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  const onLevelRef = useRef(onLevel);
  onLevelRef.current = onLevel;

  const ctxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const workletNodeRef = useRef<AudioWorkletNode | null>(null);
  // Hold a reference to the audio-only MediaStream we build from the
  // combinedStream's audio tracks. We don't stop these tracks on teardown
  // because they are owned by the recorder; we just disconnect from them.
  const audioOnlyStreamRef = useRef<MediaStream | null>(null);
  const genRef = useRef(0);

  const teardown = useCallback(() => {
    const node = workletNodeRef.current;
    if (node) {
      try {
        node.port.onmessage = null;
        node.disconnect();
      } catch {
        // swallow
      }
      workletNodeRef.current = null;
    }
    const src = sourceNodeRef.current;
    if (src) {
      try {
        src.disconnect();
      } catch {
        // swallow
      }
      sourceNodeRef.current = null;
    }
    const ctx = ctxRef.current;
    if (ctx) {
      try {
        void ctx.close().catch(() => undefined);
      } catch {
        // swallow
      }
      ctxRef.current = null;
    }
    // The MediaStream we constructed is just a view onto recorder-owned
    // tracks — drop the reference but DO NOT stop the tracks (the recorder
    // is still using them).
    audioOnlyStreamRef.current = null;
  }, []);

  useEffect(() => {
    if (!enabled || !combinedStream) {
      teardown();
      setStatus(enabled ? 'idle' : 'stopped');
      setError(null);
      setAudioTrackCount(0);
      return;
    }

    const audioTracks = combinedStream.getAudioTracks();
    if (audioTracks.length === 0) {
      teardown();
      setStatus('error');
      setError('Recorder stream has no audio tracks.');
      setAudioTrackCount(0);
      return;
    }

    const generation = ++genRef.current;
    let cancelled = false;
    setStatus('attaching');
    setError(null);
    setAudioTrackCount(audioTracks.length);

    void (async () => {
      let ctx: AudioContext | null = null;
      try {
        // Build an audio-only MediaStream from the combined stream's audio
        // tracks. createMediaStreamSource works on a MediaStream rather than
        // individual tracks; constructing a new one with just the audio
        // tracks lets the WebAudio graph mix them naturally (mic + system
        // audio fold into one channel via the source node).
        const audioOnly = new MediaStream(audioTracks);
        ctx = new AudioContext();
        await ctx.audioWorklet.addModule(workletBlobUrl());
        if (cancelled || generation !== genRef.current) {
          try {
            void ctx.close().catch(() => undefined);
          } catch {
            // swallow
          }
          return;
        }

        const node = new AudioWorkletNode(ctx, 'lana-recorder-pcm-downsampler', {
          processorOptions: {
            targetRate: TARGET_SAMPLE_RATE,
            frameSamples: TARGET_FRAME_SAMPLES,
            levelIntervalMs: LEVEL_REPORT_INTERVAL_MS,
          },
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: 1,
        });
        node.port.onmessage = (ev: MessageEvent<WorkletMessage>) => {
          const data = ev.data;
          if (!data) return;
          if (data.type === 'frame') {
            try {
              onFrameRef.current({ pcm: data.pcm, framesMs: TARGET_FRAME_MS });
            } catch (cbErr) {
              // eslint-disable-next-line no-console
              console.warn('[useRecorderAudioFrames] onFrame callback threw', cbErr);
            }
            return;
          }
          if (data.type === 'level') {
            const cb = onLevelRef.current;
            if (cb) {
              try {
                cb(data.rms);
              } catch (cbErr) {
                // eslint-disable-next-line no-console
                console.warn('[useRecorderAudioFrames] onLevel callback threw', cbErr);
              }
            }
          }
        };

        const source = ctx.createMediaStreamSource(audioOnly);
        source.connect(node);

        audioOnlyStreamRef.current = audioOnly;
        ctxRef.current = ctx;
        sourceNodeRef.current = source;
        workletNodeRef.current = node;

        setSourceSampleRate(ctx.sampleRate);
        setStatus('running');
      } catch (err) {
        if (ctx) {
          try {
            void ctx.close().catch(() => undefined);
          } catch {
            // swallow
          }
        }
        if (cancelled || generation !== genRef.current) return;
        const message = err instanceof Error ? err.message : 'Recorder audio tap failed';
        setError(message);
        setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
      teardown();
    };
    // We key the effect on the stream identity so a new session (different
    // MediaStream object) tears down + reattaches.
  }, [enabled, combinedStream, teardown]);

  // Final unmount safety net.
  useEffect(() => {
    return () => {
      teardown();
    };
  }, [teardown]);

  return { status, error, sourceSampleRate, audioTrackCount };
}
