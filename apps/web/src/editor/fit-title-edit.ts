import { limitTitle, MAX_TITLE_LENGTH } from '@coauthor/shared';

/**
 * An edit of the title, `before` → `next`, kept within the title limit the way a text field's
 * own limit would: what was typed or pasted is cut to the room left, and the rest of the title
 * stays. `caret` is where the cursor belongs when anything was cut, otherwise `null`.
 */
export function fitTitleEdit(
  before: string,
  next: string,
): { value: string; caret: number | null } {
  if (limitTitle(next) === next) return { value: next, caret: null };
  // Compared by code point, so a cut never lands inside an emoji's surrogate pair.
  const old = Array.from(before);
  const now = Array.from(next);
  let start = 0;
  while (start < old.length && start < now.length && old[start] === now[start]) start++;
  let end = 0;
  while (
    end < old.length - start &&
    end < now.length - start &&
    old[old.length - 1 - end] === now[now.length - 1 - end]
  )
    end++;
  const room = MAX_TITLE_LENGTH - start - end;
  // `before` was already over the limit (it never is from the row): fall back to a plain cut.
  if (room < 0) return { value: limitTitle(next), caret: null };
  const head = now.slice(0, start).join('');
  const inserted = limitTitle(now.slice(start, now.length - end).join(''), room);
  return {
    value: head + inserted + now.slice(now.length - end).join(''),
    caret: head.length + inserted.length,
  };
}
