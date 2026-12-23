import { render, screen } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { expect, test } from 'vitest';
import { FullPageState } from './FullPageState';

test('focus is on the heading as soon as it takes a document’s place', () => {
  let focused: Element | null = null;
  function Page() {
    // Runs once the state is on the page, before any effect that comes later.
    useLayoutEffect(() => {
      focused = document.activeElement;
    }, []);
    return (
      <FullPageState icon={null} heading="Document deleted" line="It is gone." action={null} />
    );
  }
  render(<Page />);
  expect(focused).toBe(screen.getByRole('heading', { name: 'Document deleted' }));
});
