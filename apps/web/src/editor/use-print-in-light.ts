import { useEffect } from 'react';
import { applyTheme, type ThemeName } from '../theme/theme';

/**
 * While the document is open, printing (from the menu or the browser's own Print) uses the
 * light theme, since paper is white (design system §3.8), and the theme comes back afterwards.
 */
export function usePrintInLight(): void {
  useEffect(() => {
    const root = document.documentElement;
    let before: string | undefined;
    const onBefore = () => {
      before = root.dataset.theme;
      applyTheme(root, 'coauthor-light');
    };
    const onAfter = () => {
      if (before !== undefined) applyTheme(root, before as ThemeName);
      before = undefined;
    };
    window.addEventListener('beforeprint', onBefore);
    window.addEventListener('afterprint', onAfter);
    return () => {
      window.removeEventListener('beforeprint', onBefore);
      window.removeEventListener('afterprint', onAfter);
      onAfter();
    };
  }, []);
}
