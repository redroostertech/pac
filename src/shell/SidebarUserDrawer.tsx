import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/useAuth';

const APP_VERSION = 'v0.1.0 · Phase 1';

/**
 * `useAuth().user` is intentionally typed `unknown` because the auth handler
 * forwards the raw /me payload. We've observed two shapes in this codebase:
 *
 *   { id, email, first_name, last_name, organization_name, ... }
 *   { user: { id, email, first_name, last_name, organization_name, ... } }
 *
 * Probe both so the drawer is resilient if the upstream contract shifts.
 */
function pickUserField(user: unknown, key: string): string | null {
  if (!user || typeof user !== 'object') return null;
  const obj = user as Record<string, unknown>;
  const direct = obj[key];
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const nested = obj.user;
  if (nested && typeof nested === 'object') {
    const inner = (nested as Record<string, unknown>)[key];
    if (typeof inner === 'string' && inner.length > 0) return inner;
  }
  return null;
}

function computeInitials(first: string | null, last: string | null, email: string | null): string {
  const a = (first || '').trim();
  const b = (last || '').trim();
  if (a && b) return (a[0] + b[0]).toUpperCase();
  if (a) return a.slice(0, 2).toUpperCase();
  if (email) {
    const local = email.split('@')[0] ?? '';
    return (local[0] || '?').toUpperCase();
  }
  return '?';
}

function computeDisplayName(first: string | null, last: string | null, email: string | null): string {
  if (first && last) return `${first} ${last}`;
  if (first) return first;
  if (email) return email.split('@')[0] ?? email;
  return 'Signed in';
}

function computeHandle(email: string | null): string {
  if (!email) return '';
  const local = email.split('@')[0];
  return local ? `@${local}` : '';
}

// ---------------------------------------------------------------------------
// Inline SVG icons (per project rule: no emoji, no icon libs)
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

function SettingsIcon() {
  return (
    <svg
      className="h-4 w-4 shrink-0"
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

function HelpIcon() {
  return (
    <svg
      className="h-4 w-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  );
}

function SignOutIcon() {
  return (
    <svg
      className="h-4 w-4 shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Drawer
// ---------------------------------------------------------------------------

export default function SidebarUserDrawer() {
  const { user, signout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  const firstName = pickUserField(user, 'first_name');
  const lastName = pickUserField(user, 'last_name');
  const email = pickUserField(user, 'email');
  const initials = computeInitials(firstName, lastName, email);
  const displayName = computeDisplayName(firstName, lastName, email);
  const handle = computeHandle(email);

  // Click-outside to close.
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

  // Esc to close.
  useEffect(() => {
    if (!open) return;
    const handler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [open]);

  const handleSignOut = useCallback(async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signout();
      setOpen(false);
    } finally {
      setSigningOut(false);
    }
  }, [signingOut, signout]);

  // Asymmetric animation: opens quickly so it feels responsive, closes slowly
  // so the drawer "settles" like a soft-close cabinet. transform-origin pinned
  // to the bottom so it grows up out of the user row.
  const panelClasses = open
    ? 'opacity-100 translate-y-0 scale-y-100 pointer-events-auto duration-200 ease-out'
    : 'opacity-0 translate-y-2 scale-y-[0.96] pointer-events-none duration-[450ms] ease-in-out';

  return (
    <div ref={wrapperRef} className="relative">
      {/* Drawer panel — pinned above the row, expands upward */}
      <div
        className={`absolute bottom-full left-0 right-0 origin-bottom transform-gpu transition-[opacity,transform] ${panelClasses}`}
        aria-hidden={!open}
      >
        <div className="mx-2 mb-2 overflow-hidden rounded-lg border border-border bg-surface-elevated shadow-xl shadow-black/40">
          {/* Identity header */}
          <div className="flex items-center gap-3 px-4 pt-4 pb-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-surface-hover text-sm font-medium text-fg select-none">
              {initials}
            </div>
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-fg">{displayName}</div>
              {handle ? (
                <div className="truncate font-mono text-[11px] text-fg-muted">{handle}</div>
              ) : null}
            </div>
          </div>

          <div className="border-t border-border/60" />

          <nav className="flex flex-col py-1.5">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate('/settings');
              }}
              className="flex items-center gap-3 px-4 py-2.5 text-left text-sm text-fg-muted transition-colors hover:bg-surface-hover/60 hover:text-fg"
            >
              <SettingsIcon />
              <span>Settings</span>
            </button>
            <button
              type="button"
              disabled
              title="Coming soon"
              className="flex items-center gap-3 px-4 py-2.5 text-left text-sm text-fg-muted transition-colors hover:bg-surface-hover/60 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
            >
              <HelpIcon />
              <span>Help &amp; Support</span>
            </button>
          </nav>

          <div className="border-t border-border/60" />

          {/* Sign out — single accent color in the drawer is danger for the
              destructive action, mirroring the existing Delete recording pill */}
          <button
            type="button"
            onClick={handleSignOut}
            disabled={signingOut}
            className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-danger transition-colors hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <SignOutIcon />
            <span>{signingOut ? 'Signing out…' : 'Sign Out'}</span>
          </button>

          {/* Version label, tucked at the bottom of the drawer per the reference layout */}
          <div className="border-t border-border/60 px-4 py-2 font-mono text-[10px] uppercase tracking-[0.18em] text-fg-subtle">
            {APP_VERSION}
          </div>
        </div>
      </div>

      {/* Collapsed row — always visible; click toggles the drawer */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="flex w-full items-center gap-2.5 border-t border-border px-3 py-2.5 text-left transition-colors hover:bg-surface-hover/40"
      >
        <div className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-surface-hover text-[11px] font-medium text-fg select-none">
          {initials}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-fg">{displayName}</div>
        </div>
        <ChevronIcon open={open} />
      </button>
    </div>
  );
}
