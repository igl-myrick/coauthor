import { Outlet } from '@tanstack/react-router';
import { SignInProblemAlert } from '../auth/SignInProblemAlert';
import { usePreferences } from '../preferences-store';
import { ImportButton } from '../documents/ImportButton';
import { NewDocumentButton } from '../documents/NewDocumentButton';
import { AccountMenu } from './AccountMenu';
import { AppAnnouncement } from './AppAnnouncement';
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

  const phone = layout === 'phone';
  // A tablet starts collapsed and a desktop expanded, until the user chooses.
  const collapsed = railCollapsed ?? layout === 'tablet';

  // One tree in every layout: only the rail, the phone's top bar and its drawer come and go
  // around the page, so the routed screen and the share dialog keep their place when the
  // layout changes (rotating a phone) and nothing in them remounts.
  return (
    <div className="app-shell" data-layout={layout} data-tooltips-dismissed={dismissed}>
      {!phone && (
        <Rail
          collapsed={collapsed}
          onCollapsedChange={setRailCollapsed}
          newDocument={<NewDocumentButton iconOnly={collapsed} />}
          importDocument={<ImportButton iconOnly={collapsed} />}
          account={<AccountMenu collapsed={collapsed} />}
        />
      )}
      <PhoneNavigation
        phone={phone}
        account={<AccountMenu collapsed={false} />}
        importDocument={<ImportButton />}
      >
        <main className="app-main">
          <SignInProblemAlert />
          <Outlet />
        </main>
      </PhoneNavigation>
      <ShareDialog />
      <AppAnnouncement />
    </div>
  );
}
