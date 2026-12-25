import {useQuery} from '@tanstack/react-query';

import type {CampaignRow} from '../../lib/campaign-report';
import type {AnalyticsFilter} from '../booking-api';
import {campaignsQuery} from '../queries';
import {Card, type Column, DataTable, EmptyState} from '../ui';

const none = <span className="muted">—</span>;
const columns: Column<CampaignRow>[] = [
  {key: 'source', header: 'Source', cell: r => r.source ?? none},
  {key: 'campaign', header: 'Campaign', cell: r => r.campaign ?? none},
  {key: 'bookings', header: 'Bookings', align: 'end', width: 'shrink', cell: r => r.bookings.toLocaleString()},
];

/** Analytics, "Where bookings came from": the campaign tags of the links people booked through. */
export function CampaignsCard({filter}: {filter: AnalyticsFilter}) {
  const query = useQuery(campaignsQuery(filter));
  return (
    <Card title="Where bookings came from" description="Bookings made through a link with a source or a campaign in it." flush>
      <DataTable
        caption="Bookings by campaign"
        columns={columns}
        rows={query.data?.items}
        rowKey={r => `${r.source ?? ''}|${r.campaign ?? ''}`}
        loading={query.isPending}
        error={query.error}
        empty={
          <EmptyState icon="link" title="No campaign links in these days">
            Make one with “Link for one client” in a service’s menu, and add where you share it.
          </EmptyState>
        }
      />
      {query.data?.more && <p className="analytics-more muted">Showing the {query.data.items.length} most booked.</p>}
    </Card>
  );
}
