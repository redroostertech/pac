import { useRecorderContext } from './RecorderProvider';

function formatDuration(ms: number): string {
  if (ms < 0) ms = 0;
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Inline Stop / Pause controls + duration. Intended to be rendered inside
 * the "active session" panel on the recordings list while a capture is
 * underway. Start is initiated elsewhere (after the consent modal).
 */
export default function CaptureControls() {
  const { state, durationMs, stop, pause, resume, chunks } = useRecorderContext();

  if (state === 'idle' || state === 'error') return null;

  const isRecording = state === 'recording';
  const isPaused = state === 'paused';
  const isStopping = state === 'stopping';
  const isStarting = state === 'starting';

  return (
    <div className="flex items-center gap-3">
      <div className="flex items-center gap-2">
        <span
          className={[
            'inline-block h-2.5 w-2.5 rounded-full',
            isRecording ? 'bg-rec animate-pulse' : isPaused ? 'bg-warning' : 'bg-fg-muted',
          ].join(' ')}
          aria-hidden="true"
        />
        <span className="text-sm font-medium text-fg">
          {isRecording && 'Recording'}
          {isPaused && 'Paused'}
          {isStarting && 'Starting…'}
          {isStopping && 'Stopping…'}
        </span>
        <span className="font-mono text-sm text-fg-muted tabular-nums">
          {formatDuration(durationMs)}
        </span>
        <span className="text-xs text-fg-muted">
          {chunks.length} chunk{chunks.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="flex items-center gap-2">
        {isRecording && (
          <button
            type="button"
            onClick={pause}
            className="rounded-md border border-border-strong px-3 py-1.5 text-sm text-fg hover:bg-surface-hover transition-colors"
          >
            Pause
          </button>
        )}
        {isPaused && (
          <button
            type="button"
            onClick={resume}
            className="rounded-md border border-border-strong px-3 py-1.5 text-sm text-fg hover:bg-surface-hover transition-colors"
          >
            Resume
          </button>
        )}
        <button
          type="button"
          onClick={() => { void stop(); }}
          disabled={isStopping || isStarting}
          className="rounded-md bg-rec hover:bg-danger disabled:bg-surface-hover disabled:cursor-not-allowed px-3 py-1.5 text-sm font-medium text-white transition-colors"
        >
          Stop
        </button>
      </div>
    </div>
  );
}
