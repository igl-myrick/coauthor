import { useEffect, useState, type RefObject } from 'react';

/** The page area's width from which threads show in a margin beside the page (comments design). */
export const MARGIN_MIN_WIDTH = 1016;

/**
 * Whether the page area has room for the margin. Measured on the area, not the window, so
 * collapsing the rail can bring the margin back. Null until it is measured, after the first render.
 */
export function useMarginRoom(pageArea: RefObject<HTMLElement | null>): boolean | null {
  const [room, setRoom] = useState<boolean | null>(null);
  useEffect(() => {
    const area = pageArea.current;
    if (area === null) return;
    const measure = () => {
      setRoom(area.clientWidth >= MARGIN_MIN_WIDTH);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => {
      observer.disconnect();
    };
  }, [pageArea]);
  return room;
}
