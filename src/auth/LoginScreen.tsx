import { useCallback, useEffect } from 'react';
import { useLocation, useNavigate, type Location } from 'react-router-dom';
import { useAuth } from './useAuth';
import Discovery from './Discovery';
import SignInForm from './SignInForm';
import LoginWithLanaButton from './LoginWithLanaButton';

interface LocationState {
  from?: { pathname?: string };
}

export default function LoginScreen() {
  const { status, server, clearServer } = useAuth();
  const navigate = useNavigate();
  const location = useLocation() as Location & { state?: LocationState };

  const goToDestination = useCallback(() => {
    const dest = location.state?.from?.pathname ?? '/recordings';
    navigate(dest, { replace: true });
  }, [location.state, navigate]);

  const handleChangeOrg = useCallback(() => {
    void clearServer();
  }, [clearServer]);

  // If we land on /login already authenticated (e.g., user typed the URL or
  // the AuthProvider hydrated a saved token), bounce out to the destination.
  useEffect(() => {
    if (status === 'authenticated') {
      goToDestination();
    }
  }, [status, goToDestination]);

  // While the AuthProvider hydrates we mirror RequireAuth's neutral splash so
  // we don't flash Step 1 just to swap to Step 2 a frame later.
  if (status === 'unknown') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-sm text-slate-500">
        Loading…
      </div>
    );
  }

  // Step 2 only renders when there's a saved server. Otherwise show Step 1.
  const showStep2 = server !== null;

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4">
      <div className="w-full max-w-sm">
        <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-8 shadow-xl backdrop-blur">
          {showStep2 && server ? (
            <SignInForm
              server={server}
              onAuthenticated={goToDestination}
              onChangeOrg={handleChangeOrg}
            />
          ) : (
            <Discovery onResolved={() => { /* AuthProvider state flips to Step 2 automatically */ }} />
          )}
        </div>
        {/*
         * Task #15 — secondary "Login with Lana" action lives OUTSIDE the form
         * card so it appears on both Step 1 (Discovery) and Step 2 (SignInForm)
         * without either step having to know about it.
         */}
        <LoginWithLanaButton />
      </div>
    </div>
  );
}
