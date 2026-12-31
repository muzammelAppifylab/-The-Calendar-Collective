import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link, useNavigate, useSearch} from '@tanstack/react-router';
import {type FormEvent, Fragment, useEffect, useRef, useState} from 'react';

import {ANSWER_EMAIL_RE, ANSWER_URL_RE, BOOKING_LIMITS as L, type BookingAdminDetail, type BookingAdminRow, type BookingAnswer, type BookingNeed, DATE_RE, joinOpen, type Utm} from '../../lib/booking';
import {UTM_KEYS} from '../../lib/booking-page';
import {splitName} from '../../lib/contact-import';
import {CONTACT_LIMITS} from '../../lib/contacts';
import type {KeptState} from '../../lib/recordings';
import {REFUND_HOW} from '../../lib/sales';
import {bulkChoices, cancelTellsAll} from '../../lib/bulk-bookings';
import {ApiError} from '../api';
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
import {useMe, when} from '../shared';
import {useHostChoices} from '../team-api';
import {AnswerRequest, useUnpaid, WaitingToPay} from './answer-request';
import {AskMove} from './ask-move';
import {BookingCalendar} from './booking-calendar';
import {ChangePlace, MessageClient, PLACE_WORDS} from './booking-client';
import {CorrectEmail} from './booking-email';
import {CancelAsk} from './cancel-email';
import {partRefundText, PayAtLocation, paymentText, refundNote} from './booking-pay';
import {BookingGuests, WhoCame} from './booking-guests';
import {BookingRatingCard} from './ratings';
import {BookingVisits} from './booking-visits';
import {BulkBar, BulkLeft, useBulk, useBulkAction} from './bulk-bookings';
import {useEraseClient} from './erase-client';
import {ExportCsv} from './export-csv';
import {BookingRecording} from './booking-recording';
import {RecordingsToSave} from './recordings-to-save';
import {RoomsDrawer} from './rooms';
import {type BookFor, MoveBooking, NewBooking} from './staff-booking';
import {WAITING_TEXT, waitingTitle} from '../waiting-words';
import {WaitingLists} from './waiting-list';
import {
  Badge,
  Blank,
  Button,
  buttonClass,
  Card,
  DefinitionList,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  FilterSelect,
  Icon,
  IconButton,
  LoadingBlock,
  LoadMore,
  Notice,
  Menu,
  type MenuItem,
  PageHeader,
  SearchBox,
  SegmentedControl,
  Skeleton,
  Tabs,
  Toolbar,
  useConfirm,
  useToast,
} from '../ui';

const DATE_OPTIONS: {value: BookingDate; label: string}[] = [
  {value: 'any', label: 'Any time'},
  {value: 'today', label: 'Today'},
  {value: 'week', label: 'This week'},
  {value: 'month', label: 'This month'},
  {value: 'range', label: 'Choose dates'},
];

/** What still has to be done about a booking. Requests have a tab of their own. */
const NEEDS_OPTIONS: {value: '' | BookingNeed; label: string}[] = [
  {value: '', label: 'All bookings'},
  {value: 'refund', label: 'Refund owed'},
  {value: 'recording', label: 'Recordings to save'},
  {value: 'payment', label: 'To pay at the location'},
  {value: 'host', label: 'Host has left'},
];
const NEEDS_EMPTY: Record<BookingNeed, {title: string; text: string}> = {
  answer: {title: 'No requests to answer', text: 'When an appointment asks for your approval, its requests wait here.'},
  refund: {title: 'No refunds owed', text: 'A paid booking that is cancelled shows here until its payment has gone back.'},
  recording: {title: 'No recordings to save', text: 'A recorded meeting shows here once its recording is ready, until somebody saves it. The platform deletes it 30 days after the meeting.'},
  payment: {title: 'Nothing left to pay', text: 'Bookings that are paid at the location show here until you mark them as paid.'},
  host: {title: 'Every booking has a host', text: 'Upcoming bookings of a host whose account is suspended show here, to hand over or cancel.'},
};

/** On a booking whose meeting was recorded; nothing while nobody knows, or when nothing is left of it. */
const RECORDING_MARK: Partial<Record<KeptState, string>> = {ready: 'Recorded: save it', failed: 'Recorded: save it again', saving: 'Recorded: being saved', saved: 'Recorded'};

const CANCEL_REASONS: Record<string, string> = {
  invitee: 'Cancelled by the client',
  host: 'Cancelled by the host',
  payment_failed: 'The payment failed',
  payment_timeout: 'The payment was not finished in time',
  paid_slot_taken: 'Paid too late: the hold had run out, and the time was taken or had begun',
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
  upcoming: 'Bookings show here, by day, as people book your appointments.',
  pending: 'Paid bookings wait here until the client finishes paying: up to 30 minutes, or as long as you gave them after you approved their request.',
  past: 'Bookings move here once their time has passed.',
  cancelled: 'Bookings cancelled by a client, a host or an unfinished payment show here.',
};

type Row = BookingAdminRow;

/** Theirs to act on, if they manage bookings at all (somebody may see everybody's and manage only their own). */
const reaches = (b: Row) => b.reach !== false;

/** Where it meets, in the drawer: what kind of place, and the address, number or link itself. */
function PlaceValue({location: {kind, value}}: {location: Row['location']}) {
  if (!value) return <>{LOCATION_LABELS[kind]}</>;
  return (
    <>
      {LOCATION_LABELS[kind]}
      <br />
      {kind === 'LINK' && ANSWER_URL_RE.test(value) ? (
        <a href={value} target="_blank" rel="noopener noreferrer" className="answer-text">
          {value}
        </a>
      ) : kind === 'PHONE_INVITEE' ? (
        <a href={`tel:${value.replace(/[^+0-9]/g, '')}`} className="num">
          {value}
        </a>
      ) : (
        <span className="answer-text">{value}</span>
      )}
    </>
  );
}

/** What time it is for the client when it starts, and their time zone. */
const theirTime = (iso: string, timeZone: string) => {
  const zone = timeZone.replaceAll('_', ' ');
  try {
    return `${new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone}).format(new Date(iso))} (${zone})`;
  } catch {
    return zone;
  }
};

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
    <Card
      title="Host note"
      description="For you and other staff. The client never sees it."
      footer={
        <Button type="submit" form="host-note-form" variant="secondary" pending={save.isPending} pendingLabel="Saving…" disabled={text.trim() === (note ?? '')}>
          Save note
        </Button>
      }>
      <form id="host-note-form" onSubmit={onSubmit} noValidate>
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
 * `/dashboard/bookings`: the agenda. Status tabs (`?tab=`, `?needs=`), then one line of search and filters with
 * Select, Export and List / Calendar at its end. Grouped by day, each day a bordered list; each row: status |
 * time + place | title, client, answers | price + actions. Filters are in the query key; keyset pages.
 * `?booking=12`: that booking's details are open. Who may act on which booking is the server's to say (`reach`).
 */
export function Bookings() {
  const me = useMe();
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

  // `?needs=refund`: only what waits for staff, whatever its status.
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
  /** The rare filters (what to show, whose), folded until asked for. */
  const [more, setMore] = useState(false);
  const [range, setRange] = useState({from: '', to: ''});
  const [rangeError, setRangeError] = useState<string | null>(null);
  const list = useInfiniteQuery({...bookingsQuery(filter), enabled: !calendar && (filter.when !== 'range' || Boolean(filter.from && filter.to))});
  const rows = list.data?.pages.flatMap(page => page.items);
  // In the address, so other screens can open one booking.
  const viewing = params.booking ?? null;
  const details = useQuery({...bookingQuery(viewing ?? 0), enabled: viewing !== null});
  const prices = useQuery({...pricesQuery, enabled: Boolean(details.data?.booking.priceKey || rows?.some(row => row.priceKey))});
  const priceName = (key: string) => {
    const price = prices.data?.prices.find(p => p.key === key);
    return price ? formatMoney(price.amountCents, price.currency) : null;
  };

  const paymentOf = (b: Row | BookingAdminDetail) => paymentText(b, priceName, 'paidOnline' in b ? b.paidOnline : undefined);

  // Opening one is a step of its own, so Back returns to the list. Closing it takes that step back (asked of the entry they
  // are on now); one opened by a link has no list behind it. Going on to another is no step.
  const closedAt = useRef(0);
  const setViewing = (id: number | null) => {
    const opened = Boolean((window.history.state as {bookingOpened?: boolean} | null)?.bookingOpened);
    if (id === null && opened) {
      // Going back takes a moment: a second press never leaves the list.
      if (Date.now() - closedAt.current < 500) return;
      closedAt.current = Date.now();
      return window.history.back();
    }
    closedAt.current = 0;
    void navigate({to: '/bookings', search: {...params, booking: id ?? undefined}, replace: id === null || viewing !== null, state: {bookingOpened: id !== null && (viewing === null || opened)}});
  };

  const [creating, setCreating] = useState(false);
  const [again, setAgain] = useState<BookFor | null>(null);
  const [roomOpen, setRoomOpen] = useState(false);
  const [movingId, setMovingId] = useState<number | null>(null);
  const [correcting, setCorrecting] = useState<Row | null>(null);
  const [messaging, setMessaging] = useState<Row | null>(null);
  const [placing, setPlacing] = useState<Row | null>(null);
  const [asking, setAsking] = useState<Row | null>(null);
  const bulk = useBulk(rows?.filter(reaches));
  const act = useBulkAction();

  const attention = useQuery(attentionQuery);
  const requests = attention.data?.requests ?? 0;
  const waiting = canManage ? (attention.data?.waiting ?? 0) : 0;

  const erase = useEraseClient();
  const block = useMutation({mutationFn: (id: number) => bookingApi.blockClient({bookingId: id}), onSuccess: () => queryClient.invalidateQueries({queryKey: ['blocked-clients']})});
  const askBlock = (b: Row) =>
    void confirm({
      title: `Block ${b.invitee.name}?`,
      body: 'They can no longer book online with this email address. This booking stays as it is. You can let them book again in Booking settings.',
      confirmLabel: 'Block',
      pendingLabel: 'Blocking…',
      action: () => block.mutateAsync(b.id),
    }).then(ok => ok && toast.success(`${b.invitee.name} can no longer book online.`));

  const unpaid = useUnpaid();
  const refresh = () => queryClient.invalidateQueries({queryKey: ['bookings']});
  const cancel = useMutation({mutationFn: ({id, reason, emailClient}: {id: number; reason: string; emailClient?: boolean}) => bookingApi.cancelBooking(id, reason, emailClient), onSuccess: refresh});
  const cancelSession = useMutation({mutationFn: ({id, reason, emailClient}: {id: number; reason: string; emailClient?: boolean}) => bookingApi.cancelSession(id, reason, emailClient), onSuccess: refresh});
  const attended = useMutation({mutationFn: (b: Row) => bookingApi.undoNoShow(b.id), onSuccess: (_answer, b) => {
    toast.success(`${b.invitee.name} is no longer marked as a no-show.`);
    return refresh();
  }});
  const noShow = useMutation({mutationFn: (id: number) => bookingApi.markNoShow(id), onSuccess: refresh});
  const refunded = useMutation({mutationFn: (id: number) => bookingApi.markRefunded(id), onSuccess: refresh});
  const resend = useMutation({mutationFn: (b: Row) => bookingApi.resendLink(b.id), onSuccess: (_answer, b) => toast.success(`Sent ${b.invitee.name} the link to ${b.payUntil ? 'pay' : 'their booking'}.`)});
  // The host's link into the platform meeting: opened at once, never kept.
  const startMeeting = useMutation({
    mutationFn: (id: number) => bookingApi.startMeeting(id),
    onSuccess: answer => window.location.assign(answer.url),
  });
  const busyKey = (cancel.isPending && cancel.variables?.id) || (cancelSession.isPending && cancelSession.variables?.id) || (attended.isPending && attended.variables?.id) || (noShow.isPending && noShow.variables) || (startMeeting.isPending && startMeeting.variables) || (refunded.isPending && refunded.variables) || (resend.isPending && resend.variables?.id) || null;

  const askCancel = (b: Row) => {
    // The optional reason (step 2.5): kept on the booking and sent to the client in their cancelled email.
    let reason = '';
    // Left alone: as the service says.
    let emailClient: boolean | undefined;
    const everybody = cancelTellsAll(b, Date.now());
    const alone = b.everybodyEmailed ? ' It has started, so nobody who comes is emailed: tell them yourself.' : ' The client has no email address, so tell them yourself.';
    void confirm({
      title: `Cancel ${b.invitee.name}'s booking?`,
      body: (
        <>
          {`${b.appointment.title}, ${formatWhen(b.startsAt)}. The time opens up for others.${b.invitee.email || everybody ? '' : alone}`}
          {refundNote(b) && ` ${refundNote(b)}`}
          {b.fromPackage && ' The slot they booked with goes back to their package if they can still use it.'}
          <CancelAsk
            id="staff-cancel-reason"
            everybody={everybody}
            reachable={Boolean(b.invitee.email) || everybody}
            // A poll's people are told unless the box is unticked.
            start={everybody || b.appointment.notifyCancelled}
            owed={refundNote(b) && 'You will owe them a refund, and they won’t be told. Let them know yourself.'}
            onReason={text => (reason = text)}
            onChange={on => (emailClient = on)}
          />
        </>
      ),
      confirmLabel: 'Cancel booking',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync({id: b.id, reason: reason.trim(), emailClient}),
    }).then(ok => ok && toast.success(`Cancelled ${b.invitee.name}'s booking.`));
  };

  const askCancelSession = (b: Row) => {
    let reason = '';
    let emailClient: boolean | undefined;
    let cancelled = 0;
    void confirm({
      title: 'Cancel the whole session?',
      body: (
        <>
          {`${b.appointment.title}, ${formatWhen(b.startsAt)}. Everyone booked on it is cancelled. The time can then be booked again: add time off if nobody is there.`}
          {b.priceKey && ' Whoever has paid is owed a refund: send it back the way they paid.'}
          {b.fromPackage && ' Whoever booked with a slot gets it back in their package, if they still have it.'}
          <CancelAsk
            many
            id="session-cancel-reason"
            start={b.appointment.notifyCancelled}
            owed={b.priceKey || b.due ? 'Whoever has paid is owed a refund, and won’t be told. Let them know yourself.' : null}
            onReason={text => (reason = text)}
            onChange={on => (emailClient = on)}
          />
        </>
      ),
      confirmLabel: 'Cancel the session',
      pendingLabel: 'Cancelling…',
      action: async () => {
        ({cancelled} = await cancelSession.mutateAsync({id: b.id, reason: reason.trim(), emailClient}));
      },
    }).then(ok => ok && toast.success(`Cancelled ${cancelled} ${cancelled === 1 ? 'booking' : 'bookings'}.`));
  };

  const askNoShow = (b: Row) =>
    void confirm({
      title: `Mark ${b.invitee.name} as a no-show?`,
      body: `${b.appointment.title}, ${formatWhen(b.startsAt)}. The client is told if no-show emails are on.`,
      confirmLabel: 'Mark as no-show',
      pendingLabel: 'Saving…',
      action: () => noShow.mutateAsync(b.id),
    }).then(ok => ok && toast.success(`Marked ${b.invitee.name} as a no-show.`));

  const askRefunded = (b: Row) =>
    void confirm({
      title: `Mark ${b.invitee.name}'s payment as refunded?`,
      body: `${b.appointment.title}, ${formatWhen(b.startsAt)}. This only records it. ${b.due ? 'Give the money back the way they paid first.' : REFUND_HOW}`,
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
  /** Chosen under "Show" (requests are a tab). */
  const toDo = needs !== '' && needs !== 'answer';
  const clearFilters = () => {
    setRange({from: '', to: ''});
    setRangeError(null);
    // Requests are a tab, not a filter: it stays.
    setView(defaultBookingView(tab, needs === 'answer' ? needs : ''));
    if (toDo) pickNeeds('');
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
    return canManage && reaches(b) && !bulk.on && all && all.length > 1 && all[0] === b ? all.slice(0, L.bulk) : null;
  };

  const filtered = !calendar && Boolean(view.search || view.hostId || toDo || view.date !== 'any');
  const rowError = startMeeting.error ?? resend.error ?? attended.error;
  // The same, when it is about the booking whose details are open.
  const viewingError =
    (startMeeting.variables === viewing && startMeeting.error) || (resend.variables?.id === viewing && resend.error) || (attended.variables?.id === viewing && attended.error) || null;

  const myId = me.data?.viewer.id;
  const cancellable = (b: Row) => b.status === 'CONFIRMED' && Date.parse(b.endsAt) > now;
  // The platform meeting opens from `JOIN_MINUTES` before the start until the end, for its hosts (the server's rule).
  const canStart = (b: Row) =>
    b.platformMeeting && joinOpen(b, now) && Date.parse(b.endsAt) > now && (!b.hosts.length || b.hosts.some(h => h.id === myId));
  const bookAgain = (b: Row) => {
    setViewing(null);
    setAgain({
      id: b.invitee.kind === 'user' ? `u${b.invitee.userId}` : `g${b.id}`,
      ...splitName(b.invitee.name === 'Unknown' ? '' : b.invitee.name),
      email: b.invitee.email,
      phone: b.location.kind === 'PHONE_INVITEE' ? b.location.value : null,
      hidden: !abilities?.seeBookingEmails,
    });
  };

  /** What can be done about a booking NOW: what can't isn't there. `inDrawer`: without what the drawer has as buttons. */
  const itemsFor = (b: Row, inDrawer = false): MenuItem[] => {
    const upcoming = cancellable(b);
    const email: MenuItem[] = b.invitee.email ? [{label: 'Email the client', icon: 'mail', onSelect: () => setMessaging(b)}] : [];
    const correct: MenuItem[] = b.invitee.kind === 'guest' ? [{label: b.invitee.email ? 'Correct the email' : 'Add an email', icon: 'pencil', onSelect: () => setCorrecting(b)}] : [];
    const block: MenuItem[] = abilities?.manageBookings && b.invitee.email && !b.erased ? [{label: 'Block this client', icon: 'ban', danger: true, onSelect: () => askBlock(b)}] : [];
    let safe: MenuItem[];
    let risky: MenuItem[];
    if (b.status === 'PENDING_APPROVAL') {
      [safe, risky] = [email, block];
    } else if (b.payUntil) {
      // Approved, and still to be paid: help them pay, book it without, or call it off. The drawer has these as buttons.
      const open = Date.parse(b.payUntil) > now;
      safe = [
        ...(open && b.invitee.email && !inDrawer ? [{label: 'Send the pay link again', icon: 'link', onSelect: () => resend.mutate(b)} as MenuItem] : []),
        ...(open && !inDrawer && unpaid.canExtend(b) ? [{label: 'Give more time', icon: 'clock', onSelect: () => unpaid.moreTime(b)} as MenuItem] : []),
        ...(open && !inDrawer ? [{label: 'Confirm without payment', icon: 'check-circle', onSelect: () => unpaid.confirmFree(b)} as MenuItem] : []),
        ...email,
        ...(open && !inDrawer ? correct : []),
      ];
      risky = [...(inDrawer ? [] : [{label: 'Cancel request', icon: 'x', danger: true, onSelect: () => unpaid.cancelRequest(b)} as MenuItem]), ...block];
    } else {
      safe = [
        ...(upcoming && !inDrawer ? [{label: abilities?.manageBookings || canPickHost ? 'Move or hand over' : 'Move', icon: 'calendar', onSelect: () => setMovingId(b.id)} as MenuItem] : []),
        ...(upcoming && b.invitee.email ? [{label: 'Ask for a new time', icon: 'clock', onSelect: () => setAsking(b)} as MenuItem] : []),
        ...(upcoming && PLACE_WORDS[b.location.kind] ? [{label: `Change the ${PLACE_WORDS[b.location.kind]!.label}`, icon: 'map-pin', onSelect: () => setPlacing(b)} as MenuItem] : []),
        ...(b.status === 'PENDING_PAYMENT' ? [] : email),
        // A guest's address can be put right (an account's is its own); a link needs an address to go to.
        ...(upcoming && b.invitee.email ? [{label: 'Send the link again', icon: 'link', onSelect: () => resend.mutate(b)} as MenuItem] : []),
        ...(upcoming ? correct : []),
        ...(b.needsRefund && !inDrawer ? [{label: 'Mark as refunded', icon: 'credit-card', onSelect: () => askRefunded(b)} as MenuItem] : []),
        // The drawer asks "Who came?".
        ...(b.status === 'CONFIRMED' && Date.parse(b.startsAt) <= now && !inDrawer ? [{label: 'Mark as no-show', icon: 'user-x', onSelect: () => askNoShow(b)} as MenuItem] : []),
        ...(b.status === 'NO_SHOW' && !inDrawer ? [{label: 'Undo the no-show', icon: 'check-circle', onSelect: () => attended.mutate(b)} as MenuItem] : []),
        ...(!upcoming && b.status !== 'PENDING_PAYMENT' && !b.erased ? [{label: 'Book them again', icon: 'plus', onSelect: () => bookAgain(b)} as MenuItem] : []),
      ];
      risky = [
        ...(upcoming && !inDrawer ? [{label: 'Cancel booking', icon: 'x', danger: true, onSelect: () => askCancel(b)} as MenuItem] : []),
        ...(upcoming && b.appointment.group ? [{label: 'Cancel the whole session', icon: 'ban', danger: true, onSelect: () => askCancelSession(b)} as MenuItem] : []),
        ...block,
        // Everybody else is erased from their contact; without an address they have none.
        ...(!upcoming && abilities?.manageBookings && b.invitee.kind === 'guest' && !b.invitee.email && !b.erased
          ? [{label: 'Erase details', icon: 'trash', danger: true, onSelect: () => erase({id: `g${b.id}`, name: b.invitee.name, only: true})} as MenuItem]
          : []),
      ];
    }
    return [...safe, ...(safe.length && risky.length ? ['separator' as const] : []), ...risky];
  };

  const actionsFor = (b: Row) => {
    if (busyKey === b.id) return <IconButton icon="more" label={`Working on ${b.invitee.name}'s booking`} size="sm" pending />;
    if (!canManage || !reaches(b)) return <IconButton icon="eye" size="sm" label={`View ${b.invitee.name}'s booking`} onClick={() => setViewing(b.id)} />;
    return (
      <>
        {b.status === 'PENDING_APPROVAL' && (
          <Button size="sm" onClick={() => setViewing(b.id)} aria-label={`Answer ${b.invitee.name}'s request`}>
            Answer
          </Button>
        )}
        {canStart(b) && (
          <Button size="sm" icon="video" onClick={() => startMeeting.mutate(b.id)} disabled={busyKey !== null} aria-label={`Start the meeting with ${b.invitee.name}`}>
            Start meeting
          </Button>
        )}
        <Menu label={`Actions for ${b.invitee.name}'s booking`} disabled={busyKey !== null} items={[{label: 'View details', icon: 'eye', onSelect: () => setViewing(b.id)}, ...itemsFor(b)]} />
      </>
    );
  };

  /** Under the time: the Join link (the host's own link, confirmed) or the address / number / place the guest chose. */
  const placeOf = (b: Row) => {
    const {kind, value} = b.location;
    if (kind === 'LINK' && value && cancellable(b)) {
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
      Pick the first and last day above, then press Show.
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
            See upcoming bookings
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
        Try another name, or other dates.
      </EmptyState>
    ) : (
      <EmptyState icon="calendar-check" title={EMPTY_TITLES[tab]}>
        {EMPTY_TEXT[tab]}
      </EmptyState>
    )
  ) : (
    <section className="agenda" aria-label="Bookings by day">
      {days.map((day, index) => (
        <div key={day.key} className="agenda-group">
          <h3 className={`agenda-day${day.today ? ' is-today' : ''}`}>
            <span className="agenda-day-label">
              {day.today && <Badge tone="brand">Today</Badge>}
              {day.label}
            </span>
            {/* The last day may go on past "Load more": no number then. */}
            {!(list.hasNextPage && index === days.length - 1) && (
              <span className="agenda-day-count">
                <span className="num">{day.rows.length}</span> booking{day.rows.length === 1 ? '' : 's'}
              </span>
            )}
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
                    {bulk.on && reaches(b) && <input type="checkbox" className="bk-pick" checked={bulk.has(b.id)} disabled={bulk.full && !bulk.has(b.id)} onChange={() => bulk.toggle(b.id)} aria-label={`Choose ${b.invitee.name}’s booking, ${formatWhen(b.startsAt)}`} />}
                    <BookingStatusBadge status={b.status} />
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
                      with <strong>{b.invitee.name}</strong>
                      {b.guestCount > 0 && ` + ${b.guestCount} guest${b.guestCount === 1 ? '' : 's'}`}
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
                    {b.recordingState && RECORDING_MARK[b.recordingState] && (
                      <p className="bk-mark">
                        <Badge icon="video" tone={b.recordingState === 'ready' || b.recordingState === 'failed' ? 'warning' : 'neutral'}>
                          {RECORDING_MARK[b.recordingState]}
                        </Badge>
                      </p>
                    )}
                    {b.answersExcerpt && <p className="bk-excerpt">{b.answersExcerpt}</p>}
                  </div>
                  <div className="bk-end">
                    {b.needsRefund ? <Badge tone="warning">Refund owed</Badge> : <span className="bk-paid">{paymentOf(b) === 'Free' ? <Blank label="Free" /> : paymentOf(b)}</span>}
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
  const acts = canManage && d !== undefined && reaches(d);
  const others = hosts.data?.users ?? [];
  const pickHosts = canPickHost && others.length > 1;
  const moreOpen = more || toDo || view.hostId !== '';
  const layout = (
    <div className="bk-layout">
      <SegmentedControl
        label="Show bookings as"
        value={calendar ? 'calendar' : 'list'}
        onChange={pickLayout}
        options={[
          {value: 'list', label: <><Icon name="list" size={16} /> <span className="bk-layout-word">List</span></>},
          {value: 'calendar', label: <><Icon name="calendar" size={16} /> <span className="bk-layout-word">Calendar</span></>},
        ]}
      />
    </div>
  );
  const listPanel = (
    <div className="bk-panel">
      <Toolbar
        filtered={filtered}
        onClear={clearFilters}
        end={
          <>
            {canManage && !bulk.on && rows && bulkChoices(rows.filter(reaches), now).length > 0 && (
              <Button variant="ghost" onClick={bulk.start}>
                Select
              </Button>
            )}
            <ExportCsv kind="bookings" filter={{...filter}} />
            {layout}
          </>
        }>
        <SearchBox
          label={abilities?.seeBookingEmails ? 'Search bookings by client name or email' : 'Search bookings by client name'}
          placeholder={abilities?.seeBookingEmails ? 'Name or email' : 'Client name'}
          value={view.search}
          onSearch={words => setView(current => ({...current, search: words}))}
        />
        <FilterSelect
          label="When"
          icon="calendar"
          value={view.date}
          onChange={value => {
            if (value === 'range') setView(current => ({...current, date: 'range', from: range.from, to: range.to}));
            else setView(current => ({...current, date: value as BookingDate, from: '', to: ''}));
          }}
          options={DATE_OPTIONS}
        />
        {(canManage || pickHosts) && !toDo && !view.hostId && (
          <Button variant="ghost" iconEnd="chevron-down" className="more-filters" onClick={() => setMore(open => !open)} aria-expanded={more}>
            More filters
          </Button>
        )}
      </Toolbar>
      {moreOpen && (canManage || pickHosts) && (
        <Toolbar label="More filters">
          {canManage && <FilterSelect label="Show" icon="inbox" value={toDo ? needs : ''} onChange={value => pickNeeds(value as '' | BookingNeed)} options={NEEDS_OPTIONS} />}
          {pickHosts && (
            <FilterSelect
              label="Host"
              icon="user"
              value={view.hostId}
              onChange={hostId => setView(current => ({...current, hostId}))}
              options={[{value: '', label: 'Everyone'}, ...others.map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}))]}
            />
          )}
        </Toolbar>
      )}
      {view.date === 'range' && (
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
      {rowError && <ErrorNote error={rowError} />}
      {waiting > 0 && !needs && (
        <Notice
          tone="info"
          title={waitingTitle(waiting)}
          action={
            <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/bookings" search={{...params, waiting: 1}}>
              See who
            </Link>
          }>
          {WAITING_TEXT}
        </Notice>
      )}

      {canManage && !needs && <RecordingsToSave count={attention.data?.recordings ?? 0} />}

      {bulk.on && <BulkBar bulk={bulk} act={act} now={now} />}
      <BulkLeft left={act.left} onDismiss={act.forget} />
      {showsRows ? body : <Card flush>{body}</Card>}
      <LoadMore query={list} />
    </div>
  );

  /** The drawer's Payment card. Paid at the location has a card of its own, while there is something to mark. */
  const money = (b: BookingAdminDetail) => {
    const price = b.due ? b.status !== 'CONFIRMED' && b.status !== 'NO_SHOW' && !b.due.paidAt : paymentOf(b) !== 'Free' || b.needsRefund || b.refundedAt !== null || b.partRefund !== null;
    return [
      ...(price ? [{label: 'Price', value: paymentOf(b)}] : []),
      ...(b.needsRefund ? [{label: 'Refund owed', value: `${b.due ? 'Give it back the way they paid.' : REFUND_HOW} Then mark it as refunded.`}] : []),
      ...(b.partRefund ? [{label: 'Given back', value: partRefundText(b)}] : []),
      ...(b.refundedAt ? [{label: 'Refunded', value: when(b.refundedAt)}] : []),
    ];
  };
  const isTab = (value: BookingTab | BookingNeed): value is BookingTab => BOOKING_TABS.some(item => item.value === value);
  // Requests come second, while there are any; what "Show" narrows to has a tab of its own meanwhile, so the others stay one press away.
  const [first, ...rest] = BOOKING_TABS;
  const tabs: {value: BookingTab | BookingNeed; label: string; count?: number}[] = [
    first!,
    ...(requests > 0 || needs === 'answer' ? [{value: 'answer' as const, label: 'Requests', ...(requests > 0 ? {count: requests} : {})}] : []),
    ...rest,
    ...NEEDS_OPTIONS.flatMap(o => (toDo && o.value && o.value === needs ? [{value: o.value, label: o.label}] : [])),
  ];

  return (
    <div className="app-page screen-bookings density-dense">
      <PageHeader
        title="Bookings"
        description={`${calendar ? 'Every active booking on a calendar' : 'Every booking, by day'}, in your time (${filter.tz.replaceAll('_', ' ')}).`}
        actions={<>
          {canManage && (
            <Button variant="secondary" icon="video" onClick={() => setRoomOpen(true)}>
              Start a room
            </Button>
          )}
          {canManage && (
            <Button icon="plus" onClick={() => setCreating(true)}>
              New booking
            </Button>
          )}
        </>}
      />

      {calendar ? (
        <>
          <Toolbar end={layout} label="View" />
          <BookingCalendar tz={filter.tz} onOpen={setViewing} />
        </>
      ) : (
        <Tabs label="Bookings" items={tabs} value={needs || tab} onChange={next => (isTab(next) ? pickTab(next) : pickNeeds(next))}>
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
            {/* With actions beside it, the cross at the top closes it: they fit on one line. */}
            {!(d && acts && cancellable(d)) && (
              <Button variant="secondary" onClick={() => setViewing(null)}>
                Close
              </Button>
            )}
            {d && acts && itemsFor(d, true).length > 0 && <Menu label={`More actions for ${d.invitee.name}'s booking`} disabled={busyKey !== null} items={itemsFor(d, true)} />}
            {/* The way to move a booking without dragging it on the calendar. */}
            {d && acts && cancellable(d) && (
              <>
                <Button
                  variant="secondary"
                  icon="calendar"
                  onClick={() => {
                    setViewing(null);
                    setMovingId(d.id);
                  }}>
                  {d.canHandOver ? 'Move or hand over' : 'Move'}
                </Button>
                <Button variant="danger" onClick={() => askCancel(d)}>
                  Cancel booking
                </Button>
              </>
            )}
          </>
        }>
        {details.error instanceof ApiError && details.error.status === 404 ? (
          <EmptyState icon="search" title="Booking not found">
            It isn’t there any more, or it isn’t one you can see.
          </EmptyState>
        ) : details.error ? (
          <ErrorNote error={details.error} />
        ) : !d ? (
          <LoadingBlock rows={4} />
        ) : (
          <div className="form-stack">
            {viewingError && <ErrorNote error={viewingError} />}
            {acts && d.status === 'PENDING_APPROVAL' && <AnswerRequest key={`answer-${d.id}`} booking={d} onDone={() => setViewing(null)} />}
            {acts && d.payUntil && (
              <WaitingToPay
                key={`unpaid-${d.id}`}
                booking={d}
                onDone={() => setViewing(null)}
                onCorrect={() => {
                  setViewing(null);
                  setCorrecting(d);
                }}
              />
            )}
            {acts && canStart(d) && (
              <div>
                <Button icon="video" pending={startMeeting.isPending} pendingLabel="Opening…" onClick={() => startMeeting.mutate(d.id)}>
                  Start meeting
                </Button>
              </div>
            )}
            {/* Who, when, where; then what they said, the money, and what happened when. */}
            <DefinitionList
              items={[
                {label: 'Status', value: <BookingStatusBadge status={d.status} />},
                ...(d.cancelReason ? [{label: 'What happened', value: CANCEL_REASONS[d.cancelReason] ?? 'Cancelled'}] : []),
                // Plain text, as typed (React escapes it).
                ...(d.cancelNote ? [{label: 'Reason given', value: <span className="answer-text">{d.cancelNote}</span>}] : []),
                ...(d.keptQuiet ? [{label: 'Client told', value: 'No, staff chose not to'}] : []),
                {label: 'Client', value: d.invitee.name},
                // The full address only reaches holders of `site:booking:emails` (masked otherwise, by the server).
                ...(d.invitee.email ? [{label: 'Email', value: d.invitee.email}] : []),
                {
                  label: 'Appointment',
                  value: (
                    <span className={`agenda-appt ${tagClass(d.appointment)}`}>
                      <i className="type-dot" aria-hidden="true" />
                      {d.appointment.title}
                    </span>
                  ),
                },
                ...(d.hosts.length ? [{label: d.hosts.length > 1 ? 'Hosts' : 'Host', value: d.hosts.map(h => h.name).join(', ')}] : []),
                ...(d.offers.length > 1 ? [] : [{label: 'When', value: <span className="num">{`${formatDay(d.startsAt)}, ${formatTimeRange(d.startsAt, d.endsAt)}`}</span>}]),
                ...(d.timezone === filter.tz ? [] : [{label: 'Client’s time', value: d.offers.length > 1 ? d.timezone.replaceAll('_', ' ') : <span className="num">{theirTime(d.startsAt, d.timezone)}</span>}]),
                {label: 'Where', value: <PlaceValue location={d.location} />},
                ...(d.attending ? [{label: 'Coming?', value: 'Yes, they said so in the reminder'}] : []),
                ...(d.moveAsked ? [{label: 'New time', value: 'The client was asked to choose one, and hasn’t yet'}] : []),
                ...(money(d).length || d.due ? [] : [{label: 'Payment', value: paymentOf(d)}]),
              ]}
            />
            {d.answers.length > 0 && (
              <Card title="Answers">
                <DefinitionList items={d.answers.map(a => ({label: a.label, value: <AnswerValue answer={a} />}))} />
              </Card>
            )}
            <BookingGuests key={`guests-${d.id}`} booking={d} canManage={acts} />
            {d.set && <BookingVisits key={`visits-${d.id}`} booking={d} canManage={acts} />}
            <WhoCame booking={d} canManage={acts} onClient={came => (came ? attended.mutate(d) : askNoShow(d))} />
            {money(d).length > 0 && (
              <Card
                title="Payment"
                footer={
                  acts && d.needsRefund ? (
                    <Button variant="secondary" onClick={() => askRefunded(d)}>
                      Mark as refunded
                    </Button>
                  ) : undefined
                }>
                <DefinitionList items={money(d)} />
              </Card>
            )}
            <PayAtLocation key={`pay-${d.id}`} booking={d} canManage={acts} />
            {d.recordingFor && <BookingRecording key={`recording-${d.id}`} booking={d} canSave={acts} />}
            <BookingRatingCard booking={d} />
            <HostNote key={`note-${d.id}`} id={d.id} note={d.hostNote} canEdit={d.canEditNote} />
            <Card title="History">
              <DefinitionList
                items={[
                  {label: 'Booked', value: when(d.createdAt)},
                  {label: 'Booked by', value: d.bookedBy ? `${d.bookedBy}, for the client` : d.invitee.kind === 'guest' ? 'The client, without an account' : 'The client, signed in'},
                  ...(d.utm ? [{label: 'Came from', value: <span className="answer-text">{utmText(d.utm)}</span>}] : []),
                  ...(d.noShowAt ? [{label: 'Marked as no-show', value: when(d.noShowAt)}] : []),
                  ...(d.cancelledAt ? [{label: 'Cancelled', value: when(d.cancelledAt)}] : []),
                ]}
              />
            </Card>
          </div>
        )}
      </Drawer>

      {canManage && (
        <>
          <NewBooking open={creating} onClose={() => setCreating(false)} />
          {again && <NewBooking open person={again} onClose={() => setAgain(null)} />}
          <WaitingLists open={params.waiting === 1} onClose={() => void navigate({to: '/bookings', search: {...params, waiting: undefined}, replace: true})} />
          <RoomsDrawer open={roomOpen} onClose={() => setRoomOpen(false)} />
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
