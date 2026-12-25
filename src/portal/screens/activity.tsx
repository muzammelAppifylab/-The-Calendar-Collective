import {useInfiniteQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {type FormEvent, useEffect, useState} from 'react';

import {ACTIVITY_KIND_OPTIONS, ACTIVITY_KINDS, ACTIVITY_PERIOD_OPTIONS, ACTIVITY_SEARCH_MAX, type ActivityKind, type ActivityPeriod} from '../../lib/activity';
import type {AuditRow} from '../../lib/types';
import {describe} from '../activity-words';
import {activityQuery, type ActivityFilter} from '../queries';
import {ago, when} from '../shared';
import {
  Avatar,
  Badge,
  Button,
  Card,
  type Column,
  DataTable,
  EmptyState,
  ErrorNote,
  Icon,
  LoadMore,
  PageHeader,
  SearchInput,
  Select,
} from '../ui';

/** Which "What" an action belongs to, for its badge (none: "Other"). */
const KIND_OF = new Map<string, ActivityKind>(
  (Object.entries(ACTIVITY_KINDS) as [ActivityKind, readonly string[]][]).flatMap(([kind, actions]) => actions.map(action => [action, kind] as const))
);
const KIND_BADGE: Record<ActivityKind, {label: string; tone: 'neutral' | 'info' | 'warning' | 'success'}> = {
  accounts: {label: 'Account', tone: 'success'},
  security: {label: 'Security', tone: 'warning'},
  roles: {label: 'Access', tone: 'info'},
  appointments: {label: 'Appointment', tone: 'neutral'},
  bookings: {label: 'Booking', tone: 'neutral'},
  events: {label: 'Event', tone: 'neutral'},
  payments: {label: 'Payment', tone: 'neutral'},
  contacts: {label: 'Contact', tone: 'neutral'},
  webhooks: {label: 'Webhook', tone: 'info'},
  downloads: {label: 'Download', tone: 'warning'},
};

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** "Today, 15:03", "Yesterday, 09:42", "Mon 2 Nov, 17:47" (with the year when it is not this year). */
function whenLabel(iso: string): string {
  const date = new Date(iso);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const time = new Intl.DateTimeFormat('en-GB', {timeStyle: 'short'}).format(date);
  if (dayKey(date) === dayKey(today)) return `Today, ${time}`;
  if (dayKey(date) === dayKey(yesterday)) return `Yesterday, ${time}`;
  const day = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() === today.getFullYear() ? {} : {year: 'numeric'}),
  }).format(date);
  return `${day}, ${time}`;
}

const COLUMNS: Column<AuditRow>[] = [
  {
    key: 'event',
    header: 'Event',
    cell: event => {
      const line = describe(event);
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
            {line.detail && <p className="activity-event-sub">{line.detail}</p>}
          </div>
        </div>
      );
    },
  },
  {
    key: 'who',
    header: 'Done by',
    hideOnMobile: true,
    cell: event =>
      event.actor ? (
        <span className="activity-who">
          <Avatar name={event.actor.name} size="sm" />
          {event.actor.name}
        </span>
      ) : (
        <span className="muted">The system</span>
      ),
  },
  {
    key: 'kind',
    header: 'Kind',
    width: 'shrink',
    cell: event => {
      const kind = KIND_OF.get(event.action);
      return kind ? <Badge tone={KIND_BADGE[kind].tone}>{KIND_BADGE[kind].label}</Badge> : <Badge>Other</Badge>;
    },
  },
  {
    key: 'when',
    header: 'When',
    width: 'shrink',
    align: 'end',
    cell: event => (
      <time className="activity-when" dateTime={event.createdAt} title={`${when(event.createdAt)} (${ago(event.createdAt)})`}>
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
  const rows = events.data?.pages.flatMap(page => page.events);

  const setFilter = (next: Partial<ActivityFilter>) => {
    const merged = {...filter, ...next};
    void navigate({
      to: '/activity',
      search: {
        ...(merged.kind ? {kind: merged.kind} : {}),
        ...(merged.period ? {period: merged.period} : {}),
        ...(merged.who ? {who: merged.who} : {}),
      },
      replace: true,
    });
  };

  // The name box: typed freely, applied after a short pause (or at once with Enter).
  const [who, setWho] = useState(filter.who);
  const [appliedWho, setAppliedWho] = useState(filter.who);
  if (appliedWho !== filter.who) {
    // The URL changed under us (Clear all, back button): the box follows it.
    setAppliedWho(filter.who);
    setWho(filter.who);
  }
  useEffect(() => {
    const words = who.trim();
    if (words === filter.who) return;
    const timer = window.setTimeout(() => setFilter({who: words}), 350);
    return () => window.clearTimeout(timer);
    // Only the typed words restart the pause.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [who]);
  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    setFilter({who: who.trim()});
  };
  const clearAll = () => void navigate({to: '/activity', search: {}, replace: true});

  return (
    <div className="app-page screen-activity">
      <PageHeader title="Activity" description="Sign-ups, sign-ins, role changes, appointments and bookings: who did what, and when." />

      <Card flush>
        <div className="activity-toolbar">
          <form className="activity-search" role="search" onSubmit={onSearch} noValidate>
            <SearchInput
              label="Search by the name of who did it"
              placeholder="Search by name"
              value={who}
              maxLength={ACTIVITY_SEARCH_MAX}
              onChange={event => setWho(event.target.value)}
            />
          </form>
          <div className="activity-filter">
            <Icon name="layers" size={16} className="activity-filter-icon" />
            <label className="activity-filter-label" htmlFor="activity-kind">
              What
            </label>
            <Select
              id="activity-kind"
              value={filter.kind}
              onChange={event => setFilter({kind: event.target.value as '' | ActivityKind})}
              options={ACTIVITY_KIND_OPTIONS}
            />
          </div>
          <div className="activity-filter">
            <Icon name="calendar" size={16} className="activity-filter-icon" />
            <label className="activity-filter-label" htmlFor="activity-period">
              When
            </label>
            <Select
              id="activity-period"
              value={filter.period}
              onChange={event => setFilter({period: event.target.value as '' | ActivityPeriod})}
              options={ACTIVITY_PERIOD_OPTIONS}
            />
          </div>
          {filtered && (
            <button type="button" className="link-button activity-clear" onClick={clearAll}>
              Clear all
            </button>
          )}
        </div>

        <DataTable
          caption="Activity"
          columns={COLUMNS}
          rows={rows}
          rowKey={event => event.id}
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
                Try another name, a wider time window, or “Everything”.
              </EmptyState>
            ) : (
              <EmptyState icon="activity" title="Nothing yet">
                Sign-ups, sign-ins, role changes, appointments and bookings show here as they happen.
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
