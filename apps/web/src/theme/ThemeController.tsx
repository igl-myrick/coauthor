import { useEffect } from 'react';
import { usePreferences } from '../preferences-store';
import { applyTheme, LIGHT_SCHEME_QUERY, resolveTheme } from './theme';

// Keeps <html data-theme> in step with the Theme setting once the app runs,
// and follows the system scheme live under Match system. Before the app runs,
// public/theme-init.js sets it.
export function ThemeController() {
  const setting = usePreferences((state) => state.theme);

  useEffect(() => {
    const root = document.documentElement;
    if (setting !== 'system') {
      applyTheme(root, resolveTheme(setting, false));
      return;
    }
    const query = window.matchMedia(LIGHT_SCHEME_QUERY);
    const update = () => {
      applyTheme(root, resolveTheme('system', query.matches));
    };
    update();
    query.addEventListener('change', update);
    return () => {
      query.removeEventListener('change', update);
    };
  }, [setting]);

  return null;
}
