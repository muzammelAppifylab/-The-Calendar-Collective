import {useInfiniteQuery, useMutation} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';

import type {MyBooking} from '../../lib/booking';
import {bookingApi} from '../booking-api';
import {BookingStatusBadge, formatTimeRange} from '../booking-shared';
import {myBookingsQuery} from '../queries';
import {Badge, Button, buttonClass, Card, EmptyState, ErrorNote, Icon, LoadingBlock, PageHeader} from '../ui';
import {joinable, MyPackages, whereOf} from './my-bookings';

/** As many as fit without scrolling; the rest are on "Your bookings". */
const SHOWN = 3;

/** What they may do about a booking, on the button to where they do it. */
const changeWords = (b: MyBooking) => (b.moveAsked ? 'Choose a new time' : b.canMove && b.canCancel ? 'Move or cancel' : b.canMove ? 'Move' : b.status === 'PENDING_APPROVAL' ? 'Take back' : 'Cancel');

/** The dashboard's first screen for a client: what is booked next, and a way to book more. */
export function ClientHome({name}: {name: string | null}) {
  const list = useInfiniteQuery(myBookingsQuery('upcoming'));
  const rows = list.data?.pages[0]?.items.slice(0, SHOWN);
  // The meeting's link is made for them when they press Join, and never kept.
  const join = useMutation({mutationFn: (id: number) => bookingApi.joinMyBooking(id), onSuccess: answer => window.location.assign(answer.url)});
  const book = (
    <a className={buttonClass()} href="/services/">
      <Icon name="calendar" size={18} />
      Book a time
    </a>
  );
  return (
    <div className="app-page app-page-medium screen-overview">
      <PageHeader title={name ? `Hello, ${name}` : 'Hello'} description="Your next bookings, and a place to book more." actions={rows?.length ? book : undefined} />
      <div className="overview-panel">
        <MyPackages />
        {join.error && <ErrorNote error={join.error} />}
        <Card
          title="Coming up"
          flush
          className="upcoming-card"
          actions={
            <Link className={buttonClass({variant: 'ghost', size: 'sm'})} to="/my-bookings">
              All your bookings
              <Icon name="arrow-right" size={16} />
            </Link>
          }>
          {list.error && !rows ? (
            <div className="card-body">
              <ErrorNote error={list.error} />
            </div>
          ) : !rows ? (
            <div className="card-body">
              <LoadingBlock rows={3} />
            </div>
          ) : rows.length === 0 ? (
            <EmptyState icon="calendar" title="Nothing booked yet" action={book}>
              Choose a service and a time. It shows here once you have booked.
            </EmptyState>
          ) : (
            <ul className="list" aria-label="Coming up">
              {rows.map(b => {
                const start = new Date(b.startsAt);
                return (
                  <li key={b.id} className="list-row">
                    <span className="date-ticket" aria-hidden="true">
                      <span className="date-ticket-wd">{start.toLocaleDateString(undefined, {weekday: 'short'})}</span>
                      <span className="date-ticket-day">{start.getDate()}</span>
                    </span>
                    <div className="list-row-text">
                      <p className="list-row-title">{b.appointment.title}</p>
                      <p className="list-row-sub">
                        <time className="num" dateTime={b.startsAt}>
                          {start.toLocaleDateString(undefined, {weekday: 'long', day: 'numeric', month: 'short'})}, {formatTimeRange(b.startsAt, b.endsAt)}
                        </time>
                        {b.host ? ` · With ${b.host}` : ''} · {whereOf(b)}
                      </p>
                    </div>
                    <span className="list-row-end">
                      {b.moveAsked ? (
                        <Badge tone="warning">The host asks for a new time</Badge>
                      ) : joinable(b) ? (
                        <Button size="sm" icon="video" onClick={() => join.mutate(b.id)} pending={join.isPending && join.variables === b.id} pendingLabel="Opening…" aria-label={`Join ${b.appointment.title}`}>
                          Join
                        </Button>
                      ) : (
                        <BookingStatusBadge status={b.status} />
                      )}
                      {b.payPath ? (
                        <a className={buttonClass({size: 'sm'})} href={b.payPath} aria-label={`Finish paying for ${b.appointment.title}`}>
                          Finish paying
                        </a>
                      ) : (b.canMove || b.canCancel) && (
                        <Link className={buttonClass({variant: b.moveAsked ? 'primary' : 'secondary', size: 'sm'})} to="/my-bookings" aria-label={`${changeWords(b)}: ${b.appointment.title}`}>
                          {changeWords(b)}
                        </Link>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
