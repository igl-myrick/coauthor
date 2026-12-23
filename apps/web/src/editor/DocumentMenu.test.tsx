import { fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { CopyAvailability, ExportAvailability } from './document-rules';
import { DocumentMenu } from './DocumentMenu';

function renderMenu(
  availability: CopyAvailability,
  onCopy = vi.fn(),
  exporting: ExportAvailability = { kind: 'hidden' },
) {
  const onExport = vi.fn();
  const onPrint = vi.fn();
  render(
    <DocumentMenu
      title="Plan"
      availability={availability}
      onCopy={onCopy}
      exportAvailability={exporting}
      onExport={onExport}
      onPrint={onPrint}
    />,
  );
  return onCopy;
}

function renderExport(availability: CopyAvailability, exporting: ExportAvailability) {
  const onExport = vi.fn();
  const onPrint = vi.fn();
  render(
    <DocumentMenu
      title="Plan"
      availability={availability}
      onCopy={vi.fn()}
      exportAvailability={exporting}
      onExport={onExport}
      onPrint={onPrint}
    />,
  );
  return { onExport, onPrint };
}

const open = () => {
  fireEvent.click(screen.getByRole('button', { name: 'More actions for "Plan"' }));
};

test('Make a copy copies', () => {
  const onCopy = renderMenu({ kind: 'ready' });
  open();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Make a copy' }));
  expect(onCopy).toHaveBeenCalledTimes(1);
});

test('an untitled document is named so', () => {
  render(
    <DocumentMenu
      title=""
      availability={{ kind: 'ready' }}
      onCopy={vi.fn()}
      exportAvailability={{ kind: 'hidden' }}
      onExport={vi.fn()}
      onPrint={vi.fn()}
    />,
  );
  expect(
    screen.getByRole('button', { name: 'More actions for "Untitled document"' }),
  ).toBeDefined();
});

test('a blocked copy is disabled, with the reason as its description', () => {
  const onCopy = renderMenu({ kind: 'blocked', reason: 'The owner has turned off copying' });
  open();
  const item = screen.getByRole('menuitem', { name: 'Make a copy' });
  expect(item.getAttribute('aria-disabled')).toBe('true');
  const describedBy = item.getAttribute('aria-describedby');
  expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(
    'The owner has turned off copying',
  );
  fireEvent.click(item);
  expect(onCopy).not.toHaveBeenCalled();
});

test('while copying, the item says so and is disabled', () => {
  renderMenu({ kind: 'busy' });
  open();
  expect(
    screen.getByRole('menuitem', { name: 'Making a copy…' }).getAttribute('aria-disabled'),
  ).toBe('true');
});

test('hidden: no menu at all', () => {
  renderMenu({ kind: 'hidden' });
  expect(screen.queryByRole('button', { name: 'More actions for "Plan"' })).toBeNull();
});

test('shows Export and Print after Make a copy', () => {
  renderExport({ kind: 'ready' }, { kind: 'ready' });
  open();
  const items = screen.getAllByRole('menuitem').map((item) => item.textContent);
  const copy = items.findIndex((label) => label?.startsWith('Make a copy'));
  expect(items.slice(copy + 1).map((label) => label?.trim())).toEqual([
    'Export as HTML',
    'Print or save as PDF',
  ]);
  expect(screen.getByRole('group', { name: 'Export' })).toBeDefined();
});

test('shows only export when Make a copy is hidden', () => {
  renderExport({ kind: 'hidden' }, { kind: 'ready' });
  open();
  expect(screen.queryByRole('menuitem', { name: 'Make a copy' })).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Export as HTML' })).toBeDefined();
});

test('renders nothing when both are hidden', () => {
  renderExport({ kind: 'hidden' }, { kind: 'hidden' });
  expect(screen.queryByRole('button', { name: 'More actions for "Plan"' })).toBeNull();
});

test('disabled export says why', () => {
  const { onExport, onPrint } = renderExport({ kind: 'hidden' }, { kind: 'blocked' });
  open();
  const reasons = (name: string) => {
    const item = screen.getByRole('menuitem', { name });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    const describedBy = item.getAttribute('aria-describedby');
    fireEvent.click(item);
    return describedBy && document.getElementById(describedBy)?.textContent;
  };
  expect(reasons('Export as HTML')).toBe('Update the app to export');
  expect(reasons('Print or save as PDF')).toBe('Update the app to print');
  expect(onExport).not.toHaveBeenCalled();
  expect(onPrint).not.toHaveBeenCalled();
});

test('Export as HTML exports and Print prints', () => {
  const { onExport, onPrint } = renderExport({ kind: 'hidden' }, { kind: 'ready' });
  open();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Export as HTML' }));
  expect(onExport).toHaveBeenCalledTimes(1);
  open();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Print or save as PDF' }));
  expect(onPrint).toHaveBeenCalledTimes(1);
});

test('the icon-only button has a tooltip in the words of its name', () => {
  renderMenu({ kind: 'ready' });
  expect(screen.getByTitle('More actions for "Plan"').getAttribute('aria-label')).toBe(
    'More actions for "Plan"',
  );
});
