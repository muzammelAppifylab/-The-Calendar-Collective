import {useQuery} from '@tanstack/react-query';

import {busiest, hoursOf, levelOf, type PopularTime} from '../../lib/popular-times';
import {weekdayName, weekdaysFrom} from '../../lib/week';
import type {AnalyticsFilter} from '../booking-api';
import {bookingSettingsQuery, popularTimesQuery} from '../queries';
import {Card, EmptyState, ErrorNote} from '../ui';

const hourFormat = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit', timeZone: 'UTC'});
const hourText = (hour: number) => hourFormat.format(new Date(Date.UTC(2024, 0, 1, hour)));
const number = new Intl.NumberFormat();
const andList = new Intl.ListFormat(undefined, {type: 'conjunction'});
const meetingsText = (n: number) => `${number.format(n)} ${n === 1 ? 'meeting' : 'meetings'}`;

/**
 * Analytics, "Popular times": when meetings take place, by weekday (from the owner's first day of the week) and hour,
 * for the screen's days and filters. The grid is for the eye; screen readers get the same numbers as a table.
 */
export function PopularTimesCard({filter, filtered}: {filter: AnalyticsFilter; filtered: boolean}) {
  const query = useQuery(popularTimesQuery(filter));
  const settings = useQuery(bookingSettingsQuery);
  const weekdays = weekdaysFrom(settings.data?.settings.weekStartsOn ?? 1);
  const data = query.data;
  const times = data?.times ?? [];
  const top = busiest(times, weekdays);
  const most = Math.max(0, ...times.map(t => t.meetings));
  const at = new Map(times.map(t => [`${t.weekday}-${t.hour}`, t.meetings]));
  const nameOf = (t: PopularTime) => `${weekdayName(t.weekday)}, ${hourText(t.hour)}`;

  return (
    <Card title="Popular times" description={`When meetings take place${data?.timezone ? ` (times in ${data.timezone.replace(/_/g, ' ')})` : data?.meetings ? ' (each in its service’s own time zone)' : ''}. Requests and cancelled bookings don’t count; a group session counts once.`}>
      {query.error && !data ? (
        <ErrorNote error={query.error} />
      ) : !data ? (
        <div className="analytics-chart-loading" role="status">
          <span className="visually-hidden">Loading…</span>
        </div>
      ) : !times.length ? (
        <EmptyState icon="clock" title="No meetings in these days">
          {filtered ? 'Nothing matches the filters in these days. Clear them or choose other days.' : 'Once meetings take place, the busiest days and hours show here.'}
        </EmptyState>
      ) : (
        <div className="popular-times">
          <p className="popular-times-top" role="status">
            {top.length ? `Busiest: ${andList.format(top.map(nameOf))} (${meetingsText(most)}${top.length > 1 ? ' each' : ''}).` : 'No time stands out: several are equally busy.'}
          </p>
          <div className="popular-times-grid" aria-hidden="true">
            <span />
            {weekdays.map(day => (
              <span key={day} className="popular-times-day">
                {weekdayName(day).slice(0, 3)}
              </span>
            ))}
            {hoursOf(times).map(hour => [
              <span key={hour} className="popular-times-hour num">
                {hourText(hour)}
              </span>,
              ...weekdays.map(day => {
                const n = at.get(`${day}-${hour}`) ?? 0;
                return (
                  <span key={`${day}-${hour}`} className="popular-times-cell num" data-level={levelOf(n, most)}>
                    {n > 0 ? number.format(n) : ''}
                  </span>
                );
              }),
            ])}
          </div>
          <table className="visually-hidden">
            <caption>Meetings by weekday and hour</caption>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Hour</th>
                <th scope="col">Meetings</th>
              </tr>
            </thead>
            <tbody>
              {weekdays.flatMap(day =>
                times
                  .filter(t => t.weekday === day)
                  .map(t => (
                    <tr key={`${t.weekday}-${t.hour}`}>
                      <th scope="row">{weekdayName(t.weekday)}</th>
                      <td>{hourText(t.hour)}</td>
                      <td>{number.format(t.meetings)}</td>
                    </tr>
                  ))
              )}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
