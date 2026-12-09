import type { Uuid } from '@coauthor/shared';
import { Avatar, type AvatarPerson } from './Avatar';
import './AvatarStack.css';

const SHOWN = 3;

/** The stack's accessible name: up to three names, then a count of the others. */
export function stackLabel(names: string[]): string {
  const [a, b, c] = names;
  if (a === undefined) return 'Collaborators';
  if (b === undefined) return `Collaborators: ${a}`;
  if (c === undefined) return `Collaborators: ${a} and ${b}`;
  if (names.length === 3) return `Collaborators: ${a}, ${b} and ${c}`;
  return `Collaborators: ${a}, ${b} and ${names.length - 2} others`;
}

/** Overlapping avatars, up to three, then "+N" (design system §6). Nothing without people. */
export function AvatarStack({ people }: { people: { id: Uuid; person: AvatarPerson | null }[] }) {
  if (people.length === 0) return null;
  const names = people.map(({ person }) => person?.displayName ?? 'Unknown user');
  const rest = people.length - SHOWN;
  return (
    <span className="avatar-stack" role="img" aria-label={stackLabel(names)}>
      {people.slice(0, SHOWN).map(({ id, person }) => (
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
