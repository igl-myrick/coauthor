import { useEffect, useState } from 'react';

/** How much of the window's bottom the visual viewport doesn't cover: the on-screen keyboard. */
function inset(): number {
  const viewport = window.visualViewport;
  if (viewport == null) return 0;
  return Math.max(0, window.innerHeight - (viewport.offsetTop + viewport.height));
}

/**
 * The height the on-screen keyboard covers at the bottom of the window, kept current through
 * the `visualViewport` API (design system §4.5); 0 where the browser has no visual viewport.
 */
export function useKeyboardInset(): number {
  const [value, setValue] = useState(inset);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (viewport == null) return;
    const update = () => {
      setValue(inset());
    };
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
  return value;
}
