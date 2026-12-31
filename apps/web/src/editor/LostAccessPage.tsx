import { Lock } from 'lucide-react';
import { displayTitle } from '../documents/display-title';
import { BackToDocuments } from './BackToDocuments';
import { FullPageState } from './FullPageState';

/**
 * What takes the place of a document that a sync took off this device while it was open
 * (lost-access page design). A sync doesn't say whether access ended or the document was
 * deleted forever, so the words are true of both.
 */
export function LostAccessPage({ title }: { title: string }) {
  return (
    <FullPageState
      icon={<Lock size={32} strokeWidth={1.5} aria-hidden />}
      heading="You no longer have access to this document"
      line={`Your access to "${displayTitle(title)}" has ended, or the document was deleted forever.`}
      action={<BackToDocuments />}
    />
  );
}
