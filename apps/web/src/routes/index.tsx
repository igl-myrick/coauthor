import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/')({
  component: Home,
});

// Placeholder until the app shell (task 2.1) replaces it.
function Home() {
  return (
    <main>
      <h1>coauthor</h1>
    </main>
  );
}
