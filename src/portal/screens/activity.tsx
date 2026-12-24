import {useInfiniteQuery} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {type FormEvent, useEffect, useState} from 'react';

import {ACTIVITY_KIND_OPTIONS, ACTIVITY_KINDS, ACTIVITY_PERIOD_OPTIONS, ACTIVITY_SEARCH_MAX, type ActivityKind, type ActivityPeriod} from '../../lib/activity';
import type {AuditRow} from '../../lib/types';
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
  type IconName,
  LoadMore,
  PageHeader,
  SearchInput,
  Select,
} from '../ui';

type Tone = 'brand' | 'warning' | 'danger' | undefined;

/** One event in words: who (bold), what they did, and the icon tile for its kind. */
type Line = {
  who: string | null;
  what: string;
  icon: IconName;
  tone?: Tone;
  detail?: string;
};

/**
 * The actions the server writes (`grep -rn "audit(" src`). An action not
 * listed here still shows, as its own words ("something happened").
 */
function describe(event: AuditRow): Line {
  const who = event.actor?.name ?? 'Someone';
  const [kind, id] = event.target ? splitTarget(event.target) : [null, null];
  const onSelf = kind === 'user' && event.actor !== null && String(event.actor.id) === id;
  const user =
    kind === 'user' && id ? (onSelf ? 'themselves' : (event.targetName ?? `user #${id}`)) : 'someone';
  const role = kind === 'role' && id ? `the “${id}” role` : 'a role';
  const meta = event.meta ?? {};
  const many = `${typeof meta.bookings === 'number' ? meta.bookings : 'several'} booking${meta.bookings === 1 ? '' : 's'}`;

  switch (event.action) {
    case 'user_registered':
    case 'registered':
      return {who, what: 'signed up', icon: 'user-plus', tone: 'brand'};
    case 'signed_in_with_code':
      return {who, what: 'signed in with an emailed code', icon: 'user'};
    case 'owner_signed_in':
      return {who, what: 'signed in from the platform as the owner', icon: 'user'};
    case 'logout_all':
      return {who, what: 'signed out on every device', icon: 'log-out'};
    case 'device_signed_out':
      return {who, what: 'signed out one of their devices', icon: 'log-out'};
    case 'email_verified':
      return {who, what: 'confirmed their email', icon: 'mail'};
    case 'email_change_requested':
      return {who, what: 'asked to change their email', icon: 'mail'};
    case 'email_changed':
      return {who, what: 'changed their email', icon: 'mail'};
    case 'password_changed':
      return {who, what: 'changed their password', icon: 'lock'};
    case 'password_reset':
      return {who, what: 'reset their password', icon: 'lock'};
    case 'password_reset_requested':
      return {who: null, what: `A password reset was asked for ${user}`, icon: 'lock'};
    case 'two_factor_enabled':
      return {who, what: 'turned on two-step sign-in', icon: 'key', tone: 'brand'};
    case 'two_factor_disabled':
      return {who, what: 'turned off two-step sign-in', icon: 'key', tone: 'warning'};
    case 'owner_link_two_factor':
      return {
        who,
        what: 'signed in from the platform with two-step sign-in',
        icon: 'key',
      };
    case 'recovery_codes_renewed':
      return {who, what: 'made new recovery codes', icon: 'key'};
    case 'recovery_code_used':
      return {who, what: 'signed in with a recovery code', icon: 'key', tone: 'warning'};
    case 'user_two_factor_disabled':
      return {
        who,
        what: `turned off two-step sign-in for ${user}`,
        icon: 'key',
        tone: 'warning',
      };
    case 'refresh_reuse_detected':
      return {
        who: null,
        what: `A reused sign-in token was refused, so ${user} was signed out`,
        icon: 'alert',
        tone: 'warning',
      };
    case 'user_sessions_revoked':
      return {who, what: `signed ${user} out everywhere`, icon: 'log-out'};
    case 'user_roles_changed':
      return {
        who,
        what: onSelf ? 'changed their own roles' : `changed the roles of ${user}`,
        icon: 'shield',
        detail: roleChanges(meta),
      };
    case 'role_created':
      return {who, what: `created ${role}`, icon: 'shield'};
    case 'role_updated':
      return {who, what: `edited ${role}`, icon: 'shield'};
    case 'role_deleted':
      return {who, what: `deleted ${role}`, icon: 'trash', tone: 'danger'};
    case 'owner_claimed':
      return {who, what: 'became the owner', icon: 'shield', tone: 'brand'};
    case 'owner_transferred':
      return {who, what: `took the owner seat from ${user}`, icon: 'shield'};
    case 'owner_removed':
      return {
        who: null,
        what: `The owner role was taken from ${user}`,
        icon: 'shield',
        tone: 'warning',
      };
    case 'user_suspended':
      return {who, what: `suspended ${user}`, icon: 'ban', tone: 'danger'};
    case 'user_reactivated':
      return {who, what: `reactivated ${user}`, icon: 'user'};
    case 'account_deleted':
      return {
        who: null,
        what: `The account of ${user} was deleted`,
        icon: 'trash',
        tone: 'danger',
      };
    case 'appointment_created':
      return {who, what: `created appointment #${id}`, icon: 'calendar', tone: 'brand'};
    case 'appointment_type_changed':
      return {who, what: `changed the type of appointment #${id}`, icon: 'calendar', detail: meta.type === 'MAGIC_SLOT' ? 'Now a Magic Slot' : meta.type === 'STANDARD' ? 'Now a standard appointment' : undefined};
    case 'appointment_deleted':
      return {who, what: `deleted appointment #${id}`, icon: 'trash', tone: 'danger'};
    case 'automation_created':
      return {who, what: `added automation #${id}`, icon: 'zap', tone: 'brand'};
    case 'automation_on':
      return {who, what: `turned on automation #${id}`, icon: 'zap'};
    case 'automation_off':
      return {who, what: `turned off automation #${id}`, icon: 'zap'};
    case 'notice_address_added':
      return {who, what: 'added a fixed address for booking emails', icon: 'mail', tone: 'brand'};
    case 'notice_address_removed':
      return {who, what: 'removed a fixed address for booking emails', icon: 'mail'};
    case 'automation_deleted':
      return {who, what: `deleted automation #${id}`, icon: 'trash', tone: 'danger'};
    case 'one_off_link_created':
      return {who, what: `made a single-use link for appointment #${typeof meta.appointmentId === 'number' ? meta.appointmentId : '?'}`, icon: 'link', tone: 'brand'};
    case 'one_off_link_revoked':
      return {who, what: `revoked single-use link #${id}`, icon: 'link', tone: 'warning'};
    case 'webhook_created':
      return {who, what: `added webhook #${id}`, icon: 'link', tone: 'brand'};
    case 'webhook_updated':
      return {who, what: `changed webhook #${id}`, icon: 'link'};
    case 'webhook_on':
      return {who, what: `turned on webhook #${id}`, icon: 'link'};
    case 'webhook_off':
      return {who, what: `turned off webhook #${id}`, icon: 'link', tone: 'warning'};
    case 'webhook_secret_rotated':
      return {who, what: `made a new secret for webhook #${id}`, icon: 'key'};
    case 'webhook_deleted':
      return {who, what: `deleted webhook #${id}`, icon: 'trash', tone: 'danger'};
    case 'webhook_tested':
      return {who, what: `sent a test to webhook #${id}`, icon: 'code', detail: meta.ok === true ? 'Delivered' : meta.ok === false ? 'Not delivered' : undefined};
    case 'booking_settings_changed':
      return {who, what: 'changed the booking settings', icon: 'settings'};
    case 'calendar_connected':
      return {who, what: meta.kind === 'LINK' ? 'connected a calendar link' : 'connected a Google calendar', icon: 'calendar'};
    case 'calendar_disconnected':
      return {who, what: meta.kind === 'LINK' ? 'disconnected a calendar link' : 'disconnected a Google calendar', icon: 'calendar', tone: 'warning'};
    case 'calendar_changed':
      return {who, what: 'changed how a calendar is used', icon: 'calendar'};
    case 'calendar_cancel_stopped':
      return {who, what: 'had many calendar entries disappear at once', icon: 'calendar', tone: 'warning', detail: `${Number(meta.missing ?? 0)} entries. No booking was cancelled.`};
    case 'schedule_holidays_added':
      return {who, what: `added public holidays to schedule #${id}`, icon: 'calendar', detail: `${Number(meta.added ?? 0)} days off`};
    case 'limit_group_created':
    case 'limit_group_changed':
    case 'limit_group_deleted':
      return {who, what: `${event.action === 'limit_group_created' ? 'added' : event.action === 'limit_group_changed' ? 'changed' : 'removed'} a limit over several services`, icon: 'clock'};
    case 'booking_made':
      return {who, what: `booked #${id} for a client`, icon: 'calendar-check'};
    case 'booking_approved':
      return {who, what: `approved request #${id}`, icon: 'check-circle'};
    case 'booking_declined':
      return {who, what: `declined request #${id}`, icon: 'x', tone: 'warning'};
    case 'client_blocked':
      return {who, what: id ? `blocked the client of booking #${id}` : 'blocked somebody from booking', icon: 'ban', tone: 'warning'};
    case 'client_unblocked':
      return {who, what: 'let a blocked person book again', icon: 'check-circle'};
    case 'booking_moved':
      return {who, what: `moved booking #${id} to another time`, icon: 'calendar'};
    case 'booking_handed_over':
      return {who, what: `handed booking #${id} to another host`, icon: 'users'};
    case 'booking_cancelled':
      return {who, what: `cancelled booking #${id}`, icon: 'x', tone: 'warning'};
    case 'booking_no_show':
      return {who, what: `marked booking #${id} as a no-show`, icon: 'user-x', tone: 'warning'};
    case 'booking_note_saved':
      return {who, what: meta.length === 0 ? `cleared the note on booking #${id}` : `wrote a note on booking #${id}`, icon: 'pencil'};
    case 'booking_refunded':
      return {who, what: `marked booking #${id} as refunded`, icon: 'credit-card'};
    case 'booking_paid':
      return {who, what: `marked booking #${id} as paid at the location`, icon: 'credit-card'};
    case 'booking_not_paid':
      return {who, what: `took back that booking #${id} was paid`, icon: 'credit-card'};
    case 'pay_link_created':
      return {who, what: `made payment link #${id}`, icon: 'link'};
    case 'pay_link_stopped':
      return {who, what: `stopped payment link #${id}`, icon: 'x', tone: 'warning'};
    case 'pay_link_opened':
      return {who, what: `turned payment link #${id} on again`, icon: 'link'};
    case 'pay_link_sent':
      return {who, what: `emailed payment link #${id} to its client`, icon: 'mail'};
    case 'package_created':
      return {who, what: `made package #${id}`, icon: 'plus'};
    case 'package_edited':
      return {who, what: `changed package #${id}`, icon: 'pencil'};
    case 'package_corrected':
      return {who, what: `corrected the visits of a client’s package (#${id})`, icon: 'pencil'};
    case 'sale_refunded':
      return {who, what: `marked payment #${id} as refunded`, icon: 'credit-card'};
    case 'booking_email_changed':
      return {who, what: `changed the client’s email on booking #${id}`, icon: 'mail'};
    case 'booking_attended':
      return {who, what: `undid the no-show on booking #${id}`, icon: 'check-circle'};
    case 'booking_message_sent':
      return {who, what: `emailed the client of booking #${id}`, icon: 'mail'};
    case 'booking_move_asked':
      return {who, what: `asked the client of booking #${id} to choose a new time`, icon: 'calendar'};
    case 'booking_guests_changed':
      return {who, what: `changed the guests of booking #${id}`, icon: 'users'};
    case 'booking_guest_no_show':
      return {who, what: `marked that a guest of booking #${id} didn’t come`, icon: 'user-x'};
    case 'booking_guest_came':
      return {who, what: `took back that a guest of booking #${id} didn’t come`, icon: 'users'};
    case 'booking_host_no_show':
      return {who, what: `marked that the host of booking #${id} didn’t come`, icon: 'user-x'};
    case 'booking_host_came':
      return {who, what: `took back that the host of booking #${id} didn’t come`, icon: 'users'};
    case 'bookings_cancel':
      return {who, what: `cancelled ${many} at once`, icon: 'x'};
    case 'bookings_no_show':
      return {who, what: `marked ${many} as no-shows at once`, icon: 'user-x'};
    case 'bookings_approve':
      return {who, what: `approved ${many} at once`, icon: 'check'};
    case 'bookings_decline':
      return {who, what: `declined ${many} at once`, icon: 'x'};
    case 'booking_place_changed':
      return {who, what: `changed where booking #${id} meets`, icon: 'pencil'};
    case 'booking_places_changed':
      return {who, what: `moved the bookings of service #${id} to its new address, number or link`, icon: 'pencil'};
    case 'booking_session_cancelled':
      return {who, what: `cancelled the whole group session of booking #${id}`, icon: 'x', tone: 'warning'};
    case 'booking_set_cancelled':
      return {who, what: `cancelled what was left of the bookings made with #${id}`, icon: 'x', tone: 'warning'};
    case 'booking_link_resent':
      return {who, what: `sent the client the link to booking #${id} again`, icon: 'mail'};
    case 'contact_erased':
      return {who, what: 'erased a client’s details', icon: 'trash', tone: 'warning', detail: typeof meta.bookings === 'number' ? `${meta.bookings} booking${meta.bookings === 1 ? '' : 's'}` : undefined};
    case 'contact_added':
      return {who, what: `added contact #${id}`, icon: 'user-plus'};
    case 'contact_edited':
      return {who, what: `edited contact #${id}`, icon: 'pencil'};
    case 'contact_listed':
      return {who, what: `${meta.on ? 'put' : 'took'} contact #${id} ${meta.on ? 'on' : 'off'} a list`, icon: 'list'};
    case 'contact_note_added':
      return {who, what: `wrote a note about contact #${id}`, icon: 'pencil'};
    case 'contact_note_deleted':
      return {who, what: `deleted a note about contact #${id}`, icon: 'trash'};
    case 'contacts_imported':
      return {who, what: 'imported contacts', icon: 'download', detail: `${Number(meta.added ?? 0)} new, ${Number(meta.updated ?? 0)} updated`};
    case 'contact_setup_changed':
      return {who, what: meta.part === 'deals' ? `turned deals ${meta.on ? 'on' : 'off'}` : `changed the contact ${meta.part === 'fields' ? 'fields' : meta.part === 'lists' ? 'lists' : 'deal stages'}`, icon: 'settings'};
    case 'deal_added':
      return {who, what: `added deal #${id}`, icon: 'briefcase'};
    case 'deal_edited':
      return {who, what: `edited deal #${id}`, icon: 'pencil'};
    case 'deal_moved':
      return {who, what: `moved deal #${id} to another stage`, icon: 'briefcase'};
    case 'contacts_emailed':
      return {who, what: `emailed ${meta.people === 1 ? '1 contact' : `${Number(meta.people ?? 0).toLocaleString()} contacts`}`, icon: 'mail', tone: 'brand'};
    case 'contact_message_saved':
      return {who, what: `saved automatic email #${id} to contacts`, icon: 'mail'};
    case 'contact_message_deleted':
      return {who, what: `deleted automatic email #${id} to contacts`, icon: 'trash'};
    case 'contact_news_stopped':
      return {who, what: 'stopped news emails to a contact who asked for it', icon: 'mail'};
    case 'deal_deleted':
      return {who, what: `deleted deal #${id}`, icon: 'trash'};
    case 'role_invite_created':
      return {who, what: `invited someone to ${role}`, icon: 'mail'};
    case 'role_invite_accepted':
      return {who, what: `accepted an invitation to ${role}`, icon: 'user-plus', tone: 'brand'};
    case 'role_invite_revoked':
      return {who, what: `withdrew an invitation to ${role}`, icon: 'x'};
    default:
      return {
        who,
        what:
          event.action.replaceAll('_', ' ') + (event.target ? ` (${event.target})` : ''),
        icon: 'activity',
      };
  }
}

const splitTarget = (target: string): [string, string] => {
  const at = target.indexOf(':');
  return at < 0 ? [target, ''] : [target.slice(0, at), target.slice(at + 1)];
};

/** `user_roles_changed` keeps `{added, removed}`: "Added admin · Removed editor". */
function roleChanges(meta: Record<string, unknown>): string | undefined {
  const list = (value: unknown) =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
  const added = list(meta.added);
  const removed = list(meta.removed);
  const parts = [
    added.length ? `Added ${added.join(', ')}` : '',
    removed.length ? `Removed ${removed.join(', ')}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : undefined;
}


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
  payments: {label: 'Payment', tone: 'neutral'},
  contacts: {label: 'Contact', tone: 'neutral'},
  webhooks: {label: 'Webhook', tone: 'info'},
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
