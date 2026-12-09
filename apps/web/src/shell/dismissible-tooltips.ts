import { useEffect, useState } from 'react';

/** The control a tooltip belongs to: moving within it doesn't count as reaching another. */
const tooltipHost = (target: EventTarget | null): Element | null =>
  target instanceof Element ? (target.closest('a, button, .sign-in-again') ?? target) : null;

/**
 * Escape dismisses the shell's CSS tooltips (WCAG 1.4.13) without moving the pointer or
 * focus. Returns whether they are dismissed, for the shell's `data-tooltips-dismissed`,
 * which every tooltip's show rule steps aside for. They show again once focus moves or
 * the pointer reaches another control.
 *
 * The listener runs in the capture phase and never cancels or stops the key, so menus,
 * the phone drawer and dialogs still handle their own Escape.
 */
export function useDismissibleTooltips(): boolean {
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let hovered: Element | null = null;
    let dismissedOn: Element | null = null;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      dismissedOn = hovered;
      setDismissed(true);
    };
    const onPointerOver = (event: PointerEvent) => {
      hovered = tooltipHost(event.target);
      if (hovered !== dismissedOn) setDismissed(false);
    };
    const onFocusIn = () => {
      setDismissed(false);
    };

    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, []);

  return dismissed;
}
