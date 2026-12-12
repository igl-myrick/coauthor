import type { Ref } from 'react';

/** Gives `value` to a ref of either kind, so a component can share its element with a caller. */
export function assignRef<T>(ref: Ref<T> | undefined, value: T | null): void {
  if (typeof ref === 'function') ref(value);
  else if (ref != null) ref.current = value;
}
