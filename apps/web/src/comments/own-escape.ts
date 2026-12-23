import type { KeyboardEvent } from 'react';

/**
 * Whether this is an Escape for the element that hears it: not one something inside has used (a
 * menu closing), nor one for a dialog open inside it, which the browser closes only if nothing
 * prevents the key.
 */
export function isOwnEscape(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  const { target, currentTarget } = event;
  return (
    !(target instanceof Element) || target.closest('dialog') === currentTarget.closest('dialog')
  );
}
