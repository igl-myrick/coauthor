import { signInProblemMessage, useSignInProblem } from './sign-in-problem';

/** Says why the last sign-in didn't open the app, with a way to dismiss it. */
export function SignInProblemAlert() {
  const { problem, clear } = useSignInProblem();
  if (problem === null) return null;
  return (
    <div role="alert">
      <p className="error">{signInProblemMessage(problem)}</p>
      <button type="button" className="btn btn-ghost" onClick={clear}>
        Dismiss
      </button>
    </div>
  );
}
