import { Outlet } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { SignInProblemAlert } from '../auth/SignInProblemAlert';
import { SignOutButton } from '../auth/SignOutButton';
import { usePreferences } from '../preferences-store';
import { useLayout } from './layout';
import { PhoneNavigation } from './PhoneNavigation';
import { Rail } from './Rail';
import './AppShell.css';

/**
 * The signed-in layout (design system §4.3, §4.5): the rail beside the main area, or on
 * phones a top bar whose menu button opens the rail as a drawer.
 */
export function AppShell() {
  const layout = useLayout();
  const railCollapsed = usePreferences((state) => state.railCollapsed);
  const setRailCollapsed = usePreferences((state) => state.setRailCollapsed);
  const account: ReactNode = <SignOutButton />;

  const main = (
    <main className="app-main">
      <SignInProblemAlert />
      <Outlet />
    </main>
  );

  if (layout === 'phone') {
    return (
      <div className="app-shell" data-layout="phone">
        <PhoneNavigation account={account} />
        {main}
      </div>
    );
  }

  // A tablet starts collapsed and a desktop expanded, until the user chooses.
  const collapsed = railCollapsed ?? layout === 'tablet';
  return (
    <div className="app-shell" data-layout={layout}>
      <Rail collapsed={collapsed} onCollapsedChange={setRailCollapsed} account={account} />
      {main}
    </div>
  );
}
