// Other people's carets and selections on the page (presence design, 4.1b), drawn by
// `yCursorPlugin` from a presence source the app supplies. The source, not the provider's
// awareness, so the plugin binds once even though the app recreates providers. Adds no node,
// mark or attribute: not a schema change.

import { Extension, type Editor } from '@tiptap/core';
import { setMeta, yCursorPlugin, yCursorPluginKey } from '@tiptap/y-tiptap';
import type { PresetColor } from './colors';

type State = Record<string, unknown>;

/** What the cursor plugin reads presence from: the app's presence handle fits it. */
export type PresenceSource = {
  /** This device's own presence client ID, never drawn; it may change. */
  readonly clientId: number;
  getStates(): ReadonlyMap<number, State>;
  getLocalState(): State | null;
  setLocalState(state: State | null): void;
  setLocalStateField(field: string, value: unknown): void;
  subscribe(listener: () => void): () => void;
};

/** Who a caret belongs to, as the app knows them. */
export type CursorPerson = { name: string; color: PresetColor };

export type PresenceCursorsOptions = {
  source: PresenceSource;
  /** Whoever is at this device: carets of their other tabs and devices aren't drawn. */
  ownUserId: string | null;
  /** The person behind a server-stamped user ID. */
  describe: (userId: string) => CursorPerson;
};

type Awareness = Parameters<typeof yCursorPlugin>[0];
type ChangeHandler = (...args: unknown[]) => void;

function userIdOf(state: State): string | null {
  const user = state.user;
  if (typeof user !== 'object' || user === null) return null;
  const id = (user as State).id;
  return typeof id === 'string' ? id : null;
}

/** The part of an awareness the plugin uses, backed by the source. */
function awarenessFor(source: PresenceSource): Awareness {
  const unsubscribes = new Map<ChangeHandler, () => void>();
  const adapter = {
    get clientID() {
      return source.clientId;
    },
    getStates: () => source.getStates(),
    getLocalState: () => source.getLocalState(),
    setLocalState: (state: State | null) => {
      source.setLocalState(state);
    },
    setLocalStateField: (field: string, value: unknown) => {
      source.setLocalStateField(field, value);
    },
    on(event: string, handler: ChangeHandler) {
      if (event !== 'change' || unsubscribes.has(handler)) return;
      unsubscribes.set(
        handler,
        source.subscribe(() => {
          handler({ added: [], updated: [], removed: [] }, 'presence');
        }),
      );
    },
    off(event: string, handler: ChangeHandler) {
      if (event !== 'change') return;
      unsubscribes.get(handler)?.();
      unsubscribes.delete(handler);
    },
  };
  // Typed for `y-protocols`' Awareness, of which the plugin calls only these members.
  return adapter as unknown as Awareness;
}

export const PresenceCursors = Extension.create<PresenceCursorsOptions>({
  name: 'presenceCursors',

  addProseMirrorPlugins() {
    const { source, ownUserId, describe } = this.options;
    return [
      yCursorPlugin(awarenessFor(source), {
        // The source's own ID, not the doc's: the app may move it off the doc's.
        awarenessStateFilter: (_docClientId, clientId, state) => {
          const userId = userIdOf(state);
          return clientId !== source.clientId && userId !== null && userId !== ownUserId;
        },
        cursorBuilder: (user) => {
          const caret = document.createElement('span');
          caret.className = 'presence-caret';
          caret.setAttribute('data-user-id', userIdOf({ user }) ?? '');
          const label = document.createElement('span');
          label.className = 'presence-label';
          caret.append(label);
          show(caret, describe);
          return caret;
        },
        selectionBuilder: (user) => ({
          class: 'presence-selection',
          'data-color': describe(userIdOf({ user }) ?? '').color,
        }),
      }),
    ];
  },
});

/** Shows a caret's person: its name label and its color. */
function show(caret: Element, describe: PresenceCursorsOptions['describe']): void {
  const person = describe(caret.getAttribute('data-user-id') ?? '');
  caret.setAttribute('data-color', person.color);
  const label = caret.querySelector('.presence-label');
  if (label !== null) label.textContent = person.name;
}

/** Shows every caret's person again, for when the people behind them changed (a profile arrived). */
export function redrawCursors(editor: Editor): void {
  if (editor.isDestroyed) return;
  const options = editor.extensionManager.extensions.find(
    (extension) => extension.name === 'presenceCursors',
  )?.options as PresenceCursorsOptions | undefined;
  if (options === undefined) return;
  // ProseMirror keeps a caret's element while its key (the client ID) stays: update it here.
  for (const caret of editor.view.dom.querySelectorAll('.presence-caret')) {
    show(caret, options.describe);
  }
  // Selections are rebuilt with fresh attributes.
  setMeta(editor.view, yCursorPluginKey, { awarenessUpdated: true });
}
