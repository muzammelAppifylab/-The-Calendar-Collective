import {useQuery} from '@tanstack/react-query';

import {type MemberPlanChoices, planPrice} from '../../lib/members';
import {copyText, formatMoney} from '../booking-shared';
import {memberPlansQuery} from '../queries';
import {Button, Card, DataTable, EmptyState, ErrorNote, LoadingBlock, Notice, useToast} from '../ui';

/** Payments › Set up: the monthly and yearly prices that are sold as memberships, each with the link to join it; and how to make one. */
export function MembershipsCard() {
  const toast = useToast();
  const {data, error} = useQuery(memberPlansQuery);
  const copy = async (key: string) => {
    if (await copyText(`${window.location.origin}/memberships/?plans=${encodeURIComponent(key)}`)) toast.success('Link copied.');
    else toast.danger('Copy did not work. Try again.');
  };
  return (
    <Card
      title="Memberships"
      description={
        <>
          Monthly and yearly prices. Choose one on an appointment, under “Who can book”, and send clients the link to join. Used in a package, one also gives slots every month. To add one, open the dashboard where you manage this site: Payments, then Products, then Add product, and choose Monthly or Yearly.
          {data?.ownProvider && ' Memberships are always paid with the built-in payments, not through your own payment account.'}
        </>
      }
      flush={Boolean(data?.plans.length)}>
        {error ? (
          <ErrorNote error={error} />
        ) : !data ? (
          <LoadingBlock rows={2} />
        ) : data.unavailable ? (
          <Notice tone="warning">{data.unavailable}</Notice>
        ) : data.plans.length ? (
          <DataTable
            caption="Memberships"
            columns={[
              {key: 'name', header: 'Name', cell: p => p.name},
              {key: 'price', header: 'Price', width: 'shrink', cell: p => (
                <>
                  <span className="num">{planPrice(p, formatMoney(p.amountCents, p.currency))}</span>
                  {p.trialDays && <span className="cell-sub">{p.trialDays}-day free trial</span>}
                </>
              )},
              {
                key: 'actions',
                header: '',
                actions: true,
                cell: p => (
                  <Button size="sm" variant="secondary" icon="copy" onClick={() => void copy(p.key)} aria-label={`Copy the link to join ${p.name}`}>
                    Copy link
                  </Button>
                ),
              },
            ]}
            rows={data.plans satisfies MemberPlanChoices['plans']}
            rowKey={p => p.key}
          />
        ) : (
          <EmptyState icon="credit-card" title="No memberships yet">
            One you add shows here in about a minute.
          </EmptyState>
        )}
    </Card>
  );
}
