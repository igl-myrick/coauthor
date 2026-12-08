// The Theme setting and the theme it resolves to (design system spec §3.1).
// public/theme-init.js repeats resolveTheme and the storage format so it can
// run before the app; theme-init.test.ts keeps the two in step.

export const THEME_SETTINGS = ['dark', 'light', 'system'] as const;
export type ThemeSetting = (typeof THEME_SETTINGS)[number];

export type ThemeName = 'coauthor-dark' | 'coauthor-light';

/** Dark is the default for everyone, whatever the operating system says. */
export const DEFAULT_THEME_SETTING: ThemeSetting = 'dark';

export const LIGHT_SCHEME_QUERY = '(prefers-color-scheme: light)';

export function isThemeSetting(value: unknown): value is ThemeSetting {
  return THEME_SETTINGS.some((setting) => setting === value);
}

export function resolveTheme(setting: ThemeSetting, systemPrefersLight: boolean): ThemeName {
  if (setting === 'light' || (setting === 'system' && systemPrefersLight)) {
    return 'coauthor-light';
  }
  return 'coauthor-dark';
}

export function applyTheme(root: HTMLElement, theme: ThemeName): void {
  root.dataset.theme = theme;
}
