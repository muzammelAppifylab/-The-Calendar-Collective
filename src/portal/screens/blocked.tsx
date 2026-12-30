import {useMe} from '../shared';
import {EmptyState, PageHeader} from '../ui';
import {BlockedPeople} from './blocked-people';

/**
 * `/dashboard/blocked`: who can't book online, for staff who manage bookings but can't open Booking settings,
 * where the same card sits. The route asks for the same permission (`site:booking:manage`).
 */
export function Blocked() {
  const me = useMe().data;
  return (
    <div className="app-page app-page-narrow">
      <PageHeader title="Blocked people" />
      {me &&
        (me.abilities.manageBookings ? (
          <BlockedPeople readOnly={me.roles.includes('demo-read-only')} />
        ) : (
          <EmptyState icon="lock" title="You can’t open this">
            Only people who manage every booking can see who is blocked.
          </EmptyState>
        ))}
    </div>
  );
}
