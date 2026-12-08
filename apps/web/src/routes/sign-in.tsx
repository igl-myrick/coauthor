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
  beforeLoad: async ({ context }) => {
    if ((await signedInUserId(context.db)) !== undefined) {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router's redirect is thrown by design
      throw redirect({ to: '/' });
    }
  },
  component: SignInPage,
});
