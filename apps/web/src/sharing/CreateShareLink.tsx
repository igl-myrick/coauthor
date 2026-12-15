import { ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Menu } from '../shell/Menu';
import type { SharedRole } from './AddPeople';
import { NewShareLink } from './NewShareLink';
import { ROLE_LABELS, roleWithArticle, SHARED_ROLE_OPTIONS } from './role-words';
import { createLinkFailure, LINK_EXPIRIES, shareLinkUrl, type LinkExpiry } from './share-links';
import type { ShareLinksState } from './use-share-links';

/**
 * Creating a share link (share links design, "Creating"): a role and an expiry, then the new
 * link, shown this once. The link lives only in this component's state, so closing it, or the
 * dialog, discards it. A link can spread, so the role starts at the least access.
 */
export function CreateShareLink({
  shareLinks,
  announce,
  onClose,
}: {
  shareLinks: ShareLinksState;
  announce: (text: string) => void;
  /** Cancelled, or done with the new link; the section brings `Create link` back. */
  onClose: () => void;
}) {
  const [role, setRole] = useState<SharedRole>('viewer');
  const [expiry, setExpiry] = useState<LinkExpiry>(30);
  const [failure, setFailure] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const busy = useRef(false);
  const roleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    roleRef.current?.focus();
  }, []);

  const create = async () => {
    if (busy.current) return;
    busy.current = true;
    setFailure(null);
    try {
      const token = await shareLinks.create(role, expiry);
      setUrl(shareLinkUrl(window.location.origin, token));
      announce(`Created ${roleWithArticle(role)} link`);
    } catch (error) {
      console.warn('Creating a share link failed', error);
      setFailure(createLinkFailure(error));
    } finally {
      busy.current = false;
    }
  };

  if (url !== null) return <NewShareLink url={url} announce={announce} onDone={onClose} />;

  const expiryLabel = LINK_EXPIRIES.find((option) => option.value === expiry)?.label ?? '';
  return (
    <div className="share-dialog-link-form">
      <div className="share-dialog-link-choices">
        <div className="share-dialog-link-choice">
          <span aria-hidden>Role</span>
          <Menu
            label="Role for the link"
            buttonLabel={`Role for the link: ${ROLE_LABELS[role]}`}
            button={
              <>
                {ROLE_LABELS[role]}
                <ChevronDown size={16} strokeWidth={1.75} aria-hidden />
              </>
            }
            buttonRef={roleRef}
            buttonClassName="btn btn-sm share-dialog-link-menu"
            placement="below"
            entries={SHARED_ROLE_OPTIONS.map(({ value, label }) => ({
              kind: 'radio' as const,
              label,
              checked: value === role,
              onSelect: () => {
                setRole(value);
              },
            }))}
          />
        </div>
        <div className="share-dialog-link-choice">
          <span aria-hidden>Expires</span>
          <Menu
            label="When the link expires"
            buttonLabel={`When the link expires: ${expiryLabel}`}
            button={
              <>
                {expiryLabel}
                <ChevronDown size={16} strokeWidth={1.75} aria-hidden />
              </>
            }
            buttonClassName="btn btn-sm share-dialog-link-menu"
            placement="below"
            entries={LINK_EXPIRIES.map(({ value, label }) => ({
              kind: 'radio' as const,
              label,
              checked: value === expiry,
              onSelect: () => {
                setExpiry(value);
              },
            }))}
          />
        </div>
      </div>
      {failure !== null && (
        <p role="alert" className="share-dialog-note" data-tone="danger">
          {failure}
        </p>
      )}
      <div className="share-dialog-link-actions">
        {/* Enabled while creating, so it keeps focus if that fails; a second press is ignored. */}
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={!shareLinks.canChange}
          onClick={() => {
            void create();
          }}
        >
          Create
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          Cancel
        </button>
      </div>
    </div>
  );
}
