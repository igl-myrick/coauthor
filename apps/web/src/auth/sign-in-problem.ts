import { useRouteContext } from '@tanstack/react-router';
import { createStore, useStore, type StoreApi } from 'zustand';

/** Why a sign-in that reached Supabase did not open the app. */
export type SignInProblem =
  /**
   * `count` documents of the account already on this device may have unsaved changes (not
   * uploaded, or set aside from refused edits), so this sign-in was undone.
   */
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
  // No titles: someone else may be reading.
  const documents = problem.count === 1 ? '1 document' : `${problem.count} documents`;
  return `The other account wasn't signed in: ${documents} from the account already on this device may have unsaved changes. Sign out of that account first.`;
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
