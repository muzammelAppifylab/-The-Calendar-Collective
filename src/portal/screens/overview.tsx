import {useQuery} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';

import type {BookingAdminRow} from '../../lib/booking';
import {refundHow} from '../../lib/sales';
import {backendOnly} from '../../platform/backend-only';
import {describe} from '../activity-words';
import {ConnectCard} from '../connect-now';
import {ClientHome} from './client-home';
import {BookingStatusBadge, formatTimeRange, tagClass} from '../booking-shared';
import {
  attentionQuery,
  emailProblemQuery,
  firstAuditQuery,
  firstTodayBookingsQuery,
  firstUpcomingBookingsQuery,
  firstUsersQuery,
  healthQuery,
  siteQuery,
  twoFactorQuery,
} from '../queries';
import {isStaff} from '../settings-nav';
import {type SetupStep, useBookingSetup} from '../setup-steps';
import {ago, pageCount, useMe, when} from '../shared';
import {buttonClass, Card, EmptyState, ErrorNote, Icon, LoadingBlock, Notice, PageHeader, ProgressBar, Stat} from '../ui';

/**
 * `/` of the dashboard for staff: a greeting, what needs attention, stat tiles, then
 * Upcoming bookings beside what is left to set up, then recent activity. Every
 * number is cheap (a first page, never a count): docs/agent/performance.md.
 *
 * Make it YOURS: swap the tiles for the numbers your app is about (bookings
 * today, open orders), each from a first page or a counter kept on write.
 */

/** The first screen: a client's next booking, or the day of somebody who works here. */
export function Overview() {
  const me = useMe();
  return me.data && !isStaff(me.data.abilities) ? <ClientHome name={firstNameOf(me.data.viewer)} /> : <StaffOverview />;
}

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

function StaffOverview() {
  const me = useMe();
  const viewer = me.data?.viewer;
  const isOwner = Boolean(viewer?.platformOwner);
  const abilities = me.data?.abilities;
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
  const {refunds = 0, hostless = 0, requests = 0, sales = []} = attention.data ?? {};
  const active = (rows: BookingAdminRow[] | undefined) => rows?.filter(b => b.status === 'CONFIRMED' || b.status === 'PENDING_PAYMENT' || b.status === 'PENDING_APPROVAL');
  const next = active(upcoming.data?.items)?.slice(0, 5) ?? [];
  const recent = activity.data?.events.slice(0, 6) ?? [];
  const firstName = firstNameOf(viewer);

  // The checklist: only steps this person can do, each done from real data; taking bookings first.
  const booking = useBookingSetup(me.data);
  const steps: SetupStep[] = [
    ...booking,
    {
      label: 'Confirm your email',
      detail: 'So you can always get back in.',
      done: viewer?.emailVerified,
      icon: 'mail',
    },
  ];
  // The owner signs in through the platform: there is no two-step sign-in to turn on here (account.tsx).
  if (viewer && !viewer.platformOwner)
    steps.push({
      label: 'Turn on two-step sign-in',
      detail: 'A code from your phone, so a password alone is not enough.',
      done: twoFactor.data?.enabled,
      waiting: twoFactor.isPending,
      to: '/account',
      icon: 'lock',
    });
  if (abilities?.manageUsers)
    steps.push({
      label: 'Give someone else admin access',
      detail: 'So it never depends on one person.',
      done: users.data ? users.data.users.filter(user => user.roles.some(role => role === 'admin' || role === 'owner')).length > 1 : undefined,
      waiting: users.isPending,
      to: '/users',
      icon: 'user-plus',
    });
  // What can't be read here (`undefined`) is neither done nor to do: it isn't counted.
  const known = steps.filter(step => step.done !== undefined).length;
  const done = steps.filter(step => step.done).length;
  /** Only what is still to do is listed: a done step has nothing left to say. */
  const left = steps.filter(step => step.done === false);
  const setupLeft = left.length > 0;
  /** Clients can't book yet: that comes before anything else on this page. */
  const firstThings = booking.some(step => step.done === false);

  // Recent activity (or, without the audit log, a way to the account). It sits beside the
  // checklist when this person sees no bookings, else full width under Upcoming.
  const activityCard = abilities?.readAudit ? (
    <Card
      title="Recent activity"
      description="The latest changes, newest first."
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

  // First on the page until clients can book; then beside the bookings, and gone once every step is done.
  const checklist = (
    <Card
      title="Get started"
      description={`${done} of ${known} done`}
      flush
      className="checklist-card">
      <div className="card-body checklist-progress">
        <ProgressBar value={done} max={known} label="Setup progress" />
      </div>
      <ul className="list">
        {left.map(step => {
          const body = (
            <>
              <span className="list-row-icon" aria-hidden="true">
                <Icon name={step.icon} size={16} />
              </span>
              <span className="list-row-text">
                <span className="list-row-title">{step.label}</span>
                <span className="list-row-sub">{step.detail}</span>
              </span>
              {step.to && <Icon name="chevron-right" size={16} className="muted" />}
            </>
          );
          return (
            <li key={step.label} className="list-row checklist-row">
              {step.to ? (
                <Link className="checklist-link" to={step.to} search={step.tab ? {tab: step.tab} : step.mine ? {mine: 1} : {}}>
                  {body}
                </Link>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );

  /** Nothing to put side by side: no bookings to see, no log to read, every step done. */
  const hasPanels = seesBookings || activityCard !== null || (setupLeft && !firstThings);

  return (
    <div className="app-page app-page-medium screen-overview">
      <PageHeader
        title={firstName ? `Welcome back, ${firstName}` : 'Welcome back'}
        description={`Here is what is happening on ${site.data?.site?.name ?? (hasWebsite ? 'your site' : 'your app')}.`}
        actions={
          <>
            {hasWebsite && (
              <a className={buttonClass({variant: 'ghost'})} href="/">
                <Icon name="globe" size={18} />
                View the website
              </a>
            )}
            {(abilities?.manageBookings || abilities?.manageOwnBookings) && (
              <Link className={buttonClass()} to="/bookings" search={{new: 1}}>
                <Icon name="plus" size={18} />
                New booking
              </Link>
            )}
          </>
        }
      />

      <div className="overview-panel">
        {me.error && <ErrorNote error={me.error} />}
        {emailProblem.data?.problem && (
          <Notice tone="warning" title="Booking emails can't be sent">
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
        {hostless > 0 && (
          <Notice
            tone="warning"
            title={`${hostless >= 100 ? '100 or more upcoming bookings have' : hostless === 1 ? '1 upcoming booking has' : `${hostless} upcoming bookings have`} no host`}
            action={
              <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/bookings" search={{needs: 'host'}}>
                See them
              </Link>
            }>
            Their host’s account is suspended or gone. Hand each one to somebody else, or cancel it.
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
            A paid booking was cancelled. {refundHow(isOwner)} Still here after that? Mark it as refunded.
          </Notice>
        )}
        {sales.length > 0 && (
          <Notice tone="warning" title="Payments to send back">
            {sales.map(s => (
              <p key={`${s.kind}-${s.eventId ?? s.title}`}>
                {s.kind === 'EVENT' ? (
                  <Link to="/appointments" search={{tab: 'events', ...(s.eventId ? {event: s.eventId} : {})}}>
                    {s.title}
                  </Link>
                ) : (
                  <Link to="/payments" search={{tab: s.kind === 'LINK' ? 'links' : 'packages'}}>
                    {s.title}
                  </Link>
                )}
                {`: ${s.count} ${s.count === 1 ? 'payment' : 'payments'}`}
              </p>
            ))}
            <p>{refundHow(isOwner)}</p>
          </Notice>
        )}
        {health.data && !health.data.siteKey && (
          <Notice tone="info" title="Emails are not sent here">
            This copy has no Site Key, so sign-in codes and password resets are not emailed. The live site has one.
          </Notice>
        )}

        <ConnectCard />

        {firstThings && checklist}

        <div className="stat-grid">
          {seesBookings && (
            <>
              <Stat
                label="Today's bookings"
                icon="calendar-check"
                value={today.error ? '—' : pageCount(active(today.data?.items), Boolean(today.data?.nextCursor))}
                hint={today.error ? 'Could not load' : 'Requests and unpaid ones too'}
                to="/bookings"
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
              label="People"
              icon="users"
              value={pageCount(users.data?.users, Boolean(users.data?.nextBefore))}
              hint="Accounts on this site"
              to="/users"
            />
          )}
        </div>

        {hasPanels && (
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
                              <Link className={`link-button upcoming-appt ${tagClass(b.appointment)}`} to="/bookings" search={{booking: b.id}}>
                                <i className="type-dot" aria-hidden="true" />
                                {b.appointment.title}
                                <span className="visually-hidden"> with {b.invitee.name}</span>
                              </Link>
                            </p>
                            <p className="list-row-sub">
                              <time className="num" dateTime={b.startsAt}>
                                {start.toLocaleDateString(undefined, {weekday: 'long', day: 'numeric', month: 'short'})}, {formatTimeRange(b.startsAt, b.endsAt)}
                              </time>{' '}
                              · {b.invitee.name}
                            </p>
                          </div>
                          <span className="list-row-end">
                            <BookingStatusBadge status={b.status} endsAt={b.endsAt} />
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

            {setupLeft && !firstThings ? checklist : seesBookings && activityCard}
          </div>
        )}

        {seesBookings && setupLeft && !firstThings && activityCard}
      </div>
    </div>
  );
}
