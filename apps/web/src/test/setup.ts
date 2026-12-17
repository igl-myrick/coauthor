import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { installMatchMedia } from './match-media';

// jsdom has no scrollTo, and the router calls it on every navigation.
window.scrollTo = () => {};

// jsdom 31 has <dialog> but neither showModal nor close: a minimal stand-in that toggles
// `open` and fires `close`, as a browser does.
if (typeof HTMLDialogElement.prototype.showModal !== 'function') {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

// jsdom lays nothing out, so it has no ResizeObserver either: one that never reports.
window.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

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
