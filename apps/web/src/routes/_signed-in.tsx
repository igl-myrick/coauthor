import { signedInUserId } from '@coauthor/sync';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { AppShell } from '../shell/AppShell';

// Every route under this layout needs a signed-in user. "Signed in" is the local database's
// user, not a live Supabase session, so the app opens offline and with an expired token.
export const Route = createFileRoute('/_signed-in')({
  beforeLoad: async ({ context }) => {
    const userId = await signedInUserId(context.db);
    if (userId === undefined) {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router's redirect is thrown by design
      throw redirect({ to: '/sign-in' });
    }
    return { userId };
  },
  component: AppShell,
});
