import {useQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';

import {extrasQuery} from '../queries';
import {settingsTabsFor} from '../settings-nav';
import {useMe} from '../shared';
import {EmptyState, ErrorNote, LoadingBlock, PageHeader, ReadOnlyBadge, Tabs} from '../ui';
import {BookingRules, ContactSettings, LookAndWords} from './booking-settings';
import {MoreTools} from './more-tools';
import {PayChoice} from './pay-choice';

/**
 * `/dashboard/settings`: everything somebody sets once and seldom opens again, on ONE screen with a tab for each subject
 * (`?tab=`). What people open every day is in the menu, not here. A viewer with only `seeSetup` or `seePayments` (the
 * store demo) sees the settings without changing them.
 */
export function Settings() {
  const me = useMe();
  const navigate = useNavigate();
  const search = useSearch({from: '/settings'});
  const abilities = me.data?.abilities;
  const extras = useQuery(extrasQuery);
  const tabs = settingsTabsFor(abilities, extras.data?.on ?? []);
  const tab = tabs.find(item => item.value === search.tab)?.value ?? tabs[0]?.value;
  const readOnly = !(tab === 'payments' ? abilities?.managePayments : abilities?.manageBookingSettings);
  return (
    <div className="app-page app-page-narrow screen-settings screen-booking-settings">
      <PageHeader title="Settings" description="Set these once. They apply to every service." actions={abilities && tab && readOnly ? <ReadOnlyBadge /> : undefined} />
      {me.error && !abilities ? (
        <ErrorNote error={me.error} />
      ) : !abilities || extras.isPending ? (
        <LoadingBlock rows={6} />
      ) : !tab ? (
        <EmptyState icon="settings" title="Nothing here for your role">
          Ask whoever manages this site.
        </EmptyState>
      ) : (
        <Tabs label="Settings" value={tab} onChange={next => void navigate({to: '/settings', search: next === tabs[0]?.value ? {} : {tab: next}, replace: true})} items={tabs.map(({value, label}) => ({value, label}))}>
          {tab === 'payments' ? (
            <PayChoice />
          ) : tab === 'tools' ? (
            <MoreTools readOnly={readOnly} />
          ) : tab === 'look' ? (
            <LookAndWords readOnly={readOnly} />
          ) : tab === 'booking' ? (
            <BookingRules readOnly={readOnly} />
          ) : (
            <ContactSettings readOnly={readOnly} />
          )}
        </Tabs>
      )}
    </div>
  );
}
