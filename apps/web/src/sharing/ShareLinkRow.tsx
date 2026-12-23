import type { ShareLink } from '@coauthor/shared';
import { Ellipsis, Link } from 'lucide-react';
import { useRef, useState } from 'react';
import { Menu } from '../shell/Menu';
import { ConfirmDialog } from './ConfirmDialog';
import { ROLE_LABELS } from './role-words';
import { isLinkExpired } from './share-links';
import { shortDate } from './short-date';
import type { ShareLinksState } from './use-share-links';

function expiryText(link: ShareLink, now: Date): string {
  if (link.expiresAt === null) return 'No expiry';
  return isLinkExpired(link, now) ? 'Expired' : `Expires ${shortDate(link.expiresAt, now)}`;
}

/**
 * One share link (share links design, "The list"): its role, dates and how many people's
 * access comes from it, and a "⋯" menu to revoke it. Revoking asks first, since it ends those
 * people's access.
 */
export function ShareLinkRow({
  link,
  joined,
  shareLinks,
  grantsPending,
  announce,
  onGone,
}: {
  link: ShareLink;
  /** How many people revoking the link would take access from. */
  joined: number;
  shareLinks: ShareLinksState;
  /** Whether a role change on the document is still waiting to sync, read when asked. */
  grantsPending: () => Promise<boolean>;
  announce: (text: string) => void;
  /** Called when the link is about to leave the list; the section moves focus once it has. */
  onGone: () => void;
}) {
  const { role } = link;
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const busy = useRef(false);
  const now = new Date();
  const created = shortDate(link.createdAt, now);

  /**
   * Runs `action` unless a role change hasn't reached the server: until it has, revoking the
   * link would end that person's access too. One at a time; a failure shows in the row.
   */
  const unlessPending = async (action: () => Promise<void> | void) => {
    if (busy.current) return;
    busy.current = true;
    setFailure(null);
    try {
      if (await grantsPending()) {
        setFailure('Role changes are still syncing. Try again in a moment.');
        return;
      }
      await action();
    } catch (error) {
      console.warn('Revoking a share link failed', error);
      setFailure("Couldn't revoke the link. Try again.");
    } finally {
      busy.current = false;
    }
  };

  const revoke = () =>
    unlessPending(async () => {
      await shareLinks.revoke(link);
      announce(`Revoked the ${role} link`);
      onGone();
    });

  return (
    <li>
      <div className="share-dialog-person">
        <span className="share-dialog-link-icon">
          <Link size={18} strokeWidth={1.75} aria-hidden />
        </span>
        <span className="share-dialog-person-text">
          <span className="share-dialog-person-name">{`${ROLE_LABELS[role]} link`}</span>
          <span className="share-dialog-person-state">
            {[
              `Created ${created}`,
              expiryText(link, now),
              ...(joined > 0 ? [`${joined} joined`] : []),
            ].join(' · ')}
          </span>
        </span>
        <span className="share-dialog-person-controls">
          <Menu
            label={`More actions for the ${role} link created ${created}`}
            buttonTitle={`More actions for the ${role} link created ${created}`}
            button={<Ellipsis size={18} strokeWidth={1.75} aria-hidden />}
            buttonClassName="btn btn-ghost btn-icon btn-sm share-dialog-link-more"
            entries={[
              {
                kind: 'item',
                label: 'Revoke link',
                tone: 'danger',
                disabled: !shareLinks.canChange,
                onSelect: () => {
                  void unlessPending(() => {
                    setConfirming(true);
                  });
                },
              },
            ]}
          />
        </span>
      </div>
      {failure !== null && (
        <p role="alert" className="share-dialog-note" data-tone="danger">
          {failure}
        </p>
      )}
      {confirming && (
        <ConfirmDialog
          title={`Revoke this ${role} link?`}
          body={
            joined === 0 ? (
              <p>
                The link will stop working. Anyone who has just joined through it will lose access.
              </p>
            ) : (
              <>
                <p>
                  {`The link will stop working, and ${
                    joined === 1 ? '1 person' : `${joined} people`
                  } who joined through it will lose access right away. Changes they haven't synced yet won't be saved.`}
                </p>
                <p>To keep someone, change their role first.</p>
              </>
            )
          }
          confirmLabel="Revoke link"
          tone="danger"
          onCancel={() => {
            setConfirming(false);
          }}
          onConfirm={() => {
            setConfirming(false);
            void revoke();
          }}
        />
      )}
    </li>
  );
}
