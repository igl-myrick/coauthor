/** The gap a popover keeps from the window's edges. */
const EDGE_MARGIN = 8;

/**
 * Where a popover `width` wide may start so it fits inside the window: at `left` (its
 * button's start edge) when it fits, else pulled left, never past the left margin.
 */
export function fitLeft(left: number, width: number): number {
  return Math.max(EDGE_MARGIN, Math.min(left, window.innerWidth - width - EDGE_MARGIN));
}
