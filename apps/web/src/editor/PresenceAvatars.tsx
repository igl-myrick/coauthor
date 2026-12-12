import type { Uuid } from '@coauthor/shared';
import { useState, useSyncExternalStore } from 'react';
import type { PresenceHandle } from '../content/presence-handle';
import type { AvatarPerson } from '../people/Avatar';
import { AvatarStack } from '../people/AvatarStack';
import { PHONE_QUERY, useMediaQuery } from '../shell/layout';

type State = Record<string, unknown>;

function userIdOf(state: State): string | null {
  const user = state.user;
  if (typeof user !== 'object' || user === null) return null;
  const id = (user as State).id;
  return typeof id === 'string' ? id : null;
}

/** `before`'s order for whoever is still here, then newcomers in the order they're listed. */
function arrivalOrder(before: readonly Uuid[], present: readonly Uuid[]): Uuid[] {
  const here = new Set(present);
  const kept = before.filter((id) => here.has(id));
  const known = new Set(kept);
  return [...kept, ...present.filter((id) => !known.has(id))];
}

const sameOrder = (a: readonly Uuid[], b: readonly Uuid[]) =>
  a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * Who else has the document open now (presence design, 4.1b), in the header before Share:
 * one avatar per person however many tabs or devices they use, in the order they arrived.
 * Nothing when nobody else is here, or while not connected, where it would be stale. On
 * phones, one avatar and a count (design system §4.5).
 */
export function PresenceAvatars({
  presence,
  ownUserId,
  people,
}: {
  presence: Pick<PresenceHandle, 'getStates' | 'isLive' | 'subscribe'>;
  ownUserId: Uuid;
  people: ReadonlyMap<Uuid, AvatarPerson | null>;
}) {
  const states = useSyncExternalStore(presence.subscribe, presence.getStates);
  const live = useSyncExternalStore(presence.subscribe, presence.isLive);
  const phone = useMediaQuery(PHONE_QUERY);
  const [order, setOrder] = useState<readonly Uuid[]>([]);

  const present: Uuid[] = [];
  if (live) {
    for (const state of states.values()) {
      const userId = userIdOf(state);
      if (userId !== null && userId !== ownUserId && !present.includes(userId)) {
        present.push(userId);
      }
    }
  }
  const shown = arrivalOrder(order, present);

  // Remembered for the next change, so people keep their places; reset while not live.
  // Set during render (React's pattern for state that follows what was rendered), never
  // twice for the same order.
  if (!sameOrder(order, shown)) setOrder(shown);

  if (shown.length === 0) return null;
  return (
    <AvatarStack
      people={shown.map((id) => ({ id, person: people.get(id) ?? null }))}
      label="Here now"
      shown={phone ? 1 : 3}
    />
  );
}
