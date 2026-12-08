import { createFileRoute } from '@tanstack/react-router';
import { SignOutButton } from '../../auth/SignOutButton';

export const Route = createFileRoute('/_signed-in/')({
  component: Home,
});

// Placeholder until the app shell (task 2.1) replaces it; sign-out moves to its account menu.
function Home() {
  return (
    <main>
      <h1>coauthor</h1>
      <SignOutButton />
    </main>
  );
}
