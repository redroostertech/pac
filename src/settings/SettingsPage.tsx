import { useState, type ReactNode } from 'react';
import { useAuth } from '../auth/useAuth';
import { useTheme, type ThemeMode } from '../theme/ThemeProvider';

type SectionId = 'about' | 'appearance' | 'account';

interface SectionDef {
  id: SectionId;
  label: string;
}

const SECTIONS: ReadonlyArray<SectionDef> = [
  { id: 'about', label: 'About' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'account', label: 'Account' },
];

const APP_VERSION = 'v0.1.0 · Phase 1';

export default function SettingsPage() {
  const [active, setActive] = useState<SectionId>('about');

  return (
    <div className="flex h-full min-h-0">
      <section className="flex-1 min-w-0 overflow-auto">
        <div className="px-8 py-10 max-w-5xl">
          <h1 className="text-2xl font-semibold text-fg">Settings</h1>
          <div className="mt-6 flex gap-8">
            <nav
              role="tablist"
              aria-label="Settings sections"
              className="w-48 shrink-0"
            >
              <ul className="space-y-0.5">
                {SECTIONS.map((s) => {
                  const isActive = s.id === active;
                  return (
                    <li key={s.id}>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={isActive}
                        onClick={() => setActive(s.id)}
                        className={[
                          'w-full text-left rounded-md px-3 py-2 text-sm transition-colors',
                          isActive
                            ? 'bg-accent/10 text-accent font-medium'
                            : 'text-fg-muted hover:bg-surface-hover hover:text-fg',
                        ].join(' ')}
                      >
                        {s.label}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </nav>
            <div className="flex-1 min-w-0">
              {active === 'about' && <AboutSection />}
              {active === 'appearance' && <AppearanceSection />}
              {active === 'account' && <AccountSection />}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section primitives
// ---------------------------------------------------------------------------

function SectionHeader({ title, blurb }: { title: string; blurb?: string }) {
  return (
    <header className="mb-6">
      <h2 className="text-xl font-semibold text-fg">{title}</h2>
      {blurb ? <p className="mt-1 text-sm text-fg-muted">{blurb}</p> : null}
    </header>
  );
}

function FieldRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 border-b border-border/60 py-3 last:border-b-0">
      <div className="text-sm text-fg-muted">{label}</div>
      <div className="text-sm text-fg text-right max-w-[60%] break-words">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// About
// ---------------------------------------------------------------------------

function AboutSection() {
  return (
    <div>
      {/* Wordmark renders in the brand display face (AXES BC, with sans
          fallback if the font file hasn't been dropped in yet). Only the
          "PAC" token is styled — "About" stays in the normal section font
          so the visual hierarchy matches the other sections. */}
      <header className="mb-6">
        <h2 className="text-xl font-semibold text-fg">
          About <span className="font-pac tracking-wide">PAC</span>
        </h2>
        <p className="mt-1 text-sm text-fg-muted">
          Capture, transcribe, and review meeting recordings, backed by your Lana AI workspace.
        </p>
      </header>
      <div className="mt-2">
        <FieldRow label="Version">
          <span className="font-mono">{APP_VERSION}</span>
        </FieldRow>
        <FieldRow label="Platform">macOS · Electron</FieldRow>
        <FieldRow label="Backend">Lana AI (your organization's instance)</FieldRow>
      </div>

      <div className="mt-8">
        <h3 className="text-[11px] font-medium uppercase tracking-widest text-fg-subtle">
          Built with
        </h3>
        <ul className="mt-3 space-y-1.5 text-sm text-fg-muted">
          <li>Whisper — local speech-to-text</li>
          <li>Electron — desktop runtime</li>
          <li>React + Tailwind CSS — UI</li>
          <li>pg-boss — backend job queue</li>
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

const MODE_OPTIONS: ReadonlyArray<{ value: ThemeMode; label: string; hint: string }> = [
  { value: 'system', label: 'System', hint: 'Follow your OS preference' },
  { value: 'light', label: 'Light', hint: 'Always light' },
  { value: 'dark', label: 'Dark', hint: 'Always dark' },
];

function AppearanceSection() {
  const { mode, setMode } = useTheme();
  return (
    <div>
      <SectionHeader
        title="Appearance"
        blurb="Customize how PAC looks."
      />
      <div>
        <div className="text-sm font-medium text-fg">Theme</div>
        <div className="mt-3 grid grid-cols-3 gap-2">
          {MODE_OPTIONS.map((opt) => {
            const isActive = opt.value === mode;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setMode(opt.value)}
                aria-pressed={isActive}
                className={[
                  'flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors',
                  isActive
                    ? 'border-accent bg-accent/10'
                    : 'border-border bg-surface-elevated hover:border-border-strong hover:bg-surface-hover',
                ].join(' ')}
              >
                <span
                  className={[
                    'text-sm font-medium',
                    isActive ? 'text-accent' : 'text-fg',
                  ].join(' ')}
                >
                  {opt.label}
                </span>
                <span className="text-xs text-fg-muted">{opt.hint}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Account
// ---------------------------------------------------------------------------

function pickField(user: unknown, key: string): string | null {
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

function AccountSection() {
  const { user, server, signout } = useAuth();
  const [signingOut, setSigningOut] = useState(false);

  const firstName = pickField(user, 'first_name');
  const lastName = pickField(user, 'last_name');
  const email = pickField(user, 'email');
  const fullName = [firstName, lastName].filter(Boolean).join(' ').trim();
  const displayName = fullName || email || '—';

  const handleSignOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await signout();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div>
      <SectionHeader
        title="Account"
        blurb="The Lana workspace PAC is connected to."
      />
      <div className="mt-2">
        <FieldRow label="Signed in as">{displayName}</FieldRow>
        {email ? <FieldRow label="Email">{email}</FieldRow> : null}
        <FieldRow label="Organization">
          {server?.orgName || server?.orgId || '—'}
        </FieldRow>
        <FieldRow label="Organization ID">
          <span className="font-mono text-xs">{server?.orgId || '—'}</span>
        </FieldRow>
        <FieldRow label="Server">
          <span className="font-mono text-xs">{server?.url || '—'}</span>
        </FieldRow>
      </div>

      <div className="mt-8 rounded-lg border border-danger/30 bg-danger/5 p-4">
        <div className="text-sm font-medium text-fg">Sign out</div>
        <p className="mt-1 text-xs text-fg-muted">
          You'll need to reconnect to this organization to access recordings again.
        </p>
        <button
          type="button"
          onClick={handleSignOut}
          disabled={signingOut}
          className="mt-3 inline-flex items-center rounded-md border border-danger/40 bg-danger/10 px-3 py-1.5 text-xs font-medium text-danger transition-colors hover:bg-danger/20 hover:border-danger/60 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {signingOut ? 'Signing out…' : 'Sign out'}
        </button>
      </div>
    </div>
  );
}
