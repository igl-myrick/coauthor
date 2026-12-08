import { signedInUserId } from '@coauthor/sync';
import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';
import { SignInAgainNotice } from '../auth/SignInAgainNotice';
import { SignInProblemAlert } from '../auth/SignInProblemAlert';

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
  component: SignedInLayout,
});

// A sign-in can fail while another user is signed in here (spec §5), so its problem shows
// on the signed-in screens too, as does a session that ended. The app shell (task 2.1) gives it a proper place.
function SignedInLayout() {
  return (
    <>
      <SignInProblemAlert />
      <SignInAgainNotice />
      <Outlet />
    </>
  );
}
