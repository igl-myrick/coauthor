import { useRouteContext } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useSignInProblem } from './sign-in-problem';

// Local development and tests only (slice plan 1.8). Email sign-in is enabled only in local
// Supabase's config, and this file is loaded only when `import.meta.env.DEV` is true, so a
// production build has no such path (production-build.test.ts).
export function DevEmailSignIn() {
  const { supabase } = useRouteContext({ from: '__root__' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const { clear: clearProblem } = useSignInProblem();

  const submit = async (mode: 'sign-in' | 'create') => {
    setError(null);
    clearProblem();
    setPending(true);
    const credentials = { email, password };
    const { error: authError } =
      mode === 'sign-in'
        ? await supabase.auth.signInWithPassword(credentials)
        : await supabase.auth.signUp(credentials);
    setPending(false);
    if (authError) setError(authError.message);
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit('sign-in');
  };

  return (
    <form className="form" data-dev-email-sign-in onSubmit={onSubmit}>
      <p className="sign-in-divider">Local development only</p>
      <label>
        Email
        <input
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
          }}
        />
      </label>
      <label>
        Password
        <input
          type="password"
          autoComplete="current-password"
          required
          minLength={6}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
          }}
        />
      </label>
      {error !== null && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="sign-in-actions">
        <button type="submit" className="btn btn-secondary width-100" disabled={pending}>
          Sign in with email
        </button>
        <button
          type="button"
          className="btn btn-ghost width-100"
          disabled={pending}
          onClick={(event) => {
            if (event.currentTarget.form?.reportValidity() === true) void submit('create');
          }}
        >
          Create a local account
        </button>
      </div>
    </form>
  );
}
