import { Check, CloudOff, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ConnectionState } from '../content/connection-state';
import { useOnline } from '../net/use-online';
import './DocumentStatus.css';

export type StatusTone = 'success' | 'syncing' | 'warning';
export type Status = { text: string; tone: StatusTone };

const SAVED: Status = { text: 'Saved', tone: 'success' };
const UP_TO_DATE: Status = { text: 'Up to date', tone: 'success' };
const SYNCING: Status = { text: 'Syncing…', tone: 'syncing' };
const OFFLINE: Status = { text: 'Offline · changes saved on this device', tone: 'warning' };
const NOT_SYNCING: Status = { text: 'Not syncing · changes saved on this device', tone: 'warning' };
const UNREACHABLE: Status = {
  text: "Can't reach the server · changes saved on this device",
  tone: 'warning',
};

/** How long unsynced changes last before the line says "Syncing…" (no flicker while typing). */
const SYNCING_DELAY_MS = 1000;

/** Where a document's two docs stand. The comments are `null` when they couldn't be loaded. */
export type Connections = { content: ConnectionState; comments: ConnectionState | null };

/**
 * The status line's words for a document's connections (editor live design, "The status line").
 * `null` when the line says nothing: a refusal the banner explains.
 */
export function statusFor(
  connections: Connections,
  online: boolean,
  savedOnDevice = true,
  createRejected = false,
): Status | null {
  // It waits for a create that was rejected, so "Syncing…" would never end.
  const status = createRejected ? NOT_SYNCING : documentStatus(connections, online);
  // After a failed save on this device (the banner says so), the line doesn't claim one.
  if (status === null || savedOnDevice) return status;
  let unsaved = NOT_SAVED_ON_DEVICE.get(status);
  if (unsaved === undefined) {
    unsaved = { ...status, text: status.text.replace(SAVED_ON_DEVICE, '') };
    NOT_SAVED_ON_DEVICE.set(status, unsaved);
  }
  return unsaved;
}

const SAVED_ON_DEVICE = ' · changes saved on this device';
// One object per status, so the shown status stays stable from render to render.
const NOT_SAVED_ON_DEVICE = new WeakMap<Status, Status>();

/**
 * The content's status until that is in, then the comments' (comments design, "Syncing"). A
 * problem with the comments alone that never ends doesn't hold the line back.
 */
function documentStatus({ content, comments }: Connections, online: boolean): Status | null {
  const status = connectionStatus(content, online);
  if (status?.tone !== 'success' || comments === null || comments.kind === 'refused') return status;
  const commentsStatus = connectionStatus(comments, online);
  // "Saved" for whoever can write either, so for a commenter too.
  return commentsStatus === UP_TO_DATE ? status : commentsStatus;
}

function connectionStatus(connection: ConnectionState, online: boolean): Status | null {
  switch (connection.kind) {
    case 'connected':
      // A read-only connection's unsynced count never counts down, so it is ignored.
      if (connection.readOnly) return connection.synced ? UP_TO_DATE : SYNCING;
      return connection.synced && connection.unsyncedChanges === 0 ? SAVED : SYNCING;
    case 'connecting':
      return SYNCING;
    case 'waiting':
      return online ? SYNCING : OFFLINE;
    case 'offline':
      return OFFLINE;
    case 'paused':
      return NOT_SYNCING;
    case 'unavailable':
      return UNREACHABLE;
    case 'refused':
      return connection.reason === 'invalid_name' ? UNREACHABLE : null;
  }
}

/**
 * The status shown, which holds "Saved" for a second when changes become unsynced, so typing
 * doesn't make the line (and screen readers) flicker. Every other change shows at once.
 */
function useShownStatus(status: Status | null): Status | null {
  const [shown, setShown] = useState(status);
  const [pending, setPending] = useState<Status | null>(null);

  // Adjusted while rendering (React's pattern for state derived from a changing prop).
  if (status !== shown && status !== pending) {
    if (status?.tone === 'syncing' && shown?.tone === 'success') {
      setPending(status);
    } else {
      setShown(status);
      setPending(null);
    }
  } else if (status === shown && pending !== null) {
    setPending(null);
  }

  useEffect(() => {
    if (pending === null) return;
    const timer = setTimeout(() => {
      setShown(pending);
      setPending(null);
    }, SYNCING_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [pending]);

  return shown;
}

const ICONS = { success: Check, syncing: RefreshCw, warning: CloudOff } as const;

/**
 * The document's sync status line in the header: words and an icon (design system §5). On
 * phones only the icon shows, as a button beside the status region that reveals the words; the
 * words stay in the status region for screen readers. Always mounted, so a screen reader hears what appears in it.
 */
export function DocumentStatus({
  connections,
  loaded,
  savedOnDevice = true,
  createRejected = false,
}: {
  connections: Connections;
  loaded: boolean;
  /** False after a failed save on this device: the line stops saying changes are saved there. */
  savedOnDevice?: boolean;
  /** The server rejected the document's create, so nothing of it syncs until Retry. */
  createRejected?: boolean;
}) {
  const online = useOnline();
  const shown = useShownStatus(
    loaded ? statusFor(connections, online, savedOnDevice, createRejected) : null,
  );
  const [expanded, setExpanded] = useState(false);

  const Icon = shown === null ? null : ICONS[shown.tone];
  return (
    <div className="document-status-wrap">
      {Icon !== null && (
        // Phones only (CSS): outside the status region, so its name isn't announced with it.
        <button
          type="button"
          className="document-status-toggle"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((value) => !value);
          }}
        >
          <Icon size={16} strokeWidth={1.75} aria-hidden />
          <span className="sr-only">Sync status</span>
        </button>
      )}
      <div
        role="status"
        className="document-status"
        data-tone={shown?.tone}
        data-expanded={expanded}
      >
        {shown !== null && Icon !== null && (
          <>
            <span className="document-status-icon">
              <Icon size={16} strokeWidth={1.75} aria-hidden />
            </span>
            <span className="document-status-text">{shown.text}</span>
          </>
        )}
      </div>
    </div>
  );
}
