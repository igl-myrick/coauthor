import { useRouteContext } from '@tanstack/react-router';
import { createStore, useStore, type StoreApi } from 'zustand';

/** Why a sign-in that reached Supabase did not open the app. */
export type SignInProblem =
  /** Another account's changes on this device are unsynced, so this sign-in was undone. */
  | { kind: 'unsynced-changes'; count: number }
  /** The local database could not be made this user's. */
  | { kind: 'failed' };

export type SignInProblemState = { problem: SignInProblem | null };

/**
 * The last sign-in problem, until the next sign-in attempt or a dismissal. Ephemeral UI
 * state: written by the auth session (outside React), read by the screens.
 */
export type SignInProblemStore = StoreApi<SignInProblemState>;

export function createSignInProblemStore(): SignInProblemStore {
  return createStore<SignInProblemState>()(() => ({ problem: null }));
}

export function signInProblemMessage(problem: SignInProblem): string {
  if (problem.kind === 'failed') return "Sign-in didn't finish. Try again.";
  const changes = problem.count === 1 ? '1 change' : `${problem.count} changes`;
  return `The other account wasn't signed in: ${changes} from the account already on this device haven't synced yet.`;
}

export function useSignInProblem(): {
  problem: SignInProblem | null;
  clear: () => void;
} {
  const { signInProblems } = useRouteContext({ from: '__root__' });
  const problem = useStore(signInProblems, (state) => state.problem);
  return {
    problem,
    clear: () => {
      signInProblems.setState({ problem: null });
    },
  };
}
