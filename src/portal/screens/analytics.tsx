import {OverviewTabs} from '../overview-tabs';
import {useQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {type FormEvent, useState} from 'react';

import {
  ANALYTICS_LIMITS,
  type AnalyticsAppointmentRow,
  type AnalyticsDay,
  type AnalyticsHostRow,
  STAT_KEYS,
  STAT_LABELS,
  STATS_TIMEZONE,
  type StatCounts,
} from '../../lib/analytics';
import {tagClass} from '../booking-shared';
import {analyticsFilterOf, analyticsQuery, type AnalyticsSearch, isStatsDate as isDate, rangeOf, statsToday} from '../queries';
import {
  BarChart,
  Button,
  Card,
  type Column,
  DataTable,
  EmptyState,
  ErrorNote,
  Icon,
  type IconName,
  Notice,
  PageHeader,
  SegmentedControl,
  Select,
  Sparkline,
  Stat,
} from '../ui';
import {CampaignsCard} from './campaigns-card';
import {PopularTimesCard} from './popular-times';
import {RatingsCard} from './ratings';

/**
 * `/analytics`: what happened to bookings over a range of days (docs/CALENDLY-PARITY-DESIGN.md step 2.7):
 * four totals with their trend, one chart, and the numbers by appointment and by host. ONE read per range
 * and filter (`GET /site-api/analytics`); the range and the filters live in the URL. Days are in the
 * analytics zone (`STATS_TIMEZONE`), the same for everyone, so two people see the same numbers.
 * Holders of `_own` see their own bookings only: the server decides, the screen only hides the host filter.
 */

type Preset = '7' | '30' | '90' | 'custom';
type Metric = keyof StatCounts;

const ICONS: Record<Metric, IconName> = {created: 'calendar-check', cancelled: 'ban', rescheduled: 'refresh', noShow: 'user-x'};
const PRESETS: {value: Preset; label: string}[] = [
  {value: '7', label: '7 days'},
  {value: '30', label: '30 days'},
  {value: '90', label: '90 days'},
  {value: 'custom', label: 'Custom'},
];
const DAY = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const daysIn = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;

const shortDate = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', timeZone: 'UTC'});
const longDate = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeZone: 'UTC'});
const fmtDay = (day: string) => shortDate.format(new Date(`${day}T00:00:00Z`));
const fmtLong = (day: string) => longDate.format(new Date(`${day}T00:00:00Z`));
const number = new Intl.NumberFormat();

/** The days in at most 14 bars (the chart's limit): one day each, or runs of days from the first. */
function buckets(series: AnalyticsDay[]): {label: string; counts: StatCounts}[] {
  const size = Math.max(1, Math.ceil(series.length / 14));
  const out: {label: string; counts: StatCounts}[] = [];
  for (let i = 0; i < series.length; i += size) {
    const run = series.slice(i, i + size);
    const counts = {created: 0, cancelled: 0, rescheduled: 0, noShow: 0};
    for (const d of run) for (const key of STAT_KEYS) counts[key] += d[key];
    out.push({label: fmtDay(run[0]!.day), counts});
  }
  return out;
}

const countColumns = <Row extends StatCounts>(): Column<Row>[] =>
  STAT_KEYS.map(key => ({key, header: STAT_LABELS[key].label, align: 'end' as const, width: 'shrink' as const, cell: (row: Row) => number.format(row[key])}));

export function Analytics() {
  const search: AnalyticsSearch = useSearch({from: '/analytics'});
  const navigate = useNavigate();
  const filter = analyticsFilterOf(search);
  const preset: Preset = (() => {
    if (!(isDate(search.from) && isDate(search.to))) return '30';
    if (search.to !== statsToday()) return 'custom';
    const n = daysIn(search.from, search.to);
    return n === 7 ? '7' : n === 30 ? '30' : n === 90 ? '90' : 'custom';
  })();
  const [custom, setCustom] = useState(preset === 'custom');
  const [draft, setDraft] = useState(rangeOf(search));
  const [rangeError, setRangeError] = useState<string | null>(null);
  const [metric, setMetric] = useState<Metric>('created');

  // The report, and (for the filters' choices) the same range unfiltered: one read when no filter is on.
  const report = useQuery(analyticsQuery(filter));
  const unfiltered = useQuery(analyticsQuery({...filter, appointmentId: null, hostId: null}));
  const data = report.data;
  const own = (data ?? unfiltered.data)?.scope === 'own';

  const go = (next: AnalyticsSearch) => void navigate({to: '/analytics', search: next, replace: true});
  const pickPreset = (value: Preset) => {
    if (value === 'custom') {
      setCustom(true);
      setDraft(filter);
      return;
    }
    setCustom(false);
    setRangeError(null);
    const to = statsToday();
    go({...search, from: addDays(to, -(Number(value) - 1)), to});
  };
  const applyRange = (event: FormEvent) => {
    event.preventDefault();
    const today = statsToday();
    const problem = !isDate(draft.from)
      ? 'Choose a start date.'
      : !isDate(draft.to)
        ? 'Choose an end date.'
        : draft.to > today
          ? 'The range can’t end after today.'
          : draft.from > draft.to
            ? 'The start must be on or before the end.'
            : daysIn(draft.from, draft.to) > ANALYTICS_LIMITS.rangeDays
              ? `Choose at most ${ANALYTICS_LIMITS.rangeDays} days.`
              : null;
    setRangeError(problem);
    if (problem) {
      document.getElementById(!isDate(draft.from) || draft.from > draft.to ? 'analytics-from' : 'analytics-to')?.focus();
      return;
    }
    go({...search, from: draft.from, to: draft.to});
  };

  // The filters' choices: what the unfiltered range has, plus the one chosen if it isn't there.
  const base = unfiltered.data;
  const appointmentOptions = [
    {value: '', label: 'All appointments'},
    ...(base?.appointments.items ?? []).map(a => ({value: String(a.id), label: a.title ?? `Deleted appointment #${a.id}`})),
  ];
  if (filter.appointmentId && !appointmentOptions.some(o => o.value === String(filter.appointmentId))) {
    appointmentOptions.push({value: String(filter.appointmentId), label: `Appointment #${filter.appointmentId}`});
  }
  const hostOptions = [{value: '', label: 'All hosts'}, ...(base?.hosts.items ?? []).map(h => ({value: String(h.id), label: h.name ?? `Deleted user #${h.id}`}))];
  if (filter.hostId && !hostOptions.some(o => o.value === String(filter.hostId))) hostOptions.push({value: String(filter.hostId), label: `Host #${filter.hostId}`});
  const filtered = filter.appointmentId !== null || filter.hostId !== null;

  const bars = data ? buckets(data.series) : [];
  const appointmentColumns: Column<AnalyticsAppointmentRow>[] = [
    {
      key: 'title',
      header: 'Appointment',
      cell: a => (
        <span className={`cell-title analytics-appointment ${tagClass(a)}`}>
          <i className="type-dot" aria-hidden="true" />
          {a.title ?? <span className="muted">Deleted appointment</span>}
        </span>
      ),
    },
    ...countColumns<AnalyticsAppointmentRow>(),
    {
      key: 'only',
      header: 'Show only',
      actions: true,
      cell: a =>
        filter.appointmentId === a.id ? null : (
          <Button variant="ghost" size="sm" onClick={() => go({...search, appointment: a.id})}>
            Only this
          </Button>
        ),
    },
  ];
  const hostColumns: Column<AnalyticsHostRow>[] = [
    {key: 'name', header: 'Host', cell: h => <span className="cell-title">{h.name ?? <span className="muted">Deleted user</span>}</span>},
    ...countColumns<AnalyticsHostRow>(),
    ...(own
      ? []
      : [
          {
            key: 'only',
            header: 'Show only',
            actions: true,
            cell: (h: AnalyticsHostRow) =>
              filter.hostId === h.id ? null : (
                <Button variant="ghost" size="sm" onClick={() => go({...search, host: h.id})}>
                  Only this
                </Button>
              ),
          },
        ]),
  ];
  const nothing = data && STAT_KEYS.every(key => data.summary[key] === 0);
  const empty = (
    <EmptyState icon="calendar" title="Nothing in these days">
      {filtered ? 'Nothing matches the filters in these days. Clear them or choose other days.' : 'Bookings, cancellations, moves and no-shows show here as they happen.'}
    </EmptyState>
  );

  return (
    <div className="app-page screen-analytics">
      <PageHeader
        title="Analytics"
        description={`${own ? 'Your bookings' : 'Every booking'}: made, cancelled, moved and missed, on the day each happened (days in ${STATS_TIMEZONE}). Today counts as it happens.`}
      />

      <OverviewTabs value="numbers">
        <div className="overview-panel">
          <div className="analytics-toolbar">
            <SegmentedControl label="Days" value={custom ? 'custom' : preset} onChange={pickPreset} options={PRESETS} />
            <div className="analytics-filter">
              <label htmlFor="analytics-appointment">Appointment</label>
              <Select
                id="analytics-appointment"
                value={filter.appointmentId ? String(filter.appointmentId) : ''}
                onChange={event => go({...search, appointment: event.target.value ? Number(event.target.value) : undefined})}
                options={appointmentOptions}
              />
            </div>
            {!own && (
              <div className="analytics-filter">
                <label htmlFor="analytics-host">Host</label>
                <Select
                  id="analytics-host"
                  value={filter.hostId ? String(filter.hostId) : ''}
                  onChange={event => go({...search, host: event.target.value ? Number(event.target.value) : undefined})}
                  options={hostOptions}
                />
              </div>
            )}
            {filtered && (
              <button type="button" className="link-button" onClick={() => go({from: search.from, to: search.to})}>
                Clear filters
              </button>
            )}
          </div>

          {custom && (
            <form className="analytics-range" onSubmit={applyRange} noValidate aria-label="Custom days">
              <div className="analytics-range-fields">
                <div className="field" data-invalid={rangeError ? '' : undefined}>
                  <label htmlFor="analytics-from">From</label>
                  <input
                    id="analytics-from"
                    type="date"
                    value={draft.from}
                    max={statsToday()}
                    onChange={e => setDraft(r => ({...r, from: e.target.value}))}
                    aria-invalid={rangeError ? true : undefined}
                    aria-describedby={rangeError ? 'analytics-range-error' : undefined}
                  />
                </div>
                <div className="field" data-invalid={rangeError ? '' : undefined}>
                  <label htmlFor="analytics-to">To</label>
                  <input
                    id="analytics-to"
                    type="date"
                    value={draft.to}
                    max={statsToday()}
                    onChange={e => setDraft(r => ({...r, to: e.target.value}))}
                    aria-invalid={rangeError ? true : undefined}
                    aria-describedby={rangeError ? 'analytics-range-error' : undefined}
                  />
                </div>
                <Button type="submit" variant="secondary" pending={report.isFetching && !report.data} pendingLabel="Loading…">
                  Show
                </Button>
              </div>
              {rangeError && (
                <p className="field-error" id="analytics-range-error" role="alert">
                  {rangeError}
                </p>
              )}
            </form>
          )}

          {report.error && <ErrorNote error={report.error} />}
          {data?.gap && (
            <Notice tone="warning" title="Some days aren’t counted yet">
              {fmtLong(data.gap.from)} to {fmtLong(data.gap.to)} are counted by the nightly job, which hasn’t reached them yet. They show here once it
              runs (the Jobs tab shows its runs).
            </Notice>
          )}
          {data?.countsFrom && data.countsFrom > data.from && (
            <Notice tone="info">Analytics counts from {fmtLong(data.countsFrom)}: earlier days show as zero.</Notice>
          )}

          <div className="stat-grid">
            {STAT_KEYS.map(key => {
              const values = bars.map(b => b.counts[key]);
              return (
                <Stat key={key} label={STAT_LABELS[key].label} icon={ICONS[key]} value={data ? number.format(data.summary[key]) : report.error ? '–' : null} hint={STAT_LABELS[key].help}>
                  {data && values.length > 1 && (
                    <Sparkline values={values} label={`${STAT_LABELS[key].label} from ${fmtLong(data.from)} to ${fmtLong(data.to)}: ${values.join(', ')}`} />
                  )}
                </Stat>
              );
            })}
          </div>

          <Card
            title="Over time"
            description={data ? `${fmtLong(data.from)} – ${fmtLong(data.to)}${bars.length < (data.series.length || 1) ? `, ${Math.ceil(data.series.length / bars.length)} days a bar` : ', a bar a day'}` : undefined}
            actions={
              <SegmentedControl
                label="Show on the chart"
                value={metric}
                onChange={setMetric}
                options={STAT_KEYS.map(key => ({value: key, label: STAT_LABELS[key].label}))}
              />
            }>
            {!data ? (
              report.error ? null : <div className="analytics-chart-loading" aria-hidden="true" />
            ) : nothing ? (
              empty
            ) : (
              <BarChart data={bars.map(b => ({label: b.label, value: b.counts[metric]}))} label={`${STAT_LABELS[metric].label} over time`} format={v => number.format(v)} />
            )}
          </Card>

          <PopularTimesCard filter={filter} filtered={filtered} />
          <RatingsCard filter={filter} filtered={filtered} />
          <CampaignsCard filter={filter} />

          <div className="analytics-tables">
            <Card title="By appointment" description="Most booked first." flush>
              <DataTable
                caption="Bookings by appointment"
                columns={appointmentColumns}
                rows={data?.appointments.items}
                rowKey={a => a.id}
                loading={report.isPending}
                error={report.error}
                empty={empty}
              />
              {data?.appointments.more && <p className="analytics-more muted">Showing the {ANALYTICS_LIMITS.breakdownRows} most booked.</p>}
            </Card>
            <Card
              title={own ? 'You as a host' : 'By host'}
              description={own ? 'Bookings you were booked with.' : 'Bookings each host was booked with: a collective booking counts for each of its hosts.'}
              flush>
              <DataTable
                caption="Bookings by host"
                columns={hostColumns}
                rows={data?.hosts.items}
                rowKey={h => h.id}
                loading={report.isPending}
                error={report.error}
                empty={
                  <EmptyState icon="users" title="No hosts in these days">
                    Bookings with a host show here.
                  </EmptyState>
                }
              />
              {data?.hosts.more && <p className="analytics-more muted">Showing the {ANALYTICS_LIMITS.breakdownRows} most booked.</p>}
            </Card>
          </div>
          <p className="muted analytics-foot">
            <Icon name="info" size={14} /> Booked counts bookings on the day they were made; a booking moved twice in one day counts once.
          </p>
        </div>
      </OverviewTabs>
    </div>
  );
}
