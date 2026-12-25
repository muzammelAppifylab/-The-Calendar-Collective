import {useQuery} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';

import {NOTICE_LABELS, NOTICE_TOPICS} from '../../lib/notice-choices';
import {noticeAddressesQuery} from '../queries';
import {useMe} from '../shared';
import {Card, ErrorNote, LoadingBlock} from '../ui';
import {AddressList} from './notice-addresses';

/** Emails › Team: the fixed addresses, and what every host hears of. Each person turns their own off, nobody else's. */
export function TeamEmails({readOnly}: {readOnly: boolean}) {
  const abilities = useMe().data?.abilities;
  const addresses = useQuery(noticeAddressesQuery);
  return (
    <div className="booking-emails">
      <Card title="Shared addresses" description="Like the front desk. Choose one under “To” in an email of your own, and it goes there.">
        {addresses.error ? <ErrorNote error={addresses.error} title="The addresses could not load" /> : addresses.isPending ? <LoadingBlock rows={2} /> : <AddressList readOnly={readOnly} />}
      </Card>
      <Card
        title="What hosts get"
        description={
          <>
            Each host chooses for themselves, in <Link to="/account" search={{tab: 'emails'}}>Your account › Emails</Link>. A booking handed over, a new address or link, and a refund that is owed always reach them.
          </>
        }
        flush>
        <ul className="list" aria-label="What hosts get">
          {([...NOTICE_TOPICS, 'monthly'] as const).map(key => (
            <li key={key} className="list-row">
              <span className="list-row-text">
                <span className="list-row-title">{NOTICE_LABELS[key].title}</span>
                <span className="list-row-sub">{NOTICE_LABELS[key].description}</span>
              </span>
              <span className="muted">{key === 'monthly' ? 'Off until they turn it on' : 'On until they turn it off'}</span>
            </li>
          ))}
        </ul>
      </Card>
      {(abilities?.manageBookingSettings || abilities?.seeSetup) && (
        <p className="muted">
          When a client replies to an email, it goes to the contact email in <Link to="/booking-settings">Booking settings</Link>.
        </p>
      )}
    </div>
  );
}
