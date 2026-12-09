import type { Uuid } from '@coauthor/shared';
import { User } from 'lucide-react';
import { useState } from 'react';
import { avatarColor, initials } from './avatar-color';
import './Avatar.css';

/** Who an avatar shows. A missing or deleted profile is passed as `null` (Unknown user). */
export type AvatarPerson = { id: Uuid; displayName: string; avatarUrl: string | null };

/**
 * A person's avatar (design system §6): their picture, else their initials on their color,
 * else (Unknown user) a neutral icon. Decorative: the name is always shown or labelled beside
 * it.
 */
export function Avatar({
  person,
  size,
}: {
  person: AvatarPerson | null;
  size: 'small' | 'medium';
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (person === null) {
    return (
      <span className="avatar" data-size={size} data-unknown="" aria-hidden="true">
        <User size={size === 'small' ? 14 : 18} strokeWidth={1.75} aria-hidden />
      </span>
    );
  }

  const url = person.avatarUrl;
  if (url !== null && url !== failedUrl) {
    return (
      <span className="avatar" data-size={size} aria-hidden="true">
        <img
          src={url}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => {
            setFailedUrl(url);
          }}
        />
      </span>
    );
  }

  return (
    <span
      className="avatar"
      data-size={size}
      data-color={avatarColor(person.id)}
      aria-hidden="true"
    >
      {initials(person.displayName)}
    </span>
  );
}
