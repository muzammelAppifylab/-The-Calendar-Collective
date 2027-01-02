import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link, useNavigate, useSearch} from '@tanstack/react-router';
import {type FormEvent, Fragment, useEffect, useState} from 'react';

import {ANSWER_EMAIL_RE, ANSWER_URL_RE, BOOKING_LIMITS as L, type BookingAdminRow, type BookingAnswer, type BookingNeed, DATE_RE, type Utm} from '../../lib/booking';
import {UTM_KEYS} from '../../lib/booking-page';
import {CONTACT_LIMITS} from '../../lib/contacts';
import {refundHow} from '../../lib/sales';
import {bookingApi} from '../booking-api';
import {
  BOOKING_STATUS,
  BookingStatusBadge,
  formatDay,
  formatMoney,
  formatTimeRange,
  formatWhen,
  LOCATION_ICONS,
  LOCATION_LABELS,
  localDateKey,
  tagClass,
  whenChip,
} from '../booking-shared';
import {
  type BookingDate,
  attentionQuery,
  bookingFilterOf,
  bookingQuery,
  bookingsQuery,
  BOOKING_TABS,
  type BookingTab,
  type BookingView,
  defaultBookingView,
  pricesQuery,
} from '../queries';
import {useMe, useSearchBox, when} from '../shared';
import {useHostChoices} from '../team-api';
import {AnswerRequest} from './answer-request';
import {AskMove} from './ask-move';
import {BookingCalendar} from './booking-calendar';
import {ChangePlace, MessageClient, PLACE_WORDS} from './booking-client';
import {CorrectEmail} from './booking-email';
import {PayAtLocation, paymentText, refundNote} from './booking-pay';
import {BookingGuests, WhoCame} from './booking-guests';
import {BookingRatingCard} from './ratings';
import {BookingVisits} from './booking-visits';
import {BulkBar, BulkLeft, useBulk, useBulkAction} from './bulk-bookings';
import {useEraseClient} from './erase-client';
import {ExportCsv} from './export-csv';
import {MoveBooking, NewBooking} from './staff-booking';
import {
  Badge,
  Button,
  buttonClass,
  Card,
  CloseButton,
  DefinitionList,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  Icon,
  IconButton,
  LoadingBlock,
  LoadMore,
  Menu,
  type MenuItem,
  Notice,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Select,
  Skeleton,
  Tabs,
  useConfirm,
  useToast,
  useUnsaved,
} from '../ui';

const DATE_OPTIONS: {value: BookingDate; label: string}[] = [
  {value: 'any', label: 'Any time'},
  {value: 'today', label: 'Today'},
  {value: 'week', label: 'This week'},
  {value: 'month', label: 'This month'},
  {value: 'range', label: 'Range'},
];

const NEEDS_OPTIONS: {value: '' | BookingNeed; label: string}[] = [
  {value: '', label: 'All bookings'},
  {value: 'answer', label: 'Requests to answer'},
  {value: 'refund', label: 'Refund owed'},
  {value: 'payment', label: 'To pay at the location'},
  {value: 'host', label: 'Host has left'},
];
const NEEDS_EMPTY: Record<BookingNeed, {title: string; text: string}> = {
  answer: {title: 'No requests to answer', text: 'When a service asks for your approval, its requests wait here.'},
  refund: {title: 'No refunds owed', text: 'A paid booking that is cancelled shows here until its payment has gone back.'},
  payment: {title: 'Nothing left to pay', text: 'Bookings that are paid at the location show here until you mark them as paid.'},
  host: {title: 'Every booking has a host', text: 'Upcoming bookings of a host whose account is suspended show here, to hand over or cancel.'},
};

const CANCEL_REASONS: Record<string, string> = {
  invitee: 'Cancelled by the client',
  host: 'Cancelled by the host',
  payment_failed: 'The payment failed',
  payment_timeout: 'The payment was not finished in time',
  paid_slot_taken: 'Paid after the hold ran out, and the time was taken',
  declined: 'The host declined the request',
  withdrawn: 'The client took the request back',
  not_answered: 'Nobody answered the request in time',
};

const EMPTY_TITLES: Record<BookingTab, string> = {
  upcoming: 'No upcoming bookings',
  pending: 'No bookings waiting for payment',
  past: 'No past bookings',
  cancelled: 'No cancelled bookings',
};
const EMPTY_TEXT: Record<BookingTab, string> = {
  upcoming: 'Bookings show here, by day, as people book your services.',
  pending: 'Paid bookings wait here until the client finishes paying (30 minutes at most).',
  past: 'Bookings move here once their time has passed.',
  cancelled: 'Bookings cancelled by a client, a host or an unfinished payment show here.',
};

type Row = BookingAdminRow;

/** A calendar date answer (`2026-03-14`) as "14 Mar 2026", read in UTC so it never shifts a day. */
const answerDate = (value: string) =>
  DATE_RE.test(value)
    ? new Date(`${value}T00:00:00Z`).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : value;

/** `google · spring sale`: the tags of the link they booked through, in the order people read them. */
const utmText = (utm: Utm) => UTM_KEYS.flatMap(key => utm[key] ?? []).join(' · ');

/** One saved answer, shown by the kind of question it answered (old answers have no kind: plain text). */
function AnswerValue({answer}: {answer: BookingAnswer}) {
  const {kind, value} = answer;
  const values = answer.values ?? (kind === 'checkboxes' && value ? value.split(', ') : null);
  if (!value && !values?.length) return <span className="muted">No answer</span>;
  if (kind === 'checkboxes' && values) {
    return (
      <ul className="answer-chips" aria-label={`${values.length} chosen`}>
        {values.map(v => (
          <li key={v}>
            <Badge icon="check">{v}</Badge>
          </li>
        ))}
      </ul>
    );
  }
  if (kind === 'radio' || kind === 'select') return <Badge>{value}</Badge>;
  if (kind === 'checkbox')
    return (
      <Badge tone={value === 'Yes' ? 'success' : 'neutral'} icon={value === 'Yes' ? 'check' : undefined}>
        {value}
      </Badge>
    );
  if (kind === 'date') return <span className="num">{answerDate(value)}</span>;
  if (kind === 'url' && ANSWER_URL_RE.test(value)) {
    return (
      <a href={value} target="_blank" rel="noopener noreferrer nofollow" className="answer-text">
        {value}
      </a>
    );
  }
  if (kind === 'email' && ANSWER_EMAIL_RE.test(value))
    return (
      <a href={`mailto:${value}`} className="answer-text">
        {value}
      </a>
    );
  if (kind === 'phone')
    return (
      <a href={`tel:${value.replace(/[^+0-9]/g, '')}`} className="num">
        {value}
      </a>
    );
  if (kind === 'number') return <span className="num">{value}</span>;
  return <span className="answer-text">{value}</span>;
}

/**
 * The hosts' own note on a booking (step 2.8): written by a host of the booking or staff who manage bookings,
 * read by everyone who may see the booking here, never by the client. Plain text; saved as typed (trimmed).
 */
/** The client's name, opening their card; plain text for somebody with no account and no address, who has none. */
function ClientLink({booking: b}: {booking: BookingAdminRow}) {
  const client = b.invitee.userId !== null ? `u${b.invitee.userId}` : b.invitee.email ? `g${b.id}` : null;
  if (!client) return <span className="bk-client">{b.invitee.name}</span>;
  return (
    <Link className="link-button bk-client" to="/contacts" search={{client}}>
      {b.invitee.name}
    </Link>
  );
}

function HostNote({id, note, canEdit}: {id: number; note: string | null; canEdit: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState(note ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => bookingApi.saveHostNote(id, text),
    onSuccess: answer => {
      setText(answer.hostNote ?? '');
      toast.success(answer.hostNote ? 'Note saved.' : 'Note cleared.');
      void queryClient.invalidateQueries({queryKey: ['bookings', 'one', id]});
      void queryClient.invalidateQueries({queryKey: ['contacts']});
    },
    onError: failure => setError(failure.message),
  });
  useUnsaved(canEdit && text.trim() !== (note ?? '').trim());
  if (!canEdit) {
    return note ? (
      <Card title="Host note">
        <p className="host-note-text">{note}</p>
      </Card>
    ) : null;
  }
  const max = CONTACT_LIMITS.hostNote;
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim().length > max) {
      setError(`Keep the note to ${max.toLocaleString()} characters.`);
      document.getElementById('host-note')?.focus();
      return;
    }
    setError(null);
    save.mutate();
  };
  return (
    <Card title="Host note" description="For you and other staff: the client never sees it, nor do their emails or webhooks.">
      <form className="form-stack" onSubmit={onSubmit} noValidate>
        <Field id="host-note" label="Note" optional hint={`${text.length.toLocaleString()} of ${max.toLocaleString()} characters`} error={error ?? undefined}>
          <textarea
            id="host-note"
            rows={4}
            maxLength={max}
            value={text}
            onChange={event => {
              setText(event.target.value);
              if (error) setError(null);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'host-note-error' : 'host-note-hint'}
          />
        </Field>
        <div>
          <Button type="submit" variant="secondary" pending={save.isPending} pendingLabel="Saving…" disabled={text.trim() === (note ?? '')}>
            Save note
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** The time now, updated once a minute: the "Now / In 25 min" chips. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * `/dashboard/bookings`: the agenda, after Zapier's Zap history (DESIGN-SYSTEM 6.10). One row of
 * outlined filter fields (when, type, search, "Clear all"), then underline status tabs (`?tab=`).
 * Grouped by day, each day a bordered list; each row like a Zap run: status icon + word |
 * time + place | title, guest, answers | price + actions.
 * Filters are in the query key; keyset pages. Cancel and no-show for holders of
 * `manageBookings` (`manageOwnBookings`: the ones they host; the server decides which).
 */
export function Bookings() {
  const me = useMe();
  const isOwner = Boolean(me.data?.viewer.platformOwner);
  const abilities = me.data?.abilities;
  const canManage = Boolean(abilities?.manageBookings || abilities?.manageOwnBookings);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const now = useNow();
  const navigate = useNavigate();
  const params = useSearch({from: '/bookings'});
  const tab: BookingTab = params.tab ?? 'upcoming';
  // `?view=calendar`: the calendar instead of the list (the status tabs, When and search are list-only).
  const calendar = params.view === 'calendar';
  const pickLayout = (layout: 'list' | 'calendar') =>
    void navigate({to: '/bookings', search: {...(params.needs && layout === 'list' ? {needs: params.needs} : {}), ...(params.tab ? {tab: params.tab} : {}), ...(layout === 'calendar' ? {view: 'calendar' as const} : {})}, replace: true});

  // `?needs=refund`: only what waits for staff, whatever its status (no tabs then).
  const needs = calendar ? '' : (params.needs ?? '');
  const [view, setView] = useState<BookingView>(() => defaultBookingView(tab, needs));
  // The tab and `needs` live in the URL; the rest of the view follows them.
  if (view.tab !== tab || view.needs !== needs) setView(current => ({...current, tab, needs}));
  const pickNeeds = (next: '' | BookingNeed) => void navigate({to: '/bookings', search: next ? {needs: next} : {}, replace: true});
  const pickTab = (next: BookingTab) => void navigate({to: '/bookings', search: next === 'upcoming' ? {} : {tab: next}, replace: true});

  const filter = bookingFilterOf(view);
  // Whose bookings: only for people who see everyone's, and may read who the hosts are.
  const hosts = useHostChoices(Boolean(abilities?.seeBookings && abilities.manageUsers), !calendar);
  const canPickHost = hosts.canPick;
  const box = useSearchBox(view.search, search => setView(current => ({...current, search})));
  // On a phone the filters wait behind one button.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [range, setRange] = useState({from: '', to: ''});
  const [rangeError, setRangeError] = useState<string | null>(null);
  const list = useInfiniteQuery({...bookingsQuery(filter), enabled: !calendar && (filter.when !== 'range' || Boolean(filter.from && filter.to))});
  const rows = list.data?.pages.flatMap(page => page.items);
  const prices = useQuery({...pricesQuery, enabled: Boolean(rows?.some(row => row.priceKey))});
  const priceName = (key: string) => {
    const price = prices.data?.prices.find(p => p.key === key);
    return price ? formatMoney(price.amountCents, price.currency) : 'Paid';
  };

  const paymentOf = (b: Row) => paymentText(b, priceName);

  const [viewing, setViewing] = useState<number | null>(null);
  const details = useQuery({...bookingQuery(viewing ?? 0), enabled: viewing !== null});

  const [creating, setCreating] = useState(false);
  // The sidebar's Create menu: open the form, then drop `?new=1` so a reload or Back does not open it again.
  useEffect(() => {
    if (params.new !== 1) return;
    setCreating(true);
    void navigate({to: '/bookings', search: {}, replace: true});
  }, [params.new, navigate]);
  // A link to one booking: open it, then drop `?booking=` for the same reason.
  useEffect(() => {
    if (!params.booking) return;
    setViewing(params.booking);
    void navigate({to: '/bookings', search: {}, replace: true});
  }, [params.booking, navigate]);
  const [movingId, setMovingId] = useState<number | null>(null);
  const [correcting, setCorrecting] = useState<Row | null>(null);
  const [messaging, setMessaging] = useState<Row | null>(null);
  const [placing, setPlacing] = useState<Row | null>(null);
  const [asking, setAsking] = useState<Row | null>(null);
  const bulk = useBulk(rows);
  const act = useBulkAction();

  const attention = useQuery({...attentionQuery, enabled: canManage});
  const requests = attention.data?.requests ?? 0;

  const erase = useEraseClient();
  const block = useMutation({mutationFn: (id: number) => bookingApi.blockClient({bookingId: id}), onSuccess: () => queryClient.invalidateQueries({queryKey: ['blocked-clients']})});
  const askBlock = (b: Row) =>
    void confirm({
      title: `Block ${b.invitee.name}?`,
      body: 'They can no longer book online with this email address. This booking stays as it is. You can let them book again in Settings › Booking rules.',
      confirmLabel: 'Block',
      pendingLabel: 'Blocking…',
      action: () => block.mutateAsync(b.id),
    }).then(ok => ok && toast.success(`${b.invitee.name} can no longer book online.`));

  const refresh = () => queryClient.invalidateQueries({queryKey: ['bookings']});
  const cancel = useMutation({mutationFn: ({id, reason}: {id: number; reason: string}) => bookingApi.cancelBooking(id, reason), onSuccess: refresh});
  const cancelSession = useMutation({mutationFn: ({id, reason}: {id: number; reason: string}) => bookingApi.cancelSession(id, reason), onSuccess: refresh});
  const attended = useMutation({mutationFn: (b: Row) => bookingApi.undoNoShow(b.id), onSuccess: (_answer, b) => {
    toast.success(`${b.invitee.name} is no longer marked as a no-show.`);
    return refresh();
  }});
  const noShow = useMutation({mutationFn: (id: number) => bookingApi.markNoShow(id), onSuccess: refresh});
  const refunded = useMutation({mutationFn: (id: number) => bookingApi.markRefunded(id), onSuccess: refresh});
  const resend = useMutation({mutationFn: (b: Row) => bookingApi.resendLink(b.id), onSuccess: (_answer, b) => toast.success(`Sent ${b.invitee.name} the link to their booking.`)});
  // The host's link into the platform meeting: opened at once, never kept.
  const startMeeting = useMutation({
    mutationFn: (id: number) => bookingApi.startMeeting(id),
    onSuccess: answer => window.location.assign(answer.url),
  });
  const busyKey = (cancel.isPending && cancel.variables?.id) || (cancelSession.isPending && cancelSession.variables?.id) || (attended.isPending && attended.variables?.id) || (noShow.isPending && noShow.variables) || (startMeeting.isPending && startMeeting.variables) || (refunded.isPending && refunded.variables) || (resend.isPending && resend.variables?.id) || null;

  const askCancel = (b: Row) => {
    // The optional reason (step 2.5): kept on the booking and sent to the client in their cancelled email.
    let reason = '';
    void confirm({
      title: `Cancel ${b.invitee.name}'s booking?`,
      body: (
        <>
          {`${b.appointment.title}, ${formatWhen(b.startsAt)}. The time opens up for others. ${b.tells.cancelled ? 'The client is told by email.' : `No email goes to the client (${b.invitee.email ? 'this service’s cancellation email is off' : 'they gave no address'}): tell them yourself.`}`}
          {refundNote(b, isOwner) && ` ${refundNote(b, isOwner)}`}
          <span className="field">
            <label htmlFor="staff-cancel-reason">Reason (optional, the client sees it)</label>
            <textarea id="staff-cancel-reason" rows={2} maxLength={L.cancelNote} onChange={e => (reason = e.target.value)} />
          </span>
        </>
      ),
      cancelLabel: 'Keep booking',
      confirmLabel: 'Cancel booking',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync({id: b.id, reason: reason.trim()}),
    }).then(ok => ok && toast.success(`Cancelled ${b.invitee.name}'s booking.`));
  };

  const askCancelSession = (b: Row) => {
    let reason = '';
    let cancelled = 0;
    void confirm({
      title: 'Cancel the whole session?',
      body: (
        <>
          {`${b.appointment.title}, ${formatWhen(b.startsAt)}. Everyone booked on it is cancelled${b.appointment.group && !b.tells.cancelled && b.invitee.email ? '. No email goes to them (this service’s cancellation email is off): tell them yourself.' : ', and told by email if they gave an address.'} The time can then be booked again: add time off if nobody is there.`}
          {b.priceKey && ' Whoever has paid is owed a refund: send it back the way they paid.'}
          <span className="field">
            <label htmlFor="session-cancel-reason">Reason (optional, everyone sees it)</label>
            <textarea id="session-cancel-reason" rows={2} maxLength={L.cancelNote} onChange={e => (reason = e.target.value)} />
          </span>
        </>
      ),
      cancelLabel: 'Keep the session',
      confirmLabel: 'Cancel the session',
      pendingLabel: 'Cancelling…',
      action: async () => {
        ({cancelled} = await cancelSession.mutateAsync({id: b.id, reason: reason.trim()}));
      },
    }).then(ok => ok && toast.success(`Cancelled ${cancelled} ${cancelled === 1 ? 'booking' : 'bookings'}.`));
  };

  const askNoShow = (b: Row) =>
    void confirm({
      title: `Mark ${b.invitee.name} as a no-show?`,
      body: `${b.appointment.title}, ${formatWhen(b.startsAt)}. ${b.tells.noShow ? 'The client is told by email.' : 'No email goes to the client.'}`,
      confirmLabel: 'Mark as no-show',
      pendingLabel: 'Saving…',
      action: () => noShow.mutateAsync(b.id),
    }).then(ok => ok && toast.success(`Marked ${b.invitee.name} as a no-show.`));

  const askRefunded = (b: Row) =>
    void confirm({
      title: `Mark ${b.invitee.name}'s payment as refunded?`,
      body: `${b.appointment.title}, ${formatWhen(b.startsAt)}. This only records it. ${b.due ? 'Give the money back the way they paid first.' : refundHow(isOwner)}`,
      confirmLabel: 'Mark as refunded',
      pendingLabel: 'Saving…',
      tone: 'primary',
      action: () => refunded.mutateAsync(b.id),
    }).then(ok => ok && toast.success(`${b.invitee.name}'s refund is recorded.`));

  const applyRange = (event: FormEvent) => {
    event.preventDefault();
    if (!DATE_RE.test(range.from) || !DATE_RE.test(range.to)) return setRangeError('Choose both dates.');
    if (range.from > range.to) return setRangeError('The first date must be on or before the last.');
    // The server's limit: a range of at most a year (366 days after the start).
    if ((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 > 366) return setRangeError('Choose an end date within a year after the start.');
    setRangeError(null);
    setView(current => ({...current, date: 'range', from: range.from, to: range.to}));
  };
  const clearFilters = () => {
    setRange({from: '', to: ''});
    setRangeError(null);
    setView(defaultBookingView(tab));
    if (needs) pickNeeds('');
  };

  // Group the loaded rows by the admin's local day, in order.
  const days: {key: string; label: string; today: boolean; rows: Row[]}[] = [];
  const todayKey = localDateKey(new Date(now));
  for (const row of rows ?? []) {
    const key = localDateKey(row.startsAt);
    let day = days.at(-1);
    if (!day || day.key !== key) {
      day = {key, label: formatDay(row.startsAt), today: key === todayKey, rows: []};
      days.push(day);
    }
    day.rows.push(row);
  }

  /** Requests for one session of a service with several places: answered in one go above the first of them. */
  const sessionOf = (b: Row) => (b.status === 'PENDING_APPROVAL' && b.appointment.group ? `${b.appointment.id} ${b.startsAt}` : null);
  const sessions = new Map<string, Row[]>();
  for (const row of rows ?? []) {
    const key = sessionOf(row);
    if (key) sessions.set(key, [...(sessions.get(key) ?? []), row]);
  }
  const togetherAt = (b: Row): Row[] | null => {
    const all = sessions.get(sessionOf(b) ?? '');
    return canManage && !bulk.on && all && all.length > 1 && all[0] === b ? all.slice(0, L.bulk) : null;
  };

  const filtered = !calendar && Boolean(view.search || view.hostId || view.needs || view.date !== 'any');
  const rowError = startMeeting.error ?? resend.error ?? attended.error;

  /** What can be done about a booking now: the row's ⋯, and the open booking's "More" (`inside`), which goes on after the panel has closed. */
  const menuOf = (b: Row, inside = false): MenuItem[] => {
    const started = new Date(b.startsAt).getTime() <= now;
    // An unpaid booking frees its seat by itself when the payment hold ends (the server refuses to cancel it).
    const cancellable = b.status === 'CONFIRMED' && new Date(b.endsAt).getTime() > now;
    const live = isLive(b);
    const blockItem: MenuItem[] = abilities?.manageBookings && b.invitee.email && !b.erased ? [{label: 'Block this client', icon: 'ban', danger: true, onSelect: () => askBlock(b)}] : [];
    const view: MenuItem[] = inside ? [] : [{label: 'View details', icon: 'eye', onSelect: () => setViewing(b.id)}];
    const mail: MenuItem[] = b.invitee.email && b.status !== 'PENDING_PAYMENT' ? [{label: 'Email the client', icon: 'mail', onSelect: () => setMessaging(b)}] : [];
    if (b.status === 'PENDING_APPROVAL') return [...view, ...mail, ...(blockItem.length ? ['separator' as const, ...blockItem] : [])];
    return [
      ...view,
      ...(b.platformMeeting && cancellable ? [{label: live ? 'Start meeting' : 'Start meeting (from 15 min before)', icon: 'video', onSelect: () => startMeeting.mutate(b.id), disabled: !live} as MenuItem] : []),
      // The open booking has a button of its own for it.
      ...(cancellable && !inside ? [{label: abilities?.manageBookings || canPickHost ? 'Move or hand over' : 'Move', icon: 'calendar', onSelect: () => setMovingId(b.id)} as MenuItem] : []),
      ...(cancellable && b.invitee.email ? [{label: 'Ask for a new time', icon: 'clock', onSelect: () => setAsking(b)} as MenuItem] : []),
      ...(cancellable && PLACE_WORDS[b.location.kind] ? [{label: `Change the ${PLACE_WORDS[b.location.kind]!.label}`, icon: 'map-pin', onSelect: () => setPlacing(b)} as MenuItem] : []),
      ...mail,
      // A guest's address can be put right (an account's is its own); a link needs an address to go to.
      ...(cancellable && b.invitee.email ? [{label: 'Send the link again', icon: 'mail', onSelect: () => resend.mutate(b)} as MenuItem] : []),
      ...(cancellable && b.invitee.kind === 'guest'
        ? [{label: b.invitee.email ? 'Correct the email' : 'Add an email', icon: 'pencil', onSelect: () => setCorrecting(b)} as MenuItem]
        : []),
      // Asked how they paid, in the booking.
      ...(!inside && b.due && !b.due.paidAt && (b.status === 'CONFIRMED' || b.status === 'NO_SHOW') ? [{label: 'Mark as paid', icon: 'credit-card', onSelect: () => setViewing(b.id)} as MenuItem] : []),
      ...(b.needsRefund ? [{label: 'Mark as refunded', icon: 'credit-card', onSelect: () => askRefunded(b)} as MenuItem] : []),
      ...(b.status === 'NO_SHOW' ? [{label: 'Undo the no-show', icon: 'check-circle', onSelect: () => attended.mutate(b)} as MenuItem] : []),
      ...(b.status === 'CONFIRMED' && started ? [{label: 'Mark no-show', icon: 'user-x', onSelect: () => askNoShow(b)} as MenuItem] : []),
      ...(cancellable ? ['separator' as const, {label: 'Cancel booking', icon: 'x', danger: true, onSelect: () => askCancel(b)} as MenuItem] : []),
      ...(b.appointment.group && cancellable ? [{label: 'Cancel the whole session', icon: 'ban', danger: true, onSelect: () => askCancelSession(b)} as MenuItem] : []),
      ...(blockItem.length ? ['separator' as const, ...blockItem] : []),
      // Everybody else is erased from their contact; without an address they have none.
      ...(abilities?.manageBookings && b.invitee.kind === 'guest' && !b.invitee.email && !b.erased
        ? [{label: 'Erase details', icon: 'trash', danger: true, onSelect: () => erase({id: `g${b.id}`, name: b.invitee.name, only: true}), disabled: cancellable} as MenuItem]
        : []),
    ];
  };
  // The platform meeting opens from 15 minutes before the start until the end.
  const isLive = (b: Row) => b.platformMeeting && new Date(b.startsAt).getTime() - 15 * 60_000 <= now && new Date(b.endsAt).getTime() > now;
  const actionsFor = (b: Row) => {
    if (busyKey === b.id) return <IconButton icon="more" label={`Working on ${b.invitee.name}'s booking`} size="sm" pending />;
    if (!canManage) return <IconButton icon="eye" size="sm" label={`View ${b.invitee.name}'s booking`} onClick={() => setViewing(b.id)} />;
    const live = isLive(b);
    if (b.status === 'PENDING_APPROVAL') {
      return (
        <>
          <Button size="sm" onClick={() => setViewing(b.id)} aria-label={`Answer ${b.invitee.name}'s request`}>
            Answer
          </Button>
          <Menu label={`Actions for ${b.invitee.name}'s request`} items={menuOf(b)} />
        </>
      );
    }
    return (
      <>
        {live && (
          <Button size="sm" icon="video" onClick={() => startMeeting.mutate(b.id)} disabled={busyKey !== null} aria-label={`Start the meeting with ${b.invitee.name}`}>
            Start meeting
          </Button>
        )}
        <Menu label={`Actions for ${b.invitee.name}'s booking`} disabled={busyKey !== null} items={menuOf(b)} />
      </>
    );
  };

  /** The same actions in the open booking: the panel closes first, then their own box opens. */
  const insideMenu = (b: Row): MenuItem[] => {
    const items = menuOf(b, true).map(item => (item === 'separator' ? item : {...item, onSelect: () => (setViewing(null), item.onSelect())}));
    return items[0] === 'separator' ? items.slice(1) : items;
  };

  /** Under the time: the Join link (the host's own link, confirmed) or the address / number / place the guest chose. */
  const placeOf = (b: Row) => {
    const {kind, value} = b.location;
    if (kind === 'LINK' && value && b.status === 'CONFIRMED') {
      return (
        <a className="bk-join" href={value} target="_blank" rel="noopener noreferrer">
          <Icon name="video" size={14} />
          Join
          <span className="visually-hidden"> {b.invitee.name}'s meeting (opens in a new tab)</span>
        </a>
      );
    }
    return (
      <span className="bk-place">
        <Icon name={LOCATION_ICONS[kind]} size={14} />
        <span className="bk-place-text">
          {kind === 'IN_PERSON' && value ? value : (kind === 'PHONE_INVITEE' || kind === 'PHONE_HOST') && value ? `${LOCATION_LABELS[kind]} · ${value}` : LOCATION_LABELS[kind]}
        </span>
      </span>
    );
  };

  const body = list.error && !rows?.length ? (
    <div className="card-body">
      <ErrorNote error={list.error} />
    </div>
  ) : filter.when === 'range' && !(filter.from && filter.to) ? (
    <EmptyState icon="calendar" title="Choose the dates">
      Pick the first and last day above, then Show.
    </EmptyState>
  ) : list.isPending ? (
    <div className="agenda" aria-hidden="true">
      <div className="agenda-day">
        <Skeleton width="third" />
      </div>
      <ul className="agenda-rows">
        {Array.from({length: 5}, (_, i) => (
          <li key={i} className="bk-row">
            <div className="bk-status">
              <Skeleton />
            </div>
            <div className="bk-when">
              <Skeleton />
            </div>
            <div className="bk-main">
              <Skeleton width="half" />
              <Skeleton width="third" />
            </div>
            <span />
          </li>
        ))}
      </ul>
      <span className="visually-hidden" role="status">
        Loading…
      </span>
    </div>
  ) : !rows?.length ? (
    needs && !view.search && !view.hostId && view.date === 'any' ? (
      <EmptyState
        icon="check-circle"
        title={NEEDS_EMPTY[needs].title}
        action={
          <Button variant="secondary" onClick={() => pickNeeds('')}>
            Show all bookings
          </Button>
        }>
        {NEEDS_EMPTY[needs].text}
      </EmptyState>
    ) : filtered ? (
      <EmptyState
        icon="search"
        title="No bookings match"
        action={
          <Button variant="secondary" onClick={clearFilters}>
            Clear filters
          </Button>
        }>
        Try another name, date range or type.
      </EmptyState>
    ) : (
      <EmptyState icon="calendar-check" title={EMPTY_TITLES[tab]}>
        {EMPTY_TEXT[tab]}
      </EmptyState>
    )
  ) : (
    <section className="agenda" aria-label="Bookings by day">
      {days.map(day => (
        <div key={day.key} className="agenda-group">
          <h3 className={`agenda-day${day.today ? ' is-today' : ''}`}>
            <span className="agenda-day-label">
              {day.today && <Badge tone="brand">Today</Badge>}
              {day.label}
            </span>
            <span className="agenda-day-count">
              <span className="num">{day.rows.length}</span> booking{day.rows.length === 1 ? '' : 's'}
            </span>
          </h3>
          <ul className="agenda-rows">
            {day.rows.map(b => {
              const chip = b.status === 'CONFIRMED' ? whenChip(b.startsAt, b.endsAt, now) : null;
              const together = togetherAt(b);
              return (
                <Fragment key={b.id}>
                {together && (
                  <li className="bk-together">
                    <p>
                      <strong>{together.length} requests</strong> for {b.appointment.title}, {formatTimeRange(b.startsAt, b.endsAt)}
                    </p>
                    <Button size="sm" variant="secondary" icon="check" onClick={() => act.ask(together, 'approve')}>
                      Approve all
                    </Button>
                  </li>
                )}
                <li className="bk-row" data-status={BOOKING_STATUS[b.status]?.data} aria-busy={busyKey === b.id || undefined}>
                  {/* Like a Zap run: the status first, as an icon + word. */}
                  <div className="bk-status">
                    {bulk.on && <input type="checkbox" className="bk-pick" checked={bulk.has(b.id)} disabled={bulk.full && !bulk.has(b.id)} onChange={() => bulk.toggle(b.id)} aria-label={`Choose ${b.invitee.name}’s booking, ${formatWhen(b.startsAt)}`} />}
                    <BookingStatusBadge status={b.status} endsAt={b.endsAt} />
                  </div>
                  <div className="bk-when">
                    <time className="bk-time" dateTime={b.startsAt}>
                      {formatTimeRange(b.startsAt, b.endsAt)}
                    </time>
                    <span className="bk-when-sub">
                      {chip && <span className={`when-chip${chip.now ? ' is-now' : ''}`}>{chip.label}</span>}
                      {placeOf(b)}
                    </span>
                  </div>
                  <div className="bk-main">
                    <p className={`bk-title ${tagClass(b.appointment)}`}>
                      <i className="type-dot" aria-hidden="true" />
                      <button type="button" className="link-button bk-title-text" onClick={() => setViewing(b.id)}>
                        {b.appointment.title}
                      </button>
                    </p>
                    <p className="bk-guest">
                      <ClientLink booking={b} />
                      {b.guestCount > 0 && ` + ${b.guestCount} guest${b.guestCount === 1 ? '' : 's'}`}
                      {/* Everybody's bookings: whose this one is. */}
                      {abilities?.seeBookings && b.hosts.length > 0 && ` · with ${b.hosts.map(h => h.name).join(', ')}`}
                    </p>
                    {b.attending && b.status === 'CONFIRMED' && (
                      <p>
                        <Badge tone="success" icon="check">
                          Said they’re coming
                        </Badge>
                      </p>
                    )}
                    {b.set && (
                      <p className="bk-mark">
                        <Badge icon="calendar">{`Part of a set, no. ${b.set.position}`}</Badge>
                      </p>
                    )}
                    {b.moveAsked && (
                      <p className="bk-mark">
                        <Badge icon="clock">Asked for a new time</Badge>
                      </p>
                    )}
                    {b.answersExcerpt && <p className="bk-excerpt">{b.answersExcerpt}</p>}
                  </div>
                  <div className="bk-end">
                    {b.needsRefund ? <Badge tone="warning">Refund owed</Badge> : <span className={`bk-paid${b.priceKey ? '' : ' is-free'}`}>{paymentOf(b)}</span>}
                    <div className="bk-actions">{actionsFor(b)}</div>
                  </div>
                </li>
                </Fragment>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );

  /** The day groups render as their own bordered lists; every other state sits in one card. */
  const showsRows = Boolean(rows?.length) && !list.isPending && !(filter.when === 'range' && !(filter.from && filter.to));
  const d = details.data?.booking;
  const listPanel = (
    <div className="bk-panel">
      {rowError && <ErrorNote error={rowError} />}
      {requests > 0 && !needs && (
        <Notice
          tone="info"
          title={requests >= 100 ? '100 or more requests wait for an answer' : requests === 1 ? '1 request waits for an answer' : `${requests} requests wait for an answer`}
          action={
            <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/bookings" search={{needs: 'answer'}}>
              See {requests === 1 ? 'it' : 'them'}
            </Link>
          }>
          They aren’t booked until you approve them.
        </Notice>
      )}

      {bulk.on && <BulkBar bulk={bulk} act={act} now={now} />}
      <BulkLeft left={act.left} />
      {showsRows ? body : <Card flush>{body}</Card>}
      <LoadMore query={list} />
    </div>
  );

  return (
    <div className="app-page app-page-medium screen-bookings density-dense">
      <PageHeader
        title="Bookings"
        description={`${calendar ? 'Every active booking on a calendar' : 'Every booking, by day'}, in your time (${filter.tz.replaceAll('_', ' ')}).`}
        actions={<>
          {!calendar && <ExportCsv kind="bookings" filter={{when: filter.when, tz: filter.tz, from: filter.from, to: filter.to, status: filter.status, hostId: filter.hostId, needs: filter.needs, search: filter.search}} />}
          {canManage && (
            <Button icon="plus" onClick={() => setCreating(true)}>
              New booking
            </Button>
          )}
        </>}
      />

      {/* Zapier's Zap history: one row of outlined filter fields (icon + label + value), then "Clear all". */}
      <div className="bk-filter-bar">
        <div className="bk-filter-row" data-open={filtersOpen ? '' : undefined}>
          {!calendar && (
            <form className="bk-search" role="search" onSubmit={box.onSubmit} noValidate>
              <SearchInput
                label={abilities?.seeBookingEmails ? 'Search bookings by client name or email' : 'Search bookings by client name'}
                placeholder={abilities?.seeBookingEmails ? 'Client name or email' : 'Client name'}
                value={box.text}
                maxLength={80}
                onChange={event => box.setText(event.target.value)}
              />
              <Button variant="secondary" className="bk-filter-toggle" aria-expanded={filtersOpen} onClick={() => setFiltersOpen(value => !value)}>
                Filters
              </Button>
            </form>
          )}
          {!calendar && (
            <div className="bk-filter">
            <Icon name="calendar" size={16} className="bk-filter-icon" />
            <label className="bk-filter-label" htmlFor="bk-filter-when">
              When
            </label>
            <Select
              id="bk-filter-when"
              value={view.date}
              onChange={event => {
                const value = event.target.value as BookingDate;
                if (value === 'range') setView(current => ({...current, date: 'range', from: range.from, to: range.to}));
                else setView(current => ({...current, date: value, from: '', to: ''}));
              }}
              options={DATE_OPTIONS}
            />
            </div>
          )}
          {!calendar && canManage && (
            <div className="bk-filter">
              <Icon name="bell" size={16} className="bk-filter-icon" />
              <label className="bk-filter-label" htmlFor="bk-filter-needs">
                Show
              </label>
              <Select id="bk-filter-needs" value={needs} onChange={event => pickNeeds(event.target.value as '' | BookingNeed)} options={NEEDS_OPTIONS} />
            </div>
          )}
          {!calendar && canPickHost && (hosts.data?.users.length ?? 0) > 1 && (
            <div className="bk-filter">
              <Icon name="user" size={16} className="bk-filter-icon" />
              <label className="bk-filter-label" htmlFor="bk-filter-host">
                Host
              </label>
              <Select
                id="bk-filter-host"
                value={view.hostId}
                onChange={event => setView(current => ({...current, hostId: event.target.value}))}
                options={[{value: '', label: 'Everyone'}, ...(hosts.data?.users ?? []).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}))]}
              />
            </div>
          )}
          {filtered && (
            <button type="button" className="link-button bk-clear" onClick={clearFilters}>
              Clear all
            </button>
          )}
          <div className="bk-layout">
            {canManage && !calendar && !bulk.on && Boolean(rows?.length) && (
              <Button variant="ghost" onClick={bulk.start}>
                Select
              </Button>
            )}
            <SegmentedControl
              label="Show bookings as"
              value={calendar ? 'calendar' : 'list'}
              onChange={pickLayout}
              options={[
                {value: 'list', label: <><Icon name="list" size={16} /> List</>},
                {value: 'calendar', label: <><Icon name="calendar" size={16} /> Calendar</>},
              ]}
            />
          </div>
        </div>

        {!calendar && view.date === 'range' && (
          <form className="bk-range" onSubmit={applyRange} noValidate aria-label="Date range">
            <div className="bk-range-fields">
              <div className="field bk-range-field" data-invalid={rangeError ? '' : undefined}>
                <label htmlFor="range-from">From</label>
                <input id="range-from" type="date" value={range.from} onChange={e => setRange(r => ({...r, from: e.target.value}))} aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'range-error' : undefined} />
              </div>
              <div className="field bk-range-field" data-invalid={rangeError ? '' : undefined}>
                <label htmlFor="range-to">To</label>
                <input id="range-to" type="date" value={range.to} onChange={e => setRange(r => ({...r, to: e.target.value}))} aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? 'range-error' : undefined} />
              </div>
              <Button type="submit" variant="secondary">
                Show
              </Button>
            </div>
            {rangeError && (
              <p className="field-error" id="range-error" role="alert">
                {rangeError}
              </p>
            )}
          </form>
        )}
      </div>

      {calendar ? (
        <BookingCalendar tz={filter.tz} onOpen={setViewing} />
      ) : needs ? (
        listPanel
      ) : (
        <Tabs label="Booking status" items={BOOKING_TABS} value={tab} onChange={pickTab}>
          {listPanel}
        </Tabs>
      )}

      <Drawer
        open={viewing !== null}
        onClose={() => setViewing(null)}
        title="Booking"
        description={d ? `${d.appointment.title} · ${formatWhen(d.startsAt)}` : undefined}
        footer={
          <>
            <CloseButton />
            {d && canManage && busyKey === null && insideMenu(d).length > 0 && <Menu label={`Actions for ${d.invitee.name}'s booking`} trigger={<>More <Icon name="chevron-down" size={16} /></>} items={insideMenu(d)} />}
            {/* The way to move a booking without dragging it on the calendar. */}
            {d && canManage && d.canEditNote && d.status === 'CONFIRMED' && Date.parse(d.endsAt) > Date.now() && (
              <Button
                variant="secondary"
                icon="calendar"
                onClick={() => {
                  setViewing(null);
                  setMovingId(d.id);
                }}>
                Move
              </Button>
            )}
          </>
        }>
        {details.error ? (
          <ErrorNote error={details.error} />
        ) : !d ? (
          <LoadingBlock rows={4} />
        ) : (
          <div className="form-stack">
            {canManage && d.status === 'PENDING_APPROVAL' && <AnswerRequest key={`answer-${d.id}`} booking={d} onDone={() => setViewing(null)} />}
            <DefinitionList
              items={[
                {label: 'Client', value: <ClientLink booking={d} />},
                // The full address only reaches holders of `site:booking:emails` (masked otherwise, by the server).
                ...(d.invitee.email ? [{label: 'Email', value: d.invitee.email}] : []),
                {label: 'Booked as', value: d.bookedBy ? `Booked by staff (${d.bookedBy})` : d.invitee.kind === 'guest' ? 'No account' : 'Signed-in account'},
                ...(d.utm ? [{label: 'Came from', value: <span className="answer-text">{utmText(d.utm)}</span>}] : []),
                ...(d.offers.length > 1 ? [] : [{label: 'When', value: <span className="num">{`${formatDay(d.startsAt)}, ${formatTimeRange(d.startsAt, d.endsAt)}`}</span>}]),
                {label: 'Client’s time zone', value: d.timezone.replaceAll('_', ' ')},
                {
                  label: 'Service',
                  value: (
                    <span className={`agenda-appt ${tagClass(d.appointment)}`}>
                      <i className="type-dot" aria-hidden="true" />
                      {d.appointment.title}
                    </span>
                  ),
                },
                ...(d.hosts.length ? [{label: d.hosts.length > 1 ? 'Hosts' : 'Host', value: d.hosts.map(h => h.name).join(', ')}] : []),
                {label: 'Status', value: <BookingStatusBadge status={d.status} endsAt={d.endsAt} />},
                ...(d.attending ? [{label: 'Coming?', value: 'Yes, they said so in the reminder.'}] : []),
                {label: 'Payment', value: paymentOf(d)},
                ...(d.needsRefund ? [{label: 'Refund', value: `Refund owed. ${d.due ? 'Give it back the way they paid, then mark it as refunded.' : `${refundHow(isOwner)} Still here after that? Mark it as refunded.`}`}] : []),
                ...(d.partRefund ? [{label: 'Given back', value: `${formatMoney(d.partRefund.amountMinor, d.partRefund.currency)} of what they paid`}] : []),
                ...(d.refundedAt ? [{label: 'Refunded', value: when(d.refundedAt)}] : []),
                ...(d.moveAsked ? [{label: 'New time', value: 'The client was asked to choose one, and hasn’t yet.'}] : []),
                ...(d.cancelReason ? [{label: 'What happened', value: CANCEL_REASONS[d.cancelReason] ?? d.cancelReason}] : []),
                // Plain text, as typed (React escapes it).
                ...(d.cancelNote ? [{label: 'Reason given', value: <span className="answer-text">{d.cancelNote}</span>}] : []),
                ...(d.cancelledAt ? [{label: 'Cancelled', value: when(d.cancelledAt)}] : []),
                ...(d.noShowAt ? [{label: 'Marked no-show', value: when(d.noShowAt)}] : []),
                {label: 'Booked on', value: when(d.createdAt)},
              ]}
            />
            <PayAtLocation key={`pay-${d.id}`} booking={d} canManage={canManage} />
            <BookingRatingCard booking={d} />
            <WhoCame booking={d} canManage={canManage} onClient={came => (came ? attended.mutate(d) : askNoShow(d))} />
            {d.set && <BookingVisits key={`visits-${d.id}`} booking={d} canManage={canManage} />}
            <BookingGuests key={`guests-${d.id}`} booking={d} canManage={canManage} />
            <HostNote key={`note-${d.id}`} id={d.id} note={d.hostNote} canEdit={d.canEditNote} />
            <Card title="Answers">
              {d.answers.length ? (
                <DefinitionList items={d.answers.map(a => ({label: a.label, value: <AnswerValue answer={a} />}))} />
              ) : (
                <p className="muted">No questions were asked.</p>
              )}
            </Card>
          </div>
        )}
      </Drawer>

      {canManage && (
        <>
          <NewBooking open={creating} onClose={() => setCreating(false)} />
          <MoveBooking id={movingId} onClose={() => setMovingId(null)} />
          {correcting && <CorrectEmail booking={correcting} onClose={() => setCorrecting(null)} />}
          {messaging && <MessageClient booking={messaging} onClose={() => setMessaging(null)} />}
          {asking && <AskMove booking={asking} onClose={() => setAsking(null)} />}
          {placing && <ChangePlace booking={placing} onClose={() => setPlacing(null)} />}
        </>
      )}
    </div>
  );
}
