import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMatters } from '../capture/useMatters';
import type { RecordingVisibility } from '../capture/ScopePicker';
import { useRecording, type TranscriptSegment } from './useRecording';
import { useRecordingMedia } from './useRecordingMedia';
import { invalidateRecordingsList } from './useRecordingsList';
import RightPanel from './RightPanel';
import LiveTranscriptionTab from './LiveTranscriptionTab';
import ChatTab from './ChatTab';
import DeleteRecordingDialog from './DeleteRecordingDialog';
import { useDeleteRecording } from './useDeleteRecording';
import { useRetryTranscription } from './useRetryTranscription';
import RecordingPlayer, {
  type RecordingPlayerHandle,
  type CaptionSegment,
} from './RecordingPlayer';
import AgentRunsPanel from './AgentRunsPanel';
import { useAgentInvocations } from './useAgentInvocations';
import { SWITCH_RIGHT_TAB_EVENT, type SwitchRightTabDetail } from './RightPanel';

function visibilityLabel(v: RecordingVisibility): string {
  switch (v) {
    case 'private':
      return 'Private';
    case 'organization':
      return 'Organization';
    case 'matter':
      return 'Matter';
  }
}

function formatTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

function statusCopy(status: string): { label: string; tone: 'progress' | 'ready' | 'error' | 'archived' } {
  switch (status) {
    case 'pending':
    case 'uploading':
      return { label: 'Uploading…', tone: 'progress' };
    case 'transcribing':
      return { label: 'Transcribing…', tone: 'progress' };
    case 'ready':
      return { label: 'Ready', tone: 'ready' };
    case 'failed':
      return { label: 'Failed', tone: 'error' };
    case 'archived':
      return { label: 'Archived', tone: 'archived' };
    default:
      return { label: status, tone: 'progress' };
  }
}

function StatusPill({ status, polling }: { status: string; polling: boolean }) {
  const { label, tone } = statusCopy(status);
  const toneClass =
    tone === 'progress'
      ? 'border-accent/40 bg-accent/10 text-accent'
      : tone === 'ready'
        ? 'border-success/40 bg-success/10 text-success'
        : tone === 'error'
          ? 'border-danger/40 bg-danger/10 text-danger'
          : 'border-border-strong bg-surface-hover/50 text-fg-muted';
  return (
    <span
      className={[
        'inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium',
        toneClass,
      ].join(' ')}
    >
      {polling && tone === 'progress' && (
        <span
          className="inline-block h-2 w-2 rounded-full bg-current animate-pulse"
          aria-hidden="true"
        />
      )}
      {label}
    </span>
  );
}

function readErrorMetadata(metadata: Record<string, unknown> | undefined): string | null {
  if (!metadata) return null;
  const err = metadata['error'];
  if (typeof err === 'string' && err) return err;
  if (err && typeof err === 'object') {
    const inner = err as { message?: unknown };
    if (typeof inner.message === 'string' && inner.message) return inner.message;
  }
  return null;
}

/**
 * The backend ships transcript segments with millisecond offsets but several
 * shapes are floating around in the codebase: the source of truth (the
 * `transcripts` table) stores `{ start_ms, end_ms, text }`; older code paths
 * may use `{ start, end }` (seconds) or `{ offsets: { from, to } }` (ms). We
 * read defensively here so the player+highlight wiring keeps working
 * regardless of which producer wrote the row.
 */
function segmentStartMs(seg: TranscriptSegment): number {
  const s = seg as unknown as Record<string, unknown>;
  if (typeof s.start_ms === 'number') return s.start_ms;
  const offsets = s.offsets as { from?: number } | undefined;
  if (offsets && typeof offsets.from === 'number') return offsets.from;
  if (typeof seg.start === 'number') return seg.start * 1000;
  return 0;
}

function segmentEndMs(seg: TranscriptSegment): number {
  const s = seg as unknown as Record<string, unknown>;
  if (typeof s.end_ms === 'number') return s.end_ms;
  const offsets = s.offsets as { to?: number } | undefined;
  if (offsets && typeof offsets.to === 'number') return offsets.to;
  if (typeof seg.end === 'number') return seg.end * 1000;
  return segmentStartMs(seg);
}

interface SegmentListProps {
  segments: TranscriptSegment[];
  /** Currently-active segment index (highlight target), or -1. */
  activeIndex: number;
  onSegmentClick: (segment: TranscriptSegment) => void;
  /**
   * The recording id, surfaced so each row can build a copy-and-paste
   * snippet that links back to a specific timestamp. We accept null because
   * the parent route param is `string | undefined` until React Router has
   * resolved the URL.
   */
  recordingId: string | null;
}

/**
 * Build the shareable Markdown snippet for a transcript row. Pulled out of
 * the row component so the row, the keyboard handler, and any future
 * "copy all" action use exactly the same wording.
 *
 *   [Recording 1a2b3c4d · 0:42] "Got it."
 *   pac://recordings/<recording_id>?t=42
 *
 * The deep-link URL scheme is informational only for now — Task #31 does
 * not register the handler with the OS. The first use is paste-into-Slack.
 */
function buildSegmentSnippet(
  recordingId: string,
  segment: TranscriptSegment,
): string {
  const id8 = recordingId.replace(/-/g, '').slice(0, 8) || 'recording';
  const startMs = segmentStartMs(segment);
  const startSecs = Math.max(0, Math.floor(startMs / 1000));
  const stamp = formatTimestamp(startSecs);
  const text = (segment.text ?? '').trim();
  return `[Recording ${id8} · ${stamp}] "${text}"\npac://recordings/${recordingId}?t=${startSecs}`;
}

interface SegmentRowProps {
  segment: TranscriptSegment;
  index: number;
  active: boolean;
  recordingId: string | null;
  onClick: (seg: TranscriptSegment) => void;
}

/**
 * Single transcript row. Pulled into its own component so each row owns its
 * own "just copied" timer state — a list-level state would force every row
 * to re-render whenever any other row was copied.
 *
 * The copy control is hover-revealed by default, but it also appears when
 * the row is keyboard-focused (`focus-within`) so screen-reader / keyboard
 * users can discover it. `Cmd/Ctrl+C` while the row has focus copies the
 * same snippet — no toast, just a brief inline check-mark swap.
 */
function SegmentRow({
  segment,
  index,
  active,
  recordingId,
  onClick,
}: SegmentRowProps) {
  const [copied, setCopied] = useState(false);
  // Hold the latest timer id so a rapid second copy doesn't leave stale
  // check-marks behind. window.clearTimeout on unmount keeps React happy.
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const performCopy = useCallback(async () => {
    if (!recordingId) return;
    const snippet = buildSegmentSnippet(recordingId, segment);
    try {
      // Clipboard API is native in Electron renderers (Chromium ships it).
      // No fallback needed — if it rejects (permissions, headless test env)
      // we just skip the confirmation rather than fake it.
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    } catch {
      /* swallow — the user can fall back to a manual selection-copy */
    }
  }, [recordingId, segment]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLLIElement>) => {
      // Only react to the clipboard shortcut when the row itself is the
      // active element; if focus has drifted to the inner copy button the
      // browser will already issue an emulated copy of any selection.
      if ((e.metaKey || e.ctrlKey) && (e.key === 'c' || e.key === 'C')) {
        // If the user has a text selection, let the browser's native copy
        // take precedence — assuming they actually selected words to quote.
        const sel = typeof window !== 'undefined' ? window.getSelection() : null;
        if (sel && sel.toString().length > 0) return;
        e.preventDefault();
        void performCopy();
      }
    },
    [performCopy],
  );

  const startMs = segmentStartMs(segment);
  const stamp = formatTimestamp(startMs / 1000);
  const copyTitle = recordingId
    ? `Copy timestamped quote (${stamp})`
    : 'Copy unavailable — recording id not resolved';

  return (
    <li
      key={`${startMs}-${index}`}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      aria-label={`Transcript segment at ${stamp}`}
      className="group relative rounded-md focus:outline-none focus-visible:ring-1 focus-visible:ring-accent/40"
    >
      <button
        type="button"
        onClick={() => onClick(segment)}
        aria-current={active ? 'true' : undefined}
        className={[
          'w-full text-left flex gap-3 rounded-md border px-3 py-2 pr-10 transition-colors',
          'hover:border-accent/50 hover:bg-accent/5',
          'focus:outline-none focus-visible:border-accent focus-visible:bg-accent/10',
          active
            ? 'border-accent/60 bg-accent/10 shadow-[inset_3px_0_0_0_rgb(var(--c-accent))]'
            : 'border-border bg-surface/40',
        ].join(' ')}
      >
        <span
          className={[
            'font-mono text-xs shrink-0 w-20 tabular-nums',
            active ? 'text-accent' : 'text-fg-muted',
          ].join(' ')}
        >
          {stamp}
        </span>
        <div className="min-w-0 flex-1">
          {active && (
            <div className="text-[10px] font-mono uppercase tracking-[0.18em] text-accent mb-0.5">
              Now playing
            </div>
          )}
          {segment.speaker && (
            <div className="text-xs font-medium text-fg">{segment.speaker}</div>
          )}
          <div className="text-sm text-fg whitespace-pre-wrap">{segment.text}</div>
        </div>
      </button>

      {/* Hover-revealed copy control. Sits absolutely so it floats over the
          row's right edge without nesting another button inside the row
          button (which HTML forbids). The copied confirmation swaps the
          glyph in place — no toast library, no layout shift. */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void performCopy();
        }}
        disabled={!recordingId}
        aria-label={copied ? `Copied (${stamp})` : copyTitle}
        title={copyTitle}
        className={[
          'absolute right-2 top-2 inline-flex h-6 w-6 items-center justify-center rounded-md',
          'border border-border/70 bg-surface/70 text-fg-muted',
          'opacity-0 transition-all duration-150',
          'hover:text-fg hover:border-accent/60 hover:bg-accent/10',
          'focus:outline-none focus-visible:opacity-100 focus-visible:border-accent/60',
          'disabled:cursor-not-allowed disabled:opacity-0',
          'group-hover:opacity-100 group-focus-within:opacity-100',
          copied ? 'text-accent border-accent/60 bg-accent/10 opacity-100' : '',
        ].join(' ')}
      >
        {copied ? <CopyConfirmIcon /> : <CopyIcon />}
      </button>
    </li>
  );
}

function SegmentList({ segments, activeIndex, onSegmentClick, recordingId }: SegmentListProps) {
  return (
    <ul className="mt-3 space-y-2">
      {segments.map((seg, idx) => (
        <SegmentRow
          key={`${segmentStartMs(seg)}-${idx}`}
          segment={seg}
          index={idx}
          active={idx === activeIndex}
          recordingId={recordingId}
          onClick={onSegmentClick}
        />
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Inline SVG icons for the per-segment copy control. Stroke-only to match
// the player chrome's icon language; sized to fit a 24px-tall hairline pill.
// ---------------------------------------------------------------------------
function CopyIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="11" height="11" rx="1.5" />
      <path d="M5 15h-.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
    </svg>
  );
}

function CopyConfirmIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12.5 10 17.5 19.5 7" />
    </svg>
  );
}

// Header retry-button icons (Task #34). Refresh-cw glyph is intentionally
// stroke-only to match the rest of the detail-page chrome (Copy/CopyConfirm
// above, the player toolbar). The spinner reuses the same arc shape with a
// CSS animation so the in-flight state reads as the *same* glyph in motion
// rather than a different "loading" symbol — keeps the studio-rack look
// consistent with the toolbar's existing animate-pulse usage.
function RetryIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
      <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
      <path d="M8 16H3v5" />
    </svg>
  );
}

function RetrySpinnerIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="12"
      height="12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="animate-spin"
    >
      <path d="M21 12a9 9 0 1 1-3.5-7.1" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

/**
 * Agent glyph for the Run Agent button — a stylised brain/circuit hybrid:
 * a soft hemisphere with four contact points and an inner node. Chosen
 * over sparkles/wand because the agent operates on the recording's
 * substance (cognition / extraction) rather than decorative "AI magic".
 * Kept generic across all agent templates (the button now switches to the
 * AGENTS tab rather than launching a specific run).
 */
function AgentIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3a6 6 0 0 0-6 6v3a4 4 0 0 0 2 3.46V18a2 2 0 0 0 2 2h.5" />
      <path d="M12 3a6 6 0 0 1 6 6v3a4 4 0 0 1-2 3.46V18a2 2 0 0 1-2 2h-.5" />
      <circle cx="12" cy="11" r="1.4" fill="currentColor" stroke="none" />
      <path d="M9 9.5h1.6" />
      <path d="M13.4 9.5H15" />
      <path d="M10 13h4" />
    </svg>
  );
}

/**
 * Agent spinner — concentric arc that rotates while a run is in flight for
 * this recording. Distinct from RetrySpinnerIcon's geometry so the two
 * buttons in the action group never look identical mid-spin.
 */
function AgentSpinnerIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="animate-spin"
    >
      <path d="M12 3a9 9 0 0 1 9 9" />
      <path d="M21 12a9 9 0 0 1-9 9" opacity="0.35" />
      <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

export default function RecordingDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { recording, loading, error, polling, refresh } = useRecording(id);
  // Transcript collapse: meeting transcripts can run hundreds of segments.
  // Show the first N as a preview with "Show more" to reveal the rest, so the
  // page doesn't become a scrolling wall of text on first load. Segments are
  // the default rendering — they carry timestamps and are click-to-seek, which
  // is more useful than the dense paragraph (still available on the right-pane
  // TRANSCRIPTION tab).
  const [transcriptExpanded, setTranscriptExpanded] = useState(false);
  const TRANSCRIPT_PREVIEW_COUNT = 5;

  // Hard-delete state. The button lives in the header next to the back link;
  // confirmation goes through the same DeleteRecordingDialog used by the
  // list view. On success we navigate back to /recordings — useRecordingsList
  // there will refresh on mount, so the deleted row drops out of the
  // sidebar + main list cleanly.
  const [deleteOpen, setDeleteOpen] = useState(false);
  const { deleting, error: deleteError, deleteRecording, clearError: clearDeleteError } =
    useDeleteRecording();

  const handleDeleteClick = useCallback(() => {
    clearDeleteError();
    setDeleteOpen(true);
  }, [clearDeleteError]);

  const handleDeleteCancel = useCallback(() => {
    if (deleting) return;
    setDeleteOpen(false);
    clearDeleteError();
  }, [deleting, clearDeleteError]);

  const handleDeleteConfirm = useCallback(async () => {
    if (!id) return;
    const ok = await deleteRecording(id);
    if (ok) {
      setDeleteOpen(false);
      // Tell every mounted useRecordingsList (sidebar + main list) to refetch
      // before we navigate away, so the user lands on a list that no longer
      // contains the just-deleted recording.
      invalidateRecordingsList();
      navigate('/recordings');
    }
  }, [id, deleteRecording, navigate]);

  // Retry transcription (Task #34). The button only renders when the
  // recording is in `failed` state — the backend ALSO accepts `ready` (so
  // operators can swap models later) but we keep the surface minimal for
  // now and only expose the failed-recovery affordance. On success, we
  // refresh the recording via the existing useRecording.refresh() so the
  // poll loop, transcript flatten, and segment wiring all reuse one path
  // — no need to read the new payload off the retry response. On failure
  // the hook surfaces a backend-shaped error message which we render in a
  // compact inline banner directly under the header (so users see the
  // *new* metadata.error reason that Task #33 added without losing the
  // existing failed-state banner below).
  const { retrying, error: retryError, retry, clearError: clearRetryError } =
    useRetryTranscription();

  const handleRetryClick = useCallback(async () => {
    if (!id) return;
    if (retrying) return;
    clearRetryError();
    const ok = await retry(id);
    if (ok) {
      // Refresh once so the user immediately sees `transcribing` (which in
      // turn restarts the polling loop in useRecording until terminal).
      void refresh();
    }
  }, [id, retrying, retry, clearRetryError, refresh]);

  // We need the matter name + friendly id when the recording is matter-scoped.
  // The /api/v1/recordings/:id payload only carries the UUID; we look the
  // matter up in the local matters cache so we don't add a second backend
  // round-trip per render.
  const { matters } = useMatters();

  const matter = useMemo(() => {
    if (!recording?.matter_id) return null;
    return matters.find((m) => m.id === recording.matter_id) ?? null;
  }, [matters, recording?.matter_id]);

  const segments = recording?.segments ?? null;
  const errorMetadata = recording ? readErrorMetadata(recording.metadata) : null;

  // Media playback wiring. Only attempt the auth'd Blob fetch when the
  // backend says the recording is `ready` — other statuses either don't have
  // a finalised file in object storage yet (`pending`/`uploading`/
  // `transcribing`) or never will (`failed`). The hook still needs to run
  // unconditionally so React keeps a stable order of effects, so we pass
  // `enabled` instead of conditionally calling.
  const mediaReady = recording?.status === 'ready';
  const {
    src: mediaSrc,
    loading: mediaLoading,
    error: mediaError,
    retry: retryMedia,
  } = useRecordingMedia(id ?? null, mediaReady);

  // Imperative handle on the player so transcript-segment clicks can drive
  // it without re-rendering it.
  const playerRef = useRef<RecordingPlayerHandle>(null);

  // The currently-playing segment index (drives the transcript highlight).
  // RAF-driven onTimeUpdate from the player keeps this fresh.
  const [currentMediaMs, setCurrentMediaMs] = useState<number>(0);

  // Audio-only mode flag, surfaced from the player after metadata loads.
  // Drives a tightened max-width above the transcript so an audio-only deck
  // doesn't sit awkwardly wide on a column-shaped page.
  const [playerAudioOnly, setPlayerAudioOnly] = useState<boolean>(false);
  const handleAudioOnlyDetected = useCallback((audioOnly: boolean) => {
    setPlayerAudioOnly(audioOnly);
  }, []);

  // Filename for the download button. Format per Task #29 spec:
  //   lana-recording-<id8>-<YYYYMMDD>.webm
  // The date prefers `started_at` (when the user actually began capture) and
  // falls back to `created_at` for older rows that didn't track start time.
  const downloadFilename = useMemo<string>(() => {
    if (!recording) return 'lana-recording.webm';
    const id8 = String(recording.id ?? id ?? '')
      .replace(/-/g, '')
      .slice(0, 8) || 'recording';
    const stamp =
      recording.started_at ??
      recording.created_at ??
      new Date().toISOString();
    const d = new Date(stamp);
    const dateStr = Number.isFinite(d.getTime())
      ? `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`
      : '00000000';
    return `lana-recording-${id8}-${dateStr}.webm`;
  }, [recording, id]);

  // Player segments — now carries `text` + `speaker` so the captions overlay
  // (Task #29) can render the active line. The shape is a superset of the
  // tick-range shape the timeline used to consume, so the player keeps using
  // a single prop for both timeline ticks AND caption resolution.
  const playerSegments = useMemo<ReadonlyArray<CaptionSegment>>(() => {
    if (!Array.isArray(segments) || segments.length === 0) return [];
    return segments.map((s) => ({
      fromMs: segmentStartMs(s),
      toMs: segmentEndMs(s),
      text: typeof s.text === 'string' ? s.text : '',
      speaker: s.speaker ?? null,
    }));
  }, [segments]);

  const activeSegmentIndex = useMemo(() => {
    if (!Array.isArray(segments) || segments.length === 0) return -1;
    // Linear scan is fine — meeting transcripts top out around a few hundred
    // segments and this only re-runs when the playhead crosses a boundary
    // (well, when currentMediaMs changes — see throttling note below).
    for (let i = 0; i < segments.length; i++) {
      const from = segmentStartMs(segments[i]!);
      const to = segmentEndMs(segments[i]!);
      if (currentMediaMs >= from && currentMediaMs < to) return i;
    }
    return -1;
  }, [segments, currentMediaMs]);

  // The player emits onTimeUpdate every animation frame; that's too chatty
  // for React state. Only update when we cross into a different segment OR
  // every ~250ms to keep the timeline label honest.
  const lastTimeMsRef = useRef(0);
  const handlePlayerTimeUpdate = useCallback((ms: number) => {
    if (Math.abs(ms - lastTimeMsRef.current) >= 250) {
      lastTimeMsRef.current = ms;
      setCurrentMediaMs(ms);
    }
  }, []);

  const handleSegmentClick = useCallback((seg: TranscriptSegment) => {
    const ms = segmentStartMs(seg);
    const player = playerRef.current;
    if (!player) return;
    player.seekToMs(ms);
    setCurrentMediaMs(ms);
    // If paused, kick playback. If already playing, the seek alone is enough
    // — don't yank focus or restart anything.
    if (player.isPaused()) {
      player.play();
    }
  }, []);

  // ------------------------------------------------------------------
  // Task #42: agent loop wiring. The hook owns the polling lifecycle
  // for THIS recording's invocations; the panel just renders the rows.
  // Citation clicks inside an artifact card route through here so we can:
  //   1. Seek the player to the cited ms offset.
  //   2. (Future) drive a scroll-into-view on the matching transcript
  //      segment in the right panel — RightPanel.tsx doesn't yet expose
  //      a hook for this, so v1 only does (1). The bridge prop is named
  //      neutrally so we don't have to rename it when the scroll bridge
  //      lands.
  // ------------------------------------------------------------------
  const agentApi = useAgentInvocations(id ?? null);

  const handleCitationSeek = useCallback(
    (ms: number) => {
      const player = playerRef.current;
      if (!player) return;
      const safe = Number.isFinite(ms) && ms >= 0 ? ms : 0;
      player.seekToMs(safe);
      setCurrentMediaMs(safe);
      if (player.isPaused()) {
        player.play();
      }
    },
    [],
  );

  // Run Agent button: it no longer starts a run on click. Instead it switches
  // the right rail to the AGENTS tab, where the user picks a template and
  // starts a run from the Runs view. The button is disabled only when there
  // is no recording id (e.g. the route param hasn't resolved yet); the
  // spinner still appears while a run is in flight so the user knows
  // clicking will land them in the right place to watch progress.
  const canRunAgent = Boolean(id);

  const handleRunAgent = useCallback(() => {
    if (!canRunAgent) return;
    window.dispatchEvent(
      new CustomEvent<SwitchRightTabDetail>(SWITCH_RIGHT_TAB_EVENT, {
        detail: { tab: 'agents' },
      }),
    );
  }, [canRunAgent]);

  const runAgentTitle = !id
    ? 'Run Agent (recording loading)'
    : agentApi.polling
      ? 'Run Agent — a run is already in progress; open the AGENTS tab to watch it'
      : 'Run Agent — open the AGENTS tab to pick a template and start a run';
  const runAgentLabel = agentApi.polling ? 'Running…' : 'Run Agent';

  // ------------------------------------------------------------------
  // Task #31: `[` and `]` jump to the previous / next non-empty
  // transcript segment. Boundary rules:
  //   - currentMs before all segments → `]` jumps to the first non-empty
  //   - currentMs after all segments  → `[` jumps to the last non-empty
  //   - currentMs inside segment N    → `[` jumps to N-1, `]` to N+1
  //     (skipping empty-text rows in either direction)
  //
  // Empty-text rows still exist in the timeline (the backend emits them as
  // VAD silence beats), but jumping to them produces a confusing "no
  // caption" landing — better to skip past them.
  //
  // We bind the handler at window scope but bail when focus is in any
  // text-entry surface so the chat composer keeps a normal `[` key.
  // ------------------------------------------------------------------
  const segmentNavRefs = useRef<{
    segments: TranscriptSegment[] | null;
    currentMs: number;
  }>({ segments: null, currentMs: 0 });
  // Refresh the closure-free ref any time the underlying inputs change so
  // the global keydown handler always sees the latest data without rebinding.
  segmentNavRefs.current.segments = Array.isArray(segments) ? segments : null;
  segmentNavRefs.current.currentMs = currentMediaMs;

  const jumpToSegment = useCallback((dir: 1 | -1) => {
    const segs = segmentNavRefs.current.segments;
    if (!segs || segs.length === 0) return;
    const nowMs = segmentNavRefs.current.currentMs;
    const player = playerRef.current;
    if (!player) return;

    // Find the index of the "current" segment (from <= now < to). Falls back
    // to -1 when the playhead is sitting in a gap.
    let currentIdx = -1;
    for (let i = 0; i < segs.length; i++) {
      const from = segmentStartMs(segs[i]!);
      const to = segmentEndMs(segs[i]!);
      if (nowMs >= from && nowMs < to) {
        currentIdx = i;
        break;
      }
    }

    const hasText = (s: TranscriptSegment): boolean =>
      typeof s.text === 'string' && s.text.trim().length > 0;

    let target = -1;
    if (dir === 1) {
      // Forward: walk past `currentIdx` (or from the start when before all).
      // When the playhead is past every segment, find returns -1 and we
      // intentionally do nothing — there is no "next" beyond the last.
      const startFrom = currentIdx === -1
        ? // Before all segments? start at 0. After all segments? skip to end.
          (nowMs < segmentStartMs(segs[0]!) ? 0 : segs.length)
        : currentIdx + 1;
      for (let i = startFrom; i < segs.length; i++) {
        if (hasText(segs[i]!)) {
          target = i;
          break;
        }
      }
    } else {
      // Reverse: walk back from `currentIdx - 1` (or from the end when after
      // all segments).
      const startFrom = currentIdx === -1
        ? (nowMs < segmentStartMs(segs[0]!) ? -1 : segs.length - 1)
        : currentIdx - 1;
      for (let i = startFrom; i >= 0; i--) {
        if (hasText(segs[i]!)) {
          target = i;
          break;
        }
      }
    }

    if (target === -1) return;
    const seg = segs[target]!;
    const ms = segmentStartMs(seg);
    player.seekToMs(ms);
    setCurrentMediaMs(ms);
    if (player.isPaused()) {
      player.play();
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '[' && e.key !== ']') return;
      // Don't fight modifier-driven shortcuts (e.g. browser DevTools Cmd+]).
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Respect text-entry focus so the chat composer keeps `[` normal.
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return;
      }
      e.preventDefault();
      jumpToSegment(e.key === ']' ? 1 : -1);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [jumpToSegment]);

  // Past-recording chat: always wired (even before status === 'ready'; the
  // backend can decide whether to allow chat against a still-transcribing
  // recording). The chat surface now owns its own thread + stream state via
  // `useRecordingThreads` + `useChatStream` — we just hand it the recording.
  const transcriptionPane = (
    <LiveTranscriptionTab
      mode="static"
      staticSegments={segments}
      staticTranscript={recording?.transcript_full_text ?? null}
      staticStatus={recording?.status ?? null}
    />
  );

  const chatPane = (
    <ChatTab
      recording={recording}
      placeholder="Ask Lana about this recording…"
    />
  );

  // Agents tab: runs list + artifact approval inbox + citation-seek into the
  // player. Kept on the right rail so the main pane stays focused on player +
  // transcript while agent runs remain one click away. The hook + polling
  // live in the parent so tab switches don't reset state.
  const agentsPane = (
    <AgentRunsPanel
      api={agentApi}
      playerRef={playerRef}
      onCitationSeek={handleCitationSeek}
      recordingId={id ?? null}
      recordingReady={recording?.status === 'ready'}
    />
  );

  return (
    <div className="flex h-full min-h-0">
      <section className="flex-1 min-w-0 overflow-auto">
        <div className="px-8 py-10 max-w-4xl mx-auto">
          <div className="flex items-center justify-between gap-3">
            <Link to="/recordings" className="text-sm text-fg-muted hover:text-fg">
              &larr; Recordings
            </Link>
            {id && (
              <div className="flex items-center gap-2">
                {/* Task #45 — Run Agent. Click switches the right rail to
                    the AGENTS tab (the new template → runs → detail
                    navigator) instead of auto-starting a run. Spinner
                    glyph stays active while any run is in flight so the
                    button telegraphs "open this to see progress". */}
                <button
                  type="button"
                  onClick={handleRunAgent}
                  disabled={!canRunAgent}
                  aria-busy={agentApi.polling || undefined}
                  title={runAgentTitle}
                  className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/20 hover:border-accent/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {agentApi.polling ? <AgentSpinnerIcon /> : <AgentIcon />}
                  <span>{runAgentLabel}</span>
                </button>
                {recording?.status === 'failed' && (
                  <button
                    type="button"
                    onClick={handleRetryClick}
                    disabled={retrying}
                    aria-busy={retrying || undefined}
                    title="Re-run transcription against the stored media"
                    className="inline-flex items-center gap-1.5 rounded-md border border-accent/40 bg-accent/10 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent/20 hover:border-accent/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {retrying ? (
                      <RetrySpinnerIcon />
                    ) : (
                      <RetryIcon />
                    )}
                    <span className="font-mono tabular-nums">
                      {retrying ? 'Re-running…' : 'Retry transcription'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDeleteClick}
                  disabled={deleting}
                  className="rounded-md border border-danger/40 bg-danger/10 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/20 hover:border-danger/60 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  Delete recording
                </button>
              </div>
            )}
          </div>
          <h1 className="mt-2 text-2xl font-semibold text-fg">Recording {id}</h1>

          {/* Retry-error inline banner. Renders only after a failed retry
              dispatch — the rich metadata.error from Task #33 is surfaced
              verbatim so the user sees the actual reason (timeout, model
              error, etc.) rather than a generic "failed". Dismissable so a
              stale banner doesn't sit on screen after the user tries
              again. */}
          {retryError && (
            <div className="mt-3 flex items-start justify-between gap-3 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
              <span className="font-mono">{retryError}</span>
              <button
                type="button"
                onClick={clearRetryError}
                aria-label="Dismiss retry error"
                className="text-danger hover:text-danger/80"
              >
                Dismiss
              </button>
            </div>
          )}

          {loading && !recording && (
            <div className="mt-6 rounded-lg border border-border bg-surface-elevated/40 p-4 text-sm text-fg-muted">
              Loading recording…
            </div>
          )}

          {error && !recording && (
            <div className="mt-6 rounded-md border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
              {error}
            </div>
          )}

          {recording && (
            <>
              <section
                aria-label="Recording metadata"
                className="mt-6 rounded-lg border border-border bg-surface-elevated/40 p-5 space-y-3"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <div className="text-xs uppercase tracking-wider text-fg-muted font-semibold">
                    Scope
                  </div>
                  <StatusPill status={recording.status} polling={polling} />
                </div>
                <div>
                  <div className="text-sm font-medium text-fg">
                    {visibilityLabel(recording.visibility)}
                  </div>
                  {recording.visibility === 'matter' && recording.matter_id && (
                    <div className="mt-1 text-sm text-fg">
                      {matter ? (
                        <>
                          {matter.name}{' '}
                          <span className="font-mono text-xs text-fg-muted">
                            ({matter.matter_id})
                          </span>
                        </>
                      ) : (
                        <span className="font-mono text-xs text-fg-muted">
                          matter {recording.matter_id}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </section>

              {recording.status === 'failed' && (
                <section
                  aria-label="Recording error"
                  className="mt-6 rounded-lg border border-danger/40 bg-danger/10 p-5"
                >
                  <div className="text-sm font-semibold text-danger">
                    Transcription failed
                  </div>
                  <div className="mt-1 text-sm text-danger/90">
                    {errorMetadata ?? 'The backend reported a failure but did not include a reason.'}
                  </div>
                </section>
              )}

              {/* Playback deck — sits above the transcript. We keep the
                  status-guard logic out of <RecordingPlayer> itself so the
                  player stays a pure presentation/playback unit; this branch
                  decides what to show based on recording lifecycle.

                  Audio-only recordings collapse to a max-width container so
                  the deck doesn't dominate the page; video recordings keep
                  the full column width so the viewport has room to breathe. */}
              <section
                aria-label="Playback"
                className={[
                  'mt-6',
                  playerAudioOnly ? 'max-w-2xl' : '',
                ].join(' ')}
              >
                {mediaReady ? (
                  <RecordingPlayer
                    ref={playerRef}
                    src={mediaSrc}
                    segments={playerSegments}
                    loading={mediaLoading}
                    error={mediaError}
                    onRetry={retryMedia}
                    onTimeUpdate={handlePlayerTimeUpdate}
                    title="Recording"
                    downloadFilename={downloadFilename}
                    onAudioOnlyDetected={handleAudioOnlyDetected}
                    // Task #36: hand the backend-stored duration to the
                    // player so the progress bar / total-clock work even
                    // when the underlying WebM lacks an EBML Duration
                    // element. New recordings get this from Task #35's
                    // remux step; older rows fall back to the player's
                    // seek-to-huge in-band recovery trick.
                    durationMsHint={recording.duration_ms ?? null}
                  />
                ) : recording.status === 'failed' ? (
                  <div className="rounded-xl border border-border/80 bg-surface-elevated/40 px-5 py-4 text-sm text-fg-muted">
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-fg-muted block mb-1">
                      Playback unavailable
                    </span>
                    Recording failed before the media could be finalised — there is nothing to play.
                  </div>
                ) : (
                  <div className="rounded-xl border border-border/80 bg-surface-elevated/40 px-5 py-4 text-sm text-fg-muted">
                    <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-accent block mb-1">
                      {statusCopy(recording.status).label}
                    </span>
                    Player will be available once processing finishes.
                  </div>
                )}
              </section>

              <section
                aria-label="Transcript"
                className="mt-6 rounded-lg border border-border bg-surface-elevated/40 p-5"
              >
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-sm font-semibold text-fg uppercase tracking-wider">
                    Transcript
                  </h2>
                  {recording.status === 'ready'
                    && Array.isArray(segments)
                    && segments.length > TRANSCRIPT_PREVIEW_COUNT && (
                    <button
                      type="button"
                      onClick={() => setTranscriptExpanded((v) => !v)}
                      title="[ and ] jump to previous / next segment"
                      className="text-xs text-fg-muted hover:text-fg underline-offset-2 hover:underline"
                    >
                      {transcriptExpanded
                        ? 'Show less'
                        : `Show more (${segments.length - TRANSCRIPT_PREVIEW_COUNT} more)`}
                    </button>
                  )}
                </div>

                {recording.status !== 'ready' && recording.status !== 'failed' && (
                  <p className="mt-3 text-sm text-fg-muted">
                    Transcript will appear here once processing finishes.
                  </p>
                )}

                {recording.status === 'ready' && (
                  <>
                    {Array.isArray(segments) && segments.length > 0 ? (
                      <SegmentList
                        segments={
                          transcriptExpanded
                            ? segments
                            : segments.slice(0, TRANSCRIPT_PREVIEW_COUNT)
                        }
                        activeIndex={activeSegmentIndex}
                        onSegmentClick={handleSegmentClick}
                        recordingId={recording.id ?? id ?? null}
                      />
                    ) : recording.transcript_full_text ? (
                      <p className="mt-3 text-sm text-fg whitespace-pre-wrap leading-relaxed">
                        {recording.transcript_full_text}
                      </p>
                    ) : (
                      <p className="mt-3 text-sm text-fg-muted">
                        Transcript is empty.
                      </p>
                    )}
                  </>
                )}

                {recording.status === 'failed' && !recording.transcript_full_text && (
                  <p className="mt-3 text-sm text-fg-muted">
                    No transcript was produced.
                  </p>
                )}
              </section>
            </>
          )}
        </div>
      </section>
      <RightPanel
        transcription={transcriptionPane}
        chat={chatPane}
        agents={agentsPane}
      />

      <DeleteRecordingDialog
        open={deleteOpen}
        deleting={deleting}
        error={deleteError}
        recordingLabel={id ?? null}
        onCancel={handleDeleteCancel}
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
}
