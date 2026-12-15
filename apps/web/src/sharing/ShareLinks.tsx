import type { Uuid } from '@coauthor/shared';
import type { LocalDatabase } from '@coauthor/sync';
import { useEffect, useId, useRef, useState } from 'react';
import { CreateShareLink } from './CreateShareLink';
import { readLinkUse, useLinkUse } from './link-use';
import { isLinkExpired } from './share-links';
import { ShareLinkRow } from './ShareLinkRow';
import type { ShareLinksState } from './use-share-links';

/**
 * The share dialog's "Share links", for the owner (share links design): creating a link, and
 * the links that aren't revoked. An expired link nobody joined through can do nothing, so it
 * isn't shown; one with people stays, since revoking it is how to end their access.
 */
export function ShareLinks({
  db,
  documentId,
  shareLinks,
  announce,
}: {
  db: LocalDatabase;
  documentId: Uuid;
  shareLinks: ShareLinksState;
  announce: (text: string) => void;
}) {
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const createRef = useRef<HTMLButtonElement>(null);
  const [creating, setCreating] = useState(false);
  const joined = useLinkUse(db, documentId)?.joined;
  const now = new Date();
  const links = shareLinks.links.filter(
    (link) => !isLinkExpired(link, now) || (joined?.get(link.id) ?? 0) > 0,
  );

  // A link on its way out, and its place in the list, until it has left.
  const leaving = useRef<{ id: Uuid; position: number } | null>(null);
  // Whether the form closed, or Try again was pressed, until the focus that follows is set.
  const closed = useRef(false);
  const retried = useRef(false);
  const latest = useRef(links);

  const focusCreate = () => {
    const button = createRef.current;
    // Disabled while offline: focus stays in the dialog all the same.
    if (button !== null && !button.disabled) button.focus();
    else sectionRef.current?.closest('dialog')?.focus();
  };

  // Only if focus went with what had it, so it is never taken from where the user moved it.
  const focusRow = (position: number) => {
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const menus = [
      ...(sectionRef.current?.querySelectorAll<HTMLElement>('.share-dialog-link-more') ?? []),
    ];
    const next = menus[position] ?? menus[position - 1];
    if (next === undefined) focusCreate();
    else next.focus();
  };

  const focusAfterLeaving = () => {
    const gone = leaving.current;
    if (gone === null || latest.current.some((link) => link.id === gone.id)) return;
    leaving.current = null;
    focusRow(gone.position);
  };

  useEffect(() => {
    latest.current = links;
    focusAfterLeaving();
    // Not before `Create link` is back: the last render's effect can still run after the press.
    if (closed.current && !creating) {
      closed.current = false;
      focusCreate();
    }
    if (retried.current && shareLinks.status === 'ready') {
      retried.current = false;
      focusRow(0);
    }
  });

  return (
    <section ref={sectionRef} className="share-dialog-people" aria-labelledby={headingId}>
      <div className="share-dialog-links-header">
        <h3 id={headingId}>Share links</h3>
        {!creating && (
          <button
            ref={createRef}
            type="button"
            className="btn btn-sm share-dialog-link-create"
            disabled={!shareLinks.canChange}
            onClick={() => {
              setCreating(true);
            }}
          >
            Create link
          </button>
        )}
      </div>
      <p className="share-dialog-note">Anyone who signs in through a link gets its role.</p>
      {creating && (
        <CreateShareLink
          shareLinks={shareLinks}
          announce={announce}
          onClose={() => {
            closed.current = true;
            setCreating(false);
          }}
        />
      )}
      {shareLinks.status === 'error' && (
        <>
          <p className="share-dialog-note">Couldn&apos;t load share links.</p>
          <button
            type="button"
            className="btn btn-sm share-dialog-invite-retry"
            onClick={() => {
              retried.current = true;
              shareLinks.retry();
            }}
          >
            Try again
          </button>
        </>
      )}
      {links.length > 0 && (
        <ul aria-labelledby={headingId}>
          {links.map((link, position) => (
            <ShareLinkRow
              key={link.id}
              link={link}
              joined={joined?.get(link.id) ?? 0}
              shareLinks={shareLinks}
              grantsPending={async () => (await readLinkUse(db, documentId)).grantsPending}
              announce={announce}
              onGone={() => {
                leaving.current = { id: link.id, position };
                focusAfterLeaving();
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}
