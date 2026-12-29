import type { DocumentAtRisk } from '@coauthor/sync';
import { useId } from 'react';
import { displayTitle } from '../documents/display-title';
import { ConfirmDialog } from '../sharing/ConfirmDialog';
import './SignOutDialog.css';

/** How many documents each part names before it counts the rest. */
const NAMED = 5;

/**
 * Asks before signing out would lose something (sign-out design, "On screen"): the documents
 * that would go entirely, then those that would lose changes, then those with changes set
 * aside, then the same in Trash, then those whose changes were just refused with nothing kept,
 * then how many the user left or deleted may come back. Mounted to open and unmounted to close.
 */
export function SignOutDialog({
  documents,
  onConfirm,
  onCancel,
}: {
  /** Every document at risk; never empty. */
  documents: readonly DocumentAtRisk[];
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const lost: string[] = [];
  const changed: string[] = [];
  const setAside: string[] = [];
  const inTrash: string[] = [];
  const refused: string[] = [];
  let gone = 0;
  for (const document of documents) {
    const { title, onlyHere } = document;
    if (title === null) {
      gone += 1;
      continue;
    }
    if (document.unsent) (onlyHere ? lost : changed).push(displayTitle(title));
    if (document.setAside) (document.trashed ? inTrash : setAside).push(displayTitle(title));
    if (document.refused) refused.push(displayTitle(title));
  }
  // Refused changes are lost already, whatever the user answers.
  const nothingToLose =
    [lost, changed, setAside, inTrash].every((part) => part.length === 0) && gone === 0;

  return (
    <ConfirmDialog
      title="Sign out?"
      body={
        <>
          {lost.length > 0 && (
            <Titles
              intro={
                lost.length === 1
                  ? 'This document is only on this device. Signing out deletes it for good:'
                  : 'These documents are only on this device. Signing out deletes them for good:'
              }
              titles={lost}
            />
          )}
          {changed.length > 0 && (
            <Titles
              intro={`Changes to ${changed.length === 1 ? 'this document' : 'these documents'} may not have uploaded. Signing out loses those changes:`}
              titles={changed}
            />
          )}
          {setAside.length > 0 && (
            <Titles
              intro={`You have unsaved changes set aside from ${setAside.length === 1 ? 'this document' : 'these documents'}. Signing out loses them:`}
              titles={setAside}
            />
          )}
          {inTrash.length > 0 && (
            <Titles
              intro={
                inTrash.length === 1
                  ? "You have unsaved changes set aside from this document. It's in Trash, so you can only save them if it's restored. Signing out loses them:"
                  : "You have unsaved changes set aside from these documents. They're in Trash, so you can only save them if they're restored. Signing out loses them:"
              }
              titles={inTrash}
            />
          )}
          {refused.length > 0 && (
            <Titles
              intro={`Your changes to ${refused.length === 1 ? 'this document' : 'these documents'} couldn't be saved, because your role was changed:`}
              titles={refused}
            />
          )}
          {gone > 0 && (
            <p>
              You left or deleted {gone === 1 ? '1 document' : `${gone} documents`} forever, but
              that hasn&apos;t synced yet. If you sign out now, {gone === 1 ? 'it' : 'they'} may
              come back.
            </p>
          )}
        </>
      }
      confirmLabel={nothingToLose ? 'Sign out' : 'Sign out anyway'}
      tone={nothingToLose ? 'primary' : 'danger'}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

function Titles({ intro, titles }: { intro: string; titles: string[] }) {
  const introId = useId();
  const sorted = [...titles].sort((a, b) => a.localeCompare(b));
  const more = sorted.length - NAMED;
  return (
    <>
      <p id={introId}>
        <strong>{intro}</strong>
      </p>
      <ul className="sign-out-dialog-titles" aria-labelledby={introId}>
        {sorted.slice(0, NAMED).map((title, index) => (
          // Titles can repeat, and the list is only ever shown whole.
          <li key={index}>{title}</li>
        ))}
        {more > 0 && <li>and {more} more</li>}
      </ul>
    </>
  );
}
