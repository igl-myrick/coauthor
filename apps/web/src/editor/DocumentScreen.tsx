import type { Role, Uuid } from '@coauthor/shared';
import type { DocumentRecord, LocalDatabase } from '@coauthor/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { useNavigate } from '@tanstack/react-router';
import type { Editor } from '@tiptap/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { exportFileName, exportHtml } from '@coauthor/editor/interchange';
import type { HighlightView } from '@coauthor/editor/comments';
import { arrangeThreads } from '../comments/arrange-threads';
import { rightsFor } from '../comments/comment-rights';
import { mayWriteComments } from '../content/comment-access';
import { CommentsArea } from '../comments/CommentsArea';
import { CommentsButton } from '../comments/CommentsButton';
import { LostNotice } from '../comments/LostNotice';
import { useLostNotice } from '../comments/use-lost-notice';
import { draftFromSelection, draftPlace } from '../comments/start-comment';
import { useCommentPeople } from '../comments/use-comment-people';
import { usePlacements } from '../comments/use-placements';
import { useThreads } from '../comments/use-threads';
import type { ConnectionState } from '../content/connection-state';
import type { ContentManager } from '../content/content-manager';
import { useIsOutdated, type OutdatedStore } from '../content/outdated-store';
import { useOnline } from '../net/use-online';
import { displayTitle } from '../documents/display-title';
import { discardAndGo } from '../rejected/discard';
import { NotSavedDialog } from '../rejected/NotSavedDialog';
import { useNotSaved, type NotSaved } from '../rejected/use-rejected-changes';
import { useAnnouncement } from '../sharing/use-announcement';
import { useUiStore } from '../ui-store';
import { ContentEditor } from './ContentEditor';
import { copyAvailability } from './copy-availability';
import { DocumentBanner, type BannerKind } from './DocumentBanner';
import { DocumentHeader } from './DocumentHeader';
import { DocumentMenu } from './DocumentMenu';
import { downloadHtml } from './download-html';
import { exportAvailability } from './export-availability';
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
  const lease = useContentLease(content, document.id, userId);
  const { comments, connection, setOnServer } = lease;
  useRecordOpened(db, document.id);
  const appOutdated = useIsOutdated(outdatedStore);
  const online = useOnline();
  const [contentError, setContentError] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const title = displayTitle(document.title);
  const { describe, people } = usePresencePeople(db, document.id);
  const trashed = document.deletedAt !== null;
  const bodyRef = useRef<HTMLDivElement>(null);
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
  const copy = useMakeCopy({
    db,
    supabase,
    document,
    source: lease.content.status === 'loaded' ? lease.content.doc : null,
    role,
    announce,
    onCopied: (copyId) => {
      void navigate({ to: '/documents/$documentId', params: { documentId: copyId } });
    },
  });
  const [detailsOpen, setDetailsOpen] = useState(false);

  // The server has the document once its create has synced; connecting may start.
  const onServer = document.changeSeq !== null;
  useEffect(() => {
    if (onServer) setOnServer();
  }, [onServer, setOnServer]);

  // The server knows something about Trash that this device doesn't yet: sync now rather than at
  // the next interval, and the row then decides what shows (Trash design, "Timing").
  const behindOnTrash =
    (connection.kind === 'refused' && connection.reason === 'trashed') ||
    (role === 'owner' &&
      !trashed &&
      !appOutdated &&
      connection.kind === 'connected' &&
      connection.readOnly);
  useEffect(() => {
    if (behindOnTrash) syncNow();
  }, [behindOnTrash, syncNow]);

  const rules = screenRules({
    role,
    trashed,
    appOutdated,
    contentError,
    notSaved,
    connection,
    saveFailed: lease.saveFailed,
    offline: !online || connection.kind === 'offline',
  });

  const onContentError = useCallback(() => {
    setContentError(true);
  }, []);

  // Comments (comments design, 4.10c).
  const screenRef = useRef<HTMLDivElement>(null);
  const commentsButtonRef = useRef<HTMLButtonElement>(null);
  const panelOpen = useUiStore((state) => state.comments.panelOpen);
  const composer = useUiStore((state) => state.comments.composer);
  const setComments = useUiStore((state) => state.setComments);
  const resetComments = useUiStore((state) => state.resetComments);
  // Unposted text goes with the document (comments design, "A thread").
  useEffect(() => resetComments, [resetComments]);
  const commentsLoaded = comments.status === 'loaded' && comments.doc !== null;
  // Only someone who can change the text can detach threads by editing it (4.10f).
  const showsLostNotice = rules.contentEditable && commentsLoaded;
  const lostNotice = useLostNotice(showsLostNotice ? editor : null);
  const threads = useThreads(commentsLoaded ? comments.doc : null);
  const placements = usePlacements(editor);
  const arranged = useMemo(
    () => arrangeThreads({ threads, placements, contentError }),
    [threads, placements, contentError],
  );
  const authors = useMemo(
    () => threads.flatMap((thread) => thread.comments.map(({ authorId }) => authorId)),
    [threads],
  );
  const commentPeople = useCommentPeople(db, authors);
  // Kept while who may write stays the same: the connection changes on every edit (its count of
  // unsynced changes), and new rights would re-render every thread on each keystroke.
  const writeComments = mayWriteComments({
    role,
    trashed,
    loaded: comments.status === 'loaded',
    connection: comments.connection,
  });
  const rights = useMemo(
    () => rightsFor({ role, userId, write: writeComments }),
    [role, userId, writeComments],
  );
  const preview = composer !== null && editor !== null ? draftPlace(editor.state, composer) : null;
  const previewFrom = preview?.from ?? null;
  const previewTo = preview?.to ?? null;
  const highlights = useMemo<HighlightView>(
    () => ({
      // After a content error positions can't be trusted: no highlights (comments design).
      shown: new Set(contentError ? [] : arranged.open.map(({ id }) => id)),
      selected: selectedThread,
      preview:
        previewFrom === null || previewTo === null ? null : { from: previewFrom, to: previewTo },
    }),
    [contentError, arranged.open, selectedThread, previewFrom, previewTo],
  );
  // A thread that isn't here is dropped from the URL, but only once comments have synced: until
  // then it may still be on its way.
  const commentsSynced =
    commentsLoaded && comments.connection.kind === 'connected' && comments.connection.synced;
  const selectedMissing =
    selectedThread !== null && !threads.some(({ id }) => id === selectedThread);
  useEffect(() => {
    if (commentsSynced && selectedMissing) onSelectThread(null);
  }, [commentsSynced, selectedMissing, onSelectThread]);
  const unresolved = arranged.open.length + arranged.detached.length + arranged.waiting.length;
  const startComment = () => {
    if (editor === null) return;
    const draft = draftFromSelection(editor.state);
    if (draft !== null) setComments({ composer: draft, focusComposer: true });
  };
  const announceComments = announce;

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
        {commentsLoaded && (
          <CommentsButton
            ref={commentsButtonRef}
            count={unresolved}
            open={panelOpen}
            onToggle={() => {
              setComments({ panelOpen: !panelOpen });
            }}
          />
        )}
        <ShareButton
          documentId={document.id}
          role={role}
          trashed={trashed}
          createRejected={createRejected}
        />
        <DocumentMenu
          title={document.title}
          availability={copyAvailability({
            trashed,
            createRejected,
            appOutdated,
            contentError,
            online,
            connection,
            allowCopies: document.allowCopies,
            role,
            copying: copy.copying,
            loaded: lease.content.status === 'loaded',
          })}
          onCopy={copy.copy}
          exportAvailability={exportAvailability({
            loaded: lease.content.status === 'loaded',
            refused: connection.kind === 'refused',
            appOutdated,
            contentError,
          })}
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
            onRestore={trashed && role === 'owner' ? restore : undefined}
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
        {(rules.contentEditable || rights.write) &&
          editor !== null &&
          lease.content.status === 'loaded' && (
            <Toolbar
              editor={editor}
              comment={rights.write ? { onComment: startComment, blocked: contentError } : null}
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
                describe={describe}
                {...(comments.doc === null ? {} : { comments: comments.doc, highlights })}
              />
            )}
          </article>
          {commentsLoaded &&
            comments.doc !== null &&
            editor !== null &&
            lease.content.status === 'loaded' && (
              <CommentsArea
                editor={editor}
                arranged={arranged}
                selected={selectedThread}
                onSelect={onSelectThread}
                contentError={contentError}
                pageArea={screenRef}
                buttonRef={commentsButtonRef}
                people={commentPeople}
                rights={rights}
                comments={comments.doc}
                userId={userId}
                announce={announceComments}
              />
            )}
        </div>
      </div>
      {showsLostNotice && <LostNotice notice={lostNotice} />}
      {detailsOpen && (
        <NotSavedDialog
          db={db}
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
          fallbackFocus={() => bodyRef.current}
        />
      )}
    </div>
  );
}

/** What the screen allows and which banners it shows, in the design's order. */
function screenRules({
  role,
  trashed,
  appOutdated,
  contentError,
  notSaved,
  connection,
  saveFailed,
  offline,
}: {
  role: Role | null;
  trashed: boolean;
  appOutdated: boolean;
  contentError: boolean;
  /** Changes the server rejected. They never block editing. */
  notSaved: NotSaved;
  connection: ConnectionState;
  /** Saving an edit or a comment on this device failed. It never blocks editing. */
  saveFailed: boolean;
  offline: boolean;
}): { contentEditable: boolean; titleEditable: boolean; banners: BannerKind[] } {
  // 2.3a: editors and owners edit, and a trashed document is read-only.
  const localEditable = (role === 'owner' || role === 'editor') && !trashed;
  const refusal = connection.kind === 'refused' ? connection.reason : null;
  const serverReadOnly = connection.kind === 'connected' && connection.readOnly;

  // Outdated per the design table: the store, or content this app can't read.
  const outdated = appOutdated || contentError;
  const contentEditable = localEditable && !outdated && refusal === null && !serverReadOnly;
  // The title is metadata: being outdated doesn't lock it. A read-only answer to an outdated
  // app (the server's verdict, in the store) is about its version, so the server would still
  // accept a rename; to an app that only can't read this content, it is about the role.
  const titleEditable = localEditable && refusal === null && !(serverReadOnly && !appOutdated);

  const banners: BannerKind[] = [];
  // First: changes are at risk until they sync.
  if (saveFailed) banners.push(offline ? 'not-saved-offline' : 'not-saved-online');
  if (outdated) banners.push('outdated');
  if (notSaved !== null)
    banners.push(notSaved === 'create' ? 'create-rejected' : 'changes-rejected');
  if (refusal === 'forbidden' || refusal === 'not_found') banners.push('no-access');
  // The local row or the server says so; only the owner sees a trashed row here (the route).
  else if (trashed || refusal === 'trashed') banners.push('trashed');
  else if (refusal === null) {
    if (role === 'viewer' || role === 'commenter') banners.push(role);
    // Not for an owner: theirs is read-only only while this device and the server disagree on
    // whether it is in Trash (Trash design, "Between the local row and the server").
    else if (serverReadOnly && localEditable && !outdated && role !== 'owner')
      banners.push('viewer');
  }
  return { contentEditable, titleEditable, banners };
}
