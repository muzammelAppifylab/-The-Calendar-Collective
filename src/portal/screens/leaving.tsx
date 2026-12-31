import type {HostLeaving} from '../../lib/booking';
import {formatWhen} from '../booking-shared';

/** What is lost when somebody can't host any more (suspended, or without the role for it): their bookings and services. */
export function Leaving({left}: {left: HostLeaving}) {
  const more = left.upcoming - left.next.length;
  const own = left.services.filter(s => !s.copy);
  const copies = left.services.filter(s => s.copy);
  return (
    <>
      {left.upcoming > 0 && (
        <span className="users-leaving">
          <strong>{left.upcoming >= 100 ? '100 or more' : left.upcoming} upcoming booking{left.upcoming === 1 ? '' : 's'} with them</strong>
          {left.next.map(b => (
            <span key={b.id}>{`${formatWhen(b.startsAt)}, ${b.name}, ${b.title}`}</span>
          ))}
          {more > 0 && <span>{`and ${more} more.`}</span>}
          <span>These stay booked. Next, you choose who takes them over.</span>
        </span>
      )}
      {left.services.length > 0 && (
        <span className="users-leaving">
          <strong>{left.services.length === 1 ? 'This service stops' : 'These services stop'} taking bookings</strong>
          {own.length > 0 && <span>{own.map(s => s.title).join(', ')}. Choose another host in Appointments to open {own.length === 1 ? 'it' : 'them'} again.</span>}
          {copies.length > 0 && <span>{copies.map(s => s.title).join(', ')}. Give another host a copy in Templates.</span>}
        </span>
      )}
    </>
  );
}

/** Is there anything to say? */
export const leavesSomething = (left: HostLeaving | null): boolean => Boolean(left && (left.upcoming || left.services.length));
