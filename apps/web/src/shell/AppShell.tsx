import { Outlet } from '@tanstack/react-router';
import { SignInProblemAlert } from '../auth/SignInProblemAlert';
import { usePreferences } from '../preferences-store';
import { NewDocumentButton } from '../documents/NewDocumentButton';
import { AccountMenu } from './AccountMenu';
import { useLayout } from './layout';
import { PhoneNavigation } from './PhoneNavigation';
import { ShareDialog } from '../sharing/ShareDialog';
import { Rail } from './Rail';
import { useDismissibleTooltips } from './dismissible-tooltips';
import './AppShell.css';

/**
 * The signed-in layout (design system §4.3, §4.5): the rail beside the main area, or on
 * phones a top bar whose menu button opens the rail as a drawer.
 */
export function AppShell() {
  const layout = useLayout();
  const railCollapsed = usePreferences((state) => state.railCollapsed);
  const setRailCollapsed = usePreferences((state) => state.setRailCollapsed);
  const tooltipsDismissed = useDismissibleTooltips();
  const dismissed = tooltipsDismissed ? 'true' : undefined;

  const main = (
    <main className="app-main">
      <SignInProblemAlert />
      <Outlet />
    </main>
  );

  if (layout === 'phone') {
    return (
      <div className="app-shell" data-layout="phone" data-tooltips-dismissed={dismissed}>
        <PhoneNavigation account={<AccountMenu collapsed={false} />}>{main}</PhoneNavigation>
        <ShareDialog />
      </div>
    );
  }

  // A tablet starts collapsed and a desktop expanded, until the user chooses.
  const collapsed = railCollapsed ?? layout === 'tablet';
  return (
    <div className="app-shell" data-layout={layout} data-tooltips-dismissed={dismissed}>
      <Rail
        collapsed={collapsed}
        onCollapsedChange={setRailCollapsed}
        newDocument={<NewDocumentButton iconOnly={collapsed} />}
        account={<AccountMenu collapsed={collapsed} />}
      />
      {main}
      <ShareDialog />
    </div>
  );
}
