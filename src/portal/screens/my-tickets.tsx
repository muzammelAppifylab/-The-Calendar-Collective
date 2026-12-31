import {useQuery} from '@tanstack/react-query';

import {eventWhen, type MyTicket, seatsText} from '../../lib/events';
import {formatWhen} from '../booking-shared';
import {browserTimeZone, myTicketsQuery} from '../queries';
import {Badge, buttonClass, Card, ErrorNote} from '../ui';

const STATUS = {
  CONFIRMED: {tone: 'success', text: 'Confirmed'},
  HELD: {tone: 'warning', text: 'Not paid'},
  CANCELLED: {tone: 'neutral', text: 'Cancelled'},
} as const;

const row = (ticket: MyTicket) => {
  const {tone, text} = STATUS[ticket.status];
  return (
    <li key={ticket.id} className="list-row my-booking">
      <span className="list-row-text">
        <span className="list-row-title">{ticket.title}</span>
        <span className="list-row-sub num">
          {[eventWhen(ticket.startsAt, ticket.endsAt, browserTimeZone()), ticket.place.text ?? 'Online', `${ticket.ticket}, ${seatsText(ticket.quantity)}`].join(' · ')}
          {ticket.heldUntil && ` · Kept for you until ${formatWhen(ticket.heldUntil)}`}
        </span>
      </span>
      <Badge tone={tone}>{text}</Badge>
      {ticket.path && (
        <a className={buttonClass({variant: ticket.status === 'HELD' ? 'primary' : 'secondary', size: 'sm'})} href={ticket.path} aria-label={`${ticket.status === 'HELD' ? 'Finish paying for' : 'See your ticket for'} ${ticket.title}`}>
          {ticket.status === 'HELD' ? 'Finish paying' : 'See ticket'}
        </a>
      )}
    </li>
  );
};

/** Their tickets for events (`GET /site-api/events/mine`), under their bookings; nothing at all without any. */
export function MyTickets({past}: {past: boolean}) {
  const {data, error} = useQuery(myTicketsQuery);
  if (error && !data) return <ErrorNote error={error} />;
  const items = data?.items.filter(ticket => ticket.upcoming !== past) ?? [];
  if (!items.length) return null;
  return (
    <Card title="Event tickets" flush>
      <ul className="list" aria-label="Event tickets">
        {items.map(row)}
      </ul>
    </Card>
  );
}
