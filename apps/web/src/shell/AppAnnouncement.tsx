import { useEffect } from 'react';
import { useAnnouncement } from '../sharing/use-announcement';
import { useUiStore } from '../ui-store';

/**
 * Says what must outlast the screen it happened on, such as a document discarded while it was
 * open (`announceInApp` in the UI store). A live region without the `status` role: it is never
 * one of the statuses a screen shows.
 */
export function AppAnnouncement() {
  const announcement = useUiStore((state) => state.appAnnouncement);
  const { spoken, announce } = useAnnouncement();
  useEffect(() => {
    if (announcement !== null) announce(announcement.text);
  }, [announcement, announce]);
  return (
    <p className="sr-only" aria-live="polite">
      {spoken}
    </p>
  );
}
