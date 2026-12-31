import {useQuery} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {type ReactNode, useState} from 'react';

import type {BookingAdminRow} from '../../lib/booking';
import {REFUND_HOW} from '../../lib/sales';
import {backendOnly} from '../../platform/backend-only';
import {describe} from '../activity-words';
import {ConnectCard} from '../connect-now';
import {BookingStatusBadge, formatDay, formatTimeRange, tagClass} from '../booking-shared';
import {
  attentionQuery,
  emailProblemQuery,
  firstAuditQuery,
  firstTodayBookingsQuery,
  firstUpcomingBookingsQuery,
  firstUsersQuery,
  healthQuery,
  pausedServicesQuery,
  siteQuery,
  twoFactorQuery,
} from '../queries';
import {RecordingsToSave} from './recordings-to-save';
import {type SetupStep, useBookingSetup} from '../setup-steps';
import {WAITING_TEXT, waitingTitle} from '../waiting-words';
import {ago, pageCount, useMe, useStartBooking, when} from '../shared';
import {Button, buttonClass, Card, EmptyState, ErrorNote, Icon, type IconName, LoadingBlock, Notice, PageHeader, ProgressBar, Stat, useToast} from '../ui';

/**
 * `/` of the dashboard: a greeting, what needs attention, stat tiles, then
 * Upcoming bookings beside the setup checklist (until it is done or hidden), then recent activity. Every
 * number is cheap (a first page, never a count): docs/agent/performance.md.
 *
 * Make it YOURS: swap the tiles for the numbers your app is about (bookings
 * today, open orders), each from a first page or a counter kept on write.
 */

/**
 * The name the owner's account gets when "View as admin" first makes it (`src/platform/auth/owner.ts`).
 * It is a placeholder, not a name: "Welcome back, Site" would read as a mistake.
 */
const OWNER_PLACEHOLDER_NAME = 'Site owner';

/** A first name to greet, or null: never the owner's placeholder. */
function firstNameOf(viewer: {name?: string | null; platformOwner?: boolean} | undefined): string | null {
  const name = viewer?.name?.trim();
  if (!name || (viewer?.platformOwner && name === OWNER_PLACEHOLDER_NAME)) return null;
  return name.split(/\s+/)[0] ?? null;
}

const HIDDEN_KEY = 'site:setup-hidden';

/** The steps left when this person hid the checklist, in this browser. A new step brings it back. */
function useHiddenSteps(viewerId: number | null | undefined) {
  const [picked, setPicked] = useState<string[] | null>(null);
  const key = `${HIDDEN_KEY}:${viewerId ?? 0}`;
  const read = (): string[] => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(saved) ? saved.map(String) : [];
    } catch {
      return [];
    }
  };
  const save = (labels: string[]) => {
    setPicked(labels);
    try {
      if (labels.length) localStorage.setItem(key, JSON.stringify(labels));
      else localStorage.removeItem(key);
    } catch {
      // Storage blocked: hidden until the page is loaded again.
    }
  };
  return [picked ?? read(), save] as const;
}

/** A step that has a screen: the whole row leads there. */
function StepLink({step, children}: {step: SetupStep; children: ReactNode}) {
  return step.tab ? (
    <Link className="checklist-link" to="/account" search={{tab: step.tab}}>
      {children}
    </Link>
  ) : (
    <Link className="checklist-link" to={step.to ?? '/'}>
      {children}
    </Link>
  );
}

export function Overview() {
  const me = useMe();
  const viewer = me.data?.viewer;
  const abilities = me.data?.abilities;
  const toast = useToast();
  const startBooking = useStartBooking();
  const [hiddenSteps, setHiddenSteps] = useHiddenSteps(viewer?.id);
  // Backend only (`site-mode.json`): no website, so no "View the website".
  const hasWebsite = !backendOnly;
  const health = useQuery(healthQuery);
  const site = useQuery(siteQuery);
  const twoFactor = useQuery(twoFactorQuery);
  // `seeSetup`: the booking setup, read-only (the store demo); the overview links its screens too.
  const seesSetup = Boolean(abilities?.seeSetup);
  const emailProblem = useQuery({...emailProblemQuery, enabled: Boolean(abilities?.manageBookingSettings || seesSetup)});
  // Under the screens' own query keys, so a save there refreshes these too.
  const users = useQuery({...firstUsersQuery, enabled: Boolean(abilities?.manageUsers)});
  const activity = useQuery({...firstAuditQuery, enabled: Boolean(abilities?.readAudit)});
  // Bookings: the FIRST page of today's and of upcoming (never a count), under ['bookings'].
  const seesBookings = Boolean(abilities?.seeBookings || abilities?.seeOwnBookings);
  const today = useQuery({...firstTodayBookingsQuery(), enabled: seesBookings});
  const upcoming = useQuery({...firstUpcomingBookingsQuery(), enabled: seesBookings});
  const attention = useQuery({...attentionQuery, enabled: Boolean(abilities?.manageBookings || abilities?.manageOwnBookings)});
  const {refunds = 0, hostless = 0, requests = 0, recordings = 0, waiting = 0} = attention.data ?? {};
  const {services: paused = 0, noHost = 0} = useQuery({...pausedServicesQuery, enabled: Boolean(abilities?.manageAppointments || abilities?.manageOwnAppointments || seesSetup)}).data ?? {};
  const active = (rows: BookingAdminRow[] | undefined) => rows?.filter(b => b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT' || b.status === 'PENDING_APPROVAL');
  const next = active(upcoming.data?.items)?.slice(0, 5) ?? [];
  const recent = activity.data?.events.slice(0, 5) ?? [];
  const firstName = firstNameOf(viewer);

  // The checklist: only steps this person can do, each done from real data; taking bookings first.
  const booking = useBookingSetup(me.data);
  const steps: SetupStep[] = [
    ...booking,
    {
      label: 'Turn on two-step sign-in',
      detail: 'A code from your phone, so a password alone is not enough.',
      done: twoFactor.data?.enabled,
      waiting: twoFactor.isPending,
      to: '/account',
      tab: 'security',
      icon: 'lock',
    },
  ];
  if (abilities?.manageUsers)
    steps.push({
      label: 'Give someone else admin access',
      detail: 'So it never depends on one person.',
      done: users.data ? users.data.users.filter(user => user.roles.some(role => role === 'admin' || role === 'owner')).length > 1 : undefined,
      waiting: users.isPending,
      to: '/users',
      icon: 'user-plus',
    });
  // For who has no bookings to look after (a client): small link cards to what they can open. Staff have the sidebar and their bookings below.
  const shortcuts: {label: string; detail: string; to: string; icon: IconName; show: boolean}[] = [
    {
      label: 'Appointments',
      detail: 'What people can book, and for how long.',
      to: '/appointments',
      icon: 'calendar',
      show: Boolean(abilities?.manageAppointments || abilities?.manageOwnAppointments || seesSetup),
    },
    {label: 'Booking settings', detail: 'How your booking pages behave.', to: '/booking-settings', icon: 'settings', show: Boolean(abilities?.manageBookingSettings || seesSetup)},
    {label: 'Users', detail: 'Accounts and their roles.', to: '/users', icon: 'users', show: Boolean(abilities?.manageUsers)},
    {label: 'Your bookings', detail: 'See, move or cancel the times you booked.', to: '/my-bookings', icon: 'ticket', show: true},
    {label: 'Your account', detail: 'Name, email, password and devices.', to: '/account', icon: 'user', show: true},
  ];
  const quick = shortcuts.filter(item => item.show).slice(0, 4);
  const done = steps.filter(step => step.done).length;
  const left = steps.filter(step => step.done === false);
  // Something that stopped working shows whatever was hidden.
  const canHide = !left.some(step => step.problem);
  const known = !me.isPending && steps.every(step => step.done !== undefined || !step.waiting);
  // Not before every step is read: finished ones would show as still to do.
  const showSteps = known && left.some(step => step.problem || !hiddenSteps.includes(step.label));
  /** Clients can't book yet: that comes before anything else on this page. */
  const firstThings = showSteps && booking.some(step => step.done === false);

  // Recent activity, for who may read it. It sits beside the checklist when this person sees no
  // bookings, else full width under Upcoming.
  const activityCard = abilities?.readAudit ? (
    <Card
      title="Recent activity"
      flush
      className="activity-card"
      actions={
        <Link className={buttonClass({variant: 'ghost', size: 'sm'})} to="/activity">
          View all
          <Icon name="arrow-right" size={16} />
        </Link>
      }>
      {activity.error ? (
        <div className="card-body">
          <ErrorNote error={activity.error} />
        </div>
      ) : activity.isPending ? (
        <div className="card-body">
          <LoadingBlock rows={3} />
        </div>
      ) : recent.length ? (
        <ul className="list">
          {recent.map(event => {
            const line = describe(event);
            return (
              <li key={event.id} className="list-row">
                <span className="list-row-icon">
                  <Icon name={line.icon} size={16} />
                </span>
                <div className="list-row-text">
                  <p className="list-row-title">
                    {line.who ? (
                      <>
                        {line.who} <span className="muted">{line.what}</span>
                      </>
                    ) : (
                      line.what
                    )}
                  </p>
                  {line.detail && <p className="list-row-sub">{line.detail}</p>}
                </div>
                <time className="list-row-end" dateTime={event.createdAt} title={when(event.createdAt)}>
                  {ago(event.createdAt)}
                </time>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState icon="activity" title="Nothing yet">
          Sign-ups and changes will show here as they happen.
        </EmptyState>
      )}
    </Card>
  ) : null;

  // First on the page until clients can book; then beside the bookings, and gone once every step is done or it is hidden.
  const checklist = (
    <Card
      title="Get started"
      description={`${done} of ${steps.length} done`}
      flush
      className="checklist-card"
      actions={
        canHide && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setHiddenSteps(left.map(step => step.label));
              toast.info('Hidden. You can show these steps again at the bottom of this page.');
            }}>
            Hide
          </Button>
        )
      }>
      <div className="card-body checklist-progress">
        <ProgressBar value={done} max={steps.length} label="Setup progress" />
      </div>
      <ul className="list">
        {steps.map(step => {
          const body = (
            <>
              <span className="checklist-mark" data-done={step.done ? '' : undefined}>
                <Icon name="check" size={14} />
              </span>
              <span className="list-row-text">
                <span className="list-row-title">{step.label}</span>
                <span className="list-row-sub">{step.detail}</span>
              </span>
              {step.to && !step.done && <Icon name="chevron-right" size={16} className="muted" />}
            </>
          );
          return (
            <li key={step.label} className="list-row checklist-row" data-done={step.done ? '' : undefined}>
              {step.to && !step.done ? (
                <StepLink step={step}>{body}</StepLink>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );

  return (
    <div className="app-page screen-overview">
      <PageHeader
        title={firstName ? `Welcome back, ${firstName}` : 'Welcome back'}
        description={abilities && !Object.values(abilities).some(Boolean) ? 'Your bookings and your account, in one place.' : `Here is what is happening on ${site.data?.site?.name ?? (hasWebsite ? 'your site' : 'your app')}.`}
        actions={
          <>
            {hasWebsite && (
              <a className={buttonClass({variant: 'secondary'})} href="/">
                <Icon name="globe" size={18} />
                View the website
              </a>
            )}
            {(abilities?.manageBookings || abilities?.manageOwnBookings) && (
              <Button icon="plus" onClick={startBooking}>
                New booking
              </Button>
            )}
          </>
        }
      />

      {me.error && <ErrorNote error={me.error} />}
      {emailProblem.data?.problem && (
        <Notice tone="warning" title={emailProblem.data.problem.code.startsWith('marketing') ? 'Some emails can’t be sent' : 'Booking emails can’t be sent'}>
          {emailProblem.data.problem.message}
        </Notice>
      )}
      {requests > 0 && (
        <Notice
          tone="info"
          title={requests >= 100 ? '100 or more requests wait for your answer' : requests === 1 ? '1 request waits for your answer' : `${requests} requests wait for your answer`}
          action={
            <Link className={buttonClass({size: 'sm'})} to="/bookings" search={{needs: 'answer'}}>
              Answer {requests === 1 ? 'it' : 'them'}
            </Link>
          }>
          They aren’t booked until you approve them.
        </Notice>
      )}
      {waiting > 0 && (
        <Notice
          tone="info"
          title={waitingTitle(waiting)}
          action={
            <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/bookings" search={{waiting: 1}}>
              See who
            </Link>
          }>
          {WAITING_TEXT}
        </Notice>
      )}
      {hostless > 0 && (
        <Notice
          tone="warning"
          title={`${hostless >= 100 ? '100 or more upcoming bookings have' : hostless === 1 ? '1 upcoming booking has' : `${hostless} upcoming bookings have`} no host`}
          action={
            <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/bookings" search={{needs: 'host'}}>
              See them
            </Link>
          }>
          Their host is suspended or gone, or lost the role that lets them host. Hand each one to somebody else, or cancel it.
        </Notice>
      )}
      {refunds > 0 && (
        <Notice
          tone="warning"
          title={`${refunds >= 100 ? '100 or more refunds are' : refunds === 1 ? '1 refund is' : `${refunds} refunds are`} owed`}
          action={
            <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/bookings" search={{needs: 'refund'}}>
              See {refunds === 1 ? 'it' : 'them'}
            </Link>
          }>
          A paid booking was cancelled. {REFUND_HOW} Then mark it as refunded.
        </Notice>
      )}
      <RecordingsToSave count={recordings} />
      {noHost > 0 && (
        <Notice
          tone="warning"
          title={noHost === 1 ? '1 live service can’t be booked' : `${noHost >= 100 ? '100 or more' : noHost} live services can’t be booked`}
          action={
            <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/appointments">
              See {noHost === 1 ? 'it' : 'them'}
            </Link>
          }>
          {noHost === 1 ? 'Its host is' : 'Their hosts are'} suspended, or {noHost === 1 ? 'has' : 'have'} no role that lets them host. Choose another host, or give them the Host role in Users.
        </Notice>
      )}
      {paused > 0 && (
        <Notice
          tone="info"
          title={paused >= 100 ? '100 or more services are paused' : paused === 1 ? '1 service is paused' : `${paused} services are paused`}
          action={
            <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/appointments" search={{status: 'PAUSED'}}>
              See {paused === 1 ? 'it' : 'them'}
            </Link>
          }>
          Clients can’t book {paused === 1 ? 'it' : 'them'} until you resume {paused === 1 ? 'it' : 'them'}, or the day you set comes.
        </Notice>
      )}
      {health.data && !health.data.siteKey && (
        <Notice tone="info" title="Emails are not sent here">
          This copy has no Site Key, so sign-in codes and password resets are not emailed. The live site has one.
        </Notice>
      )}

      <ConnectCard />

      {firstThings && checklist}

      {me.data && known && !firstThings && !seesBookings && (
        <section className="overview-section" aria-labelledby="overview-quick-title">
          <h3 id="overview-quick-title" className="overview-section-title">
            Start here
          </h3>
          <ul className="quick-grid">
            {quick.map(item => (
              <li key={item.to}>
                <Link className="quick-card" to={item.to}>
                  <span className="quick-card-icon" aria-hidden="true">
                    <Icon name={item.icon} size={18} />
                  </span>
                  <span className="quick-card-text">
                    <span className="quick-card-title">{item.label}</span>
                    <span className="quick-card-sub">{item.detail}</span>
                  </span>
                  <Icon name="arrow-right" size={16} className="quick-card-go" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(seesBookings || abilities?.manageUsers) && (
        <div className="stat-grid">
          {seesBookings && (
            <>
              <Stat
                label="Today’s bookings"
                icon="calendar-check"
                value={today.error ? '—' : pageCount(active(today.data?.items), Boolean(today.data?.nextCursor))}
                hint={today.error ? 'Could not load' : 'Requests and unpaid ones too'}
                to="/bookings"
                search={{view: 'calendar'}}
              />
              <Stat
                label="Upcoming"
                icon="calendar"
                value={upcoming.error ? '—' : pageCount(active(upcoming.data?.items), Boolean(upcoming.data?.nextCursor))}
                hint={upcoming.error ? 'Could not load' : 'From now on'}
                to="/bookings"
              />
            </>
          )}
          {abilities?.manageUsers && (
            <Stat
              label="Users"
              icon="users"
              value={pageCount(users.data?.users, Boolean(users.data?.nextBefore))}
              hint="Accounts on this site"
              to="/users"
            />
          )}
        </div>
      )}

      <div className="grid-main-side overview-main">
        {seesBookings ? (
          <Card
            title="Upcoming"
            description="The next bookings, soonest first."
            flush
            className="upcoming-card"
            actions={
              <Link className={buttonClass({variant: 'ghost', size: 'sm'})} to="/bookings">
                View all
                <Icon name="arrow-right" size={16} />
              </Link>
            }>
            {upcoming.error ? (
              <div className="card-body">
                <ErrorNote error={upcoming.error} />
              </div>
            ) : upcoming.isPending ? (
              <div className="card-body">
                <LoadingBlock rows={3} />
              </div>
            ) : next.length ? (
              <ul className="list">
                {next.map(b => {
                  const start = new Date(b.startsAt);
                  return (
                    <li key={b.id} className="list-row">
                      <span className="date-ticket" aria-hidden="true">
                        <span className="date-ticket-wd">{start.toLocaleDateString(undefined, {weekday: 'short'})}</span>
                        <span className="date-ticket-day">{start.getDate()}</span>
                      </span>
                      <div className="list-row-text">
                        <p className="list-row-title">
                          <span className={`upcoming-appt ${tagClass(b.appointment)}`}>
                            <i className="type-dot" aria-hidden="true" />
                            <Link className="link-button" to="/bookings" search={{booking: b.id}}>
                              {b.appointment.title}
                            </Link>
                          </span>
                        </p>
                        <p className="list-row-sub">
                          <time className="num" dateTime={b.startsAt}>
                            {formatDay(b.startsAt)}, {formatTimeRange(b.startsAt, b.endsAt)}
                          </time>{' '}
                          · {b.invitee.name}
                        </p>
                      </div>
                      <span className="list-row-end">
                        <BookingStatusBadge status={b.status} />
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState icon="calendar-check" title="Nothing booked yet">
                New bookings show here, soonest first.
              </EmptyState>
            )}
          </Card>
        ) : (
          activityCard
        )}

        {showSteps && !firstThings ? checklist : seesBookings && activityCard}
      </div>

      {seesBookings && showSteps && !firstThings && activityCard}

      {known && left.length > 0 && !showSteps && (
        <p className="overview-steps-back">
          <button type="button" className="link-button" onClick={() => setHiddenSteps([])}>
            Show the set-up steps ({left.length} left)
          </button>
        </p>
      )}
    </div>
  );
}
