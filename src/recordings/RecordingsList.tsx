import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import ConsentModal, { type ConsentModalConfirm } from '../capture/ConsentModal';
import CaptureControls from '../capture/CaptureControls';
import { NEW_RECORDING_EVENT } from '../shell/NavBar';
import { useRecorderContext } from '../capture/RecorderProvider';
import {
  DEFAULT_SCOPE,
  type RecordingScope,
  type RecordingVisibility,
} from '../capture/ScopePicker';
import { apiFetch, ApiError } from '../lib/api';
import { useUploaderContext } from './UploaderProvider';
import { invalidateRecordingsList, useRecordingsList, type RecordingListItem } from './useRecordingsList';
import RightPanel from './RightPanel';
import LiveTranscriptionTab from './LiveTranscriptionTab';
import ChatTab from './ChatTab';
import { useRealtimeStt } from './useRealtimeStt';
import { useRecorderAudioFrames, type PcmFrame } from './useRecorderAudioFrames';
import type { RecordingDetailData } from './useRecording';
import DeleteRecordingDialog from './DeleteRecordingDialog';
import { useDeleteRecording } from './useDeleteRecording';

interface CreateRecordingResponse {
  data: {
    recording_id: string;
    status: string;
    visibility: RecordingVisibility;
    matter_id: string | null;
  };
  message?: string;
}

function describeApiError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.body && typeof err.body === 'object') {
      const body = err.body as { error?: string; message?: string };
      if (typeof body.error === 'string' && body.error) return body.error;
      if (typeof body.message === 'string' && body.message) return body.message;
    }
    return err.message;
  }
  if (err instanceof Error) return err.message;
  return 'Failed to create recording session';
}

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

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u += 1;
  }
  const precision = u === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2;
  return `${v.toFixed(precision)} ${units[u]}`;
}

function formatDurationMs(ms: number | null | undefined): string | null {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return null;
  const totalSeconds = Math.floor(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

function statusTone(status: string): string {
  switch (status) {
    case 'ready':
      return 'border-success/40 bg-success/10 text-success';
    case 'failed':
      return 'border-danger/40 bg-danger/10 text-danger';
    case 'archived':
      return 'border-border-strong bg-surface-hover/40 text-fg-muted';
    default:
      // pending / uploading / transcribing
      return 'border-accent/40 bg-accent/10 text-accent';
  }
}

function statusLabel(status: string): string {
  switch (status) {
    case 'pending':
    case 'uploading':
      return 'Uploading';
    case 'transcribing':
      return 'Transcribing';
    case 'ready':
      return 'Ready';
    case 'failed':
      return 'Failed';
    case 'archived':
      return 'Archived';
    default:
      return status;
  }
}

function RecordingRow({
  rec,
  onDeleteClick,
}: {
  rec: RecordingListItem;
  onDeleteClick: (rec: RecordingListItem) => void;
}) {
  const dur = formatDurationMs(rec.duration_ms ?? null);
  const created = rec.created_at ? new Date(rec.created_at) : null;
  // The 3-dot menu sits OUTSIDE the Link so the click doesn't navigate to
  // the detail view. We wrap the navigable region in a Link and keep the
  // delete button as a sibling inside the same card.
  return (
    <div className="relative rounded-lg border border-border bg-surface-elevated/40 hover:border-border-strong transition-colors">
      <Link
        to={`/recordings/${rec.id}`}
        className="block px-4 py-3 pr-12"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-fg truncate">
                {visibilityLabel(rec.visibility)} recording
              </span>
              <span
                className={[
                  'inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider',
                  statusTone(rec.status),
                ].join(' ')}
              >
                {statusLabel(rec.status)}
              </span>
            </div>
            <div className="mt-1 font-mono text-xs text-fg-muted truncate">{rec.id}</div>
          </div>
          <div className="text-right text-xs text-fg-muted shrink-0">
            {dur && <div className="font-mono tabular-nums text-fg-muted">{dur}</div>}
            {created && <div>{created.toLocaleString()}</div>}
          </div>
        </div>
      </Link>
      <button
        type="button"
        aria-label="Delete recording"
        title="Delete recording"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onDeleteClick(rec);
        }}
        className="absolute top-2 right-2 inline-flex h-8 w-8 items-center justify-center rounded-md text-fg-muted hover:text-fg hover:bg-surface-hover/60 transition-colors"
      >
        {/* Vertical ellipsis (3-dot icon). Inline SVG keeps zero deps. */}
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
          className="h-4 w-4"
          aria-hidden="true"
        >
          <path d="M10 4a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 4.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm0 4.5a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Z" />
        </svg>
      </button>
    </div>
  );
}

export default function RecordingsList() {
  const [consentOpen, setConsentOpen] = useState(false);
  // Persist the user's last scope choice so reopening the modal defaults
  // to it (per Task #12 spec).
  const [lastScope, setLastScope] = useState<RecordingScope>(DEFAULT_SCOPE);
  const [createError, setCreateError] = useState<string | null>(null);
  const { state, error, session, chunks, start } = useRecorderContext();

  // The NavBar's "+ New recording" button dispatches a window event so it
  // doesn't need to know about the consent-modal state. We listen here and
  // open the modal — but only when no recording is in flight (the NavBar
  // already disables the button in that case; this guard is belt-and-braces).
  useEffect(() => {
    const handler = () => {
      if (state === 'idle' || state === 'error') setConsentOpen(true);
    };
    window.addEventListener(NEW_RECORDING_EVENT, handler);
    return () => window.removeEventListener(NEW_RECORDING_EVENT, handler);
  }, [state]);

  // Uploader is hoisted above the route tree (UploaderProvider in main.tsx)
  // so its in-flight chunk queue survives this component unmounting — e.g.
  // when the user navigates from the list into RecordingDetail mid-recording
  // and back. start()/stop() inside useUploader are themselves idempotent
  // (recordingIdRef + phase guard for start, stoppedRef guard for stop), so
  // even if a remount re-runs an effect we won't double-fire side effects.
  const uploader = useUploaderContext();
  const { recordings, loading: listLoading, error: listError, refresh } = useRecordingsList();

  // Hard-delete state. The dialog renders at the bottom of the component;
  // rows trigger it via the 3-dot button. We hold the targeted recording
  // here so the modal can show a label + the hook can dispatch by id.
  const [deleteTarget, setDeleteTarget] = useState<RecordingListItem | null>(null);
  const { deleting, error: deleteError, deleteRecording, clearError: clearDeleteError } =
    useDeleteRecording();

  const handleDeleteClick = useCallback((rec: RecordingListItem) => {
    clearDeleteError();
    setDeleteTarget(rec);
  }, [clearDeleteError]);

  const handleDeleteCancel = useCallback(() => {
    if (deleting) return; // ignore cancel while in-flight
    setDeleteTarget(null);
    clearDeleteError();
  }, [deleting, clearDeleteError]);

  const handleDeleteConfirm = useCallback(async () => {
    if (!deleteTarget) return;
    const ok = await deleteRecording(deleteTarget.id);
    if (ok) {
      setDeleteTarget(null);
      // Refresh this list view AND broadcast so every other useRecordingsList
      // instance (notably the AppShell sidebar) re-fetches.
      void refresh();
      invalidateRecordingsList();
    }
    // On error: keep the modal open with the inline error from useDeleteRecording.
  }, [deleteTarget, deleteRecording, refresh]);

  // Track the recorder's previous state so we can detect transitions
  // (active → idle/error) and trigger uploader.stop() exactly once. These
  // refs are per-mount, but per-session start-once / stop-once correctness
  // is enforced by useUploader itself (see comment above), so on a remount
  // mid-session the worst case is a redundant call that the hook ignores.
  const prevStateRef = useRef(state);
  // Track whether we've already kicked finalize for the current session, so
  // a re-render mid-stop doesn't fire a second `uploader.stop()`.
  const stopFiredRef = useRef(false);

  const isActive =
    state === 'starting' || state === 'recording' || state === 'paused' || state === 'stopping';

  // Bind the uploader to the backend recording id when the session becomes
  // available. start() is idempotent for the same id (useUploader compares
  // recordingIdRef + phase before resetting), so if RecordingsList unmounts
  // and remounts mid-recording this effect re-runs but is a no-op.
  useEffect(() => {
    if (session?.recordingId && uploader.state.recordingId !== session.recordingId) {
      uploader.start(session.recordingId);
      stopFiredRef.current = false;
    }
  }, [session?.recordingId, uploader]);

  // Detect the recorder's transition out of active states. When the recorder
  // hits 'idle' (clean stop) or 'error', we drain + finalize. The final
  // `dataavailable` chunk is enqueued before the recorder's 'stop' event
  // fires, so by the time we see 'idle' the uploader queue already has it.
  //
  // Per-session start-once / stop-once design choice: rather than try to
  // persist `stopFiredRef` across unmount, we lean on useUploader's own
  // `stoppedRef` (it short-circuits any duplicate stop() per session). We
  // also widen the condition to "recorder is terminal AND uploader still
  // has an active session that hasn't been stopped" — this covers the
  // remount-after-recorder-already-went-idle case where we'd otherwise
  // miss the transition because prevStateRef initialized to the terminal
  // value on this mount.
  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = state;

    const wasActive =
      prev === 'starting' ||
      prev === 'recording' ||
      prev === 'paused' ||
      prev === 'stopping';
    const nowTerminal = state === 'idle' || state === 'error';
    // Recovery path for the remount-after-terminal case: the uploader is
    // bound to a recording and is still in an upload-active phase, but the
    // recorder has already moved to a terminal state. Without this, a
    // remount of RecordingsList that races the recorder's stop event would
    // never call uploader.stop().
    const uploaderStillActive =
      uploader.state.recordingId !== null &&
      (uploader.state.phase === 'uploading' || uploader.state.phase === 'idle');

    const shouldStop =
      uploader.state.recordingId !== null &&
      !stopFiredRef.current &&
      ((wasActive && nowTerminal) || (nowTerminal && uploaderStillActive));

    if (shouldStop) {
      stopFiredRef.current = true;
      void uploader.stop().then(() => {
        // Refresh the list so the just-finalized recording appears with
        // its current status (transcribing → ready over the next polls).
        void refresh();
      });
    }
  }, [state, uploader, refresh]);

  // Keep the list in lockstep with the uploader's terminal phases — refresh
  // again when the uploader reports done OR error so the row's status
  // reflects the latest server-side state.
  useEffect(() => {
    if (uploader.state.phase === 'done' || uploader.state.phase === 'error') {
      void refresh();
    }
  }, [uploader.state.phase, refresh]);

  // -----------------------------------------------------------------------
  // Realtime transcription + chat wiring (Task #23)
  // -----------------------------------------------------------------------
  // The realtime gateway only opens once we have a backend recordingId AND
  // the recorder has actually started capturing. We keep the STT socket open
  // while paused (so the server knows we're alive) and only tear down when
  // the recorder transitions to a terminal state.
  const sttEnabled =
    !!session?.recordingId &&
    (state === 'recording' || state === 'paused' || state === 'starting' || state === 'stopping');

  const stt = useRealtimeStt({
    recordingId: session?.recordingId ?? null,
    enabled: sttEnabled,
  });

  // Audio frames for live STT: tap the recorder's already-acquired combined
  // stream (mic + screen system audio) instead of opening a second
  // getUserMedia. This is what makes live transcription pick up BOTH the
  // user's voice AND the meeting's other side. Pausing the recorder tears
  // the worklet down (combined audio is silent during MediaRecorder pause)
  // — we mirror that lifecycle.
  const audioFramesEnabled = state === 'recording';

  const onPcmFrame = useCallback(
    (frame: PcmFrame) => {
      stt.sendAudio(frame.pcm, frame.framesMs);
    },
    [stt],
  );

  // Forward worklet RMS into the realtime hook so the diagnostic line under
  // the LISTENING badge can show audio level.
  const onLevel = useCallback(
    (rms: number) => {
      stt.setLastRms(rms);
    },
    [stt],
  );

  useRecorderAudioFrames({ enabled: audioFramesEnabled, onFrame: onPcmFrame, onLevel });

  // Mirror recorder pause/resume into the STT socket so the server can stop
  // billing/resampling silence.
  const lastSentPauseRef = useRef<'paused' | 'recording' | null>(null);
  useEffect(() => {
    if (!sttEnabled) {
      lastSentPauseRef.current = null;
      return;
    }
    if (state === 'paused' && lastSentPauseRef.current !== 'paused') {
      stt.pause();
      lastSentPauseRef.current = 'paused';
    } else if (state === 'recording' && lastSentPauseRef.current !== 'recording') {
      // No-op the first transition when we haven't paused yet.
      if (lastSentPauseRef.current !== null) stt.resume();
      lastSentPauseRef.current = 'recording';
    }
  }, [state, sttEnabled, stt]);

  // Live chat against the active recording. We synthesise a minimal
  // `RecordingDetailData`-shaped object from the in-flight session so the
  // canonical ChatTab (which now owns its own thread + stream state) has
  // everything it needs without a second fetch. `transcript_document_id` is
  // null during capture — Task #37 only writes it after the transcript
  // finalises post-upload.
  const liveRecording: RecordingDetailData | null = session?.recordingId
    ? {
        id: session.recordingId,
        status: 'transcribing',
        visibility: session.scope.visibility,
        matter_id: session.scope.visibility === 'matter' ? session.scope.matter_id : null,
        transcript_document_id: null,
      }
    : null;

  const handleConfirm = async ({ consent, scope }: ConsentModalConfirm) => {
    setConsentOpen(false);
    setLastScope(scope);
    setCreateError(null);

    // Create the recording row server-side BEFORE starting the local
    // MediaRecorder. This fixes the recording_id we'll need for chunk
    // upload (Task #7) and validates scope/matter_id against the backend
    // CHECK constraint while we still have a confirm-modal context for
    // surfacing errors. We intentionally do NOT defer this to finalize.
    let recordingId: string | null = null;
    try {
      const res = await apiFetch<CreateRecordingResponse>('/api/v1/recordings', {
        method: 'POST',
        body: JSON.stringify({
          visibility: scope.visibility,
          matter_id: scope.visibility === 'matter' ? scope.matter_id : null,
          consent_flags: consent,
          metadata: {
            client: 'pac',
          },
        }),
      });
      recordingId = res?.data?.recording_id ?? null;
    } catch (err) {
      setCreateError(describeApiError(err));
      // Reopen so the user can adjust (e.g. pick a different matter) without
      // losing their consent acknowledgements.
      setConsentOpen(true);
      return;
    }

    // Reset uploader for the new session BEFORE start() so there's no race
    // between the first onChunk arrival and uploader.start().
    if (recordingId) {
      uploader.start(recordingId);
      stopFiredRef.current = false;
    }

    await start({
      consent,
      scope,
      recordingId,
      // Forward each chunk into the uploader queue. The uploader handles
      // retry/backoff internally; we just enqueue.
      onChunk: (chunk) => {
        uploader.enqueue(chunk);
      },
    });
  };

  const uploadProgressBytes = formatBytes(uploader.state.bytesUploaded);
  const uploaderPhase = uploader.state.phase;

  // Right rail content. We render the panel only when there's an active
  // session — for the idle list view there's nothing to transcribe and no
  // recording_id to chat against.
  const showRightPanel = !!session?.recordingId && (isActive || uploaderPhase === 'draining' || uploaderPhase === 'finalizing');

  const transcriptionPane = (
    <LiveTranscriptionTab
      mode="live"
      status={stt.status}
      partial={stt.partial}
      liveSegments={stt.finalSegments}
      liveError={stt.error}
      highLatency={stt.highLatency}
      framesSent={stt.framesSent}
      bytesSent={stt.bytesSent}
      lastRmsLevel={stt.lastRmsLevel}
      lastPartialAt={stt.lastPartialAt}
    />
  );
  const chatPane = (
    <ChatTab
      recording={liveRecording}
      placeholder="Ask Lana about this meeting…"
    />
  );

  return (
    <div className="flex h-full min-h-0">
      <section className="flex-1 min-w-0 overflow-auto">
        <div className="px-8 py-10 max-w-5xl mx-auto">
      <header className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-semibold text-fg">Recordings</h1>
          <p className="text-sm text-fg-muted mt-1">
            Your captured meetings, transcripts, and drafts.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setCreateError(null);
            setConsentOpen(true);
          }}
          disabled={isActive}
          className="rounded-md bg-accent hover:bg-accent-hover disabled:bg-surface-hover disabled:cursor-not-allowed px-4 py-2 text-sm font-medium text-accent-fg transition-colors"
        >
          {isActive ? 'Recording in progress' : 'Start recording'}
        </button>
      </header>

      {createError && (
        <div className="mb-6 rounded-md border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
          Could not start recording: {createError}
        </div>
      )}

      {state === 'error' && error && (
        <div className="mb-6 rounded-md border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      {uploader.state.phase === 'error' && uploader.state.lastError && (
        <div className="mb-6 rounded-md border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
          Upload failed: {uploader.state.lastError}
        </div>
      )}

      {isActive && session && (
        <section
          aria-label="Active recording"
          className="mb-6 rounded-lg border border-rec/40 bg-rec/5 px-5 py-4"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="text-xs uppercase tracking-wider text-rec font-semibold">
                Live session
              </div>
              <div className="mt-1 font-mono text-xs text-fg-muted truncate">
                id {session.sessionId}
              </div>
              {session.recordingId && (
                <div className="mt-0.5 font-mono text-xs text-fg-muted truncate">
                  recording {session.recordingId}
                </div>
              )}
              <div className="mt-1 text-xs text-fg-muted">
                Scope:{' '}
                <span className="font-medium text-fg">
                  {visibilityLabel(session.scope.visibility)}
                </span>
                {session.scope.visibility === 'matter' && session.scope.matter_name && (
                  <span className="text-fg-muted">
                    {' '}
                    · {session.scope.matter_name}
                    {session.scope.matter_friendly_id ? (
                      <span className="font-mono"> ({session.scope.matter_friendly_id})</span>
                    ) : null}
                  </span>
                )}
              </div>
              <div className="mt-0.5 text-xs text-fg-muted">
                {session.mimeType} · {chunks.length} chunk{chunks.length === 1 ? '' : 's'} buffered
              </div>
              <div className="mt-2 text-xs text-fg">
                Upload: {uploader.state.uploadedCount}/{uploader.state.totalCount} chunks ·{' '}
                {uploadProgressBytes} uploaded
                {uploader.state.inFlightCount > 0 && (
                  <span className="text-fg-muted"> · {uploader.state.inFlightCount} in flight</span>
                )}
              </div>
              {uploader.state.lastError && uploader.state.phase !== 'error' && (
                <div className="mt-1 text-xs text-warning">
                  Retrying after error: {uploader.state.lastError}
                </div>
              )}
            </div>
            <CaptureControls />
          </div>
        </section>
      )}

      {/* Post-stop banner: drain + finalize underway after the local recorder has stopped. */}
      {!isActive && (uploaderPhase === 'draining' || uploaderPhase === 'finalizing') && (
        <section
          aria-label="Finishing upload"
          className="mb-6 rounded-lg border border-accent/40 bg-accent/5 px-5 py-4"
        >
          <div className="text-xs uppercase tracking-wider text-accent font-semibold">
            {uploaderPhase === 'draining' ? 'Finishing upload' : 'Finalizing'}
          </div>
          <div className="mt-1 text-sm text-fg">
            {uploader.state.uploadedCount}/{uploader.state.totalCount} chunks uploaded ·{' '}
            {uploadProgressBytes}
          </div>
        </section>
      )}

      {listError && (
        <div className="mb-6 rounded-md border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
          Could not load recordings: {listError}
        </div>
      )}

      {listLoading && recordings.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border-strong bg-surface-elevated/40 px-6 py-12 text-center">
          <p className="text-fg-muted">Loading recordings…</p>
        </div>
      ) : recordings.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border-strong bg-surface-elevated/40 px-6 py-12 text-center">
          <p className="text-fg-muted">No recordings yet.</p>
          <p className="text-sm text-fg-muted mt-2">
            Start a session above and your recording will appear here once uploaded.
          </p>
        </div>
      ) : (
        <ul className="space-y-2">
          {recordings.map((rec) => (
            <li key={rec.id}>
              <RecordingRow rec={rec} onDeleteClick={handleDeleteClick} />
            </li>
          ))}
        </ul>
      )}

      <ConsentModal
        open={consentOpen}
        initialScope={lastScope}
        onCancel={() => setConsentOpen(false)}
        onConfirm={handleConfirm}
      />

      <DeleteRecordingDialog
        open={!!deleteTarget}
        deleting={deleting}
        error={deleteError}
        recordingLabel={deleteTarget ? deleteTarget.id : null}
        onCancel={handleDeleteCancel}
        onConfirm={handleDeleteConfirm}
      />
        </div>
      </section>
      {showRightPanel && (
        <RightPanel
          transcription={transcriptionPane}
          chat={chatPane}
          agents={null}
          hideChat={!session?.recordingId}
          hideAgents
        />
      )}
    </div>
  );
}
