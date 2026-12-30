import {useInfiniteQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';

import {ACTIVITY_KIND_OPTIONS, ACTIVITY_KINDS, ACTIVITY_PERIOD_OPTIONS, ACTIVITY_SEARCH_MAX, type ActivityKind, type ActivityPeriod, type ActivityRow} from '../../lib/activity';
import {describe} from '../activity-words';
import {formatTime} from '../booking-shared';
import {activityQuery, type ActivityFilter} from '../queries';
import {ago, when} from '../shared';
import {Button, Card, type Column, DataTable, EmptyState, ErrorNote, FilterSelect, Icon, LoadMore, PageHeader, SearchBox, Toolbar} from '../ui';

/** Which kind an action belongs to (none: "Other"). */
const KIND_OF = new Map<string, ActivityKind>(
  (Object.entries(ACTIVITY_KINDS) as [ActivityKind, readonly string[]][]).flatMap(([kind, actions]) => actions.map(action => [action, kind] as const))
);
const KIND_LABEL = new Map<string | undefined, string>(ACTIVITY_KIND_OPTIONS.map(o => [o.value, o.label]));

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** "Today, 3:03 PM", "Yesterday, 9:42 AM", "Mon, Nov 2, 5:47 PM" (with the year when it is not this year). */
function whenLabel(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(date) === dayKey(today)) return `Today, ${formatTime(iso)}`;
  if (dayKey(date) === dayKey(yesterday)) return `Yesterday, ${formatTime(iso)}`;
  return when(iso);
}

/** The same thing done again and again within minutes (five saves of one poll) is one line that says how often. */
type Line = {event: ActivityRow; times: number};
const REPEAT_MS = 10 * 60_000;
function merged(events: ActivityRow[]): Line[] {
  const lines: Line[] = [];
  let last: ActivityRow | null = null;
  for (const event of events) {
    const again =
      last !== null &&
      last.action === event.action &&
      last.target === event.target &&
      last.actor?.id === event.actor?.id &&
      JSON.stringify(last.meta) === JSON.stringify(event.meta) &&
      new Date(last.createdAt).getTime() - new Date(event.createdAt).getTime() <= REPEAT_MS;
    if (again) lines.at(-1)!.times++;
    else lines.push({event, times: 1});
    last = event;
  }
  return lines;
}

const COLUMNS: Column<Line>[] = [
  {
    key: 'event',
    header: 'What happened',
    cell: ({event, times}) => {
      const line = describe(event);
      const detail = [line.detail, times > 1 ? `${times} times` : ''].filter(Boolean).join(' · ');
      return (
        <div className="activity-event">
          <span className="list-row-icon" data-tone={line.tone}>
            <Icon name={line.icon} size={16} />
          </span>
          <div className="activity-event-text">
            <p className="activity-event-title">
              {line.who ? (
                <>
                  <strong>{line.who}</strong> {line.what}
                </>
              ) : (
                line.what
              )}
            </p>
            {detail && <p className="activity-event-sub">{detail}</p>}
          </div>
        </div>
      );
    },
  },
  {
    key: 'kind',
    header: 'Kind',
    width: 'shrink',
    hideOnMobile: true,
    cell: ({event}) => <span className="activity-kind">{KIND_LABEL.get(KIND_OF.get(event.action)) ?? 'Other'}</span>,
  },
  {
    key: 'when',
    header: 'When',
    width: 'shrink',
    align: 'end',
    cell: ({event}) => (
      <time className="activity-when" dateTime={event.createdAt} title={ago(event.createdAt)}>
        {whenLabel(event.createdAt)}
      </time>
    ),
  },
];

/** `/activity` (site:audit:read): the audit log as a table, newest first, with search and filters. */
export function Activity() {
  const params = useSearch({from: '/activity'});
  const navigate = useNavigate();
  const filter: ActivityFilter = {kind: params.kind ?? '', period: params.period ?? '', who: params.who ?? ''};
  const filtered = Boolean(filter.kind || filter.period || filter.who);

  const events = useInfiniteQuery(activityQuery(filter));
  const rows = events.data && merged(events.data.pages.flatMap(page => page.events));

  const setFilter = (next: Partial<ActivityFilter>) => {
    const {kind, period, who} = {...filter, ...next};
    void navigate({to: '/activity', search: {...(kind ? {kind} : {}), ...(period ? {period} : {}), ...(who ? {who} : {})}, replace: true});
  };
  const clearAll = () => void navigate({to: '/activity', search: {}, replace: true});

  return (
    <div className="app-page screen-activity">
      <PageHeader title="Activity" description="Who did what, and when." />

      <Toolbar filtered={filtered} onClear={clearAll}>
        <SearchBox label="Search by the name of who did it" placeholder="Who did it" value={filter.who} maxLength={ACTIVITY_SEARCH_MAX} onSearch={who => setFilter({who})} />
        <FilterSelect label="Kind" icon="layers" value={filter.kind} onChange={kind => setFilter({kind: kind as '' | ActivityKind})} options={ACTIVITY_KIND_OPTIONS} />
        <FilterSelect label="When" icon="calendar" value={filter.period} onChange={period => setFilter({period: period as '' | ActivityPeriod})} options={ACTIVITY_PERIOD_OPTIONS} />
      </Toolbar>

      <Card flush>
        <DataTable
          caption="Activity"
          columns={COLUMNS}
          rows={rows}
          rowKey={line => line.event.id}
          loading={events.isPending}
          error={events.error}
          empty={
            filtered ? (
              <EmptyState
                icon="search"
                title="Nothing matches these filters"
                action={
                  <Button variant="secondary" icon="x" onClick={clearAll}>
                    Clear filters
                  </Button>
                }>
                Try another name or a longer time.
              </EmptyState>
            ) : (
              <EmptyState icon="activity" title="Nothing yet">
                Sign-ins, bookings and changes show here as they happen.
              </EmptyState>
            )
          }
        />
      </Card>
      {events.error && Boolean(rows?.length) && <ErrorNote error={events.error} />}
      <LoadMore query={events} />
    </div>
  );
}
