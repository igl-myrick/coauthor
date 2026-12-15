import { signedInUserId } from '@coauthor/sync';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { SharePage } from '../share-link/SharePage';
import { tokenFrom } from '../share-link/waiting-link';

// Outside the signed-in layout: a visitor may have no account on this device yet.
export const Route = createFileRoute('/share')({
  beforeLoad: async ({ context, location }) => {
    const { db, waitingLink } = context;
    if (location.hash !== '') {
      // The link in the URL wins over a waiting one, even when part of it is missing. It then
      // leaves the address bar, so going through this guard again can't bring back a used one.
      const arrived = tokenFrom(location.hash);
      if (arrived === null) waitingLink.clear();
      else waitingLink.keep(arrived);
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router's redirect is thrown by design
      throw redirect({ to: '/share', hash: '', replace: true });
    }
    const token = waitingLink.read();
    const userId = await signedInUserId(db);
    if (token !== null && userId === undefined) {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- TanStack Router's redirect is thrown by design
      throw redirect({ to: '/sign-in' });
    }
    return { token, userId };
  },
  component: SharePage,
});
