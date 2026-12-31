import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';

import type {BookingAdminDetail, BookingSettings} from '../../lib/booking';
import {averageText, RATING_LIMITS as L, type RatingRow, type RatingSaid, starsText} from '../../lib/ratings';
import type {AnalyticsFilter} from '../booking-api';
import {bookingApi} from '../booking-api';
import {formatDay, formatWhen} from '../booking-shared';
import {bookingSettingsQuery, ratingsQuery} from '../queries';
import {Blank, Card, type Column, DataTable, EmptyState, ErrorNote, LoadingBlock, Switch, useToast} from '../ui';

const number = new Intl.NumberFormat();
const ratingsWord = (n: number) => `${number.format(n)} ${n === 1 ? 'rating' : 'ratings'}`;

/** In a booking's drawer: what the client said. Nothing said, nothing shown. */
export function BookingRatingCard({booking: b}: {booking: BookingAdminDetail}) {
  if (!b.rating) return null;
  return (
    <Card title="Rating" description={`From the client, ${formatWhen(b.rating.at)}. Only your team sees it.`}>
      <div className="form-stack">
        <p>
          <strong>{starsText(b.rating.stars)}</strong>
        </p>
        {b.rating.comment && <p className="rating-comment">{b.rating.comment}</p>}
      </div>
    </Card>
  );
}

const columns = (header: string, gone: string): Column<RatingRow>[] => [
  {key: 'name', header, cell: r => <span className="cell-title">{r.name ?? gone}</span>},
  {key: 'average', header: 'Average', align: 'end', width: 'shrink', cell: r => <span className="num">{averageText(r.average)}</span>},
  {key: 'count', header: 'Ratings', align: 'end', width: 'shrink', cell: r => <span className="num">{number.format(r.count)}</span>},
];

const saidColumns: Column<RatingSaid>[] = [
  {key: 'comment', header: 'What they wrote', cell: r => <span className="rating-comment">{r.comment}</span>},
  {key: 'stars', header: 'Rating', width: 'shrink', cell: r => starsText(r.stars)},
  {key: 'client', header: 'Client', width: 'shrink', cell: r => r.client || <Blank label="No name" />},
  {key: 'service', header: 'Appointment', width: 'shrink', cell: r => r.service},
  {key: 'visit', header: 'Date', width: 'shrink', cell: r => formatDay(r.startsAt)},
];

/** Analytics, "Ratings": for the screen's days and filters. Not there while ratings are off and nobody rated in these days. */
export function RatingsCard({filter, filtered}: {filter: AnalyticsFilter; filtered: boolean}) {
  const query = useQuery(ratingsQuery(filter));
  const settings = useQuery(bookingSettingsQuery);
  const data = query.data;
  if (!settings.data?.settings.ratingsEnabled && !data?.count) return null;
  return (
    <Card title="Ratings" description="What clients gave the appointments in these days, 1 to 5. Only your team sees what they wrote.">
      {query.error && !data ? (
        <ErrorNote error={query.error} />
      ) : !data ? (
        <LoadingBlock rows={2} />
      ) : !data.count ? (
        <EmptyState icon="star" title="No ratings in these days">
          {filtered ? 'Nothing matches the filters in these days. Clear them or choose other days.' : 'Clients are asked by email after their appointment.'}
        </EmptyState>
      ) : (
        <div className="form-stack">
          <p>
            <strong className="num">{averageText(data.average!)} of 5</strong> from {ratingsWord(data.count)}
            {data.low > 0 ? `, ${number.format(data.low)} of them low (${L.low} or less)` : ''}.
          </p>
          {(!filter.appointmentId || data.hosts.length > 1) && <div className="analytics-tables">
            {!filter.appointmentId && (
              <DataTable caption="Ratings by appointment" columns={columns('Appointment', 'Deleted appointment')} rows={data.services} rowKey={r => r.id} />
            )}
            {/* One host's line would only say the average again. */}
            {data.hosts.length > 1 && <DataTable caption="Ratings by host" columns={columns('Host', 'Deleted user')} rows={data.hosts} rowKey={r => r.id} />}
          </div>}
          {data.said.length > 0 && <DataTable caption="The newest appointments a client wrote about" columns={saidColumns} rows={data.said} rowKey={r => r.id} />}
        </div>
      )}
    </Card>
  );
}

/** Booking settings › Ratings. Off to begin with; each applies at once. */
export function RatingSettings({settings, readOnly}: {settings: BookingSettings; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (body: Partial<Pick<BookingSettings, 'ratingsEnabled' | 'ratingsPublic'>>) => bookingApi.saveSettings(body),
    onSuccess: (data, body) => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      void queryClient.invalidateQueries({queryKey: ['automations']});
      if (body.ratingsEnabled !== undefined) toast.success(body.ratingsEnabled ? 'Clients will be asked after their appointment.' : 'Clients are not asked any more.');
      else toast.success(body.ratingsPublic ? 'Your booking pages show the average.' : 'Your booking pages no longer show it.');
    },
  });
  const now = {...settings, ...(save.isPending ? save.variables : {})};
  return (
    <Card title="Ratings" description="Ask clients how their appointment was. You see it on the booking and in Analytics.">
      <div className="bs-rows">
        <div className="bs-row">
          <Switch
            label="Ask clients to rate their appointment"
            description="One email after the appointment, for bookings made or changed from now on: 1 to 5 stars, and a comment if they like."
            checked={Boolean(now.ratingsEnabled)}
            pending={save.isPending && save.variables.ratingsEnabled !== undefined}
            disabled={readOnly || save.isPending}
            onChange={ratingsEnabled => save.mutate({ratingsEnabled})}
          />
        </div>
        {now.ratingsEnabled && (
          <>
            <div className="bs-row">
              <Switch
                label="Show the average on the booking page"
                description={`Each appointment’s own, once ${L.publicFrom} different clients rated it. What they write is never shown.`}
                checked={Boolean(now.ratingsPublic)}
                pending={save.isPending && save.variables.ratingsPublic !== undefined}
                disabled={readOnly || save.isPending}
                onChange={ratingsPublic => save.mutate({ratingsPublic})}
              />
            </div>
            <p className="muted">
              Change the email’s words, or when it goes, in <Link to="/emails">Emails</Link>. A client who comes back is asked at most once in {L.askAgainDays} days.
            </p>
          </>
        )}
        {save.error && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Card>
  );
}
