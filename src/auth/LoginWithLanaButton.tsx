// Task #15 — "Login with Lana" secondary action.
//
// This button piggybacks on a running lana-ai-client session to obtain a
// companion token without the user typing credentials. It is intentionally
// styled as a SECONDARY action (lighter background, subtle border, smaller
// type) so it does not compete with the primary CTA inside the form card.
//
// Rendered OUTSIDE the form card by LoginScreen so it appears on both Step 1
// (Discovery) and Step 2 (SignInForm). The button is disabled when the
// loopback bridge isn't responding; the AuthProvider polls availability on
// mount and every 30s.

import { useCallback, useState } from 'react';
import { useAuth } from './useAuth';

export default function LoginWithLanaButton() {
  const { lanaBridgeAvailable, loginWithLana, busy } = useAuth();
  const [pending, setPending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const disabled = !lanaBridgeAvailable || pending || busy;
  const tooltip = lanaBridgeAvailable ? undefined : "Lana Client isn't running";

  const handleClick = useCallback(async () => {
    if (disabled) return;
    setErrorMessage(null);
    setPending(true);
    try {
      const result = await loginWithLana();
      if (!result.ok) {
        setErrorMessage(result.message ?? "Couldn't reach Lana Client");
      }
      // On success the AuthProvider transitions to 'authenticated'; the
      // LoginScreen effect navigates away, so we don't need to do anything
      // else here.
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Couldn't reach Lana Client";
      setErrorMessage(msg);
    } finally {
      setPending(false);
    }
  }, [disabled, loginWithLana]);

  return (
    <div className="mt-4 flex flex-col items-center">
      <button
        type="button"
        onClick={() => {
          void handleClick();
        }}
        disabled={disabled}
        title={tooltip}
        aria-disabled={disabled}
        className="mx-auto flex items-center gap-2 rounded-md border border-border-strong bg-surface-elevated px-4 py-2 text-sm text-fg transition hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
      >
        <span
          aria-hidden="true"
          className={
            'inline-block h-2 w-2 rounded-full ' +
            (lanaBridgeAvailable ? 'bg-success' : 'bg-fg-subtle')
          }
        />
        <span>{pending ? 'Connecting to Lana Client…' : 'Login with Lana'}</span>
      </button>
      {errorMessage ? (
        <div
          role="alert"
          className="mt-2 max-w-xs rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-center text-xs text-danger"
        >
          {errorMessage}
        </div>
      ) : null}
    </div>
  );
}
