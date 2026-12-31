import type { Role, Uuid } from '@coauthor/shared';
import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useNavigate } from '@tanstack/react-router';
import type { Editor } from '@tiptap/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { exportFileName, exportHtml } from '@coauthor/editor/interchange';
import { useHasSession } from '../auth/session-status';
import { useDocumentComments } from '../comments/use-document-comments';
import type { ContentManager } from '../content/content-manager';
import { useIsOutdated, type OutdatedStore } from '../content/outdated-store';
import { useOnline } from '../net/use-online';
import { displayTitle } from '../documents/display-title';
import { discardAndGo } from '../rejected/discard';
import { NotSavedDialog } from '../rejected/NotSavedDialog';
import { useNotSaved } from '../rejected/use-rejected-changes';
import { useAnnouncement } from '../sharing/use-announcement';
import { useUiStore } from '../ui-store';
import { ContentEditor } from './ContentEditor';
import { DocumentBanner } from './DocumentBanner';
import { DocumentHeader } from './DocumentHeader';
import { DocumentMenu } from './DocumentMenu';
import { documentRules } from './document-rules';
import { downloadHtml } from './download-html';
import { importIncompleteText } from './import-incomplete';
import { useClearImportNotice } from './use-clear-import-notice';
import { DocumentStatus } from './DocumentStatus';
import { PresenceAvatars } from './PresenceAvatars';
import { ShareButton } from './ShareButton';
import { TitleField } from './TitleField';
import { Toolbar } from './Toolbar';
import { useMakeCopy } from './use-make-copy';
import { usePrintInLight } from './use-print-in-light';
import { useContentLease } from './use-content-lease';
import { usePresencePeople } from './use-presence-people';
import { useRecordOpened } from './use-record-opened';
import { useRestore } from './use-restore';
import './DocumentScreen.css';
import './print.css';

const SKELETON_WIDTHS = ['92%', '100%', '85%', '96%', '60%'];

/** Loads the newest deployed app (editor live design, "Outdated app"); 5.5 replaces it. */
const update = () => {
  location.reload();
};

/**
 * A document on this device: the header with its title, the banners, and the page. Its
 * content is borrowed from the content manager for as long as the screen is mounted. Who may
 * edit follows the local role, the server's answer and whether the app is outdated (editor
 * live design, "The document screen").
 */
export function DocumentScreen({
  db,
  supabase,
  content,
  outdated: outdatedStore,
  userId,
  document,
  role,
  syncNow,
  selectedThread = null,
  onSelectThread = () => undefined,
}: {
  db: LocalDatabase;
  supabase: SupabaseClient;
  content: ContentManager;
  outdated: OutdatedStore;
  /** The device's signed-in user, whom the content is borrowed for. */
  userId: Uuid;
  document: DocumentRecord;
  role: Role | null;
  /** Asks for a metadata sync now. */
  syncNow: () => void;
  /** The selected comment thread, `?comment=`. */
  selectedThread?: string | null;
  onSelectThread?: (threadId: string | null) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  /** What had focus in the page when the content was replaced. */
  const focusedRef = useRef<Element | null>(null);
  const lease = useContentLease(content, document.id, userId, () => {
    const focused = window.document.activeElement;
    focusedRef.current = bodyRef.current?.contains(focused) === true ? focused : null;
    // It shows the old content; the new content gets one of its own.
    setEditor(null);
  });
  // Focus that went with the old content stays in the page (refused edits design, §5).
  useLayoutEffect(() => {
    if (focusedRef.current?.isConnected === false) bodyRef.current?.focus();
    focusedRef.current = null;
  }, [lease.content.status]);
  const { comments, connection, setOnServer } = lease;
  useRecordOpened(db, document.id);
  const appOutdated = useIsOutdated(outdatedStore);
  const online = useOnline();
  const hasSession = useHasSession();
  const [contentError, setContentError] = useState(false);
  const title = displayTitle(document.title);
  const { describe, people } = usePresencePeople(db, document.id);
  const trashed = document.deletedAt !== null;
  const { spoken, announce } = useAnnouncement();
  const { restore, buttonRef, failure } = useRestore({
    db,
    document,
    announce,
    focusAfter: bodyRef,
  });

  const navigate = useNavigate();
  const announceInApp = useUiStore((state) => state.announceInApp);
  const notSaved = useNotSaved(db, document);
  const createRejected = notSaved === 'create';
  usePrintInLight();
  const importNotice = useUiStore((state) => state.importNotices[document.id]);
  const clearImportNotice = useUiStore((state) => state.clearImportNotice);
  useClearImportNotice(document.id);
  const openCopy = (copyId: Uuid) => {
    void navigate({ to: '/documents/$documentId', params: { documentId: copyId } });
  };
  const copy = useMakeCopy({
    db,
    supabase,
    document,
    source: lease.content.status === 'loaded' ? lease.content.doc : null,
    role,
    announce,
    onCopied: openCopy,
  });
  const [detailsOpen, setDetailsOpen] = useState(false);

  // The server has the document once its create has synced; connecting may start.
  const onServer = document.changeSeq !== null;
  useEffect(() => {
    if (onServer) setOnServer();
  }, [onServer, setOnServer]);

  const rules = documentRules({
    role,
    trashed,
    allowCopies: document.allowCopies,
    notSaved,
    appOutdated,
    contentError,
    online,
    content: { loaded: lease.content.status === 'loaded', connection },
    comments: { loaded: comments.status === 'loaded', connection: comments.connection },
    saveFailed: lease.saveFailed,
    copying: copy.copying,
  });

  // Sync now rather than at the next interval, and what is on this device then decides what shows
  // (Trash design, "Timing"; access changes design, "Web").
  const behind = rules.behindOnTrash || rules.behindOnRole;
  useEffect(() => {
    if (behind) syncNow();
  }, [behind, syncNow]);
  // The same for lost access, whose sync takes the document off this device (lost-access page
  // design). On its own: it can follow a lowered role at once, and one flag would hide it.
  const { behindOnAccess } = rules;
  useEffect(() => {
    if (behindOnAccess) syncNow();
  }, [behindOnAccess, syncNow]);

  const onContentError = useCallback(() => {
    setContentError(true);
  }, []);

  const screenRef = useRef<HTMLDivElement>(null);
  const shownEditor = lease.content.status === 'loaded' ? editor : null;
  const commentsUi = useDocumentComments({
    db,
    userId,
    role,
    comments,
    editor: shownEditor,
    contentError,
    mayWrite: rules.writeComments,
    mayEditText: rules.contentEditable,
    selected: selectedThread,
    onSelect: onSelectThread,
    pageArea: screenRef,
    announce,
  });

  return (
    <div ref={screenRef} className="document-screen">
      <DocumentHeader>
        <TitleField
          db={db}
          documentId={document.id}
          title={document.title}
          editable={rules.titleEditable}
          onEnter={() => editor?.commands.focus('start')}
        />
        <DocumentStatus
          connections={{
            content: connection,
            comments: comments.status === 'failed' ? null : comments.connection,
          }}
          loaded={lease.content.status === 'loaded'}
          savedOnDevice={!lease.saveFailed}
          createRejected={createRejected}
        />
        {lease.presence !== null && (
          <PresenceAvatars presence={lease.presence} ownUserId={userId} people={people} />
        )}
        {commentsUi.button}
        {rules.share !== null && <ShareButton documentId={document.id} access={rules.share} />}
        <DocumentMenu
          title={document.title}
          availability={rules.copy}
          onCopy={copy.copy}
          exportAvailability={rules.export}
          onExport={() => {
            if (lease.content.status !== 'loaded') return;
            const shown = displayTitle(document.title);
            downloadHtml(exportHtml(lease.content.doc, shown), exportFileName(shown));
          }}
          onPrint={() => {
            window.print();
          }}
        />
      </DocumentHeader>
      <p className="sr-only" role="status">
        {spoken}
      </p>
      {/* Focusable, so focus has somewhere to go when a banner goes with its button. */}
      <div ref={bodyRef} className="document-body" tabIndex={-1}>
        {importNotice !== undefined && (
          <DocumentBanner
            kind="import-incomplete"
            message={importIncompleteText(importNotice)}
            onDismiss={() => {
              clearImportNotice(document.id);
              bodyRef.current?.focus();
            }}
          />
        )}
        {copy.failure !== null && (
          <DocumentBanner
            kind="copy-failed"
            message={copy.failure}
            onDismiss={() => {
              copy.dismiss();
              bodyRef.current?.focus();
            }}
          />
        )}
        {rules.banners.map((kind) => (
          <DocumentBanner
            // One banner for both, so Details keeps focus when a Retry leaves rejected changes.
            key={kind === 'create-rejected' || kind === 'changes-rejected' ? 'rejected' : kind}
            kind={kind}
            onUpdate={kind === 'outdated' ? update : undefined}
            onRestore={rules.mayRestore ? restore : undefined}
            restoreRef={buttonRef}
            onDetails={() => {
              setDetailsOpen(true);
            }}
          />
        ))}
        {failure !== null && (
          <p role="alert" className="error document-failure">
            {failure}
          </p>
        )}
        {/* For people who can edit now (formatting toolbar design), or only Comment for people
            who may comment (comments design, 4.10c). */}
        {(rules.contentEditable || commentsUi.toolbar !== null) && shownEditor !== null && (
          <Toolbar
            editor={shownEditor}
            comment={commentsUi.toolbar}
            commentOnly={!rules.contentEditable}
          />
        )}
        <div className="document-columns">
          <article className="document-page" aria-busy={lease.content.status === 'loading'}>
            {/* Printed in place of the title field, which cuts a long title to one line; on
                screen it never shows, so screen readers keep the field as the title. */}
            <h1 className="print-title" dir="auto" aria-hidden>
              {displayTitle(document.title)}
            </h1>
            {lease.content.status === 'loading' && (
              <div className="document-skeleton" aria-hidden>
                {SKELETON_WIDTHS.map((width, index) => (
                  <span key={index} style={{ width }} />
                ))}
              </div>
            )}
            {lease.content.status === 'failed' && (
              <p>This document couldn&apos;t be opened on this device. Reload to try again.</p>
            )}
            {lease.content.status === 'loaded' && (
              <ContentEditor
                doc={lease.content.doc}
                editable={rules.contentEditable}
                label={title}
                onContentError={onContentError}
                onReady={setEditor}
                {...(lease.presence === null ? {} : { presence: lease.presence })}
                ownUserId={userId}
                describe={describe}
                {...commentsUi.page}
              />
            )}
          </article>
          {commentsUi.threads}
        </div>
      </div>
      {commentsUi.notice}
      {detailsOpen && (
        <NotSavedDialog
          db={db}
          supabase={supabase}
          hasSession={hasSession !== false}
          documentId={document.id}
          announce={announce}
          onClose={() => {
            setDetailsOpen(false);
          }}
          onDiscard={() => {
            void discardAndGo({
              db,
              content,
              documentId: document.id,
              title,
              goHome: () => navigate({ to: '/' }),
              announce: announceInApp,
            });
          }}
          onSaved={openCopy}
          fallbackFocus={() => bodyRef.current}
        />
      )}
    </div>
  );
}
