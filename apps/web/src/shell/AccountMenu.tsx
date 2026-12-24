import { useRouteContext } from '@tanstack/react-router';
import { useLiveQuery } from 'dexie-react-hooks';
import { CircleUser } from 'lucide-react';
import { SignOutDialog } from '../auth/SignOutDialog';
import { useSignOut } from '../auth/use-sign-out';
import { usePreferences } from '../preferences-store';
import type { ThemeSetting } from '../theme/theme';
import { Menu, type MenuEntry } from './Menu';
import './AccountMenu.css';

const THEME_CHOICES: { setting: ThemeSetting; label: string }[] = [
  { setting: 'dark', label: 'Dark' },
  { setting: 'light', label: 'Light' },
  { setting: 'system', label: 'Match system' },
];

/**
 * The account button at the bottom of the rail and its menu (design system §4.2): the user's
 * name and email, Theme, and Sign out. The name comes from the user's own profile, which
 * the sync worker pulls; until it has, the menu says "Your account".
 */
export function AccountMenu({ collapsed }: { collapsed: boolean }) {
  const { db, userId } = useRouteContext({ from: '/_signed-in' });
  const profile = useLiveQuery(() => db.profiles.get(userId), [db, userId]);
  const known = profile !== undefined && profile.deletedAt === null ? profile : undefined;
  const name = known?.displayName ?? 'Your account';
  const email = known?.email ?? null;

  const theme = usePreferences((state) => state.theme);
  const setTheme = usePreferences((state) => state.setTheme);
  const { signOut, pending, waiting, message, asking } = useSignOut(userId);

  const entries: MenuEntry[] = [
    {
      kind: 'group',
      label: 'Theme',
      entries: THEME_CHOICES.map(({ setting, label }) => ({
        kind: 'radio',
        label,
        checked: theme === setting,
        onSelect: () => {
          setTheme(setting);
        },
      })),
    },
    {
      kind: 'item',
      label: 'Sign out',
      disabled: pending,
      onSelect: () => {
        void signOut();
      },
    },
  ];

  return (
    <div className="account-menu">
      <Menu
        label="Account"
        // The name includes the words the button shows (WCAG 2.5.3), so voice control finds it.
        buttonLabel={collapsed ? 'Account' : `${name}, Account`}
        buttonClassName="rail-link"
        button={
          <>
            <CircleUser size={18} strokeWidth={1.75} aria-hidden />
            <span className="rail-label">{collapsed ? 'Account' : name}</span>
          </>
        }
        header={
          <div className="account-menu-header">
            <p className="account-menu-name">{name}</p>
            {email !== null && <p className="account-menu-email text-secondary">{email}</p>}
          </div>
        }
        entries={entries}
      />
      {waiting && (
        <p role="status" className="account-menu-alert text-secondary">
          Signing out…
        </p>
      )}
      {asking !== null && (
        <div
          // On a phone this is inside the drawer, which would close on the dialog's Escape. Only
          // stopped, not prevented: the browser still has to close the dialog.
          onKeyDown={(event) => {
            if (event.key === 'Escape') event.stopPropagation();
          }}
        >
          <SignOutDialog
            documents={asking.documents}
            onConfirm={asking.confirm}
            onCancel={asking.cancel}
          />
        </div>
      )}
      {message !== null && (
        <p role="alert" className="account-menu-alert error">
          {message}
        </p>
      )}
    </div>
  );
}
