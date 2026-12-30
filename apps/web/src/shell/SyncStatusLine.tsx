import { useRouteContext } from '@tanstack/react-router';
import { useState } from 'react';
import { SignInAgainNotice } from '../auth/SignInAgainNotice';
import { useSyncStatus } from '../sync/use-sync-status';
import { StatusLine } from './StatusLine';
import { syncWords } from './sync-words';
import { STATUS_ICONS, useShownStatus } from './use-shown-status';
import './SyncStatusLine.css';

/**
 * How syncing stands, in the rail's status line (sync status design, §3): an icon and words, or
 * the sign-in notice. Collapsed, only the icon shows, as a button beside the status region that
 * keeps the words open; hovering or focusing it shows them as a tooltip.
 */
export function SyncStatusLine({ collapsed }: { collapsed: boolean }) {
  const { kind, counted } = useSyncStatus();
  const { syncStatus } = useRouteContext({ from: '__root__' });
  const shown = useShownStatus(kind === 'signed-out' ? null : syncWords(kind, counted.size), {
    fromEmpty: true,
    // What waits is read only once a second, so a change may have been sent since the last read.
    recheck: syncStatus.readNow,
  });
  const [expanded, setExpanded] = useState(false);
  // Pressed open lasts only while the button is there: it doesn't come back open unpressed.
  if (expanded && (!collapsed || kind === 'signed-out')) setExpanded(false);

  const Icon = shown === null ? null : STATUS_ICONS[shown.tone];
  const icon = Icon === null ? null : <Icon size={18} strokeWidth={1.75} aria-hidden />;
  return (
    <div className="sync-status" data-tone={shown?.tone} data-expanded={expanded}>
      {collapsed && icon !== null && (
        // Outside the status region, so its name isn't announced with the words.
        <button
          type="button"
          className="rail-link sync-status-toggle"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((value) => !value);
          }}
        >
          {icon}
          <span className="sr-only">Sync status</span>
        </button>
      )}
      <StatusLine>
        {kind === 'signed-out' ? (
          <SignInAgainNotice waiting={counted.size} />
        ) : (
          shown !== null && (
            <div className="sync-status-words">
              {!collapsed && icon}
              <span className="sync-status-text">{shown.text}</span>
            </div>
          )
        )}
      </StatusLine>
    </div>
  );
}
