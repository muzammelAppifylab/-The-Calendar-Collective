import {useQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';

import {extrasQuery} from '../queries';
import {SELLING_TABS} from '../settings-nav';
import {useMe} from '../shared';
import {PageHeader, ReadOnlyBadge, Tabs} from '../ui';
import {CouponsCard} from './coupons';
import {PackagesPanel} from './packages';
import {PayLinksPanel} from './pay-links';

/**
 * `/dashboard/payments?tab=…`: packages, coupons and payment links. Each is off until the owner turns it on (Settings ›
 * Extra tools); a direct link still opens one. How clients pay is on Settings (`pay-choice.tsx`).
 */
export function Selling() {
  const navigate = useNavigate();
  const tab = useSearch({from: '/payments'}).tab ?? 'packages';
  const on = useQuery(extrasQuery).data?.on ?? [];
  const abilities = useMe().data?.abilities;
  const canManage = Boolean(abilities?.managePayments);
  const tabs = SELLING_TABS.filter(item => on.includes(item.extra) || item.value === tab);
  const panel = tab === 'links' ? <PayLinksPanel canManage={canManage} /> : tab === 'coupons' ? <CouponsCard canManage={canManage} /> : <PackagesPanel canManage={canManage} />;
  return (
    <div className="app-page">
      <PageHeader title={tabs.length === 1 ? tabs[0]!.label : 'Packages, coupons and links'} actions={abilities && !canManage ? <ReadOnlyBadge /> : undefined} />
      {tabs.length === 1 ? (
        panel
      ) : (
        <Tabs label="Packages, coupons and links" value={tab} onChange={next => void navigate({to: '/payments', search: {tab: next}, replace: true})} items={tabs.map(({value, label}) => ({value, label}))}>
          {panel}
        </Tabs>
      )}
    </div>
  );
}
