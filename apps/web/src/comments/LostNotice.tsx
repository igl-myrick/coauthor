import './LostNotice.css';

/**
 * "Thread moved to Lost. Undo" (4.10f): at the bottom of the screen, without taking focus. The
 * status region is always there, so a screen reader hears each message once as it fills.
 */
export function LostNotice({ notice }: { notice: { count: number; undo: () => void } | null }) {
  return (
    <div role="status" className="lost-notice-region">
      {notice !== null && (
        <div className="lost-notice">
          <span>
            {notice.count === 1
              ? 'Thread moved to Lost.'
              : `${notice.count} threads moved to Lost.`}
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={notice.undo}>
            Undo
          </button>
        </div>
      )}
    </div>
  );
}
