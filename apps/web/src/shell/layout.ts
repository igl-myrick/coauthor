import { useCallback, useSyncExternalStore } from 'react';

// The design system's breakpoints (spec §4.5): phone below 768 px, tablet 768–1099 px,
// desktop 1100 px and up. CSS media queries use the same numbers.
export const PHONE_QUERY = '(max-width: 767px)';
export const TABLET_QUERY = '(min-width: 768px) and (max-width: 1099px)';

export type Layout = 'phone' | 'tablet' | 'desktop';

/** Whether `query` matches now; re-renders when that changes. */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => {
        list.removeEventListener('change', onChange);
      };
    },
    [query],
  );
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}

export function useLayout(): Layout {
  const phone = useMediaQuery(PHONE_QUERY);
  const tablet = useMediaQuery(TABLET_QUERY);
  if (phone) return 'phone';
  return tablet ? 'tablet' : 'desktop';
}
