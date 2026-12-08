import { Link } from '@tanstack/react-router';
import { FileText, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import type { ReactNode } from 'react';
import { SignInAgainNotice } from '../auth/SignInAgainNotice';
import { StatusLine } from './StatusLine';
import './Rail.css';

const ICON = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;

/**
 * The left navigation's home level (design system §4.2). Each list's link is added by the
 * task that builds the list; V2's space level fills the same structure.
 */
export function Rail({
  collapsed,
  onCollapsedChange,
  onNavigate,
  newDocument,
  account,
}: {
  collapsed: boolean;
  /** Absent in the phone drawer, which has no collapse button. */
  onCollapsedChange?: ((collapsed: boolean) => void) | undefined;
  /** Runs when a link is chosen (the phone drawer closes). */
  onNavigate?: (() => void) | undefined;
  /** New document; absent in the phone drawer, where it is the list header's "+". */
  newDocument?: ReactNode;
  account: ReactNode;
}) {
  return (
    <nav aria-label="Main" className="rail" data-collapsed={collapsed}>
      <p className="rail-brand">
        <span className="rail-label">coauthor</span>
      </p>
      {newDocument}
      <ul className="rail-links">
        <li>
          <Link to="/" className="rail-link" onClick={onNavigate}>
            <FileText {...ICON} />
            <span className="rail-label">All documents</span>
          </Link>
        </li>
      </ul>
      <div className="rail-bottom">
        <StatusLine>
          <SignInAgainNotice />
        </StatusLine>
        {account}
        {onCollapsedChange !== undefined && (
          <button
            type="button"
            className="rail-link"
            onClick={() => {
              onCollapsedChange(!collapsed);
            }}
          >
            {collapsed ? <PanelLeftOpen {...ICON} /> : <PanelLeftClose {...ICON} />}
            <span className="rail-label">
              {collapsed ? 'Expand navigation' : 'Collapse navigation'}
            </span>
          </button>
        )}
      </div>
    </nav>
  );
}
