// The share link a visitor opened, kept by its tab until the document opens (share links
// design, "The token"). Session storage survives the trip to Google or GitHub and back, and
// no other tab sees it.

const KEY = 'coauthor:share-link';

/** A token is 32 random bytes in base64url. */
const TOKEN = /^#?([A-Za-z0-9_-]{43})/;

/**
 * The token in a share link's hash, or `null` when there isn't a whole one. Whatever a chat
 * or an email stuck to the link's end (a bracket, a full stop, an underscore) is left
 * out.
 */
export function tokenFrom(hash: string): string | null {
  return TOKEN.exec(hash)?.[1] ?? null;
}

export type WaitingLink = {
  /** The link's token, or `null` when none is waiting. */
  read: () => string | null;
  /** Keeps a link, in place of any other. */
  keep: (token: string) => void;
  /** Forgets the link, and the wish to choose an account. */
  clear: () => void;
  /** The next Google sign-in should ask which account to use. */
  askForAccount: () => void;
  asksForAccount: () => boolean;
};

type Kept = { token: string | null; askForAccount: boolean };

const NOTHING: Kept = { token: null, askForAccount: false };

/** Kept in `storage`; where that is missing or refuses, only for as long as the page lives. */
export function createWaitingLink(storage: Storage | null): WaitingLink {
  let kept = load(storage);

  const save = (next: Kept) => {
    kept = next;
    try {
      if (next === NOTHING) storage?.removeItem(KEY);
      else storage?.setItem(KEY, JSON.stringify(next));
    } catch {
      // Storage is blocked or full: `kept` still has it.
    }
  };

  return {
    read: () => kept.token,
    keep: (token) => {
      save({ ...kept, token });
    },
    clear: () => {
      save(NOTHING);
    },
    askForAccount: () => {
      save({ ...kept, askForAccount: true });
    },
    asksForAccount: () => kept.askForAccount,
  };
}

function load(storage: Storage | null): Kept {
  try {
    const value: unknown = JSON.parse(storage?.getItem(KEY) ?? 'null');
    if (typeof value !== 'object' || value === null) return NOTHING;
    const { token, askForAccount } = value as Partial<Record<keyof Kept, unknown>>;
    return {
      token: typeof token === 'string' ? token : null,
      askForAccount: askForAccount === true,
    };
  } catch {
    return NOTHING;
  }
}

/** This tab's session storage, or `null` where the browser refuses even to hand it over. */
export function tabStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}
