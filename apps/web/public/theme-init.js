// Applies the stored Theme setting to <html> before the app renders, so there
// is no flash of the wrong theme (design system spec §3.1). A separate file,
// not an inline script, so the desktop CSP can allow scripts from the app only.
// Mirrors resolveTheme in src/theme/theme.ts and the storage format of
// src/preferences-store.ts; src/theme/theme-init.test.ts checks they agree.
(function () {
  var theme = 'coauthor-dark';
  try {
    var stored = JSON.parse(window.localStorage.getItem('coauthor:preferences') || 'null');
    var setting = stored && stored.state ? stored.state.theme : undefined;
    if (
      setting === 'light' ||
      (setting === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches)
    ) {
      theme = 'coauthor-light';
    }
  } catch {
    // Unreadable storage or preference: keep the default, dark.
  }
  document.documentElement.setAttribute('data-theme', theme);
})();
