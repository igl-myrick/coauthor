import { afterAll, beforeAll } from 'vitest';
import { builtinEnvironments } from 'vitest/runtime';

/**
 * Editors need a DOM, but the test kit, the network and the storage need Node's own classes: so
 * a DOM whose globals are added to Node's, and replace none. For live tests, which run in Node.
 */
export function addDomToNode(): void {
  let removeDom: () => unknown;
  beforeAll(async () => {
    const ofNode = Object.getOwnPropertyDescriptors(globalThis);
    const environment = await builtinEnvironments.jsdom.setup(globalThis, {});
    removeDom = () => environment.teardown(globalThis);
    for (const [name, property] of Object.entries(ofNode)) {
      if (property.configurable === true) Object.defineProperty(globalThis, name, property);
    }
    // Which jsdom lacks, and the read-only caret wants.
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });
  afterAll(() => removeDom());
}
