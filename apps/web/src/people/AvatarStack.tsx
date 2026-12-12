import type { Uuid } from '@coauthor/shared';
import { Avatar, type AvatarPerson } from './Avatar';
import './AvatarStack.css';

const SHOWN = 3;

/** The stack's accessible name: up to three names, then a count of the others. */
export function stackLabel(names: string[], label = 'Collaborators'): string {
  const [a, b, c] = names;
  if (a === undefined) return label;
  if (b === undefined) return `${label}: ${a}`;
  if (c === undefined) return `${label}: ${a} and ${b}`;
  if (names.length === 3) return `${label}: ${a}, ${b} and ${c}`;
  return `${label}: ${a}, ${b} and ${names.length - 2} others`;
}

/** Overlapping avatars, up to three, then "+N" (design system §6). Nothing without people. */
export function AvatarStack({
  people,
  label = 'Collaborators',
  shown = SHOWN,
}: {
  people: { id: Uuid; person: AvatarPerson | null }[];
  /** What the stack is, before the names in its accessible name. */
  label?: string;
  /** How many avatars before the count. */
  shown?: number;
}) {
  if (people.length === 0) return null;
  const names = people.map(({ person }) => person?.displayName ?? 'Unknown user');
  const rest = people.length - shown;
  return (
    <span className="avatar-stack" role="img" aria-label={stackLabel(names, label)}>
      {people.slice(0, shown).map(({ id, person }) => (
        <Avatar key={id} person={person} size="small" />
      ))}
      {rest > 0 && (
        <span className="avatar-stack-more" aria-hidden="true">
          +{rest}
        </span>
      )}
    </span>
  );
}
