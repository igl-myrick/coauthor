/** A margin card: where its text is, and how tall it is. */
export type CardBox = { id: string; top: number; height: number };

/**
 * Where each margin card goes, top to bottom in document order (comments design, "Where threads
 * show"): level with its text, or pushed down past the one before. The selected card stays level,
 * and those before it move up to make room. None goes above 0; if one would, all are pushed down.
 */
export function layoutCards(
  cards: readonly CardBox[],
  selected: string | null,
  gap: number,
): Map<string, number> {
  const tops = cards.map(({ top }) => top);
  const at = cards.findIndex(({ id }) => id === selected);
  const pushDown = (from: number) => {
    for (let index = Math.max(from, 1); index < cards.length; index++) {
      const before = cards[index - 1];
      const previous = tops[index - 1] ?? 0;
      tops[index] = Math.max(tops[index] ?? 0, previous + (before?.height ?? 0) + gap);
    }
  };
  if (at === -1) {
    pushDown(1);
  } else {
    pushDown(at + 1);
    for (let index = at - 1; index >= 0; index--) {
      const below = tops[index + 1] ?? 0;
      tops[index] = Math.min(tops[index] ?? 0, below - gap - (cards[index]?.height ?? 0));
    }
  }
  if ((tops[0] ?? 0) < 0) {
    tops[0] = 0;
    pushDown(1);
  }
  return new Map(cards.map(({ id }, index) => [id, tops[index] ?? 0]));
}
