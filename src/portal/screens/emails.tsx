import {useQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';

import {extrasQuery} from '../queries';
import {useMe} from '../shared';
import {EmptyState, LoadingBlock, PageHeader, Tabs} from '../ui';
import {BookingEmails} from './automations';
import {NewsEmails} from './contact-emails';
import {TeamEmails} from './team-emails';

type Tab = 'bookings' | 'news' | 'team';

/**
 * `/dashboard/emails`: every email this site sends, in one place. What a booking sends, news to clients who said yes (staff
 * who manage every booking and see addresses, once the owner turned news on), and what the team gets. `?appointment=12`: one service's booking emails.
 */
export function Emails() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const navigate = useNavigate();
  const search = useSearch({from: '/emails'});
  const newsOn = Boolean(useQuery(extrasQuery).data?.on.includes('news'));
  if (!abilities) return <div className="app-page">{me.error ? <EmptyState icon="alert" title="This screen could not load" /> : <LoadingBlock rows={4} />}</div>;

  const emailing = Boolean(abilities.manageBookings && abilities.seeBookingEmails);
  const team = Boolean(abilities.manageAppointments || abilities.seeSetup);
  const bookings = team || Boolean(abilities.manageOwnAppointments) || emailing;
  const items = [
    ...(bookings ? [{value: 'bookings' as const, label: 'Booking emails'}] : []),
    ...(emailing && (newsOn || search.tab === 'news') ? [{value: 'news' as const, label: 'News'}] : []),
    ...(team ? [{value: 'team' as const, label: 'Team'}] : []),
  ];
  const tab: Tab = items.find(item => item.value === search.tab)?.value ?? 'bookings';
  const pick = (next: Tab) => void navigate({to: '/emails', search: next === 'bookings' ? {} : {tab: next}, replace: true});
  const screen =
    tab === 'news' ? (
      <NewsEmails canSetUp={Boolean(abilities.manageBookingSettings)} adding={search.add === 1} onAdded={() => pick('news')} />
    ) : tab === 'team' ? (
      <TeamEmails readOnly={!abilities.manageAppointments} />
    ) : (
      <BookingEmails
        appointment={search.appointment}
        onAppointment={id => void navigate({to: '/emails', search: id ? {appointment: id} : {}, replace: true})}
        emailing={emailing}
        onComeBack={newsOn ? () => void navigate({to: '/emails', search: {tab: 'news', add: 1}}) : undefined}
      />
    );
  return (
    <div className="app-page screen-emails">
      <PageHeader title="Emails" description="The emails about bookings: who gets them, and when. Events, polls and payment links send their own." />
      {!items.length ? (
        <EmptyState icon="mail" title="Nothing here for your role">
          Ask whoever manages this site.
        </EmptyState>
      ) : items.length === 1 ? (
        screen
      ) : (
        <Tabs label="Emails" value={tab} onChange={pick} items={items}>
          {screen}
        </Tabs>
      )}
    </div>
  );
}
