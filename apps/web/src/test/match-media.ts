// jsdom has no matchMedia. This stand-in answers the light-scheme query and
// width queries ("(min-width: Npx)", "(max-width: Npx)", joined by "and") from
// values the test controls, and fires change events when they change.
export function installMatchMedia(initiallyLight: boolean, initialWidth = 1280) {
  let light = initiallyLight;
  let width = initialWidth;
  const listeners = new Set<() => void>();

  const matches = (query: string): boolean => {
    if (query === '(prefers-color-scheme: light)') return light;
    const parts = query.split(' and ').map((part) => /^\((min|max)-width: (\d+)px\)$/.exec(part));
    if (parts.length === 0 || parts.some((part) => part === null)) return false;
    return parts.every((part) => {
      const [, bound, px] = part ?? [];
      return bound === 'min' ? width >= Number(px) : width <= Number(px);
    });
  };

  window.matchMedia = (query: string) =>
    ({
      get matches() {
        return matches(query);
      },
      media: query,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener);
      },
    }) as unknown as MediaQueryList;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  return {
    setLight(value: boolean) {
      light = value;
      notify();
    },
    setWidth(px: number) {
      width = px;
      notify();
    },
    listenerCount: () => listeners.size,
  };
}
