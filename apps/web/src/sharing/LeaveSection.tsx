/**
 * The bottom of the share dialog for a collaborator who isn't the owner: Leave document,
 * which asks first (managing collaborators design, "Leave confirmation").
 */
export function LeaveSection({ onLeave }: { onLeave: () => void }) {
  return (
    <div className="share-dialog-leave-section">
      <button
        type="button"
        className="btn btn-secondary-outline share-dialog-leave"
        data-tone="danger"
        onClick={onLeave}
      >
        Leave document
      </button>
    </div>
  );
}
