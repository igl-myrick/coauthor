import { useId } from 'react';
import type { ArrangedThreads } from './arrange-threads';
import { CommentThread } from './CommentThread';
import type { ThreadsShared } from './thread-shared';

const HEADINGS = {
  detached: 'Text no longer in the document',
  waiting: 'Waiting for this text to sync',
} as const;

/**
 * Unresolved threads that are not on the page, last in the margin, panel and sheet, each under
 * its heading (comments design, "Where threads show").
 */
export function OffPageThreads({
  arranged,
  ...shared
}: { arranged: Pick<ArrangedThreads, 'detached' | 'waiting'> } & ThreadsShared) {
  const id = useId();
  return (['detached', 'waiting'] as const).map((kind) =>
    arranged[kind].length === 0 ? null : (
      <section key={kind} className="comments-off-page" aria-labelledby={`${id}-${kind}`}>
        <h3 id={`${id}-${kind}`} className="comments-off-page-heading">
          {HEADINGS[kind]}
        </h3>
        {arranged[kind].map((thread) => (
          <CommentThread
            key={thread.id}
            thread={thread}
            kind={kind}
            {...shared}
            selected={shared.selected === thread.id}
            onSelect={() => {
              shared.onSelect(thread.id);
            }}
          />
        ))}
      </section>
    ),
  );
}
