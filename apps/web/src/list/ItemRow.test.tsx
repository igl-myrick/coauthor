import { render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { installMatchMedia } from '../test/match-media';
import { ItemRow } from './ItemRow';

function renderRow(badge?: string) {
  render(
    <ul>
      <ItemRow
        icon={<span aria-hidden>icon</span>}
        link={
          <a href="/x" className="item-row-link">
            Plan
          </a>
        }
        owner="You"
        lastEdited="Dec 4"
        badge={badge === undefined ? undefined : <span>{badge}</span>}
      />
    </ul>,
  );
  return screen.getByRole('listitem');
}

test('shows the title link, owner and last edited', () => {
  const row = renderRow();
  expect(screen.getByRole('link', { name: 'Plan' })).toBeTruthy();
  expect(row.textContent).toContain('Owner: You');
  expect(row.textContent).toContain('Last edited: Dec 4');
});

test('shows the badge slot', () => {
  const row = renderRow('2 changes waiting');
  expect(row.textContent).toContain('2 changes waiting');
});

test('is two lines on phones', () => {
  installMatchMedia(false, 375);
  const row = renderRow();
  expect(row.dataset.layout).toBe('phone');
  expect(row.textContent).toContain('You · ');
  expect(row.textContent).toMatch(/You · Last edited: Dec 4/);
});

test('is one line on wider screens', () => {
  installMatchMedia(false, 1280);
  const row = renderRow();
  expect(row.dataset.layout).toBe('wide');
  expect(row.textContent).not.toContain('·');
});
