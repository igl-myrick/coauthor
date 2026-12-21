import { Link } from '@tanstack/react-router';
import {
  Archive,
  Clock,
  FileText,
  PanelLeftClose,
  PanelLeftOpen,
  Star,
  Trash2,
  Users,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { SignInAgainNotice } from '../auth/SignInAgainNotice';
import { DOCUMENT_LISTS } from '../documents/document-lists';
import { StatusLine } from './StatusLine';
import './Rail.css';

/** The document lists, in order, with the design system's icons (§3.7). */
const LISTS = [
  { to: '/', title: DOCUMENT_LISTS.all.title, Icon: FileText },
  { to: '/recent', title: DOCUMENT_LISTS.recent.title, Icon: Clock },
  { to: '/starred', title: DOCUMENT_LISTS.starred.title, Icon: Star },
  { to: '/shared', title: DOCUMENT_LISTS.shared.title, Icon: Users },
  { to: '/archived', title: DOCUMENT_LISTS.archived.title, Icon: Archive },
  { to: '/trash', title: DOCUMENT_LISTS.trash.title, Icon: Trash2 },
] as const;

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
  importDocument,
  account,
}: {
  collapsed: boolean;
  /** Absent in the phone drawer, which has no collapse button. */
  onCollapsedChange?: ((collapsed: boolean) => void) | undefined;
  /** Runs when a link is chosen (the phone drawer closes). */
  onNavigate?: (() => void) | undefined;
  /** New document; absent in the phone drawer, where it is the list header's "+". */
  newDocument?: ReactNode;
  /** Import, after New document; in the phone drawer too. */
  importDocument?: ReactNode;
  account: ReactNode;
}) {
  return (
    <nav aria-label="Main" className="rail" data-collapsed={collapsed}>
      <p className="rail-brand">
        <span className="rail-label">coauthor</span>
      </p>
      {newDocument}
      {importDocument}
      <ul className="rail-links">
        {LISTS.map(({ to, title, Icon }) => (
          <li key={to}>
            {/* Exact: every path starts with All documents' "/". */}
            <Link
              to={to}
              activeOptions={{ exact: true }}
              className="rail-link"
              onClick={onNavigate}
            >
              <Icon {...ICON} />
              <span className="rail-label">{title}</span>
            </Link>
          </li>
        ))}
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
