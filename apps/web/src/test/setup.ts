import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { installMatchMedia } from './match-media';

// How long `findBy…` and `waitFor` wait: 1 second by default, which a file's first render can
// pass on a busy computer (926 ms in a full run). Only a failing test waits this long, and it
// stays under Vitest's 5-second limit for a test, so the failure still says what was missing.
configure({ asyncUtilTimeout: 3000 });

// fake-indexeddb copies what it stores with Node's structuredClone, whose typed arrays belong to
// Node's realm, not jsdom's. Dexie's cache then fails to recognize them and copies each into an
// object that only looks like a Uint8Array, which Yjs can't read: y-dexie loading a saved update
// threw. Clones come back in this realm's typed arrays, as in a browser.
const nodeClone = globalThis.structuredClone;
globalThis.structuredClone = <T>(value: T, options?: StructuredSerializeOptions): T =>
  inThisRealm(nodeClone(value, options));

function inThisRealm<T>(value: T): T {
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    const name = Object.prototype.toString.call(value).slice(8, -1);
    const Here = (globalThis as unknown as Record<string, unknown>)[name];
    if (typeof Here === 'function' && !(value instanceof Here)) {
      // A typed array's constructor copies another's elements.
      return new (Here as new (from: ArrayBufferView) => T)(value);
    }
    return value;
  }
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    items.forEach((item, index) => {
      items[index] = inThisRealm(item);
    });
  } else if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    for (const [key, item] of Object.entries(value)) {
      (value as Record<string, unknown>)[key] = inThisRealm(item);
    }
  }
  return value;
}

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
