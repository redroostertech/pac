import { useEffect, useRef, useState } from 'react';
import type { ConversationThread } from './useRecordingThreads';

export interface ThreadsListProps {
  threads: ConversationThread[];
  activeThreadId: string | null;
  loading: boolean;
  error: string | null;
  onSelect: (rowId: string) => void;
  onNewThread: () => void;
  onArchive: (rowId: string) => void;
  /** Disabled while no recording is loaded yet. */
  disabled?: boolean;
}

// ---------------------------------------------------------------------------
// Inline SVG icons (project rule: no emoji, no icon libs)
// ---------------------------------------------------------------------------

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ease-out ${open ? 'rotate-180' : ''}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M9 6V4a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Format a `last_activity` ISO timestamp as a short relative label. Returned in
 * font-mono so the studio-rack feel stays consistent across rows. We avoid
 * Intl.RelativeTimeFormat here — the deltas are coarse and stable bucket labels
 * are easier to scan than "13 minutes ago" / "an hour ago" mixed strings.
 */
function formatRelativeTime(iso: string | null): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const deltaMs = Date.now() - t;
  if (deltaMs < 0) return 'just now';
  const sec = Math.floor(deltaMs / 1000);
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d`;
  const wk = Math.floor(day / 7);
  if (wk < 5) return `${wk}w`;
  // Older than a month — show the date so we don't get a misleading "12w".
  try {
    const d = new Date(t);
    return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(-2)}`;
  } catch {
    return '';
  }
}

function threadDisplayTitle(t: ConversationThread): string {
  if (typeof t.title === 'string' && t.title.trim().length > 0) return t.title.trim();
  if (t.thread_type === 'page_general') return 'Recording chat';
  return 'New thread';
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * THREADS drawer. Sits above the active conversation in ChatTab.
 *
 * Animation matches the sidebar user drawer (`SidebarUserDrawer.tsx`):
 *   - opens snappy (200ms ease-out)
 *   - closes slowly (450ms ease-in-out)
 *
 * The drawer is rendered as a flex region (not absolute) so the chat composer
 * below shifts down when it expands — the user always sees the full active
 * thread.
 */
export default function ThreadsList({
  threads,
  activeThreadId,
  loading,
  error,
  onSelect,
  onNewThread,
  onArchive,
  disabled,
}: ThreadsListProps) {
  // Default: collapsed when 0 or 1 thread (nothing to choose); expanded once
  // a 2nd thread exists so the user immediately sees the picker.
  const [open, setOpen] = useState<boolean>(() => threads.length > 1);
  // Track whether we've programmatically auto-expanded so we don't keep
  // flipping the drawer open after the user explicitly collapses it.
  const autoExpandedRef = useRef(false);
  useEffect(() => {
    if (threads.length > 1 && !autoExpandedRef.current) {
      autoExpandedRef.current = true;
      setOpen(true);
    }
  }, [threads.length]);

  // Asymmetric open/close timing, matching SidebarUserDrawer.
  const panelClasses = open
    ? 'max-h-[420px] opacity-100 duration-200 ease-out'
    : 'max-h-0 opacity-0 duration-[450ms] ease-in-out pointer-events-none';

  const headerCount = threads.length;

  return (
    <div className="border-b border-border/60 bg-surface/40 shrink-0">
      {/* Header row — always visible. Click toggles the list; the + New button
          is a separate hit target so users can spawn a thread without first
          opening the drawer. */}
      <div className="flex items-center justify-between gap-2 px-4 py-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-fg hover:text-fg transition-colors"
          aria-expanded={open}
          aria-controls="threads-list-panel"
          disabled={disabled}
        >
          <ChevronIcon open={open} />
          <span>Threads</span>
          {headerCount > 0 && (
            <span className="font-mono text-[10px] text-fg-muted">({headerCount})</span>
          )}
        </button>
        <button
          type="button"
          onClick={onNewThread}
          disabled={disabled || loading}
          className="inline-flex items-center gap-1 rounded-md border border-border bg-surface-elevated/80 px-2 py-1 text-[11px] font-medium text-fg hover:bg-surface-hover/80 hover:text-fg hover:border-border-strong disabled:cursor-not-allowed disabled:opacity-50 transition-colors"
          title="Start a new thread for this recording"
        >
          <PlusIcon />
          <span>New</span>
        </button>
      </div>

      {/* Collapsible list. `max-height` transition keeps the layout shift
          smooth without measuring children. We cap at ~6 rows; beyond that
          the list itself scrolls. */}
      <div
        id="threads-list-panel"
        className={`overflow-hidden transition-[max-height,opacity] ${panelClasses}`}
        aria-hidden={!open}
      >
        <div className="max-h-[420px] overflow-y-auto">
          {error && (
            <div className="mx-3 mb-2 rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger">
              {error}
            </div>
          )}
          {loading && threads.length === 0 ? (
            <p className="px-4 py-3 text-xs italic text-fg-muted">Loading threads…</p>
          ) : threads.length === 0 ? (
            <p className="px-4 py-3 text-xs italic text-fg-muted">
              No threads yet. Send a message to start one, or click <span className="font-mono">+ New</span>.
            </p>
          ) : (
            <ul className="pb-2">
              {threads.map((t) => {
                const isActive = t.id === activeThreadId;
                return (
                  <li key={t.id}>
                    <div
                      className={[
                        'group flex items-center gap-2 px-3 py-1.5 cursor-pointer transition-colors',
                        isActive
                          ? 'bg-accent/10 border-l-2 border-accent'
                          : 'border-l-2 border-transparent hover:bg-surface-elevated/60',
                      ].join(' ')}
                      onClick={() => onSelect(t.id)}
                      role="option"
                      aria-selected={isActive}
                    >
                      <div className="min-w-0 flex-1">
                        <div
                          className={[
                            'truncate text-xs',
                            isActive
                              ? 'text-fg font-medium'
                              : t.thread_type === 'page_general'
                                ? 'text-fg font-medium'
                                : 'text-fg',
                          ].join(' ')}
                          title={threadDisplayTitle(t)}
                        >
                          {threadDisplayTitle(t)}
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[10px] text-fg-subtle tabular-nums">
                        {formatRelativeTime(t.last_activity ?? t.updated_at)}
                      </span>
                      <button
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          onArchive(t.id);
                        }}
                        className="shrink-0 rounded p-1 text-fg-subtle opacity-0 transition-opacity hover:text-danger group-hover:opacity-100"
                        aria-label="Archive thread"
                        title="Archive thread"
                      >
                        <TrashIcon />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
