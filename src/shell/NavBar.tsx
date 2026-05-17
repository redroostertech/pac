import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTheme, type ThemeMode } from '../theme/ThemeProvider';
import { useRecorderContext } from '../capture/RecorderProvider';

/**
 * Event channel that lets the NavBar's "+ New recording" button ask the
 * Recordings page to open its consent modal. Decoupled so NavBar doesn't
 * need to know about modal state; RecordingsList just adds a listener.
 *
 * Exported for the listener side to import the same constant.
 */
export const NEW_RECORDING_EVENT = 'pac:new-recording';

// ---------------------------------------------------------------------------
// Inline SVG icons (per project rule: no emoji, no icon libs)
// ---------------------------------------------------------------------------

function SunIcon() {
  return (
    <svg
      className="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2" />
      <path d="M12 20v2" />
      <path d="m4.93 4.93 1.41 1.41" />
      <path d="m17.66 17.66 1.41 1.41" />
      <path d="M2 12h2" />
      <path d="M20 12h2" />
      <path d="m6.34 17.66-1.41 1.41" />
      <path d="m19.07 4.93-1.41 1.41" />
    </svg>
  );
}

function MoonIcon() {
  return (
    <svg
      className="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      className="h-3.5 w-3.5"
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

function GearIcon() {
  return (
    <svg
      className="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Theme toggle button — cycles system → light → dark → system
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// "+ New recording" button — the primary action in the nav bar.
// ---------------------------------------------------------------------------

function NewRecordingButton() {
  const navigate = useNavigate();
  const location = useLocation();
  const { state } = useRecorderContext();
  // Disable while a recording is already in flight (we only support one
  // active recording per app instance — RecorderProvider enforces it).
  const recordingInFlight =
    state === 'starting'
    || state === 'recording'
    || state === 'paused'
    || state === 'stopping';
  const disabled = recordingInFlight;
  const title = recordingInFlight
    ? 'A recording is already in progress'
    : 'Start a new recording (capture screen + audio)';

  const onClick = () => {
    if (disabled) return;
    // Navigate to the Recordings list first if we're not there — it owns
    // the consent modal and the capture wiring. Then signal it to open.
    if (location.pathname !== '/recordings') {
      navigate('/recordings');
    }
    // Defer so the navigation effect mounts the listener before we dispatch.
    setTimeout(() => {
      window.dispatchEvent(new Event(NEW_RECORDING_EVENT));
    }, 0);
  };

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label="Start a new recording"
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
    >
      <PlusIcon />
      <span>New recording</span>
    </button>
  );
}

function ThemeToggleButton() {
  const { resolved, setMode } = useTheme();
  // Direct toggle: tap flips to the OPPOSITE of what's currently visible, so
  // a tap is always a visible change. System mode is still settable from the
  // gear dropdown's segmented control.
  const target: 'light' | 'dark' = resolved === 'dark' ? 'light' : 'dark';
  const tooltip = `Switch to ${target} mode`;
  return (
    <button
      type="button"
      onClick={() => setMode(target)}
      title={tooltip}
      aria-label={tooltip}
      style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      className="grid h-7 w-7 place-items-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
    >
      {/* Show the TARGET theme's icon, not the current — so a moon means
          "click to switch to dark" and a sun means "click to switch to
          light". Reads naturally and matches what most apps do. */}
      {resolved === 'dark' ? <SunIcon /> : <MoonIcon />}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Gear dropdown
// ---------------------------------------------------------------------------

const MODE_OPTIONS: ReadonlyArray<{ value: ThemeMode; label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

function ThemeSegmented() {
  const { mode, setMode } = useTheme();
  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="flex rounded-md border border-border bg-surface p-0.5"
    >
      {MODE_OPTIONS.map((opt) => {
        const active = mode === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => setMode(opt.value)}
            className={[
              'flex-1 rounded px-2 py-1 text-xs font-medium transition-colors',
              active
                ? 'bg-accent text-accent-fg'
                : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
            ].join(' ')}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function GearDropdown() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (ev: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(ev.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [open]);

  // Asymmetric animation: fast open (200ms ease-out), slow close (450ms
  // ease-in-out) — same vocabulary as SidebarUserDrawer, with transform-origin
  // pinned to top-right so the panel grows out of the gear button.
  const panelClasses = open
    ? 'opacity-100 translate-y-0 scale-95 pointer-events-auto duration-200 ease-out'
    : 'opacity-0 -translate-y-1 scale-90 pointer-events-none duration-[450ms] ease-in-out';

  return (
    <div ref={wrapperRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        title="Settings"
        aria-label="Settings"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        className="grid h-7 w-7 place-items-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
      >
        <GearIcon />
      </button>

      <div
        className={`absolute right-0 top-full z-50 mt-1.5 w-64 origin-top-right transform-gpu transition-[opacity,transform] ${panelClasses}`}
        aria-hidden={!open}
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <div className="overflow-hidden rounded-lg border border-border bg-surface-elevated shadow-xl shadow-black/40">
          <div className="px-3 pt-3 pb-2">
            <div className="mb-1.5 text-[10px] font-medium uppercase tracking-widest text-fg-subtle">
              Theme
            </div>
            <ThemeSegmented />
          </div>

          <div className="border-t border-border" />

          <nav className="flex flex-col py-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate('/settings');
              }}
              className="flex items-center px-3 py-2 text-left text-sm text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              All settings
            </button>
            <button
              type="button"
              disabled
              title="Coming soon"
              className="flex items-center px-3 py-2 text-left text-sm text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
            >
              Keyboard shortcuts
            </button>
            <button
              type="button"
              disabled
              title="Coming soon"
              className="flex items-center px-3 py-2 text-left text-sm text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
            >
              About PAC
            </button>
          </nav>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// NavBar — 40px high, anchored below the 32px drag strip
// ---------------------------------------------------------------------------

export default function NavBar() {
  const { resolved } = useTheme();
  // PAC wordmark — light variant on dark backgrounds (white "PAC"), dark
  // variant on light backgrounds (black "PAC"). The wordmark already
  // contains the brand text, so no adjacent <span> label is rendered.
  const logoSrc = resolved === 'dark' ? '/pac-wordmark-dark.png' : '/pac-wordmark-light.png';

  return (
    <div className="h-10 shrink-0 border-b border-border bg-surface-elevated">
      <div className="flex h-full items-center justify-between px-3">
        <div className="flex items-center gap-2 select-none">
          <img src={logoSrc} alt="PAC" className="h-5 w-auto" draggable={false} />
        </div>
        <div className="flex items-center gap-2">
          <NewRecordingButton />
          <ThemeToggleButton />
          <GearDropdown />
        </div>
      </div>
    </div>
  );
}
