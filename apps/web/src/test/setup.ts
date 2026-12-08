import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { installMatchMedia } from './match-media';

// jsdom has no scrollTo, and the router calls it on every navigation.
window.scrollTo = () => {};

// jsdom has no matchMedia, and the app shell reads the layout from it: a dark desktop
// unless a test installs its own.
beforeEach(() => {
  installMatchMedia(false);
});

// Vitest runs without globals, so React Testing Library cannot register its
// own cleanup; unmount rendered trees after each test here. Preferences
// persist to localStorage, so clear it too.
afterEach(() => {
  cleanup();
  localStorage.clear();
});
