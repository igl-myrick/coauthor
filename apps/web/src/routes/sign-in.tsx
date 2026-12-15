import { signedInUserId } from '@coauthor/sync';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { SignInPage } from '../auth/SignInPage';

/** What an OAuth provider sends back to this route (PKCE). */
type SignInSearch = { code?: string; error_description?: string };

const optionalString = (value: unknown) => (typeof value === 'string' ? value : undefined);

export const Route = createFileRoute('/sign-in')({
  validateSearch: (search: Record<string, unknown>): SignInSearch => {
    const code = optionalString(search.code);
    const errorDescription = optionalString(search.error_description);
    return {
      ...(code === undefined ? {} : { code }),
      ...(errorDescription === undefined ? {} : { error_description: errorDescription }),
    };
  },
  // A signed-in user is sent home, unless their session ended (they are signing in again)
  // or the provider just sent them back here; once the session is theirs, they go home, or to
  // the share link that brought them here.
  beforeLoad: async ({ context, search }) => {
    if ((await signedInUserId(context.db)) === undefined) return;
    const { hasSession } = context.sessionStatus.getState();
    const returning = search.code !== undefined || search.error_description !== undefined;
    if (hasSession === true || (hasSession === null && !returning)) {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router's redirect is thrown by design
      throw redirect({ to: context.waitingLink.read() === null ? '/' : '/share' });
    }
  },
  component: SignInPage,
});
