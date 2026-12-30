import type { Uuid } from '@coauthor/shared';
import { useNavigate, useRouteContext } from '@tanstack/react-router';
import { useMemo, useRef, useState } from 'react';
import { useHasSession } from '../auth/session-status';
import { ListHeading } from '../list/ListHeading';
import { NotSavedDialog } from '../rejected/NotSavedDialog';
import { useLayout } from '../shell/layout';
import { useAnnouncement } from '../sharing/use-announcement';
import { useCountedDocuments } from '../sync/use-counted-documents';
import { ConfirmRowAction } from './ConfirmRowAction';
import { matchDocuments, useDocumentList, type DocumentListItem } from './document-list';
import { DOCUMENT_LISTS, type ListName } from './document-lists';
import { DocumentList } from './DocumentList';
import { ImportButton } from './ImportButton';
import { NewDocumentButton } from './NewDocumentButton';
import { useFocusAfterLeaving } from './use-focus-after-leaving';
import { needsConfirmation, useRowActions, type ConfirmedAction } from './use-row-actions';

/**
 * A document list's page (design system §4.3): its heading with a search of this list, and the
 * list, read live from the local database. It also runs what the rows' menus offer, asking first
 * where that is called for. Each list's route renders it with the list's name.
 */
export function DocumentListPage({ list }: { list: ListName }) {
  const { db, supabase, userId, content } = useRouteContext({ from: '/_signed-in' });
  const hasSession = useHasSession();
  const navigate = useNavigate();
  const result = useDocumentList(db, userId, list);
  const [query, setQuery] = useState('');
  const waiting = useCountedDocuments();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const shown = useMemo(
    () => matchDocuments(result?.items ?? [], query).map((item) => item.id),
    [result, query],
  );
  const { spoken, announce } = useAnnouncement();
  const beforeLeaving = useFocusAfterLeaving({ shown, list: listRef, heading: headingRef });
  const { run, failure } = useRowActions({ db, content, list, announce, beforeLeaving });
  const [confirming, setConfirming] = useState<{
    action: ConfirmedAction;
    id: Uuid;
    /** Forgets that the row may leave under the dialog, taking focus with it. */
    stays: () => void;
  } | null>(null);
  // The document as it is now. Once it leaves the list, stops being the user's own (a pull, or
  // another tab) or has its create rejected, its confirmation goes without acting. Set while rendering, React's pattern for
  // state that follows other data.
  const asked =
    confirming === null ? undefined : result?.items.find((item) => item.id === confirming.id);
  const canConfirm = asked?.isOwner === true && asked.notSaved !== 'create';
  if (confirming !== null && !canConfirm) setConfirming(null);
  // The document whose "Not saved" dialog is open, as it was then. The dialog reads it live.
  const [notSaved, setNotSaved] = useState<DocumentListItem | null>(null);
  // On phones New document is the list header's "+"; elsewhere it is in the rail.
  const phone = useLayout() === 'phone';

  return (
    <>
      <ListHeading
        title={DOCUMENT_LISTS[list].title}
        searchLabel="Search documents"
        query={query}
        onQueryChange={setQuery}
        headingRef={headingRef}
        action={phone ? <NewDocumentButton iconOnly appearance="ghost" /> : undefined}
      />
      {/* Outside the list, so they outlast its last row. */}
      <p className="sr-only" role="status">
        {spoken}
      </p>
      {failure !== null && (
        <p role="alert" className="error document-list-failure">
          {failure}
        </p>
      )}
      <DocumentList
        list={list}
        result={result}
        query={query}
        waiting={waiting}
        listRef={listRef}
        onAction={(action, item) => {
          if (needsConfirmation(action)) {
            setConfirming({ action, id: item.id, stays: beforeLeaving(item.id) });
          } else void run(action, item);
        }}
        onNotSaved={setNotSaved}
        emptyAction={
          list === 'all' ? (
            <div className="display-flex gap-sm">
              <NewDocumentButton />
              <ImportButton />
            </div>
          ) : undefined
        }
      />
      {notSaved !== null && (
        <NotSavedDialog
          db={db}
          supabase={supabase}
          hasSession={hasSession !== false}
          documentId={notSaved.id}
          announce={announce}
          onClose={() => {
            setNotSaved(null);
          }}
          onDiscard={() => {
            void run('discard', result?.items.find((item) => item.id === notSaved.id) ?? notSaved);
          }}
          onSaved={(copyId) => {
            void navigate({ to: '/documents/$documentId', params: { documentId: copyId } });
          }}
          fallbackFocus={() => headingRef.current}
        />
      )}
      {confirming !== null && canConfirm && (
        <ConfirmRowAction
          action={confirming.action}
          item={asked}
          onCancel={() => {
            confirming.stays();
            setConfirming(null);
          }}
          onConfirm={() => {
            setConfirming(null);
            void run(confirming.action, asked);
          }}
          fallbackFocus={() => headingRef.current}
        />
      )}
    </>
  );
}
