// jsdom lays nothing out, so it has no ResizeObserver, which the read-only caret uses: one that
// never reports. Tests without a DOM never look for it.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
