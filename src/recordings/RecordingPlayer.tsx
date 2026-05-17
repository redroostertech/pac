import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  DEFAULT_RATE,
  PLAYBACK_RATES,
  loadCaptionsEnabled,
  loadPlaybackRate,
  saveCaptionsEnabled,
  savePlaybackRate,
  type PlaybackRate,
} from './playerStorage';

/**
 * Imperative handle that lets the parent (RecordingDetail) drive playback
 * from outside — primarily so transcript-segment clicks can seek the player.
 *
 * `seekToMs` always seeks; it does NOT auto-play. The parent decides whether
 * to call `play` afterwards, because we want segment clicks to optionally
 * resume a paused recording while leaving keyboard scrubs alone.
 *
 * Task #29 added: `getPlaybackRate`, `setPlaybackRate`, `isAudioOnly`,
 * `areCaptionsEnabled`. Existing methods are preserved verbatim — the public
 * ref API only grew, never broke.
 *
 * Task #31 added: `isInPip`, `enterPip`, `exitPip` for picture-in-picture
 * control. These are best-effort — the document/element APIs may reject the
 * request (audio-only source, codec restriction, browser policy); the methods
 * swallow rejections and the UI relies on the native pip events to stay in
 * sync.
 */
export interface RecordingPlayerHandle {
  seekToMs: (ms: number) => void;
  getCurrentMs: () => number;
  isReady: () => boolean;
  play: () => void;
  pause: () => void;
  isPaused: () => boolean;
  getPlaybackRate: () => PlaybackRate;
  setPlaybackRate: (rate: PlaybackRate) => void;
  isAudioOnly: () => boolean;
  areCaptionsEnabled: () => boolean;
  isInPip: () => boolean;
  enterPip: () => void;
  exitPip: () => void;
}

/**
 * Generic transcript segment shape consumed by the captions overlay.
 *
 * Defensive on field names because the `transcripts` table, the realtime
 * STT pipe, and a couple of legacy paths each emit slightly different
 * keys. RecordingDetail handles the normalisation; we only consume the
 * fields we need, and only `text` is required.
 */
export interface CaptionSegment {
  /** Start of the segment in ms from the beginning of the recording. */
  fromMs: number;
  /** End of the segment in ms; we render the caption over this whole range. */
  toMs: number;
  text: string;
  speaker?: string | null;
}

export interface RecordingPlayerProps {
  /** Blob URL minted by useRecordingMedia, or null while loading / errored. */
  src: string | null;
  /**
   * Optional segment markers (in ms) to render as faint ticks along the
   * timeline. Now also supplies the active-segment text for the captions
   * overlay (Task #29) — `text` is optional only because some legacy callers
   * synthesise tick ranges without text and we don't want to break them.
   */
  segments?: ReadonlyArray<CaptionSegment | { fromMs: number; toMs: number }>;
  /**
   * Authoritative duration hint, in milliseconds, sourced from the backend
   * (Task #36). MediaRecorder-produced WebM files routinely report
   * `video.duration === Infinity` because the container never had its
   * `duration` element written. When this hint is present and > 0 we trust
   * it as the source of truth for the progress bar AND the displayed total
   * clock — it sidesteps the WebM quirk entirely and matches whatever the
   * backend remuxed and persisted (Task #35). Falls through to the in-band
   * `<video>.duration` (after a seek-to-huge recovery trick) when absent.
   */
  durationMsHint?: number | null;
  /** Drives the loading shimmer and disables transport. */
  loading?: boolean;
  /** Renders an error overlay; can include a retry CTA. */
  error?: string | null;
  onRetry?: () => void;
  /**
   * Called every animation frame the playhead is moving. Caller uses it to
   * compute "now playing" segment highlighting in the transcript.
   */
  onTimeUpdate?: (currentMs: number) => void;
  /** Optional title shown in the player's top hairline. */
  title?: string;
  /**
   * Filename suggested when the user clicks the download button. The parent
   * computes this so the download URL stays a pure cosmetic concern of the
   * deck (the actual blob URL is already in `src`). When absent, download
   * falls back to `recording.webm`.
   */
  downloadFilename?: string;
  /**
   * Notifies the parent when audio-only detection resolves. Fires once per
   * loaded source. RecordingDetail uses this to tighten the layout above the
   * transcript when there's no video viewport in play.
   */
  onAudioOnlyDetected?: (isAudioOnly: boolean) => void;
}

function formatClock(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

/**
 * Formatter for the speed chip — stable width so toggling rates doesn't
 * reflow the row. Whole rates render as "1.0×" (not "1×") and decimal rates
 * keep up to two trailing digits ("1.25×", "0.75×").
 */
function formatRate(rate: PlaybackRate): string {
  if (Number.isInteger(rate)) return `${rate}.0×`;
  // Trim a single trailing zero off two-decimal values so "1.50" → "1.5".
  const two = rate.toFixed(2);
  const trimmed = two.endsWith('0') ? two.slice(0, -1) : two;
  return `${trimmed}×`;
}

/**
 * The "control deck" — a custom video/audio playback surface with a
 * waveform-style timeline. We never expose the native browser controls;
 * the underlying `<video>` element exists only as an A/V decode pipe.
 *
 * Why not `<video controls>`?
 *   - Inconsistent across platforms (Chrome / Electron / Webkit drift).
 *   - No way to overlay segment-tick markers from the transcript.
 *   - Generic chrome breaks the cohesive feel of the companion's UI.
 *
 * Layout modes (Task #29):
 *   - **video**: full viewport with the decoded frame. Captions overlay at
 *     the bottom-third of the viewport.
 *   - **audio**: compact audio-bar layout (no viewport). Captions render in
 *     a slim rail BELOW the transport row.
 * The mode is auto-detected from the first `loadedmetadata` event.
 *
 * Keyboard shortcuts (when the player is focused or hovered):
 *   Space        play / pause
 *   K            play / pause (YouTube-style)
 *   J            -10 seconds
 *   L            +10 seconds
 *   ArrowLeft    -5 seconds
 *   ArrowRight   +5 seconds
 *   M            mute / unmute
 *   <            decrease playback speed by one step
 *   >            increase playback speed by one step
 *
 * Note: the chrome's left/right transport buttons perform a YouTube-style
 * ±15 second seek (Task #36), distinct from the keyboard's ±10s (J/L) and
 * ±5s (Arrow). The `[` and `]` shortcuts (segment-jump) are owned by the
 * parent route — RecordingDetail — and are intentionally NOT bound here.
 */
const RecordingPlayer = forwardRef<RecordingPlayerHandle, RecordingPlayerProps>(
  function RecordingPlayer(
    {
      src,
      segments,
      loading,
      error,
      onRetry,
      onTimeUpdate,
      title,
      downloadFilename,
      onAudioOnlyDetected,
      durationMsHint,
    },
    ref,
  ) {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const timelineRef = useRef<HTMLDivElement | null>(null);
    const rafRef = useRef<number | null>(null);
    // Anchor for the speed dropdown — used to detect outside clicks without
    // needing a portal. Self-contained because the chip lives inside the
    // player chrome and doesn't need to escape any clipping ancestors.
    const speedAnchorRef = useRef<HTMLDivElement | null>(null);

    const [isPaused, setIsPaused] = useState(true);
    const [muted, setMuted] = useState(false);
    const [volume, setVolume] = useState(1);
    const [currentMs, setCurrentMs] = useState(0);
    /**
     * In-band duration sampled from the `<video>` element. Stays at 0 when
     * the source is a streaming WebM with no `Duration` element written into
     * the EBML header (the MediaRecorder default) until our seek-to-huge
     * recovery trick (Task #36) forces Chrome to re-scan and report a
     * finite value via `durationchange`.
     */
    const [intrinsicDurationMs, setIntrinsicDurationMs] = useState(0);
    const [isReadyState, setIsReadyState] = useState(false);
    const [scrubbingMs, setScrubbingMs] = useState<number | null>(null);
    /**
     * One-shot guard so the seek-to-huge trick only runs ONCE per source
     * load. Without this, `durationchange` events from the trick itself
     * could re-trigger it; the load-effect resets it whenever `src` changes.
     */
    const durationTrickAttemptedRef = useRef(false);
    // Brief visual "ping" when an external seek lands. Used to make
    // transcript-driven seeks feel like a deliberate jump cut, not a glitch.
    const [seekPulse, setSeekPulse] = useState(0);

    // Task #29 state ----------------------------------------------------
    // Audio-only detection: undefined until first metadata load resolves.
    // Tri-state lets us avoid flashing the audio-bar layout before we know.
    const [isAudioOnly, setIsAudioOnly] = useState<boolean | null>(null);
    const [playbackRate, setPlaybackRateState] = useState<PlaybackRate>(() =>
      loadPlaybackRate(),
    );
    const [captionsOn, setCaptionsOn] = useState<boolean>(() => loadCaptionsEnabled());
    const [speedOpen, setSpeedOpen] = useState(false);
    // Active-caption tracking; rAF updates this so the overlay can fade
    // crisply between segments rather than re-rendering per frame.
    const [activeCaption, setActiveCaption] = useState<CaptionSegment | null>(null);

    // Task #31: picture-in-picture state. Sourced from the native
    // `enterpictureinpicture` / `leavepictureinpicture` events on the video
    // element so we stay in sync if the user dismisses PiP from its own chrome.
    const [isInPip, setIsInPip] = useState(false);
    // Whether the host browser exposes the PiP API at all. We sample once on
    // mount; this never changes within a session in practice.
    const pipSupported =
      typeof document !== 'undefined' &&
      // `pictureInPictureEnabled` lives on Document; using `in` keeps the
      // check honest under SSR / non-Electron renderers.
      'pictureInPictureEnabled' in document &&
      document.pictureInPictureEnabled === true;

    /**
     * Authoritative duration used by the timeline, transport, and clamp
     * logic. Resolution order (Task #36):
     *   1. `durationMsHint` from props — backend-stored, post-remux value
     *      from Task #35. Always preferred when present and > 0.
     *   2. The intrinsic `<video>.duration * 1000`, once finite. After a
     *      MediaRecorder WebM is "rescued" by the seek-to-huge trick this
     *      flips from 0 to a real number via the `durationchange` event.
     *   3. `null` — duration is genuinely unknown; the UI shows "—" and
     *      disables scrubbing rather than pretending to know the total.
     */
    const resolvedDurationMs = useMemo<number | null>(() => {
      if (typeof durationMsHint === 'number' && durationMsHint > 0) {
        return durationMsHint;
      }
      if (intrinsicDurationMs > 0) return intrinsicDurationMs;
      return null;
    }, [durationMsHint, intrinsicDurationMs]);
    const hasDuration = resolvedDurationMs !== null;

    // Keep the latest onTimeUpdate in a ref so the rAF loop doesn't re-bind.
    const timeUpdateRef = useRef(onTimeUpdate);
    useEffect(() => {
      timeUpdateRef.current = onTimeUpdate;
    }, [onTimeUpdate]);

    // Stable refs for callbacks consumed inside event listeners.
    const onAudioOnlyDetectedRef = useRef(onAudioOnlyDetected);
    useEffect(() => {
      onAudioOnlyDetectedRef.current = onAudioOnlyDetected;
    }, [onAudioOnlyDetected]);

    // ------------------------------------------------------------------
    // Imperative handle for parent-driven seeks (transcript clicks) and
    // the new Task #29 introspection methods.
    // ------------------------------------------------------------------
    useImperativeHandle(
      ref,
      () => ({
        seekToMs: (ms: number) => {
          const el = videoRef.current;
          if (!el) return;
          const cap = resolvedDurationMs ?? ms;
          const safeMs = Math.max(0, Math.min(ms, cap));
          el.currentTime = safeMs / 1000;
          setCurrentMs(safeMs);
          setSeekPulse((n) => n + 1);
        },
        getCurrentMs: () => currentMs,
        isReady: () => isReadyState,
        play: () => {
          const el = videoRef.current;
          if (!el) return;
          void el.play().catch(() => {
            /* play() rejects when user gesture missing or src unavailable; surface as paused */
          });
        },
        pause: () => {
          const el = videoRef.current;
          if (!el) return;
          el.pause();
        },
        isPaused: () => isPaused,
        getPlaybackRate: () => playbackRate,
        setPlaybackRate: (rate: PlaybackRate) => {
          applyPlaybackRate(rate);
        },
        isAudioOnly: () => isAudioOnly === true,
        areCaptionsEnabled: () => captionsOn,
        isInPip: () => isInPip,
        enterPip: () => enterPip(),
        exitPip: () => exitPip(),
      }),
      // applyPlaybackRate, enterPip, exitPip are stable useCallbacks.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [
        currentMs,
        resolvedDurationMs,
        isReadyState,
        isPaused,
        playbackRate,
        isAudioOnly,
        captionsOn,
        isInPip,
      ],
    );

    // ------------------------------------------------------------------
    // Wire native <video> events → React state.
    // ------------------------------------------------------------------
    useEffect(() => {
      const el = videoRef.current;
      if (!el) return;

      const onLoaded = () => {
        const d = el.duration;
        if (Number.isFinite(d) && d > 0) {
          setIntrinsicDurationMs(d * 1000);
        } else if (
          // MediaRecorder WebM quirk (Task #36): the container's `Duration`
          // EBML element is never written, so `video.duration` reads as
          // Infinity (Chrome) or NaN (some Webkit builds). Force Chrome to
          // re-scan the file by seeking past its buffered end. The browser
          // clamps the seek to the actual end, fires `durationchange` with a
          // finite value, and we restore `currentTime` to 0 in the once-off
          // `seeked` listener. Guarded so we only do this once per source.
          !durationTrickAttemptedRef.current &&
          (d === Infinity || Number.isNaN(d))
        ) {
          durationTrickAttemptedRef.current = true;
          const onceSeeked = () => {
            el.removeEventListener('seeked', onceSeeked);
            try {
              el.currentTime = 0;
            } catch {
              /* element may be in a transitional state; ignore */
            }
          };
          el.addEventListener('seeked', onceSeeked, { once: true });
          try {
            // The "well-known" magic number — large enough that no real
            // recording could ever reach it, small enough not to overflow
            // the double-precision time math used internally.
            el.currentTime = 1e101;
          } catch {
            // Some hosts throw synchronously rather than clamp. Bail out and
            // let the props hint (or the "—" placeholder) carry the UI.
          }
        }
        setIsReadyState(true);
        // Task #29: resolve audio-only mode now that we have track info.
        // Some Electron decoders briefly report 0×0 even for video at the
        // first metadata event, so we double-check on the next macrotask
        // before flipping into audio-bar mode permanently.
        const detect = () => {
          const w = el.videoWidth;
          const h = el.videoHeight;
          const audioOnly = w === 0 && h === 0;
          setIsAudioOnly(audioOnly);
          onAudioOnlyDetectedRef.current?.(audioOnly);
        };
        // First sample.
        detect();
        // Re-confirm shortly; if a video track does land we'll flip back to
        // video mode without the user noticing the brief audio chrome.
        window.setTimeout(detect, 250);
        // Restore persisted playback rate now that the element exists.
        try {
          el.playbackRate = playbackRate;
        } catch {
          /* some codecs reject rates outside [0.0625, 16]; ignore */
        }
      };
      const onPlay = () => setIsPaused(false);
      const onPause = () => setIsPaused(true);
      const onEnded = () => setIsPaused(true);
      const onVol = () => {
        setVolume(el.volume);
        setMuted(el.muted);
      };
      const onDurationChange = () => {
        const d = el.duration;
        // Task #36: this is the event the seek-trick ultimately resolves
        // through — Chrome flips `duration` from Infinity to a finite value
        // and fires `durationchange` before `seeked`. We accept any finite
        // positive value here (props hint still wins downstream).
        if (Number.isFinite(d) && d > 0) setIntrinsicDurationMs(d * 1000);
      };
      // Browser may reset playbackRate on source change; mirror our state
      // back into the element if anything else touches it.
      const onRateChange = () => {
        // Only mirror if the element drifted from our state — avoids loops.
        if (el.playbackRate !== playbackRate) {
          // Best effort; do not setState here — we trust the user-facing
          // dropdown as the single source of truth.
        }
      };

      // Task #31: keep our PiP flag in lockstep with the element. We cannot
      // rely solely on `togglePip` to set state because the user can close
      // the PiP window from its own chrome.
      const onEnterPip = () => setIsInPip(true);
      const onLeavePip = () => setIsInPip(false);

      el.addEventListener('loadedmetadata', onLoaded);
      el.addEventListener('durationchange', onDurationChange);
      el.addEventListener('play', onPlay);
      el.addEventListener('pause', onPause);
      el.addEventListener('ended', onEnded);
      el.addEventListener('volumechange', onVol);
      el.addEventListener('ratechange', onRateChange);
      el.addEventListener('enterpictureinpicture', onEnterPip);
      el.addEventListener('leavepictureinpicture', onLeavePip);
      return () => {
        el.removeEventListener('loadedmetadata', onLoaded);
        el.removeEventListener('durationchange', onDurationChange);
        el.removeEventListener('play', onPlay);
        el.removeEventListener('pause', onPause);
        el.removeEventListener('ended', onEnded);
        el.removeEventListener('volumechange', onVol);
        el.removeEventListener('ratechange', onRateChange);
        el.removeEventListener('enterpictureinpicture', onEnterPip);
        el.removeEventListener('leavepictureinpicture', onLeavePip);
      };
    }, [src, playbackRate]);

    // Reset readiness whenever the source URL changes; the new media has
    // not yet emitted `loadedmetadata`. Keep audio-only state until the new
    // metadata resolves so the layout doesn't flash.
    useEffect(() => {
      setIsReadyState(false);
      setCurrentMs(0);
      setIntrinsicDurationMs(0);
      setIsPaused(true);
      setIsAudioOnly(null);
      setActiveCaption(null);
      // Task #36: clear the one-shot guard so a new source is allowed to
      // run the seek-trick again if its container is similarly broken.
      durationTrickAttemptedRef.current = false;
      // Task #31: a new source means any prior PiP window has already been
      // torn down by the browser; reflect that locally so the chrome doesn't
      // claim "in PiP" for media that no longer exists.
      setIsInPip(false);
    }, [src]);

    // ------------------------------------------------------------------
    // RAF loop drives the playhead and notifies the parent. Cheaper and
    // smoother than relying on `timeupdate` (which fires ~4-5×/s).
    // ------------------------------------------------------------------
    useEffect(() => {
      const tick = () => {
        const el = videoRef.current;
        if (el) {
          const ms = el.currentTime * 1000;
          setCurrentMs(ms);
          timeUpdateRef.current?.(ms);
        }
        rafRef.current = window.requestAnimationFrame(tick);
      };
      rafRef.current = window.requestAnimationFrame(tick);
      return () => {
        if (rafRef.current !== null) {
          window.cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
      };
    }, []);

    // ------------------------------------------------------------------
    // Active-caption resolution. We compute against the latest playhead
    // sample (not against the higher-frequency rAF) so React only re-renders
    // when the active segment actually changes. Linear scan is fine for the
    // few-hundred-segment regime our transcripts live in.
    // ------------------------------------------------------------------
    useEffect(() => {
      if (!segments || segments.length === 0) {
        if (activeCaption !== null) setActiveCaption(null);
        return;
      }
      // Find segment containing currentMs.
      let next: CaptionSegment | null = null;
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i]!;
        if (currentMs >= seg.fromMs && currentMs < seg.toMs) {
          // Only treat it as a caption when it actually has text. The legacy
          // tick-only shape passes here for timeline rendering but should
          // not produce blank caption frames.
          const text = (seg as CaptionSegment).text;
          if (typeof text === 'string' && text.trim().length > 0) {
            next = {
              fromMs: seg.fromMs,
              toMs: seg.toMs,
              text,
              speaker: (seg as CaptionSegment).speaker ?? null,
            };
          }
          break;
        }
      }
      // Reference equality on fromMs is enough — segments don't shift.
      if ((activeCaption?.fromMs ?? -1) !== (next?.fromMs ?? -1)) {
        setActiveCaption(next);
      }
    }, [currentMs, segments, activeCaption]);

    // ------------------------------------------------------------------
    // Transport actions.
    // ------------------------------------------------------------------
    const togglePlay = useCallback(() => {
      const el = videoRef.current;
      if (!el || !src) return;
      if (el.paused) {
        void el.play().catch(() => {
          /* see note in handle.play */
        });
      } else {
        el.pause();
      }
    }, [src]);

    const seekRelative = useCallback(
      (deltaMs: number) => {
        const el = videoRef.current;
        if (!el) return;
        const target = el.currentTime * 1000 + deltaMs;
        // Clamp against the resolved duration when we know it; otherwise
        // we still clamp at the lower bound so a -15s tap before the file
        // is fully described doesn't drive `currentTime` negative.
        const cap = resolvedDurationMs ?? target;
        const next = Math.max(0, Math.min(target, cap));
        el.currentTime = next / 1000;
        setCurrentMs(next);
        setSeekPulse((n) => n + 1);
      },
      [resolvedDurationMs],
    );

    const seekAbsoluteMs = useCallback(
      (ms: number) => {
        const el = videoRef.current;
        if (!el) return;
        const cap = resolvedDurationMs ?? ms;
        const safeMs = Math.max(0, Math.min(ms, cap));
        el.currentTime = safeMs / 1000;
        setCurrentMs(safeMs);
      },
      [resolvedDurationMs],
    );

    const toggleMute = useCallback(() => {
      const el = videoRef.current;
      if (!el) return;
      el.muted = !el.muted;
    }, []);

    const setVolumeFromUi = useCallback((v: number) => {
      const el = videoRef.current;
      if (!el) return;
      const clamped = Math.max(0, Math.min(1, v));
      el.volume = clamped;
      // Adjusting volume implicitly unmutes — matches every native player.
      if (el.muted && clamped > 0) el.muted = false;
    }, []);

    /**
     * Apply a playback rate to the element AND persist it. Called by the
     * dropdown, the keyboard handler, and the imperative ref. Centralised so
     * the three entry points can't drift on what "set the rate" means.
     */
    const applyPlaybackRate = useCallback((rate: PlaybackRate) => {
      const el = videoRef.current;
      setPlaybackRateState(rate);
      savePlaybackRate(rate);
      if (el) {
        try {
          el.playbackRate = rate;
        } catch {
          /* element refused; the chip still reflects the user's intent */
        }
      }
    }, []);

    const stepPlaybackRate = useCallback(
      (dir: 1 | -1) => {
        const idx = PLAYBACK_RATES.indexOf(playbackRate);
        // If the persisted rate isn't in the list (shouldn't happen — guarded
        // by playerStorage), fall back to the centre of the ladder.
        const start = idx === -1 ? PLAYBACK_RATES.indexOf(DEFAULT_RATE) : idx;
        const nextIdx = Math.max(0, Math.min(PLAYBACK_RATES.length - 1, start + dir));
        const nextRate = PLAYBACK_RATES[nextIdx]!;
        if (nextRate !== playbackRate) applyPlaybackRate(nextRate);
      },
      [playbackRate, applyPlaybackRate],
    );

    const toggleCaptions = useCallback(() => {
      setCaptionsOn((prev) => {
        const next = !prev;
        saveCaptionsEnabled(next);
        return next;
      });
    }, []);

    // ------------------------------------------------------------------
    // Picture-in-picture transport (Task #31). The browser API is async and
    // can reject for any number of reasons — codec, autoplay policy, the
    // element being audio-only — so we treat both calls as best-effort and
    // let the native `enterpictureinpicture` / `leavepictureinpicture`
    // events update our visual state. That keeps the chrome correct when the
    // user closes the PiP window via its own X button.
    // ------------------------------------------------------------------
    const enterPip = useCallback(() => {
      const el = videoRef.current;
      if (!el) return;
      // Some video elements expose `disablePictureInPicture` (e.g. when the
      // codec or DRM blocks it); calling requestPictureInPicture on those
      // throws synchronously. Guard early so the click feels inert rather
      // than logging a stack trace.
      if (typeof el.requestPictureInPicture !== 'function') return;
      try {
        void el.requestPictureInPicture().catch(() => {
          /* user dismissed the prompt or codec rejected — UI stays out of PiP */
        });
      } catch {
        /* same as above for sync throws */
      }
    }, []);

    const exitPip = useCallback(() => {
      try {
        if (typeof document !== 'undefined' && document.pictureInPictureElement) {
          void document.exitPictureInPicture().catch(() => {
            /* race with leavepictureinpicture — ignore */
          });
        }
      } catch {
        /* ignore */
      }
    }, []);

    const togglePip = useCallback(() => {
      if (isInPip) {
        exitPip();
      } else {
        enterPip();
      }
    }, [isInPip, enterPip, exitPip]);

    // ------------------------------------------------------------------
    // Keyboard shortcuts. Bound to the container so they fire only when
    // the player is focused (or contains the focus). This avoids hijacking
    // Space when the user is typing in the transcript chat.
    // ------------------------------------------------------------------
    useEffect(() => {
      const root = containerRef.current;
      if (!root) return;
      const handler = (e: KeyboardEvent) => {
        // Don't swallow keys when the user is in a text field that happens
        // to be inside the player container.
        const target = e.target as HTMLElement | null;
        if (target) {
          const tag = target.tagName;
          if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return;
        }
        switch (e.key) {
          case ' ':
          case 'k':
          case 'K':
            e.preventDefault();
            togglePlay();
            break;
          case 'j':
          case 'J':
            e.preventDefault();
            seekRelative(-10000);
            break;
          case 'l':
          case 'L':
            e.preventDefault();
            seekRelative(10000);
            break;
          case 'ArrowLeft':
            e.preventDefault();
            seekRelative(-5000);
            break;
          case 'ArrowRight':
            e.preventDefault();
            seekRelative(5000);
            break;
          case 'm':
          case 'M':
            e.preventDefault();
            toggleMute();
            break;
          case '<':
          case ',':
            // `<` is shift+, on US layouts; accept either so we match the
            // intent without forcing the user to hold shift.
            e.preventDefault();
            stepPlaybackRate(-1);
            break;
          case '>':
          case '.':
            e.preventDefault();
            stepPlaybackRate(1);
            break;
          default:
            break;
        }
      };
      root.addEventListener('keydown', handler);
      return () => root.removeEventListener('keydown', handler);
    }, [togglePlay, seekRelative, toggleMute, stepPlaybackRate]);

    // Outside-click + Escape close the speed dropdown.
    useEffect(() => {
      if (!speedOpen) return;
      const onDown = (e: MouseEvent) => {
        const anchor = speedAnchorRef.current;
        if (!anchor) return;
        if (e.target instanceof Node && anchor.contains(e.target)) return;
        setSpeedOpen(false);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setSpeedOpen(false);
      };
      window.addEventListener('mousedown', onDown);
      window.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('mousedown', onDown);
        window.removeEventListener('keydown', onKey);
      };
    }, [speedOpen]);

    // ------------------------------------------------------------------
    // Timeline scrubbing — pointer-driven, captures the pointer so the
    // user can drag outside the rail without losing the gesture.
    // ------------------------------------------------------------------
    const positionToMs = useCallback(
      (clientX: number): number => {
        const rail = timelineRef.current;
        if (!rail || !resolvedDurationMs || resolvedDurationMs <= 0) return 0;
        const rect = rail.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
        return ratio * resolvedDurationMs;
      },
      [resolvedDurationMs],
    );

    const onRailPointerDown = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        // Task #36: scrubbing is meaningless when we don't know the total
        // duration — bail rather than mapping every pointer to ms 0.
        if (!isReadyState || !hasDuration) return;
        (e.target as Element).setPointerCapture(e.pointerId);
        const ms = positionToMs(e.clientX);
        setScrubbingMs(ms);
      },
      [isReadyState, hasDuration, positionToMs],
    );

    const onRailPointerMove = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (scrubbingMs === null) return;
        setScrubbingMs(positionToMs(e.clientX));
      },
      [scrubbingMs, positionToMs],
    );

    const onRailPointerUp = useCallback(
      (e: React.PointerEvent<HTMLDivElement>) => {
        if (scrubbingMs === null) return;
        const finalMs = positionToMs(e.clientX);
        seekAbsoluteMs(finalMs);
        setScrubbingMs(null);
        try {
          (e.target as Element).releasePointerCapture(e.pointerId);
        } catch {
          /* ignore — the capture may have already ended */
        }
      },
      [scrubbingMs, positionToMs, seekAbsoluteMs],
    );

    // Click without drag: jump to that point.
    const onRailClick = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        if (!isReadyState || !hasDuration) return;
        const ms = positionToMs(e.clientX);
        seekAbsoluteMs(ms);
      },
      [isReadyState, hasDuration, positionToMs, seekAbsoluteMs],
    );

    // Decay the seek pulse opacity over a short window for visual feedback.
    useEffect(() => {
      if (seekPulse === 0) return;
      const t = window.setTimeout(() => {
        // No-op state set just to trigger re-render after the CSS animation
        // finishes is not necessary — we use `key` on the pulse element.
      }, 220);
      return () => window.clearTimeout(t);
    }, [seekPulse]);

    // ------------------------------------------------------------------
    // Download flow (Task #29). Programmatic anchor click against the
    // existing blob URL — no second fetch, no extra memory pressure. The
    // anchor is mounted hidden so we don't inject markup mid-render.
    // ------------------------------------------------------------------
    const downloadAnchorRef = useRef<HTMLAnchorElement | null>(null);
    const handleDownload = useCallback(() => {
      if (!src) return;
      const a = downloadAnchorRef.current;
      if (!a) return;
      a.href = src;
      a.download = downloadFilename ?? 'recording.webm';
      a.click();
    }, [src, downloadFilename]);
    const downloadDisabled = !src || !!loading || !!error;
    const downloadTooltip = error
      ? 'Download unavailable — media failed to load'
      : !src
        ? 'Download unavailable — media still loading'
        : `Download ${downloadFilename ?? 'recording.webm'}`;

    // ------------------------------------------------------------------
    // Derived UI values.
    // ------------------------------------------------------------------
    const displayMs = scrubbingMs !== null ? scrubbingMs : currentMs;
    const playheadPct =
      resolvedDurationMs && resolvedDurationMs > 0
        ? Math.max(0, Math.min(100, (displayMs / resolvedDurationMs) * 100))
        : 0;

    const segmentTicks = useMemo(() => {
      if (!segments || segments.length === 0 || !resolvedDurationMs || resolvedDurationMs <= 0) {
        return [];
      }
      return segments.map((seg, i) => ({
        key: `${seg.fromMs}-${i}`,
        leftPct: Math.max(0, Math.min(100, (seg.fromMs / resolvedDurationMs) * 100)),
      }));
    }, [segments, resolvedDurationMs]);

    const noSrc = !src;
    // Until we know, render the original audio-bar deck (preserves the prior
    // appearance for existing recordings). After detection, switch.
    const showVideoViewport = isAudioOnly === false;

    return (
      <div
        ref={containerRef}
        tabIndex={0}
        aria-label="Recording playback"
        className={[
          'group relative isolate overflow-hidden rounded-xl',
          'border border-border/80',
          // Subtle gradient backdrop — gives the chrome depth without resorting
          // to the cliched glassmorphism look.
          'bg-gradient-to-br from-surface-elevated/90 via-surface/95 to-surface',
          'shadow-[0_1px_0_0_rgba(255,255,255,0.04)_inset,0_24px_48px_-24px_rgba(0,0,0,0.6)]',
          'focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/60',
        ].join(' ')}
      >
        {/* Hairline header strip — small-caps label + status dot. Reads as a
            studio rack unit rather than a product page hero. */}
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-2">
          <div className="flex items-center gap-2">
            <span
              className={[
                'inline-block h-1.5 w-1.5 rounded-full',
                isReadyState && !error
                  ? 'bg-accent-hover shadow-[0_0_8px_rgba(132,120,238,0.7)]'
                  : 'bg-fg-subtle',
              ].join(' ')}
              aria-hidden="true"
            />
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-muted">
              {title ?? 'Playback Deck'}
            </span>
            {/* Mode badge — quiet font-mono pill that names what's playing.
                Helps users notice when a source is audio-only without being
                shouty about it. */}
            {isAudioOnly !== null && (
              <span
                className="font-mono text-[9px] uppercase tracking-[0.22em] text-fg-subtle border-l border-border/60 pl-2 ml-1"
                aria-label={isAudioOnly ? 'Audio only recording' : 'Video recording'}
              >
                {isAudioOnly ? 'Audio' : 'Video'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-subtle">
              {isPaused ? 'Standby' : 'Live'}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-fg">
              {formatClock(displayMs)}
              <span className="mx-1.5 text-fg-subtle">/</span>
              <span className="text-fg-muted">
                {hasDuration ? formatClock(resolvedDurationMs ?? 0) : '—'}
              </span>
            </span>
          </div>
        </div>

        {/* ----------------------------------------------------------------
            VIEWPORT REGION. Two paths:

            (a) Video mode — actual <video> frame is visible, captions sit
                over the bottom-third of the frame.

            (b) Audio mode — no viewport; the body falls through to the
                pulse-bars row below. Captions render UNDER the transport.

            The <video> element is always mounted (some Electron builds
            discard the audio pipeline if the element is removed from
            layout entirely). We just toggle `visibility` on it. */}
        {showVideoViewport ? (
          <div className="relative aspect-video w-full bg-black">
            <video
              ref={videoRef}
              src={src ?? undefined}
              preload="metadata"
              playsInline
              className="absolute inset-0 h-full w-full object-contain"
            />

            {/* Captions — overlay sits at the bottom-third of the frame.
                Soft dark gradient under the text for legibility against any
                frame color. NO backdrop-blur (per design rules). */}
            {captionsOn && activeCaption && (
              <div
                aria-live="polite"
                className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-6 pb-6 pt-16"
                style={{
                  background:
                    'linear-gradient(to top, rgba(11,13,18,0.78) 0%, rgba(11,13,18,0.45) 55%, rgba(11,13,18,0) 100%)',
                }}
              >
                <CaptionLine caption={activeCaption} />
              </div>
            )}
          </div>
        ) : (
          // Audio mode — keep the <video> element in the DOM but hidden.
          // Body content (pulse + label) renders directly below this.
          <video
            ref={videoRef}
            src={src ?? undefined}
            preload="metadata"
            playsInline
            className="absolute -left-[9999px] top-0 h-px w-px"
            style={{ visibility: 'hidden' }}
          />
        )}

        {/* Visual body — replaces what would normally be the video frame in
            audio mode; in video mode this becomes a slim status row. */}
        <div className={showVideoViewport ? 'relative px-6 py-3' : 'relative px-6 py-7'}>
          <div className="flex items-center gap-5">
            {/* Pulse / waveform stand-in. Six staggered bars that animate
                only while playing — pure CSS, no canvas, no library. We shrink
                this row in video mode where the viewport already provides the
                "is something happening" signal. */}
            <div
              className={[
                'flex items-end gap-[3px] shrink-0',
                showVideoViewport ? 'h-5' : 'h-12',
                'transition-opacity duration-300',
                isReadyState ? 'opacity-100' : 'opacity-30',
              ].join(' ')}
              aria-hidden="true"
            >
              {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                <span
                  key={i}
                  className={[
                    'block w-[3px] rounded-sm bg-gradient-to-t',
                    isPaused
                      ? 'from-border-strong to-fg-subtle'
                      : 'from-accent/70 to-accent-hover',
                    isPaused ? '' : 'animate-pulse',
                  ].join(' ')}
                  style={{
                    height: `${[40, 70, 55, 90, 65, 80, 45, 60][i]}%`,
                    animationDelay: `${i * 90}ms`,
                    animationDuration: '900ms',
                  }}
                />
              ))}
            </div>

            <div className="min-w-0 flex-1">
              <div className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-muted">
                {error
                  ? 'Signal lost'
                  : noSrc && !loading
                    ? 'No media available'
                    : loading
                      ? 'Buffering'
                      : isPaused
                        ? 'Ready when you are'
                        : 'Now playing'}
              </div>
              {!showVideoViewport && (
                <div className="mt-0.5 truncate text-sm font-medium text-fg">
                  {error ? error : isReadyState ? 'Recording session' : 'Loading recording…'}
                </div>
              )}
            </div>

            {error && onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="rounded-md border border-border-strong bg-surface-elevated/80 px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-fg hover:border-accent/60 hover:text-fg transition-colors"
              >
                Retry
              </button>
            )}
          </div>
        </div>

        {/* Timeline rail — the centerpiece. Hairline track, segment ticks,
            playhead, and a crisp scrubber thumb. */}
        <div className="px-6 pb-2 pt-1">
          <div
            ref={timelineRef}
            role="slider"
            aria-label="Playback timeline"
            aria-valuemin={0}
            aria-valuemax={Math.max(0, Math.round(resolvedDurationMs ?? 0))}
            aria-valuenow={Math.round(displayMs)}
            aria-disabled={!hasDuration || undefined}
            onPointerDown={onRailPointerDown}
            onPointerMove={onRailPointerMove}
            onPointerUp={onRailPointerUp}
            onPointerCancel={onRailPointerUp}
            onClick={onRailClick}
            className={[
              'relative h-8 select-none touch-none',
              !isReadyState || !hasDuration
                ? 'cursor-not-allowed opacity-60'
                : 'cursor-pointer',
            ].join(' ')}
          >
            {/* Track baseline — a 2px hairline */}
            <div className="absolute inset-x-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full bg-surface-hover" />

            {/* Played portion — clean accent fill, no gradient */}
            <div
              className="absolute left-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full bg-accent"
              style={{ width: `${playheadPct}%` }}
            />

            {/* Segment ticks — quiet vertical hairlines marking transcript
                segment boundaries. They give scrubbing a sense of structure
                without competing with the playhead. */}
            {segmentTicks.map((tick) => (
              <span
                key={tick.key}
                aria-hidden="true"
                className="absolute top-1/2 h-2 w-px -translate-y-1/2 bg-fg-subtle/70"
                style={{ left: `${tick.leftPct}%` }}
              />
            ))}

            {/* Playhead thumb — small rounded square (not the default circle
                every player ships) with an accent ring. Hidden when total
                duration is unknown (Task #36) since the percentage would
                pin to 0 and read as a stuck player. */}
            {isReadyState && hasDuration && (
              <span
                className="absolute top-1/2 h-3 w-[6px] -translate-x-1/2 -translate-y-1/2 rounded-sm bg-fg shadow-[0_0_0_2px_rgba(108,92,231,0.55),0_2px_6px_rgba(0,0,0,0.6)] transition-transform group-hover:scale-y-110"
                style={{ left: `${playheadPct}%` }}
                aria-hidden="true"
              />
            )}

            {/* Seek pulse — a one-shot expanding ring on external seeks. */}
            {seekPulse > 0 && isReadyState && hasDuration && (
              <span
                key={seekPulse}
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-accent-hover/70 animate-[ping_400ms_ease-out_1]"
                style={{ left: `${playheadPct}%` }}
              />
            )}
          </div>
        </div>

        {/* Transport row — play, skip, mute, volume, captions toggle, speed
            chip, download. Mono labels, hairline separators between groups. */}
        <div className="flex items-center justify-between gap-4 border-t border-border/60 bg-surface/40 px-4 py-2.5">
          <div className="flex items-end gap-1">
            {/* Skip back 15s. Behaviour matches J/L (which step ±10s) but
                sized to YouTube's familiar 15-second clip jump. The keyboard
                `[` / `]` segment-jump shortcuts are owned by RecordingDetail
                and are intentionally NOT bound to these buttons. */}
            <TransportButton
              ariaLabel="Skip back 15 seconds"
              title="Skip back 15 seconds"
              onClick={() => seekRelative(-15000)}
              disabled={!isReadyState}
            >
              <SkipBack15Icon />
            </TransportButton>
            <TransportButton
              ariaLabel={isPaused ? 'Play (Space)' : 'Pause (Space)'}
              title={isPaused ? 'Play (Space)' : 'Pause (Space)'}
              onClick={togglePlay}
              disabled={!isReadyState}
              variant="primary"
            >
              {isPaused ? <PlayIcon /> : <PauseIcon />}
            </TransportButton>
            <TransportButton
              ariaLabel="Skip forward 15 seconds"
              title="Skip forward 15 seconds"
              onClick={() => seekRelative(15000)}
              disabled={!isReadyState}
            >
              <SkipForward15Icon />
            </TransportButton>
          </div>

          <div className="flex items-center gap-2">
            <TransportButton
              ariaLabel={muted || volume === 0 ? 'Unmute (M)' : 'Mute (M)'}
              title={muted || volume === 0 ? 'Unmute (M)' : 'Mute (M)'}
              onClick={toggleMute}
              disabled={!isReadyState}
            >
              {muted || volume === 0 ? <MutedIcon /> : <VolumeIcon />}
            </TransportButton>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => setVolumeFromUi(Number(e.target.value))}
              aria-label="Volume"
              disabled={!isReadyState}
              // Custom styled slider — see input[type=range] rules in
              // src/index.css. The track is a 2px hairline matching the
              // timeline; the thumb is a small accent square.
              className="lana-volume h-2 w-20 cursor-pointer accent-accent disabled:cursor-not-allowed disabled:opacity-50"
            />
            <span className="font-mono text-[10px] tabular-nums text-fg-muted w-7 text-right">
              {muted ? 'M' : Math.round((muted ? 0 : volume) * 100)}
            </span>

            {/* Hairline divider between volume group and the new chrome. */}
            <span aria-hidden="true" className="mx-1 h-5 w-px bg-surface-hover/70" />

            {/* Captions toggle — a tight font-mono pill rather than another
                icon button. Reads as a label switch ("CC on", "CC off") which
                is unambiguous without a tooltip. */}
            <button
              type="button"
              onClick={toggleCaptions}
              aria-pressed={captionsOn}
              aria-label={captionsOn ? 'Hide captions' : 'Show captions'}
              className={[
                'inline-flex h-7 items-center rounded-md border px-2 font-mono text-[10px] uppercase tracking-[0.18em] transition-colors',
                captionsOn
                  ? 'border-accent/60 bg-accent/10 text-accent hover:bg-accent/15'
                  : 'border-border bg-surface-elevated/60 text-fg-muted hover:border-border-strong hover:text-fg',
              ].join(' ')}
            >
              CC
            </button>

            {/* Speed chip + dropdown. Anchored relative wrapper avoids the
                need for a portal — the deck has no clipping ancestor we care
                about. The chip width is fixed at the formatted "1.0×"
                string so toggling between rates doesn't reflow the row. */}
            <div ref={speedAnchorRef} className="relative">
              <button
                type="button"
                onClick={() => setSpeedOpen((v) => !v)}
                aria-haspopup="listbox"
                aria-expanded={speedOpen}
                aria-label={`Playback speed (currently ${formatRate(playbackRate)})`}
                disabled={!isReadyState}
                className={[
                  'inline-flex h-7 w-14 items-center justify-center rounded-md border px-2 font-mono text-[11px] tabular-nums transition-colors',
                  'disabled:cursor-not-allowed disabled:opacity-40',
                  speedOpen
                    ? 'border-accent/60 bg-accent/10 text-accent'
                    : 'border-border bg-surface-elevated/60 text-fg hover:border-border-strong hover:text-fg',
                ].join(' ')}
              >
                {formatRate(playbackRate)}
              </button>
              {speedOpen && (
                <ul
                  role="listbox"
                  aria-label="Playback speed options"
                  className={[
                    'absolute right-0 bottom-full mb-2 z-20 w-24 overflow-hidden rounded-md border border-border bg-surface',
                    'shadow-[0_12px_28px_-8px_rgba(0,0,0,0.7),0_1px_0_0_rgba(255,255,255,0.03)_inset]',
                  ].join(' ')}
                >
                  {PLAYBACK_RATES.map((rate) => {
                    const active = rate === playbackRate;
                    return (
                      <li key={rate}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={active}
                          onClick={() => {
                            applyPlaybackRate(rate);
                            setSpeedOpen(false);
                          }}
                          className={[
                            'flex w-full items-center justify-between px-3 py-1.5 font-mono text-[11px] tabular-nums transition-colors',
                            active
                              ? 'bg-accent/10 text-accent'
                              : 'text-fg hover:bg-surface-elevated',
                          ].join(' ')}
                        >
                          <span>{formatRate(rate)}</span>
                          {active && (
                            <span
                              aria-hidden="true"
                              className="inline-block h-1 w-1 rounded-full bg-accent-hover shadow-[0_0_6px_rgba(132,120,238,0.7)]"
                            />
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Picture-in-picture toggle (Task #31). Disabled when the host
                blocks PiP altogether OR the source is audio-only — both
                states surface a tooltip so the inert button doesn't read as
                a bug. Active PiP gets an accent ring to mirror the captions
                toggle's "on" affordance. */}
            {(() => {
              const pipDisabled =
                !isReadyState || !pipSupported || isAudioOnly === true || !src;
              const pipTooltip = !pipSupported
                ? 'Picture-in-picture not supported by this browser'
                : isAudioOnly === true
                  ? 'Picture-in-picture not supported by this video'
                  : !src
                    ? 'Picture-in-picture unavailable — media still loading'
                    : isInPip
                      ? 'Exit picture-in-picture'
                      : 'Enter picture-in-picture';
              return (
                <button
                  type="button"
                  onClick={togglePip}
                  disabled={pipDisabled}
                  aria-label={pipTooltip}
                  aria-pressed={isInPip}
                  title={pipTooltip}
                  className={[
                    'inline-flex h-8 w-8 items-center justify-center rounded-md transition-all duration-150',
                    'disabled:cursor-not-allowed disabled:opacity-40',
                    isInPip
                      ? 'border border-accent/60 bg-accent/10 text-accent hover:bg-accent/15 shadow-[0_0_0_1px_rgba(132,120,238,0.35)]'
                      : 'text-fg-muted hover:text-fg hover:bg-surface-hover/60 active:bg-surface-hover',
                  ].join(' ')}
                >
                  <PipIcon />
                </button>
              );
            })()}

            {/* Download — icon button, disabled while media isn't ready. */}
            <TransportButton
              ariaLabel={downloadTooltip}
              onClick={handleDownload}
              disabled={downloadDisabled}
            >
              <DownloadIcon />
            </TransportButton>
            {/* Hidden anchor used as a programmatic save target. Kept off
                the visual flow but inside the same component so the blob URL
                lifetime stays managed by the parent (useRecordingMedia). */}
            <a
              ref={downloadAnchorRef}
              aria-hidden="true"
              tabIndex={-1}
              className="hidden"
            />
          </div>
        </div>

        {/* Audio-mode caption rail — sits below the transport row when there
            is no video viewport to overlay. Same fade behaviour, different
            container so the layout reads as a row, not an overlay. */}
        {captionsOn && !showVideoViewport && (
          <div
            aria-live="polite"
            className={[
              'border-t border-border/60 bg-surface/30 px-6 py-3 transition-opacity duration-200',
              activeCaption ? 'opacity-100' : 'opacity-0',
            ].join(' ')}
            // Reserve a fixed minimum so the deck height doesn't jitter as
            // segments flip in and out.
            style={{ minHeight: '3.25rem' }}
          >
            {activeCaption ? (
              <div className="mx-auto max-w-[75%] text-center">
                {activeCaption.speaker && (
                  <div className="font-mono text-[9px] uppercase tracking-[0.22em] text-fg-subtle mb-0.5">
                    {activeCaption.speaker}
                  </div>
                )}
                <p className="text-[15px] leading-[1.4] text-fg">
                  {activeCaption.text}
                </p>
              </div>
            ) : (
              <span className="sr-only">No active caption</span>
            )}
          </div>
        )}

        {/* Loading overlay — brief shimmer before metadata loads. */}
        {loading && !error && (
          <div className="pointer-events-none absolute inset-x-0 top-0 h-px overflow-hidden">
            <span className="block h-full w-1/3 bg-gradient-to-r from-transparent via-accent-hover/80 to-transparent animate-[shimmer_1200ms_linear_infinite]" />
          </div>
        )}

        <style>{shimmerKeyframes}</style>
      </div>
    );
  },
);

export default RecordingPlayer;

// ---------------------------------------------------------------------------
// Caption line — its own component so we can `key` on the active segment to
// trigger a clean fade transition on each change. Without the key React
// re-uses the same DOM node and the CSS transition has nothing to react to.
// ---------------------------------------------------------------------------
function CaptionLine({ caption }: { caption: CaptionSegment }) {
  return (
    <div
      key={`${caption.fromMs}-${caption.text.slice(0, 16)}`}
      className="max-w-[75%] text-center animate-[captionfade_200ms_ease-out_1]"
    >
      {caption.speaker && (
        <div className="font-mono text-[9px] uppercase tracking-[0.22em] text-fg-muted/80 mb-1">
          {caption.speaker}
        </div>
      )}
      <p
        className="text-[16px] leading-[1.4] font-medium text-fg"
        style={{ textShadow: '0 1px 2px rgba(0,0,0,0.65)' }}
      >
        {caption.text}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Inline keyframes — kept local to the component to avoid bloating global CSS
// for a single decorative shimmer. Tailwind's animate-* set doesn't include
// a left→right wipe. `captionfade` is a 200ms opacity rise used by the
// captions overlay each time the active segment changes.
// ---------------------------------------------------------------------------
const shimmerKeyframes = `
@keyframes shimmer {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(400%); }
}
@keyframes captionfade {
  0% { opacity: 0; }
  100% { opacity: 1; }
}
`;

// ---------------------------------------------------------------------------
// Sub-components: transport buttons + inline SVG icons. Inline SVGs avoid
// pulling in an icon library and let us match stroke weights exactly.
// ---------------------------------------------------------------------------
interface TransportButtonProps {
  ariaLabel: string;
  /** Tooltip text. Defaults to `ariaLabel` if omitted. */
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'default';
  /**
   * Optional small caption rendered beneath the icon, e.g. "−15s" / "+15s".
   * When present we wrap the button in a flex column so the label sits in
   * font-mono uppercase tracking — keeps the studio-rack vocabulary
   * without competing with the icon's silhouette.
   */
  label?: string;
  children: React.ReactNode;
}

function TransportButton({
  ariaLabel,
  title,
  onClick,
  disabled,
  variant = 'default',
  label,
  children,
}: TransportButtonProps) {
  const base =
    'inline-flex items-center justify-center rounded-md transition-all duration-150 disabled:cursor-not-allowed disabled:opacity-40';
  // Unified transport sizing — every button matches the primary play/pause
  // hit-area so the cluster reads as a balanced row instead of "one big +
  // two small". Variant still controls the tone (primary = accent fill,
  // default = ghost) but never the dimensions.
  const sizing = 'h-9 w-9';
  const tone =
    variant === 'primary'
      ? 'bg-accent text-accent-fg hover:bg-accent-hover hover:scale-[1.04] active:scale-95 shadow-[0_4px_14px_-4px_rgba(108,92,231,0.7)]'
      : 'text-fg-muted hover:text-fg hover:bg-surface-hover/60 active:bg-surface-hover';
  const button = (
    <button
      type="button"
      aria-label={ariaLabel}
      title={title ?? ariaLabel}
      onClick={onClick}
      disabled={disabled}
      className={[base, sizing, tone].join(' ')}
    >
      {children}
    </button>
  );
  if (!label) return button;
  return (
    <span className="inline-flex flex-col items-center gap-0.5">
      {button}
      <span
        aria-hidden="true"
        className={[
          'font-mono uppercase tracking-[0.18em] text-[10px] tabular-nums',
          disabled ? 'text-fg-subtle' : 'text-fg-subtle',
        ].join(' ')}
      >
        {label}
      </span>
    </span>
  );
}

/**
 * Play glyph — solid right-pointing equilateral triangle. Slightly larger
 * (16px) and inset from the button bounds so it reads as the obvious primary
 * action against the two skip chevrons. Symmetric apex on the vertical axis
 * to avoid the off-centre look of a literal `M7,5 ... L19,12` rectangle.
 */
function PlayIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="currentColor"
      aria-hidden="true"
    >
      <path d="M8 5.14v13.72a.6.6 0 0 0 .92.51l11.05-6.86a.6.6 0 0 0 0-1.02L8.92 4.63A.6.6 0 0 0 8 5.14Z" />
    </svg>
  );
}

/**
 * Pause glyph — two clean vertical bars at the same height as the play
 * triangle. Bars are wider and more rectangular than the previous version
 * so the play↔pause swap reads as a deliberate icon swap, not a font
 * weight change.
 */
function PauseIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="currentColor"
      aria-hidden="true"
    >
      <rect x="6" y="4.75" width="4" height="14.5" rx="0.75" />
      <rect x="14" y="4.75" width="4" height="14.5" rx="0.75" />
    </svg>
  );
}

/**
 * Skip-back-15s glyph — counter-clockwise arc with a small left-pointing
 * arrowhead and the numeral "15" inside. Reads as "rewind by 15", not
 * "previous track". Pair with the +15s glyph for a clear directional set.
 */
function SkipBack15Icon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* CCW arc from the right-top around to the left, opening at the top */}
      <path d="M4 12a8 8 0 1 1 2.34 5.66" />
      {/* Arrowhead at the arc's terminus on the upper-left */}
      <path d="M4 7v5h5" />
      {/* "15" numerals — kept as small filled glyphs centred in the disc */}
      <text
        x="12"
        y="15"
        textAnchor="middle"
        fontSize="7.5"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fontWeight="600"
        fill="currentColor"
        stroke="none"
      >
        15
      </text>
    </svg>
  );
}

/**
 * Skip-forward-15s glyph — mirror of the back glyph. CW arc with a small
 * right-pointing arrowhead.
 */
function SkipForward15Icon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* CW arc from the left-top around to the right */}
      <path d="M20 12a8 8 0 1 0-2.34 5.66" />
      {/* Arrowhead at the arc's terminus on the upper-right */}
      <path d="M20 7v5h-5" />
      <text
        x="12"
        y="15"
        textAnchor="middle"
        fontSize="7.5"
        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
        fontWeight="600"
        fill="currentColor"
        stroke="none"
      >
        15
      </text>
    </svg>
  );
}

function VolumeIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 9v6h3l5 4V5L8 9H5Z" />
      <path d="M16 8.5a4 4 0 0 1 0 7" />
      <path d="M18.5 6a7 7 0 0 1 0 12" />
    </svg>
  );
}

function MutedIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 9v6h3l5 4V5L8 9H5Z" />
      <path d="m16 9 5 6" />
      <path d="m21 9-5 6" />
    </svg>
  );
}

function PipIcon() {
  // Standard PiP glyph — outer rectangle representing the main viewport with
  // a smaller filled rectangle nested in the bottom-right corner. Stroke
  // weight matches the rest of the transport icons so the row reads as a
  // single set rather than a mix of vendors.
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="5" width="18" height="14" rx="1.5" />
      <rect
        x="12.5"
        y="12"
        width="6.5"
        height="5"
        rx="0.75"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

function DownloadIcon() {
  // Arrow descending into a tray. Stroke-only to match the other transport
  // icons; sharp corners on the tray for a slightly mechanical, "rack unit"
  // feel rather than a soft consumer download glyph.
  return (
    <svg
      viewBox="0 0 24 24"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 4v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 19h14" />
    </svg>
  );
}
