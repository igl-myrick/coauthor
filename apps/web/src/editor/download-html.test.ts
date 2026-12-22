import { afterEach, expect, test, vi } from 'vitest';
import { downloadHtml } from './download-html';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('keeps the file until the download has started, then lets it go', () => {
  vi.useFakeTimers();
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:file');
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
  const clicked: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push(`${this.download} ${this.href}`);
  });

  downloadHtml('<!doctype html>', 'Notes.html');

  expect(create).toHaveBeenCalledOnce();
  expect(clicked).toEqual(['Notes.html blob:file']);
  // Safari cancels a download whose file is let go in the same task as the click.
  expect(revoke).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(revoke).toHaveBeenCalledWith('blob:file');
  expect(document.querySelector('a[download]')).toBeNull();
});
