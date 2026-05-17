import { useState, type FormEvent } from 'react';
import { useAuth } from './useAuth';
import type { SavedServer } from '../types/lana-bridge';

interface SignInFormProps {
  server: SavedServer;
  onAuthenticated: () => void;
  onChangeOrg: () => void;
}

export default function SignInForm({ server, onAuthenticated, onChangeOrg }: SignInFormProps) {
  const { login, busy, error } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLocalError(null);

    if (!email.trim() || !password) {
      setLocalError('Email and password are required.');
      return;
    }
    if (mfaRequired && !mfaToken.trim()) {
      setLocalError('MFA code is required.');
      return;
    }

    const result = await login(
      email.trim(),
      password,
      mfaRequired ? mfaToken.trim() : null,
    );

    if (result.ok) {
      onAuthenticated();
      return;
    }

    // The backend signals "MFA token required" via the message string. Mirror
    // lana-ai-client's behavior: surface the MFA field and prompt the user.
    const isMfa =
      result.mfaRequired === true || result.message === 'MFA token required';
    if (isMfa) {
      setMfaRequired(true);
      setLocalError(null);
    }
  }

  const orgLabel = server.orgName ?? server.orgId;
  const message = localError ?? error;

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="mb-6 rounded-md border border-slate-800 bg-slate-900/60 px-3 py-2">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-white">{orgLabel}</p>
          </div>
          <button
            type="button"
            onClick={onChangeOrg}
            disabled={busy}
            className="ml-3 shrink-0 text-xs font-medium text-sky-400 hover:text-sky-300 disabled:cursor-not-allowed disabled:text-slate-600"
          >
            Change
          </button>
        </div>
      </div>

      <div className="mb-6 text-center">
        <h1 className="text-xl font-semibold text-white">Sign in to PAC</h1>
        <p className="mt-1 text-sm text-slate-400">Use your LANA workspace credentials.</p>
      </div>

      <label className="mb-4 block">
        <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-400">
          Email
        </span>
        <input
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={busy}
          className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
          placeholder="you@company.com"
          required
        />
      </label>

      <label className="mb-2 block">
        <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-400">
          Password
        </span>
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
          className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
          required
          minLength={8}
        />
      </label>

      {mfaRequired ? (
        <label className="mt-4 mb-2 block">
          <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-400">
            MFA Code
          </span>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={mfaToken}
            onChange={(e) => setMfaToken(e.target.value)}
            disabled={busy}
            className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-center text-lg tracking-widest text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
            placeholder="000000"
            maxLength={6}
            pattern="[0-9]{6}"
            autoFocus
          />
          <span className="mt-1 block text-xs text-slate-500">
            Enter the 6-digit code from your authenticator app.
          </span>
        </label>
      ) : null}

      {message ? (
        <div
          role="alert"
          className="mt-3 rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
        >
          {message}
        </div>
      ) : null}

      <button
        type="submit"
        disabled={busy}
        className="mt-6 w-full rounded-md bg-sky-500 px-3 py-2 text-sm font-semibold text-white transition hover:bg-sky-400 disabled:cursor-not-allowed disabled:bg-slate-700 disabled:text-slate-400"
      >
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
    </form>
  );
}
