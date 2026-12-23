import { render, screen } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { expect, test } from 'vitest';
import { NewShareLink } from './NewShareLink';

test('focus is on "Copy link" as soon as the new link shows', () => {
  let focused: Element | null = null;
  function Page() {
    // Runs once the link is on the page, before any effect that comes later.
    useLayoutEffect(() => {
      focused = document.activeElement;
    }, []);
    return (
      <NewShareLink
        url="https://example.test/s/abc"
        announce={() => undefined}
        onDone={() => undefined}
      />
    );
  }
  render(<Page />);
  expect(focused).toBe(screen.getByRole('button', { name: 'Copy link' }));
});
