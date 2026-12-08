// jsdom has no matchMedia. This stand-in answers the light-scheme query from a
// flag the test controls and fires change events when the flag flips.
export function installMatchMedia(initiallyLight: boolean) {
  let light = initiallyLight;
  const listeners = new Set<() => void>();

  window.matchMedia = (query: string) =>
    ({
      get matches() {
        return query === '(prefers-color-scheme: light)' && light;
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener);
      },
    }) as unknown as MediaQueryList;

  return {
    setLight(value: boolean) {
      light = value;
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}
