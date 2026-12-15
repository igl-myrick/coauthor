import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Menu } from '../shell/Menu';
import type { SharedRole } from './AddPeople';
import { ROLE_LABELS, roleWithArticle, SHARED_ROLE_OPTIONS } from './role-words';
import { createLinkFailure, LINK_EXPIRIES, shareLinkUrl, type LinkExpiry } from './share-links';
import { useCopied } from './use-copied';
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

/** The link just created: the only time it can be copied, since the server keeps its hash. */
function NewShareLink({
  url,
  announce,
  onDone,
}: {
  url: string;
  announce: (text: string) => void;
  onDone: () => void;
}) {
  const [copied, markCopied] = useCopied();
  const [refused, setRefused] = useState(false);
  const noteId = useId();
  const copyRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    copyRef.current?.focus();
  }, []);

  const copy = async () => {
    setRefused(false);
    try {
      // Missing outside a secure context, whatever its type says: that throws here too.
      await navigator.clipboard.writeText(url);
      markCopied();
      announce('Copied the link');
    } catch (error) {
      console.warn('Copying the share link failed', error);
      setRefused(true);
      fieldRef.current?.focus();
      fieldRef.current?.select();
    }
  };

  return (
    <div className="share-dialog-link-form">
      <input
        ref={fieldRef}
        className="share-dialog-link-url"
        type="text"
        readOnly
        aria-label="The new link"
        aria-describedby={noteId}
        value={url}
      />
      {refused && (
        <p role="alert" className="share-dialog-note">
          Couldn&apos;t copy. Copy it from here.
        </p>
      )}
      <p id={noteId} className="share-dialog-note">
        Copy it now. You won&apos;t be able to see it again.
      </p>
      <div className="share-dialog-link-actions">
        <button
          ref={copyRef}
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => {
            void copy();
          }}
        >
          {copied ? 'Copied' : 'Copy link'}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
