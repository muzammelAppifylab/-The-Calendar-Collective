import {type QueryClient, useQuery} from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  type ErrorComponentProps,
  Link,
  lazyRouteComponent,
  Outlet,
  redirect,
  useMatches,
  useNavigate,
  useRouter,
  useRouterState,
} from '@tanstack/react-router';

import {BOOKING_NEEDS, type BookingNeed} from '../lib/booking';
import {useEffect, useRef, useState} from 'react';

import {SITE} from '../content/site';
import {ACTIVITY_SEARCH_MAX, type ActivityKind, type ActivityPeriod, isActivityKind, isActivityPeriod} from '../lib/activity';
import {CONTACT_ID_RE} from '../lib/contacts';
import {readCode} from '../lib/events';
import type {Extra} from '../lib/extras';
import {backendOnly} from '../platform/backend-only';
import {logout} from '../platform/browser';
import {
  activityQuery,
  type ActivityFilter,
  analyticsFilterOf,
  analyticsQuery,
  popularTimesQuery,
  type AnalyticsSearch,
  appointmentsQuery,
  bookingCalendarQuery,
  bookingSettingsQuery,
  bookingsQuery,
  contactsQuery,
  bookingFilterOf,
  type BookingTab,
  BOOKING_TABS,
  browserTimeZone,
  defaultBookingView,
  extrasQuery,
  firstAuditQuery,
  myBookingsQuery,
  firstTodayBookingsQuery,
  firstUpcomingBookingsQuery,
  NO_APPOINTMENT_FILTER,
  firstUsersQuery,
  healthQuery,
  hostCalendarsQuery,
  hostProfileQuery,
  meQuery,
  permissionsQuery,
  rolesQuery,
  schedulesQuery,
  sessionsQuery,
  siteQuery,
  timeOffQuery,
  twoFactorQuery,
  STAFF_FILTER,
  usersQuery,
  webhooksQuery,
} from './queries';
import {ConnectBar} from './connect-now';
import {contactSetupQuery} from './contact-api';
import {firstMode, visibleRange} from './calendar-dates';
import {allowed, type Gate, isStaff, SELLING_TABS, SETTINGS_GATE, SETTINGS_TABS, type SettingsTab} from './settings-nav';
import {useMe, useSite} from './shared';
import {
  Avatar,
  Button,
  buttonClass,
  ConfirmProvider,
  EmptyState,
  Icon,
  IconButton,
  type IconName,
  LoadingBlock,
  Menu,
  type MenuItem,
  ToastProvider,
} from './ui';

/**
 * An address's own values, checked. What `check` leaves out is really gone: the router would otherwise hand the screen the
 * address's own (an old link's `?tab=events`), and the screen could not load.
 */
const only = <F extends (search: Record<string, unknown>) => object>(names: readonly string[], check: F): F =>
  ((search: Record<string, unknown>) => ({...Object.fromEntries(names.map(name => [name, undefined])), ...check(search)})) as F;

/** `?new=1`: open the screen's create drawer (the sidebar's Create menu links here). */
const newSearch = (search: Record<string, unknown>): {new?: 1} =>
  search.new === 1 || search.new === '1' ? {new: 1} : {};

/**
 * The portal's screens: a TanStack Router app under `/dashboard` (basepath),
 * served by `src/pages/portal/[...path].astro` (signed-in users only), with
 * data from the Site API through TanStack Query. Links INSIDE the portal use
 * `<Link>`; links to the website (`/`, `/blog/`, `/account/…`) are plain
 * `<a href>`.
 *
 * Add a screen (all five, every time):
 *   1. its reads as `queryOptions` in `queries.ts`, used by the screen with `useQuery(x)`;
 *   2. the component in `screens/<name>.tsx` (a named export);
 *   3. a `createRoute` below: literal `path`, `staticData.title` (the top bar
 *      and the tab), a `loader` that warms its queries, and the component
 *      LAZY (`lazyRouteComponent(() => import('./screens/<name>'), 'Name')`)
 *      so its code loads on first use (or on hover), never in the first bundle;
 *   4. its route in `routeTree`;
 *   5. one item in `NAV_GROUPS`.
 * Never a plain `<a href>` to a portal path: it reloads the whole app.
 */

declare module '@tanstack/react-router' {
  interface StaticDataRouteOption {
    /** The screen's name: the top bar's `<h1>` and the tab's title. */
    title?: string;
  }
}

/**
 * Warm a screen's queries before it renders (on navigation, and on hover via
 * `defaultPreload: 'intent'`). A failed read is NOT thrown: the screen shows
 * the error in place from the same query, as it always has.
 */
const warm = (...reads: Promise<unknown>[]) => Promise.all(reads.map(read => read.catch(() => undefined))).then(() => undefined);

/** While a slow screen loads (after `defaultPendingMs`). */
export function RoutePending() {
  return (
    <div className="app-page">
      <LoadingBlock rows={4} />
    </div>
  );
}

/** A screen that failed to render or to load its code (an old tab after a Publish: reload). */
export function RouteError({error}: ErrorComponentProps) {
  const router = useRouter();
  const failure = error instanceof Error ? error : new Error('Something went wrong.');
  const stale = /dynamically imported module|module script|Importing a module/i.test(failure.message);
  return (
    <div className="app-page">
      <EmptyState
        icon={stale ? 'refresh' : 'alert'}
        title={stale ? 'This dashboard was updated' : 'This screen could not load'}
        action={
          <Button variant="secondary" icon="refresh" onClick={() => (stale ? window.location.reload() : void router.invalidate())}>
            {stale ? 'Reload' : 'Try again'}
          </Button>
        }>
        {stale ? 'Reload to get the new version.' : failure.message}
      </EmptyState>
    </div>
  );
}

type NavItem = Gate & {
  to: string;
  label: string;
  icon: IconName;
  exact?: boolean;
  /** Only once one of these tools is on (Settings › Extra tools). */
  extra?: Extra[];
};

/** Backend only (`site-mode.json`): no website, so no link back to it. */
const hasWebsite = !backendOnly;

/**
 * The sidebar, in groups named for what somebody came to do. `ability` hides an item the visitor may not use, and a
 * group with nothing left in it; that only HIDES it, the route's guard is the enforcement.
 */
const NAV_GROUPS: {title?: string; items: NavItem[]}[] = [
  {
    items: [
      {to: '/', label: 'Overview', icon: 'dashboard', exact: true},
      {to: '/analytics', label: 'Analytics', icon: 'chart', ability: ['seeBookings', 'seeOwnBookings']},
    ],
  },
  {
    title: 'Bookings',
    items: [
      {to: '/bookings', label: 'Bookings', icon: 'calendar-check', ability: ['seeBookings', 'seeOwnBookings']},
      {to: '/contacts', label: 'Clients', icon: 'contact', ability: ['seeBookings', 'seeOwnBookings']},
    ],
  },
  {
    title: 'Services',
    items: [
      // Who only has bookings finds the events there: the list of people and the door.
      {to: '/appointments', label: 'Services', icon: 'calendar', ability: ['manageAppointments', 'manageOwnAppointments', 'seeSetup', 'seeBookings', 'seeOwnBookings']},
      {to: '/availability', label: 'Availability', icon: 'clock', ability: ['manageSchedules', 'manageOwnSchedules', 'seeSetup']},
      {to: '/payments', label: 'Selling', icon: 'credit-card', ability: ['managePayments', 'seePayments'], extra: ['packages', 'coupons', 'paylinks']},
    ],
  },
  {
    title: 'Team',
    items: [
      {to: '/users', label: 'People', icon: 'users', ability: 'manageUsers'},
      {to: '/roles', label: 'Roles', icon: 'shield', ability: 'manageRoles'},
      {to: '/activity', label: 'Activity', icon: 'activity', ability: 'readAudit'},
    ],
  },
  {
    title: 'Website',
    items: [
      {to: '/profile', label: 'Your page', icon: 'globe', ability: ['manageHostProfiles', 'manageOwnHostProfile', 'seeSetup']},
      // Its News part is for who manages every booking and sees the addresses.
      {to: '/emails', label: 'Emails', icon: 'mail', ability: ['manageAppointments', 'manageOwnAppointments', 'seeSetup'], together: ['manageBookings', 'seeBookingEmails']},
      {to: '/webhooks', label: 'Webhooks and API', icon: 'code', ability: ['manageWebhooks', 'seeWebhooks', 'manageApiKeys'], extra: ['webhooks', 'api']},
    ],
  },
];

/** Set once: at the bottom of the menu. */
const SETTINGS_ITEM: NavItem = {to: '/settings', label: 'Settings', icon: 'settings', ...SETTINGS_GATE};

/** A client's whole menu; staff have these two in the menu under their name. */
const CLIENT_ITEMS: NavItem[] = [
  {to: '/my-bookings', label: 'Your bookings', icon: 'calendar'},
  {to: '/account', label: 'Your account', icon: 'user'},
];

/** The screen's title for the top bar and the tab: the deepest route's `staticData.title`. */
function useScreenTitle() {
  const matches = useMatches();
  return [...matches].reverse().find(match => match.staticData.title)?.staticData.title ?? 'Dashboard';
}

/**
 * After every in-app navigation (never the first load): the tab title says
 * where you are, and focus moves to the screen's `<h1>` so keyboard and
 * screen reader users start at the new screen (it is read out), as after a
 * page load.
 */
function useNavigationFocus(title: string, siteName: string | undefined) {
  const heading = useRef<HTMLHeadingElement>(null);
  const resolved = useRouterState({select: s => s.resolvedLocation?.pathname});
  const first = useRef(true);
  // "<title> · <site>", as App.astro writes it on the first load.
  const [fallbackName] = useState(() => document.title.split(' · ').slice(1).join(' · ') || 'My site');
  useEffect(() => {
    document.title = `${title} · ${siteName ?? fallbackName}`;
  }, [title, siteName, fallbackName]);
  useEffect(() => {
    if (!resolved) return;
    if (first.current) {
      first.current = false;
      return;
    }
    heading.current?.focus({preventScroll: true});
  }, [resolved]);
  return {heading, resolved};
}

type Theme = 'system' | 'light' | 'dark';
const THEME_KEY = 'site:theme';

/** Light, dark or the device's: `data-theme` on <html> (global.css), remembered in this browser. */
function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      return saved === 'light' || saved === 'dark' ? saved : 'system';
    } catch {
      return 'system';
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = theme;
    try {
      if (theme === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Storage blocked: the choice lasts until the tab closes.
    }
  }, [theme]);
  return [theme, setTheme] as const;
}

/**
 * The app shell (after Zapier): a full-width top bar (brand / screen title,
 * theme, the user's menu), a sidebar (Create menu, grouped nav, Settings and the way back to
 * the website at the bottom) and the screen beside it; a drawer with a scrim on small screens. Every screen renders
 * inside it, with toasts (`useToast`) and confirmations (`useConfirm`)
 * mounted once here. Nothing here reloads the page.
 */
const rootRoute = createRootRouteWithContext<{queryClient: QueryClient}>()({
  component: function Root() {
    return (
      <ToastProvider>
        <ConfirmProvider>
          <Shell />
        </ConfirmProvider>
      </ToastProvider>
    );
  },
  notFoundComponent: () => (
    <div className="app-page">
      <EmptyState
        icon="search"
        title="This page does not exist"
        action={
          <Link className={buttonClass({variant: 'secondary'})} to="/">
            Back to the overview
          </Link>
        }>
        The link may be old, or the page was moved.
      </EmptyState>
    </div>
  ),
});

function Shell() {
  const me = useMe();
  const site = useSite();
  const navigate = useNavigate();
  const title = useScreenTitle();
  const siteName = site.data?.site?.name;
  // The address inside the portal, without its `/dashboard`.
  const at = useRouterState({select: s => s.matches.at(-1)?.fullPath.replace(/\/+$/, '') || '/'});
  const {heading, resolved} = useNavigationFocus(title, siteName);
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  // `logout()` reloads the page when it is done, so pending never needs resetting.
  const [signingOut, setSigningOut] = useState(false);
  const viewer = me.data?.viewer;
  const abilities = me.data?.abilities;
  const staff = isStaff(abilities);
  // Read only once there is somebody to show a tool to: a client may not.
  const extras = useQuery({...extrasQuery, enabled: staff}).data?.on ?? [];
  // Signed out meanwhile (or never signed in, in the editor Preview, where
  // the host page cannot see the session): go and sign in, then come back.
  const signedOut = viewer !== undefined && viewer.state !== 'user';
  useEffect(() => {
    if (!signedOut) return;
    const back = encodeURIComponent(`${window.location.pathname}${window.location.search}`);
    window.location.replace(`/account/login/?next=${back}`);
  }, [signedOut]);
  // The drawer closes on navigation and on Esc.
  useEffect(() => setOpen(false), [resolved]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  if (signedOut) return null;

  // The site's name from the platform; the platform's own name until one is set.
  const name = siteName ?? SITE.name;
  const logo = site.data?.site?.logo;
  // The sidebar's Create menu: only what this visitor may create (the screen opens its drawer on `?new=1`).
  const createItems: MenuItem[] = [
    ...(abilities?.manageBookings || abilities?.manageOwnBookings
      ? [{label: 'Booking', icon: 'calendar-check' as const, onSelect: () => void navigate({to: '/bookings', search: {new: 1}})}]
      : []),
    ...(abilities?.manageBookings ? [{label: 'Client', icon: 'user-plus' as const, onSelect: () => void navigate({to: '/contacts', search: {new: 1}})}] : []),
    ...(abilities?.manageAppointments || abilities?.manageOwnAppointments
      ? [{label: 'Service', icon: 'calendar' as const, onSelect: () => void navigate({to: '/appointments', search: {new: 1}})}]
      : []),
  ];
  const onlyCreate = createItems.length === 1 && createItems[0] !== 'separator' ? createItems[0] : null;
  // The same three choices in the theme button, the current one checked.
  const themeItems: MenuItem[] = [
    {label: 'Light', icon: 'sun', checked: theme === 'light', onSelect: () => setTheme('light')},
    {label: 'Dark', icon: 'moon', checked: theme === 'dark', onSelect: () => setTheme('dark')},
    {label: 'Same as this device', icon: 'monitor', checked: theme === 'system', onSelect: () => setTheme('system')},
  ];
  const groups = [...NAV_GROUPS, ...(staff ? [] : [{items: CLIENT_ITEMS}])]
    .map(group => ({...group, items: group.items.filter(item => allowed(item, abilities) && (!item.extra || item.extra.some(name => extras.includes(name))))}))
    .filter(group => group.items.length);
  /** Opened by its address, without what its menu item asks for: say so once, instead of a screen full of refusals. */
  const here = [...NAV_GROUPS.flatMap(group => group.items), SETTINGS_ITEM].find(item => item.to === at);
  const closed = Boolean(abilities && here && !allowed(here, abilities));
  /** Only one of its tools is on: the menu names that one, as its page does. */
  const labelOf = (item: NavItem) => {
    const tools = item.to === '/payments' ? SELLING_TABS.filter(tool => extras.includes(tool.extra)) : [];
    return tools.length === 1 ? tools[0]!.label : item.label;
  };
  const navLink = (item: NavItem) => (
    <Link key={item.to} to={item.to} className="app-nav-link" activeOptions={{exact: item.exact ?? false}}>
      <Icon name={item.icon} size={18} />
      {labelOf(item)}
    </Link>
  );
  return (
    <div className="app-shell" data-nav-open={open ? '' : undefined}>
      <header className="app-topbar">
        <IconButton
          className="app-menu-button"
          icon={open ? 'x' : 'menu'}
          label={open ? 'Close the menu' : 'Open the menu'}
          aria-expanded={open}
          onClick={() => setOpen(value => !value)}
        />
        <a className="app-brand" href="/">
          <span className="app-brand-mark"><img src={logo || '/logo.svg'} alt="" /></span>
          <span className="app-brand-name">{name}</span>
        </a>
        {/* The screen's title: hidden (the page shows it big), still the <h1> that focus moves to. */}
        <h1 className="app-title visually-hidden" ref={heading} tabIndex={-1}>
          {title}
        </h1>
        <div className="app-topbar-actions">
          <Menu
            label={`Theme: ${theme}`}
            trigger={<Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'monitor'} size={18} />}
            items={themeItems}
          />
          {viewer && (
            <Menu
              label={`Account menu for ${viewer.name ?? 'you'}`}
              trigger={
                <>
                  {signingOut ? <span className="spinner" aria-hidden="true" /> : <Avatar name={viewer.name ?? ''} size="sm" />}
                  <span className="app-viewer-name">{signingOut ? 'Signing out…' : viewer.name}</span>
                  <Icon name="chevron-down" size={16} />
                </>
              }
              disabled={signingOut}
              header={
                <>
                  <span className="menu-header-name">{viewer.name || 'Signed in'}</span>
                  {/* The owner's email is never known to the site (auth.md): say who they are instead. */}
                  <span className="menu-header-email">{viewer.email || (viewer.platformOwner ? 'Owner of this site' : '')}</span>
                </>
              }
              items={[
                {label: 'Your account', icon: 'user', onSelect: () => void navigate({to: '/account'})},
                // What they booked themselves, as a client.
                ...(staff ? [{label: 'Bookings you made', icon: 'calendar' as const, onSelect: () => void navigate({to: '/my-bookings'})}] : []),
                ...(hasWebsite
                  ? [{label: 'Back to the website', icon: 'globe' as const, onSelect: () => window.location.assign('/')}]
                  : []),
                'separator',
                {
                  label: 'Sign out',
                  icon: 'log-out',
                  onSelect: () => {
                    setSigningOut(true);
                    void logout();
                  },
                },
              ]}
            />
          )}
        </div>
      </header>

      <aside className="app-sidebar" aria-label="Sidebar">
        {/* One thing to create: the button opens its drawer at once, no one-item menu. */}
        {onlyCreate && (
          <div className="app-create">
            <button type="button" className="menu-trigger" onClick={onlyCreate.onSelect}>
              <Icon name="plus" size={18} />
              Create
            </button>
          </div>
        )}
        {createItems.length > 1 && (
          <div className="app-create">
            <Menu
              label="Create"
              align="start"
              trigger={
                <>
                  <Icon name="plus" size={18} />
                  Create
                </>
              }
              items={createItems}
            />
          </div>
        )}
        <nav className="app-nav" aria-label="Dashboard">
          {groups.map((group, i) => (
            <div key={group.title ?? `plain-${i}`} className="app-nav-group" role={group.title ? 'group' : undefined} aria-label={group.title}>
              {group.title && (
                <p className="app-nav-title" aria-hidden="true">
                  {group.title}
                </p>
              )}
              {group.items.map(navLink)}
            </div>
          ))}
        </nav>
        <div className="app-sidebar-foot">
          <nav className="app-nav app-nav-foot" aria-label="More">
            {allowed(SETTINGS_ITEM, abilities) && navLink(SETTINGS_ITEM)}
            {hasWebsite && (
              <a className="app-nav-link" href="/">
                <Icon name="arrow-left" size={18} />
                Back to the website
              </a>
            )}
          </nav>
        </div>
      </aside>
      <button type="button" className="app-scrim" aria-label="Close the menu" tabIndex={-1} onClick={() => setOpen(false)} />

      <div className="app-main">
        <main className="app-content" id="main">
          <ConnectBar />
          {closed ? (
            <div className="app-page">
              <EmptyState
                icon="lock"
                title="You don’t have access to this page"
                action={
                  <Link className={buttonClass({variant: 'secondary'})} to="/">
                    Back to the overview
                  </Link>
                }>
                Ask whoever manages this site if you need it.
              </EmptyState>
            </div>
          ) : (
            <Outlet />
          )}
        </main>
      </div>
    </div>
  );
}

// One `createRoute` per screen, with a LITERAL path (`<Link to>` is typed from
// them), a title, a loader over the screen's own queryOptions, a lazy screen.
const overviewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  staticData: {title: 'Overview'},
  loader: async ({context: {queryClient}}) => {
    // The tiles the visitor may see, as the screen's `enabled` flags decide.
    const [me] = await Promise.all([queryClient.ensureQueryData(meQuery).catch(() => null), warm(queryClient.ensureQueryData(healthQuery), queryClient.ensureQueryData(twoFactorQuery), queryClient.ensureQueryData(siteQuery))]);
    const can = me?.abilities;
    if (me && !isStaff(can)) return warm(queryClient.ensureInfiniteQueryData(myBookingsQuery('upcoming')));
    await warm(
      ...(can?.seeBookings || can?.seeOwnBookings
        ? [queryClient.ensureQueryData(firstTodayBookingsQuery()), queryClient.ensureQueryData(firstUpcomingBookingsQuery())]
        : []),
      ...(can?.manageUsers ? [queryClient.ensureQueryData(firstUsersQuery)] : []),
      ...(can?.readAudit ? [queryClient.ensureQueryData(firstAuditQuery)] : [])
    );
  },
  component: lazyRouteComponent(() => import('./screens/overview'), 'Overview'),
});
const accountRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/account',
  staticData: {title: 'Your account'},
  // `?tab=security`: a link can open one section of the account screen.
  validateSearch: only(['tab'], (search: Record<string, unknown>): {tab?: string} =>
    typeof search.tab === 'string' ? {tab: search.tab} : {}),
  loader: ({context: {queryClient}}) =>
    warm(
      queryClient.ensureQueryData(meQuery),
      queryClient.ensureQueryData(twoFactorQuery),
      queryClient.ensureQueryData(sessionsQuery)
    ),
  component: lazyRouteComponent(() => import('./screens/account'), 'Account'),
});
const myBookingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/my-bookings',
  staticData: {title: 'Your bookings'},
  loader: ({context: {queryClient}}) => warm(queryClient.ensureInfiniteQueryData(myBookingsQuery('upcoming'))),
  component: lazyRouteComponent(() => import('./screens/my-bookings'), 'MyBookings'),
});
const usersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/users',
  staticData: {title: 'People'},
  loader: ({context: {queryClient}}) => warm(queryClient.ensureInfiniteQueryData(usersQuery(STAFF_FILTER))),
  component: lazyRouteComponent(() => import('./screens/users'), 'Users'),
});
const rolesRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/roles',
  staticData: {title: 'Roles'},
  loader: ({context: {queryClient}}) =>
    warm(queryClient.ensureQueryData(rolesQuery), queryClient.ensureQueryData(permissionsQuery)),
  component: lazyRouteComponent(() => import('./screens/roles'), 'Roles'),
});
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite',
  staticData: {title: 'Role invitation'},
  component: lazyRouteComponent(() => import('./screens/invite'), 'Invite'),
});
const appointmentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/appointments',
  staticData: {title: 'Services'},
  // `?edit=12`: that service's form; `?limits=1`: the host's meeting limits (Availability links to both).
  // `?tab=events&event=12&code=K7QM2XRA`: the Events tab, one of them, and a ticket's code (its QR opens this).
  validateSearch: only(['new', 'edit', 'limits', 'tab', 'event', 'code'], (search: Record<string, unknown>): {new?: 1; edit?: number; limits?: 1; tab?: 'events' | 'templates' | 'forms'; event?: number; code?: string} => {
    const edit = Number(search.edit);
    if (search.tab === 'events') {
      const event = Number(search.event);
      const code = readCode(String(search.code ?? ''));
      return {tab: 'events' as const, ...(Number.isSafeInteger(event) && event > 0 ? {event, ...(code ? {code} : {})} : {})};
    }
    if (search.tab === 'templates' || search.tab === 'forms') return {tab: search.tab};
    return {...newSearch(search), ...(Number.isSafeInteger(edit) && edit > 0 ? {edit} : {}), ...(Number(search.limits) === 1 ? {limits: 1 as const} : {})};
  }),
  loader: ({context: {queryClient}}) =>
    warm(queryClient.ensureInfiniteQueryData(appointmentsQuery(NO_APPOINTMENT_FILTER)), queryClient.ensureQueryData(extrasQuery), queryClient.ensureQueryData(meQuery)),
  component: lazyRouteComponent(() => import('./screens/appointments'), 'Appointments'),
});
const availabilityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/availability',
  staticData: {title: 'Availability'},
  // `?mine=1`: the viewer's own hours, even when they have none yet (the Overview's "Set your weekly hours").
  validateSearch: only(['mine'], (search: Record<string, unknown>): {mine?: 1} => (Number(search.mine) === 1 ? {mine: 1} : {})),
  loader: ({context: {queryClient}}) =>
    warm(queryClient.ensureQueryData(schedulesQuery(null)), queryClient.ensureInfiniteQueryData(timeOffQuery(null)), queryClient.ensureQueryData(hostCalendarsQuery(null)), queryClient.ensureQueryData(meQuery)),
  component: lazyRouteComponent(() => import('./screens/availability'), 'Availability'),
});
const emailsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/emails',
  staticData: {title: 'Emails'},
  // `?appointment=12`: one service's booking emails (the appointment form links here). `?tab=news&add=1`: a new automatic email.
  validateSearch: only(['tab', 'appointment', 'add'], (search: Record<string, unknown>): {tab?: 'news' | 'team'; appointment?: number; add?: 1} => {
    const tab = (['news', 'team'] as const).find(item => item === search.tab);
    if (tab) return {tab, ...(tab === 'news' && Number(search.add) === 1 ? {add: 1 as const} : {})};
    const id = Number(search.appointment);
    return Number.isSafeInteger(id) && id > 0 ? {appointment: id} : {};
  }),
  loader: ({context: {queryClient}}) => warm(queryClient.ensureQueryData(meQuery), queryClient.ensureQueryData(extrasQuery)),
  component: lazyRouteComponent(() => import('./screens/emails'), 'Emails'),
});
/** Its address before it was "Emails": saved links go on working. */
const automationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/automations',
  validateSearch: only(['appointment'], (search: Record<string, unknown>): {appointment?: number} => {
    const id = Number(search.appointment);
    return Number.isSafeInteger(id) && id > 0 ? {appointment: id} : {};
  }),
  beforeLoad: ({search}) => {
    throw redirect({to: '/emails', search, replace: true});
  },
});
const webhooksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/webhooks',
  staticData: {title: 'Webhooks and API'},
  // `?tab=keys`: the API keys.
  validateSearch: only(['tab'], (search: Record<string, unknown>): {tab?: 'keys'} => (search.tab === 'keys' ? {tab: 'keys'} : {})),
  loader: ({context: {queryClient}}) => warm(queryClient.ensureQueryData(meQuery), queryClient.ensureQueryData(extrasQuery), queryClient.ensureQueryData(webhooksQuery)),
  component: lazyRouteComponent(() => import('./screens/webhooks'), 'Webhooks'),
});
const paymentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/payments',
  staticData: {title: 'Selling'},
  validateSearch: only(['tab'], (search: Record<string, unknown>): {tab?: 'links' | 'packages' | 'coupons'} => (search.tab === 'links' || search.tab === 'packages' || search.tab === 'coupons' ? {tab: search.tab} : {})),
  // Without a tab: the first of these tools that is on. None: Settings, where they are turned on.
  beforeLoad: async ({search, context: {queryClient}}) => {
    if (search.tab) return;
    const tools = await queryClient.ensureQueryData(extrasQuery).catch(() => null);
    const tab = SELLING_TABS.find(item => tools?.on.includes(item.extra))?.value;
    throw tab ? redirect({to: '/payments', search: {tab}, replace: true}) : redirect({to: '/settings', search: {tab: tools?.on.includes('ownpay') ? 'payments' : 'tools'}, replace: true});
  },
  loader: ({context: {queryClient}}) => warm(queryClient.ensureQueryData(extrasQuery), queryClient.ensureQueryData(meQuery)),
  component: lazyRouteComponent(() => import('./screens/selling'), 'Selling'),
});
const profileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/profile',
  staticData: {title: 'Your page'},
  loader: ({context: {queryClient}}) => warm(queryClient.ensureQueryData(hostProfileQuery(null)), queryClient.ensureQueryData(meQuery)),
  component: lazyRouteComponent(() => import('./screens/profile'), 'Profile'),
});
const bookingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/bookings',
  staticData: {title: 'Bookings'},
  // `?tab=pending`: a link can open one status tab (Upcoming is the default, no param);
  // `?view=calendar`: the calendar instead of the list.
  // `?needs=answer|refund|host`: only what waits for staff (the overview's notices link there).
  // `?new=1`: the "New booking" form (the sidebar's Create menu).
  // `?booking=12`: that booking's details (the overview's rows link there).
  validateSearch: only(['tab', 'view', 'needs', 'new', 'booking'], (search: Record<string, unknown>): {tab?: BookingTab; view?: 'calendar'; needs?: BookingNeed; new?: 1; booking?: number} => {
    const tab = BOOKING_TABS.find(item => item.value === search.tab)?.value;
    const needs = BOOKING_NEEDS.find(item => item === search.needs);
    const booking = Number(search.booking);
    return {...newSearch(search), ...(Number.isSafeInteger(booking) && booking > 0 ? {booking} : {}), ...(needs && search.view !== 'calendar' ? {needs} : {}), ...(tab && tab !== 'upcoming' ? {tab} : {}), ...(search.view === 'calendar' ? {view: 'calendar' as const} : {})};
  }),
  loaderDeps: ({search}) => ({tab: search.tab ?? 'upcoming', needs: search.needs ?? '', calendar: search.view === 'calendar'}) as const,
  loader: ({context: {queryClient}, deps}) =>
    warm(
      deps.calendar
        ? queryClient
            .ensureQueryData(bookingSettingsQuery)
            .then(s => s.settings.weekStartsOn)
            .catch(() => 1)
            .then(first => queryClient.ensureQueryData(bookingCalendarQuery({...visibleRange(firstMode(), new Date(), first), tz: browserTimeZone()})))
        : queryClient.ensureInfiniteQueryData(bookingsQuery(bookingFilterOf(defaultBookingView(deps.tab, deps.needs))))
    ),
  component: lazyRouteComponent(() => import('./screens/bookings'), 'Bookings'),
});
const contactsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/contacts',
  staticData: {title: 'Clients'},
  // `?new=1`: the "Add client" form (the sidebar's Create menu); `?client=u12`: that client's card (a name on a booking).
  validateSearch: only(['tab', 'new', 'client'], (search: Record<string, unknown>): {tab?: 'emails'; new?: 1; client?: string} => {
    if (search.tab === 'emails') return {tab: 'emails'};
    return {...newSearch(search), ...(typeof search.client === 'string' && CONTACT_ID_RE.test(search.client) ? {client: search.client} : {})};
  }),
  // Where news emails were before.
  beforeLoad: ({search}) => {
    if (search.tab === 'emails') throw redirect({to: '/emails', search: {tab: 'news'}, replace: true});
  },
  loader: ({context: {queryClient}}) => warm(queryClient.ensureQueryData(meQuery), queryClient.ensureQueryData(contactSetupQuery), queryClient.ensureInfiniteQueryData(contactsQuery({}))),
  component: lazyRouteComponent(() => import('./screens/contacts'), 'Contacts'),
});
const analyticsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/analytics',
  staticData: {title: 'Analytics'},
  // `?from=&to=` (days, both kept or neither), `?appointment=12`, `?host=3`: a filtered view can be shared or reloaded.
  validateSearch: only(['from', 'to', 'appointment', 'host'], (search: Record<string, unknown>): AnalyticsSearch => {
    const id = (value: unknown) => {
      const n = Number(value);
      return Number.isSafeInteger(n) && n > 0 ? n : undefined;
    };
    const day = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined);
    const from = day(search.from);
    const to = day(search.to);
    const appointment = id(search.appointment);
    const host = id(search.host);
    return {...(from && to ? {from, to} : {}), ...(appointment ? {appointment} : {}), ...(host ? {host} : {})};
  }),
  loaderDeps: ({search}) => search,
  loader: ({context: {queryClient}, deps}) => {
    const filter = analyticsFilterOf(deps);
    return warm(queryClient.ensureQueryData(analyticsQuery(filter)), queryClient.ensureQueryData(popularTimesQuery(filter)), queryClient.ensureQueryData(bookingSettingsQuery));
  },
  component: lazyRouteComponent(() => import('./screens/analytics'), 'Analytics'),
});
// Its code is in every live service's menu now: an old bookmark still lands somewhere.
const embedsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/embeds',
  beforeLoad: () => {
    throw redirect({to: '/appointments', replace: true});
  },
});
/** Its address before Settings was one screen: saved links go on working. */
const bookingSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/booking-settings',
  beforeLoad: () => {
    throw redirect({to: '/settings', replace: true});
  },
});
/** Links to a part of Settings from before it had tabs. */
const OLD_PARTS: Record<string, SettingsTab> = {'get-paid': 'payments', 'more-tools': 'tools'};
const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  staticData: {title: 'Settings'},
  // `?tab=payments`: one part of it.
  validateSearch: only(['tab'], (search: Record<string, unknown>): {tab?: SettingsTab} => {
    const tab = SETTINGS_TABS.find(item => item.value === search.tab)?.value;
    return tab ? {tab} : {};
  }),
  beforeLoad: ({location}) => {
    const tab = OLD_PARTS[location.hash];
    if (tab) throw redirect({to: '/settings', search: {tab}, replace: true});
  },
  loader: ({context: {queryClient}}) => warm(queryClient.ensureQueryData(meQuery), queryClient.ensureQueryData(extrasQuery), queryClient.ensureQueryData(bookingSettingsQuery)),
  component: lazyRouteComponent(() => import('./screens/settings'), 'Settings'),
});
const activityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/activity',
  staticData: {title: 'Activity'},
  // `?kind=&period=&who=`: the filters live in the URL, so a filtered view can be shared or reloaded.
  validateSearch: only(['kind', 'period', 'who'], (search: Record<string, unknown>): {kind?: ActivityKind; period?: ActivityPeriod; who?: string} => {
    const who = typeof search.who === 'string' ? search.who.trim().slice(0, ACTIVITY_SEARCH_MAX) : '';
    return {
      ...(isActivityKind(search.kind) ? {kind: search.kind} : {}),
      ...(isActivityPeriod(search.period) ? {period: search.period} : {}),
      ...(who ? {who} : {}),
    };
  }),
  loaderDeps: ({search}): ActivityFilter => ({kind: search.kind ?? '', period: search.period ?? '', who: search.who ?? ''}),
  loader: ({context: {queryClient}, deps}) => warm(queryClient.ensureInfiniteQueryData(activityQuery(deps))),
  component: lazyRouteComponent(() => import('./screens/activity'), 'Activity'),
});

export const routeTree = rootRoute.addChildren([
  overviewRoute,
  accountRoute,
  myBookingsRoute,
  appointmentsRoute,
  availabilityRoute,
  emailsRoute,
  automationsRoute,
  webhooksRoute,
  paymentsRoute,
  profileRoute,
  bookingsRoute,
  contactsRoute,
  analyticsRoute,
  embedsRoute,
  settingsRoute,
  bookingSettingsRoute,
  usersRoute,
  rolesRoute,
  inviteRoute,
  activityRoute,
]);
