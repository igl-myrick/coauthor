import { Eye, Lock, Trash2, TriangleAlert } from 'lucide-react';
import type { Ref } from 'react';
import './DocumentBanner.css';

export type BannerKind =
  | 'not-saved-offline'
  | 'not-saved-online'
  | 'outdated'
  | 'changes-rejected'
  | 'create-rejected'
  | 'no-access'
  | 'trashed'
  | 'viewer'
  | 'commenter'
  | 'copy-failed'
  | 'import-incomplete';

const BANNERS = {
  'not-saved-offline': {
    text: "Couldn't save changes on this device. Keep this document open and go online to sync them.",
    Icon: TriangleAlert,
  },
  'not-saved-online': {
    text: "Couldn't save changes on this device. Keep this document open until it says Saved.",
    Icon: TriangleAlert,
  },
  outdated: { text: 'Update coauthor to keep editing', Icon: TriangleAlert },
  'changes-rejected': { text: "Some of your changes weren't saved", Icon: TriangleAlert },
  'create-rejected': { text: 'This document is only on this device', Icon: TriangleAlert },
  'no-access': { text: "You don't have access to this document", Icon: Lock },
  trashed: { text: 'This document is in Trash', Icon: Trash2 },
  viewer: { text: 'You can view this document', Icon: Eye },
  commenter: { text: 'You can view and comment on this document', Icon: Eye },
  // The words come with it (`message`): why the copy failed.
  'copy-failed': { text: "Couldn't make a copy", Icon: TriangleAlert },
  // The words come with it (`message`): what the import left out.
  'import-incomplete': { text: "Some content wasn't imported", Icon: TriangleAlert },
} as const;

/**
 * A banner for something that changes what the user can do here (design system §5). The
 * outdated banner carries the Update action when `onUpdate` is given, and the Trash banner
 * Restore when `onRestore` is. The two for rejected changes carry Details when `onDetails` is.
 * A failed save on this device is an alert: it is unexpected, and
 * changes can be lost if the document is closed. A failed copy is one too, carrying its
 * own words in `message` and a Dismiss button (`onDismiss`).
 */
export function DocumentBanner({
  kind,
  onUpdate,
  onRestore,
  restoreRef,
  onDetails,
  message,
  onDismiss,
}: {
  kind: BannerKind;
  onUpdate?: (() => void) | undefined;
  onRestore?: (() => void) | undefined;
  restoreRef?: Ref<HTMLButtonElement>;
  onDetails?: (() => void) | undefined;
  message?: string | undefined;
  onDismiss?: (() => void) | undefined;
}) {
  const { text, Icon } = BANNERS[kind];
  return (
    <div
      role={
        kind === 'not-saved-offline' || kind === 'not-saved-online' || kind === 'copy-failed'
          ? 'alert'
          : 'status'
      }
      className="alert document-banner"
      data-kind={kind}
    >
      <Icon size={18} strokeWidth={1.75} aria-hidden />
      <span>{message ?? text}</span>
      {kind === 'outdated' && onUpdate !== undefined && (
        <button type="button" className="btn btn-sm" onClick={onUpdate}>
          Update
        </button>
      )}
      {kind === 'trashed' && onRestore !== undefined && (
        <button ref={restoreRef} type="button" className="btn btn-sm" onClick={onRestore}>
          Restore
        </button>
      )}
      {(kind === 'changes-rejected' || kind === 'create-rejected') && onDetails !== undefined && (
        <button type="button" className="btn btn-sm" onClick={onDetails}>
          Details
        </button>
      )}
      {(kind === 'copy-failed' || kind === 'import-incomplete') && onDismiss !== undefined && (
        <button type="button" className="btn btn-sm" onClick={onDismiss}>
          Dismiss
        </button>
      )}
    </div>
  );
}
