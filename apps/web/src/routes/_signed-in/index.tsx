import { createFileRoute } from '@tanstack/react-router';

export const Route = createFileRoute('/_signed-in/')({
  component: AllDocuments,
});

// The All documents list (task 2.2) is built here.
function AllDocuments() {
  return <h1>All documents</h1>;
}
