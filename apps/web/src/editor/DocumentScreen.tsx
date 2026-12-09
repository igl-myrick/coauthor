import type { Role } from '@coauthor/shared';
import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import type { Editor } from '@tiptap/react';
import { useCallback, useState } from 'react';
import { displayTitle } from '../documents/display-title';
import { ContentEditor } from './ContentEditor';
import { DocumentBanner, type BannerKind } from './DocumentBanner';
import { DocumentHeader } from './DocumentHeader';
import { TitleField } from './TitleField';
import { useContentSession } from './use-content-session';
import './DocumentScreen.css';

const SKELETON_WIDTHS = ['92%', '100%', '85%', '96%', '60%'];

/**
 * A document on this device: the header with its title, the banners, and the page. Editors
 * and owners edit; everyone else reads. A trashed document is read-only (4.8 adds its banner).
 */
export function DocumentScreen({
  db,
  document,
  role,
}: {
  db: LocalDatabase;
  document: DocumentRecord;
  role: Role | null;
}) {
  const content = useContentSession(db, document.id);
  const [outdated, setOutdated] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const editable = (role === 'owner' || role === 'editor') && document.deletedAt === null;
  const title = displayTitle(document.title);

  const banners: BannerKind[] = [];
  if (outdated) banners.push('outdated');
  if (role === 'viewer' || role === 'commenter') banners.push(role);

  const onContentError = useCallback(() => {
    setOutdated(true);
  }, []);

  return (
    <div className="document-screen">
      <DocumentHeader>
        <TitleField
          db={db}
          documentId={document.id}
          title={document.title}
          editable={editable}
          onEnter={() => editor?.commands.focus('start')}
        />
      </DocumentHeader>
      <div className="document-body">
        {banners.map((kind) => (
          <DocumentBanner key={kind} kind={kind} />
        ))}
        <article className="document-page" aria-busy={content.status === 'loading'}>
          {content.status === 'loading' && (
            <div className="document-skeleton" aria-hidden>
              {SKELETON_WIDTHS.map((width, index) => (
                <span key={index} style={{ width }} />
              ))}
            </div>
          )}
          {content.status === 'failed' && (
            <p>This document couldn&apos;t be opened on this device. Reload to try again.</p>
          )}
          {content.status === 'loaded' && (
            <ContentEditor
              doc={content.doc}
              editable={editable}
              label={title}
              onContentError={onContentError}
              onReady={setEditor}
            />
          )}
        </article>
      </div>
    </div>
  );
}
