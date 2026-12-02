import { createLink, createRootRoute, Navigate, Outlet, useLocation, useRouterState } from '@tanstack/react-router';
import { CompassIcon } from 'lucide-react';
import { UsersRoleEnum } from '@/__generated__/graphql';
import { AppLayout } from '@/components/layouts/app-layout';
import { AppBarItem, SidebarItem } from '@/components/sidebar';
import { Button } from '@/components/ui/button';
import { Layers, Library, LogOut, Server, Settings } from '@/components/ui/icons';
import { useThemePreference } from '@/components/ui/theme-preference';
import { ToastProvider } from '@/components/ui/toast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useMe, useRouterStatus, useSignOut } from '@/lib/queries';
import { useHasSession } from '@/lib/session';
import { CanManageProvider } from '@/lib/viewer';

/** The root route: the app frame around every signed-in page, or the sign-in pages on their own. */
export const Route = createRootRoute({
  component: RootComponent,
});

/** The pages a signed-out browser may open: sign-in, and where a provider sign-in lands. */
const SIGN_IN_PATHS: ReadonlySet<string> = new Set(['/login', '/auth/sso', '/auth/link']);

/**
 * The places of the app. `footer` ones sit at the foot of the sidebar, as cubeui apps put Settings; the
 * narrow-screen bar has no foot, so it shows every place.
 */
const NAV_ITEMS = [
  { to: '/', label: 'Servers', icon: Server, placement: 'main' },
  { to: '/browse', label: 'Browse', icon: CompassIcon, placement: 'main' },
  { to: '/workspaces', label: 'Workspaces', icon: Layers, placement: 'main' },
  { to: '/registries', label: 'Registries', icon: Library, placement: 'main' },
  { to: '/settings', label: 'Settings', icon: Settings, placement: 'footer' },
] as const;

const MAIN_ITEMS = NAV_ITEMS.filter((item) => item.placement === 'main');
const FOOTER_ITEMS = NAV_ITEMS.filter((item) => item.placement === 'footer');

const SidebarLink = createLink(SidebarItem);
const BarLink = createLink(AppBarItem);

/**
 * The root of every screen: a sign-in page on its own, the app frame while signed in, and otherwise a redirect to
 * sign-in that comes back to the page asked for.
 *
 * @returns The screen, with the tooltip provider and the toaster around it.
 *
 * @remarks
 * The session goes when the user signs out or the server answers UNAUTHENTICATED; either sends the browser here.
 */
function RootComponent() {
  // Applies the stored theme on every screen and keeps System in step with the device.
  useThemePreference();
  const location = useLocation();
  // The page on screen, which lags the address while the next page loads. Leaving sign-in, the card stays on its own
  // until the page the frame will hold is ready, rather than the frame drawing itself around the card for a moment.
  const shownPath = useRouterState({ select: (state) => state.resolvedLocation?.pathname ?? state.location.pathname });
  const hasSession = useHasSession();
  const isShowingSignIn = SIGN_IN_PATHS.has(shownPath);
  const isGoingToSignIn = SIGN_IN_PATHS.has(location.pathname);
  const next = location.href === '/' ? undefined : location.href;

  /**
   * Picks the screen.
   *
   * @returns The sign-in page bare, nothing while it loads, the frame while signed in, or the redirect to sign-in.
   */
  const screen = () => {
    if (isShowingSignIn) {
      return <Outlet />;
    }
    if (isGoingToSignIn) {
      return null;
    }
    return hasSession ? <AppFrame /> : <Navigate to="/login" search={{ next }} replace />;
  };

  return (
    <TooltipProvider>
      <ToastProvider>{screen()}</ToastProvider>
    </TooltipProvider>
  );
}

/** The pages only someone who may manage servers has a use for. */
const MANAGER_PATHS: ReadonlySet<string> = new Set(['/browse', '/registries']);

/**
 * The signed-in app: the layout with its navigation, the running-servers status, who is signed in, the sign-out button
 * and the page.
 *
 * @returns The frame around the matched route.
 */
function AppFrame() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { data } = useRouterStatus();
  const signOut = useSignOut();
  const me = useMe();
  // Until it is known, as for an admin: the server refuses what a user may not do.
  const canManage = me.data === undefined || me.data.role === UsersRoleEnum.Admin;
  const account = me.data ? me.data.name || me.data.email : undefined;
  const status = data ? `${data.runningCount}/${data.serverCount} servers running` : undefined;
  // Servers owns "/" and the detail pages under /servers; every other place owns the paths under it.
  const isActive = (to: string) =>
    to === '/'
      ? pathname === '/' || pathname.startsWith('/servers/')
      : pathname === to || pathname.startsWith(`${to}/`);

  /** Browse and Registries are for installing. */
  const isShown = ({ to }: { to: string }) => canManage || MANAGER_PATHS.has(to) === false;

  return (
    <AppLayout
      sidebarNavSlot={MAIN_ITEMS.filter(isShown).map(({ to, label, icon: Icon }) => (
        <SidebarLink key={to} to={to} label={label} iconSlot={<Icon />} active={isActive(to)} />
      ))}
      sidebarFooterNavSlot={FOOTER_ITEMS.filter(isShown).map(({ to, label, icon: Icon }) => (
        <SidebarLink key={to} to={to} label={label} iconSlot={<Icon />} active={isActive(to)} />
      ))}
      barNavSlot={NAV_ITEMS.filter(isShown).map(({ to, label, icon: Icon }) => (
        <BarLink key={to} to={to} label={label} iconSlot={<Icon />} active={isActive(to)} />
      ))}
      status={status}
      account={account}
      actionSlot={
        <Button
          variant="outline"
          size="icon-sm"
          aria-label="Sign out"
          hint={account ? `Sign out ${account}` : 'Sign out'}
          loading={signOut.isPending}
          onClick={() => signOut.mutate()}
          iconSlot={<LogOut />}
        />
      }
      contentSlot={
        <CanManageProvider value={canManage}>
          <Outlet />
        </CanManageProvider>
      }
    />
  );
}
