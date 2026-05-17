import { NavLink, Outlet } from 'react-router-dom';
import { useRecorderContext } from '../capture/RecorderProvider';
import { useAuth } from '../auth/useAuth';
import { useRecordingsList } from '../recordings/useRecordingsList';
import SidebarUserDrawer from './SidebarUserDrawer';
import NavBar from './NavBar';

const navItems = [
  { to: '/recordings', label: 'Recordings' },
];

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

function statusDotClass(status: string): string {
  switch (status) {
    case 'ready':
      return 'bg-success';
    case 'transcribing':
    case 'uploading':
      return 'bg-warning animate-pulse';
    case 'failed':
      return 'bg-danger';
    case 'archived':
      return 'bg-fg-subtle';
    default:
      return 'bg-fg-muted';
  }
}

function recordingTitle(r: { id: string; metadata?: Record<string, unknown> | null }): string {
  const title = r.metadata?.['title'];
  if (typeof title === 'string' && title.trim().length > 0) {
    return title.trim();
  }
  return `Recording ${r.id.slice(0, 8)}`;
}

function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return '';
  const seconds = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const weeks = Math.floor(days / 7);
  if (weeks < 6) return `${weeks}w`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function SidebarRecordings() {
  const { recordings, loading, error } = useRecordingsList({ limit: 25 });

  if (loading && recordings.length === 0) {
    return <div className="px-3 py-2 text-xs text-fg-muted">Loading…</div>;
  }
  if (error) {
    return <div className="px-3 py-2 text-xs text-danger">Couldn’t load recordings.</div>;
  }
  if (recordings.length === 0) {
    return <div className="px-3 py-2 text-xs text-fg-muted">No recordings yet.</div>;
  }

  return (
    <ul className="space-y-0.5">
      {recordings.map((r) => (
        <li key={r.id}>
          <NavLink
            to={`/recordings/${r.id}`}
            className={({ isActive }) =>
              [
                'flex items-center gap-2 rounded-md px-3 py-1.5 text-xs transition-colors min-w-0',
                isActive
                  ? 'bg-surface-hover text-fg'
                  : 'text-fg-muted hover:bg-surface-hover/60 hover:text-fg',
              ].join(' ')
            }
            title={recordingTitle(r)}
          >
            <span
              className={[
                'inline-block h-1.5 w-1.5 rounded-full shrink-0',
                statusDotClass(r.status),
              ].join(' ')}
              aria-hidden="true"
            />
            <span className="truncate flex-1">{recordingTitle(r)}</span>
            <span className="shrink-0 tabular-nums text-fg-subtle">{relativeTime(r.created_at)}</span>
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

function RecIndicator() {
  const { state, durationMs } = useRecorderContext();
  const isRecording = state === 'recording';
  const isPaused = state === 'paused';
  const isStarting = state === 'starting';
  const isStopping = state === 'stopping';

  if (!isRecording && !isPaused && !isStarting && !isStopping) return null;

  return (
    <div className="px-3 pb-3">
      <div className="flex items-center gap-2 rounded-md border border-rec/40 bg-rec/10 px-3 py-2">
        <span
          className={[
            'inline-block h-2 w-2 rounded-full',
            isRecording ? 'bg-rec animate-pulse' : isPaused ? 'bg-warning' : 'bg-fg-muted',
          ].join(' ')}
          aria-hidden="true"
        />
        <span className="text-xs font-medium text-fg uppercase tracking-wider">
          {isRecording ? 'REC' : isPaused ? 'PAUSED' : isStarting ? 'STARTING' : 'STOPPING'}
        </span>
        <span className="ml-auto font-mono text-xs text-fg tabular-nums">
          {formatDuration(durationMs)}
        </span>
      </div>
    </div>
  );
}

export default function AppShell() {
  const { status } = useAuth();
  const isAuthenticated = status === 'authenticated';
  return (
    <div className="flex h-full flex-col">
      {/* Top drag strip — gives the macOS traffic lights room to breathe and
          makes the whole top edge a window-drag handle. Native traffic lights
          (titleBarStyle: 'hiddenInset' in electron/main.ts) overlay this strip
          at the top-left. Any interactive element placed inside the strip
          needs `style={{ WebkitAppRegion: 'no-drag' }}` to remain clickable. */}
      <div
        className="h-8 shrink-0 bg-surface border-b border-border"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        aria-hidden="true"
      />
      <NavBar />
      <div className="flex flex-1 min-h-0">
      <aside className="w-64 shrink-0 border-r border-border bg-surface-elevated flex flex-col">
        <nav className="px-2 pt-3 pb-2">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end
              className={({ isActive }) =>
                [
                  'block rounded-md px-3 py-2 text-sm transition-colors',
                  isActive
                    ? 'bg-surface-hover text-fg'
                    : 'text-fg-muted hover:bg-surface-hover/60 hover:text-fg',
                ].join(' ')
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        {isAuthenticated ? (
          <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-2">
            <div className="px-3 pt-3 pb-1 text-[10px] uppercase tracking-widest text-fg-subtle">
              Recent
            </div>
            <SidebarRecordings />
          </div>
        ) : (
          <div className="flex-1" />
        )}
        <RecIndicator />
        {isAuthenticated ? (
          <SidebarUserDrawer />
        ) : (
          <div className="p-3 text-xs text-fg-muted border-t border-border">
            v0.1.0 · Phase 1
          </div>
        )}
      </aside>
      <main className="flex-1 overflow-auto">
        <Outlet />
      </main>
      </div>
    </div>
  );
}
