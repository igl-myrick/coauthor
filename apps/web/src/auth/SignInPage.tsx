import type { Provider } from '@supabase/supabase-js';
import { useRouteContext, useSearch } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useSignInProblem } from './sign-in-problem';
import { SignInProblemAlert } from './SignInProblemAlert';
import './SignInPage.css';

// Email and password sign-in exists for local development and tests only (slice plan 1.8).
// In a production build `import.meta.env.DEV` is `false`, so the import below is dead code
// and its chunk is never emitted; production-build.test.ts proves it.
const DevEmailSignIn = import.meta.env.DEV
  ? lazy(() => import('./DevEmailSignIn').then((module) => ({ default: module.DevEmailSignIn })))
  : null;

const PROVIDERS: { provider: Provider; label: string; className: string }[] = [
  { provider: 'google', label: 'Google', className: 'btn btn-primary width-100' },
  { provider: 'github', label: 'GitHub', className: 'btn btn-secondary width-100' },
];

/** The signed-out shell (design system spec §4.1). */
export function SignInPage() {
  const { supabase, waitingLink } = useRouteContext({ from: '__root__' });
  const search = useSearch({ from: '/sign-in' });
  const [starting, setStarting] = useState<Provider | null>(null);
  const [error, setError] = useState<string | null>(
    search.error_description === undefined
      ? null
      : `Sign-in didn't finish: ${search.error_description}`,
  );
  // Back from the provider with a code: the Supabase client exchanges it on load, and the
  // signed-in user's routes open once the local database is theirs.
  const [finishing, setFinishing] = useState(search.code !== undefined);
  // A session that came back but couldn't open the app ends the wait too.
  const { problem, clear: clearProblem } = useSignInProblem();

  useEffect(() => {
    if (search.code === undefined) return;
    let cancelled = false;
    void supabase.auth.getSession().then(({ data }) => {
      if (cancelled || data.session !== null) return;
      setFinishing(false);
      setError("Sign-in didn't finish. Try again.");
    });
    return () => {
      cancelled = true;
    };
  }, [search.code, supabase]);

  const continueWith = async (provider: Provider, label: string) => {
    setError(null);
    clearProblem();
    setStarting(provider);
    const { error: oauthError } = await supabase.auth.signInWithOAuth({
      provider,
      options: {
        redirectTo: `${window.location.origin}/sign-in`,
        // They signed out to use another account: otherwise Google can sign them straight
        // back in to the one they left.
        ...(provider === 'google' && waitingLink.asksForAccount()
          ? { queryParams: { prompt: 'select_account' } }
          : {}),
      },
    });
    if (oauthError) {
      setStarting(null);
      setError(`Couldn't start signing in with ${label}. Check your connection and try again.`);
    }
  };

  return (
    <main className="sign-in">
      <section className="sign-in-card" aria-labelledby="sign-in-title">
        <h1 id="sign-in-title">coauthor</h1>
        {finishing && problem === null ? (
          <p role="status">Signing you in…</p>
        ) : (
          <>
            <p className="text-secondary">
              {waitingLink.read() === null
                ? 'Sign in to open your documents.'
                : 'Sign in to open the shared document.'}
            </p>
            <div className="sign-in-actions">
              {PROVIDERS.map(({ provider, label, className }) => (
                <button
                  key={provider}
                  type="button"
                  className={className}
                  disabled={starting !== null}
                  onClick={() => {
                    void continueWith(provider, label);
                  }}
                >
                  Continue with {label}
                </button>
              ))}
            </div>
            <SignInProblemAlert />
            {error !== null && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            {DevEmailSignIn !== null && (
              <Suspense fallback={null}>
                <DevEmailSignIn />
              </Suspense>
            )}
          </>
        )}
      </section>
    </main>
  );
}
