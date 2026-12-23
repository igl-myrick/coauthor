import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useCopied } from './use-copied';

/** The link just created: the only time it can be copied, since the server keeps its hash. */
export function NewShareLink({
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

  // Creating waited for the server: take focus only if it went with the form, never from
  // where the owner has moved it. As the link shows, so focus is never on nothing in between.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) copyRef.current?.focus();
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
