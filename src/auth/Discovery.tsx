import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from './useAuth';

interface DiscoveryProps {
  onResolved: () => void;
}

function generateServerUrl(orgId: string): string {
  if (!orgId) return '';
  return `${orgId.trim().toLowerCase()}.lanaai.io`;
}

export default function Discovery({ onResolved }: DiscoveryProps) {
  const { discover, busy, error } = useAuth();

  const [orgId, setOrgId] = useState('');
  const [serverUrl, setServerUrl] = useState('');
  const [isCustomUrl, setIsCustomUrl] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Keep the server URL field in sync with the org id while in default mode.
  useEffect(() => {
    if (!isCustomUrl) {
      setServerUrl(generateServerUrl(orgId));
    }
  }, [orgId, isCustomUrl]);

  function toggleCustomUrl() {
    setLocalError(null);
    if (isCustomUrl) {
      // Switching back to default — regenerate from org id.
      setIsCustomUrl(false);
      setServerUrl(generateServerUrl(orgId));
    } else {
      setIsCustomUrl(true);
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setLocalError(null);

    const trimmedOrg = orgId.trim().toLowerCase();
    const trimmedUrl = serverUrl.trim();

    if (!trimmedOrg) {
      setLocalError('Organization ID is required.');
      return;
    }
    if (!trimmedUrl) {
      setLocalError('Server URL is required.');
      return;
    }

    const result = await discover(trimmedOrg, trimmedUrl);
    if (result.ok) {
      onResolved();
    }
  }

  const message = localError ?? error;

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="mb-6 text-center">
        <h1 className="text-xl font-semibold text-white">Connect to your organization</h1>
        <p className="mt-1 text-sm text-slate-400">
          Provided by your administrator.
        </p>
      </div>

      <label className="mb-4 block">
        <span className="mb-1 block text-xs font-medium uppercase tracking-wide text-slate-400">
          Organization ID
        </span>
        <input
          type="text"
          autoComplete="organization"
          value={orgId}
          onChange={(e) => setOrgId(e.target.value)}
          disabled={busy}
          className="w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
          placeholder="your-organization-id"
          required
        />
      </label>

      <div className="mb-2">
        <div className="mb-1 flex items-center justify-between">
          <span className="block text-xs font-medium uppercase tracking-wide text-slate-400">
            Server URL
          </span>
          <button
            type="button"
            onClick={toggleCustomUrl}
            disabled={busy}
            className="text-xs font-medium text-sky-400 hover:text-sky-300 disabled:cursor-not-allowed disabled:text-slate-600"
          >
            {isCustomUrl ? 'Use default URL' : 'Use custom URL'}
          </button>
        </div>
        <input
          type="text"
          value={serverUrl}
          onChange={(e) => setServerUrl(e.target.value)}
          readOnly={!isCustomUrl}
          disabled={busy}
          className={
            isCustomUrl
              ? 'w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500'
              : 'w-full cursor-default rounded-md border border-slate-800 bg-slate-900 px-3 py-2 text-sm text-slate-300 placeholder:text-slate-600'
          }
          placeholder={
            isCustomUrl ? 'custom-server.example.com or 192.168.1.100:8080' : 'your-org-id.lanaai.io'
          }
          required
        />
        <p className="mt-1 text-xs text-slate-500">
          {isCustomUrl
            ? 'Include http:// or https:// to bypass discovery (e.g., http://127.0.0.1:8080)'
            : 'Auto-generated from Organization ID'}
        </p>
      </div>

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
        {busy ? 'Looking up organization…' : 'Connect'}
      </button>
    </form>
  );
}
