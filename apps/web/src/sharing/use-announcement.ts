import { useCallback, useEffect, useState } from 'react';

const ANNOUNCE_DELAY_MS = 100;

/**
 * Words for a polite live region. The region is emptied when something is announced and
 * filled a moment later, so a screen reader reads a repeated message again (as `AddPeople`).
 * `announce` never changes.
 */
export function useAnnouncement(): { spoken: string; announce: (text: string) => void } {
  // A new object per announcement, so the same words are announced again.
  const [announcement, setAnnouncement] = useState<{ text: string } | null>(null);
  const [spoken, setSpoken] = useState('');

  useEffect(() => {
    if (announcement === null) return;
    const timer = setTimeout(() => {
      setSpoken(announcement.text);
    }, ANNOUNCE_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [announcement]);

  const announce = useCallback((text: string) => {
    setSpoken('');
    setAnnouncement({ text });
  }, []);

  return { spoken, announce };
}
