import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useSearch} from '@tanstack/react-router';
import {useEffect, useMemo, useRef, useState} from 'react';

import {BOOKING_LIMITS as L, type Colleagues, type ScheduleDetail, type ScheduleSummary, type TimeOff} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi, type SchedulePayload, type TimeOffPayload} from '../booking-api';
import {
  checkOverrides,
  checkWeek,
  DEFAULT_WEEK,
  HoursEditor,
  type Override,
  overridesOf,
  overridesPayload,
  type Range,
  timeZones,
  weekOf,
  weeklyPayload,
  weekLines,
} from '../hours-editor';
import {checkTrips, type Trip, TripsEditor, tripsOf, tripsPayload} from '../hours-extras';
import {HostCalendarsCard} from './host-calendars';
import {colleaguesQuery} from '../hours-api';
import {HolidaysDrawer} from './holidays-drawer';
import {WhyNotDrawer} from './why-not';
import {browserTimeZone, scheduleQuery, schedulesQuery, timeOffBookingsQuery, timeOffQuery} from '../queries';
import {useMe} from '../shared';
import {useHostChoices} from '../team-api';
import {
  Badge,
  Button,
  Card,
  type Column,
  DataTable,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  LoadingBlock,
  LoadMore,
  Notice,
  Menu,
  type MenuItem,
  PageHeader,
  ReadOnlyBadge,
  ReadOnlyFields,
  rules,
  Select,
  Switch,
  useConfirm,
  useForm,
  useToast,
} from '../ui';

/**
 * `/dashboard/availability`: a host's reusable schedules and their time off (`/site-api/schedules`,
 * `/site-api/time-off`), and their calendars (host-calendars.tsx). Appointments LINK to a schedule (picked in the appointment form), so editing
 * one here changes every appointment that uses it. Time off blocks every appointment the host has.
 * Holders of `manageSchedules` + `manageUsers` can pick another host; the server checks again. A viewer with
 * only `seeSetup` (the store demo) sees every host's, read-only: nothing to create, edit or delete.
 */

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/* -------------------------------- schedules -------------------------------- */

const SCHEDULE_EMPTY = {name: '', timezone: 'UTC'};
const SCHEDULE_RULES = {
  name: [rules.required('Enter a name, like “Working hours”.'), rules.maxLength(L.scheduleName, `A name needs 1 to ${L.scheduleName} characters.`)],
};

function ScheduleDrawer({
  open,
  editingId,
  ownerId,
  ownerName,
  onClose,
  readOnly,
}: {
  open: boolean;
  /** null = a new schedule. */
  editingId: number | null;
  /** Whose (null = the viewer's): only for a new one. */
  ownerId: number | null;
  /** Their name, when they are not the viewer. */
  ownerName?: string;
  onClose: () => void;
  /** Shown, never saved (`seeSetup` only). */
  readOnly: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const isNew = editingId === null;
  const detail = useQuery({...scheduleQuery(editingId ?? 0), enabled: open && !isNew});
  const form = useForm(SCHEDULE_EMPTY, SCHEDULE_RULES);
  const [week, setWeek] = useState<Range[][]>(DEFAULT_WEEK);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [makeDefault, setMakeDefault] = useState(false);
  const [tried, setTried] = useState(false);
  const [server, setServer] = useState<Record<string, string>>({});

  // Fill it once per opening: defaults for a new one, the saved hours for an edit.
  const filledFor = useRef<number | 'new' | null>(null);
  const editing: ScheduleDetail | undefined = detail.data?.schedule;
  useEffect(() => {
    if (!open) {
      filledFor.current = null;
      return;
    }
    const target = isNew ? 'new' : editing ? editing.id : null;
    if (target === null || filledFor.current === target) return;
    filledFor.current = target;
    setTried(false);
    setServer({});
    save.reset();
    if (editing && !isNew) {
      form.reset({name: editing.name, timezone: editing.timezone});
      setWeek(weekOf(editing.weeklyHours));
      setOverrides(overridesOf(editing.dateOverrides));
      setTrips(tripsOf(editing.trips));
      setMakeDefault(editing.isDefault);
    } else {
      form.reset({name: '', timezone: browserTimeZone()});
      setWeek(DEFAULT_WEEK());
      setOverrides([]);
      setTrips([]);
      setMakeDefault(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isNew, editing]);

  const weekError = server.weeklyHours ?? (tried ? (checkWeek(week) ?? undefined) : undefined);
  const overridesError = server.dateOverrides ?? (tried ? (checkOverrides(overrides) ?? undefined) : undefined);
  const tripsError = server.trips ?? (tried ? (checkTrips(trips, form.values.timezone) ?? undefined) : undefined);

  const save = useMutation({
    mutationFn: (body: SchedulePayload) => (isNew ? bookingApi.createSchedule(body) : bookingApi.updateSchedule(editingId!, body)),
    onSuccess: ({schedule}) => {
      void queryClient.invalidateQueries({queryKey: ['schedules']});
      const used = schedule.appointmentCount;
      toast.success(
        isNew
          ? `Saved “${schedule.name}”.`
          : used
            ? `Saved. ${plural(used, 'service uses', 'services use')} the new hours.`
            : 'Changes saved.'
      );
      onClose();
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      const {weeklyHours, dateOverrides, trips: wrongTrips, ...rest} = error.fields;
      setServer({...(weeklyHours ? {weeklyHours} : {}), ...(dateOverrides ? {dateOverrides} : {}), ...(wrongTrips ? {trips: wrongTrips} : {})});
      form.setServerErrors(rest);
    },
  });

  const submit = form.submit(values => {
    setTried(true);
    if (checkWeek(week) || checkOverrides(overrides) || checkTrips(trips, form.values.timezone)) return;
    save.mutate({
      ...(isNew && ownerId ? {ownerId} : {}),
      name: values.name.trim(),
      timezone: values.timezone,
      ...(makeDefault && !editing?.isDefault ? {isDefault: true} : {}),
      weeklyHours: weeklyPayload(week),
      dateOverrides: overridesPayload(overrides),
      trips: tripsPayload(trips),
    });
  });

  const close = () => {
    if (!save.isPending) onClose();
  };
  const otherError = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);

  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      title={readOnly ? (editing?.name ?? 'Schedule') : isNew ? `New schedule${ownerName ? ` for ${ownerName}` : ''}` : 'Edit schedule'}
      description={
        readOnly
          ? 'You can see this schedule but not change it.'
          : isNew
          ? 'Hours you can reuse: pick this schedule in any service’s Availability.'
          : editing?.appointmentCount
            ? `${plural(editing.appointmentCount, 'service uses', 'services use')} this schedule: saving changes the hours of every one of them.`
            : 'No service uses this schedule yet.'
      }
      onSubmit={event => {
        event.preventDefault();
        if (readOnly) return;
        setTried(true);
        submit(event);
      }}
      footer={
        readOnly ? (
          <>
            <ReadOnlyBadge />
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={!isNew && !editing}>
              {isNew ? 'Create schedule' : 'Save schedule'}
            </Button>
          </>
        )
      }>
      {!isNew && detail.error ? (
        <ErrorNote error={detail.error} title="The schedule could not load" />
      ) : !isNew && !editing ? (
        <LoadingBlock rows={6} />
      ) : (
        // `appt-form`: the hours editor's styles, the same as in the appointment form.
        <ReadOnlyFields readOnly={readOnly}>
          <div className="appt-form form-stack">
            <Field id="f-name" label="Name" error={form.error('name')}>
              <input {...form.field('name')} autoComplete="off" placeholder="Working hours" />
            </Field>
            <Field id="f-timezone" label="Time zone" error={form.error('timezone')} info="The hours below are in this zone; clients see times in their own.">
              <Select {...form.field('timezone')} options={timeZones.map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}))} />
            </Field>
            <Switch
              label="Default schedule"
              description={editing?.isDefault ? 'New services start on it. To change that, make another schedule the default.' : 'New services start on it.'}
              checked={makeDefault}
              onChange={setMakeDefault}
              disabled={Boolean(editing?.isDefault)}
            />
            <HoursEditor week={week} setWeek={setWeek} overrides={overrides} setOverrides={setOverrides} weekError={weekError} overridesError={overridesError} />
            <TripsEditor trips={trips} setTrips={setTrips} error={tripsError} />
            {otherError && <ErrorNote error={save.error!} title="Not saved" />}
          </div>
        </ReadOnlyFields>
      )}
    </Drawer>
  );
}

/* --------------------------------- time off --------------------------------- */

/** What clients will really see once this colleague is named, as the booking page works it out (src/server/colleagues.ts). Pure. */
export function coverResult({items, services}: Colleagues, id: number): {tone: 'info' | 'warning'; title: string; text: string} | null {
  const colleague = items.find(c => c.id === id);
  if (!colleague) return null;
  const {name, same, page} = colleague;
  const rest = services.filter(title => !same.includes(title));
  const list = (titles: string[]) => `${titles.slice(0, 3).map(title => `“${title}”`).join(', ')}${titles.length > 3 ? ` and ${titles.length - 3} more` : ''}`;
  if (!services.length) return {tone: 'warning', title: 'Clients will see no link', text: 'Only live services with one host send clients to a colleague. There are none here now.'};
  if (page || !rest.length)
    return {
      tone: 'info',
      title: `Clients see: Book with ${name}`,
      text: [same.length ? `${list(same)}: the link opens the same service of ${name}.` : '', rest.length ? `${list(rest)}: the link opens ${name}’s page.` : ''].filter(Boolean).join(' '),
    };
  const why = `${name} has no service with the same name and no public page. Give both services the same name, or ask ${name} to make a page under “Your page”.`;
  return same.length ? {tone: 'warning', title: `Clients see “Book with ${name}” on ${list(same)} only`, text: `Not on ${list(rest)}: ${why}`} : {tone: 'warning', title: 'Clients will see no link', text: why};
}

const TIME_OFF_EMPTY = {startDate: '', endDate: '', startsAt: '', endsAt: '', note: '', cover: ''};
type TimeOffValues = typeof TIME_OFF_EMPTY;
const TIME_OFF_RULES = {note: [rules.maxLength(L.timeOffNote, `A note needs at most ${L.timeOffNote} characters.`)]};

const pad = (n: number) => String(n).padStart(2, '0');
/** A `Date` as the browser's local `YYYY-MM-DD` / `YYYY-MM-DDTHH:MM` (what date inputs hold). */
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDateTime = (d: Date) => `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
/** Local midnight of a `YYYY-MM-DD`, `days` later. */
const midnight = (date: string, days = 0) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y!, m! - 1, d! + days);
};
const isMidnight = (d: Date) => d.getHours() === 0 && d.getMinutes() === 0;

/** "24 Dec 2026" or "24 Dec 2026, 09:00", in the browser's zone. */
const dayFormat = new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short', year: 'numeric'});
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'});

/** How a block reads: whole days ("24 – 26 Dec 2026, all day") or from–to with times. */
function describeTimeOff(t: TimeOff): string {
  const start = new Date(t.startsAt);
  const end = new Date(t.endsAt);
  if (isMidnight(start) && isMidnight(end)) {
    const last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
    return localDate(start) === localDate(last) ? `${dayFormat.format(start)}, all day` : `${dayFormat.format(start)} – ${dayFormat.format(last)}, all day`;
  }
  return `${dateTimeFormat.format(start)} – ${dateTimeFormat.format(end)}`;
}

function TimeOffDrawer({open, editing, hostId, hostName, onClose}: {open: boolean; editing: TimeOff | null; hostId: number | null; hostName?: string; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<TimeOffValues>(TIME_OFF_EMPTY, TIME_OFF_RULES);
  const [allDay, setAllDay] = useState(true);
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTried(false);
    save.reset();
    if (editing) {
      const start = new Date(editing.startsAt);
      const end = new Date(editing.endsAt);
      const whole = isMidnight(start) && isMidnight(end);
      setAllDay(whole);
      form.reset({
        startDate: localDate(start),
        endDate: localDate(new Date(end.getFullYear(), end.getMonth(), end.getDate() - (whole ? 1 : 0))),
        startsAt: localDateTime(start),
        endsAt: localDateTime(end),
        note: editing.note ?? '',
        cover: editing.cover ? String(editing.cover.id) : '',
      });
    } else {
      const today = localDate(new Date());
      setAllDay(true);
      form.reset({...TIME_OFF_EMPTY, startDate: today, endDate: today, startsAt: `${today}T09:00`, endsAt: `${today}T17:00`});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing]);

  const v = form.values;
  /** The block as instants, or the field that is wrong (the server checks the same). */
  const range = useMemo((): {startsAt: Date; endsAt: Date} | {field: keyof TimeOffValues; message: string} => {
    if (allDay) {
      if (!v.startDate) return {field: 'startDate', message: 'Choose the first day.'};
      if (!v.endDate) return {field: 'endDate', message: 'Choose the last day.'};
      if (v.endDate < v.startDate) return {field: 'endDate', message: 'The last day can’t be before the first.'};
      return {startsAt: midnight(v.startDate), endsAt: midnight(v.endDate, 1)};
    }
    const startsAt = new Date(v.startsAt);
    const endsAt = new Date(v.endsAt);
    if (!v.startsAt || Number.isNaN(startsAt.getTime())) return {field: 'startsAt', message: 'Give a start date and time.'};
    if (!v.endsAt || Number.isNaN(endsAt.getTime())) return {field: 'endsAt', message: 'Give an end date and time.'};
    if (endsAt <= startsAt) return {field: 'endsAt', message: 'The end must be after the start.'};
    return {startsAt, endsAt};
  }, [allDay, v.startDate, v.endDate, v.startsAt, v.endsAt]);
  const rangeError = (field: keyof TimeOffValues) => form.error(field) ?? (tried && 'field' in range && range.field === field ? range.message : undefined);

  // What is already booked then: it stays, so the host sees it before saving.
  const span = 'field' in range ? null : {hostId, startsAt: range.startsAt.toISOString(), endsAt: range.endsAt.toISOString()};
  const booked = useQuery({...timeOffBookingsQuery(span ?? {hostId, startsAt: '', endsAt: ''}), enabled: open && span !== null && Date.parse(span.endsAt) > Date.now()});
  const inTheWay = span ? booked.data : undefined;

  const colleagues = useQuery({...colleaguesQuery(hostId), enabled: open});
  const coverOptions = useMemo(() => {
    const list = (colleagues.data?.items ?? []).map(u => ({value: String(u.id), label: u.name}));
    // Named before, with nothing public to book now: it stays until somebody changes it.
    if (editing?.cover && !list.some(o => o.value === String(editing.cover!.id))) list.push({value: String(editing.cover.id), label: `${editing.cover.name} (nothing to book now)`});
    return [{value: '', label: 'Nobody'}, ...list];
  }, [colleagues.data, editing]);
  const covering = form.values.cover && colleagues.data ? coverResult(colleagues.data, Number(form.values.cover)) : null;

  const save = useMutation({
    mutationFn: (body: TimeOffPayload) => (editing ? bookingApi.updateTimeOff(editing.id, body) : bookingApi.addTimeOff(body)),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['time-off']});
      toast.success(editing ? 'Time off saved.' : inTheWay?.total ? 'Time off added. Now move or cancel what is already booked.' : 'Time off added. Nobody can book you then.');
      onClose();
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      const {startsAt, endsAt, coverId, ...rest} = error.fields;
      // The server speaks in instants; show its words on the fields this form has.
      form.setServerErrors({...rest, ...(coverId ? {cover: coverId} : {}), ...(startsAt ? {[allDay ? 'startDate' : 'startsAt']: startsAt} : {}), ...(endsAt ? {[allDay ? 'endDate' : 'endsAt']: endsAt} : {})});
    },
  });

  const submit = form.submit(values => {
    setTried(true);
    if ('field' in range) return;
    save.mutate({
      ...(!editing && hostId ? {hostId} : {}),
      startsAt: range.startsAt.toISOString(),
      endsAt: range.endsAt.toISOString(),
      note: values.note.trim() || null,
      coverId: values.cover ? Number(values.cover) : null,
    });
  });

  const close = () => {
    if (!save.isPending) onClose();
  };
  const otherError = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);
  const described = (field: keyof TimeOffValues) => ({
    'aria-invalid': rangeError(field) ? true : undefined,
    'aria-describedby': rangeError(field) ? `f-${field}-error` : `f-${field}-hint`,
  });

  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      title={editing ? 'Edit time off' : `Add time off${hostName ? ` for ${hostName}` : ''}`}
      description="Nobody can book any of the host’s services during it. What is already booked stays, until you move or cancel it."
      onSubmit={event => {
        event.preventDefault();
        setTried(true);
        submit(event);
      }}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            {editing ? 'Save time off' : 'Add time off'}
          </Button>
        </>
      }>
      <div className="form-stack">
        <Switch label="All day" description={`Whole days, in your time zone (${browserTimeZone().replaceAll('_', ' ')}).`} checked={allDay} onChange={setAllDay} />
        {allDay ? (
          <div className="form-grid">
            <Field id="f-startDate" label="First day" error={rangeError('startDate')}>
              <input {...form.field('startDate')} {...described('startDate')} type="date" />
            </Field>
            <Field id="f-endDate" label="Last day" error={rangeError('endDate')}>
              <input {...form.field('endDate')} {...described('endDate')} type="date" />
            </Field>
          </div>
        ) : (
          <div className="form-grid">
            <Field id="f-startsAt" label="Starts" error={rangeError('startsAt')} hint={`In your time zone (${browserTimeZone().replaceAll('_', ' ')}).`}>
              <input {...form.field('startsAt')} {...described('startsAt')} type="datetime-local" />
            </Field>
            <Field id="f-endsAt" label="Ends" error={rangeError('endsAt')}>
              <input {...form.field('endsAt')} {...described('endsAt')} type="datetime-local" />
            </Field>
          </div>
        )}
        {inTheWay && inTheWay.total > 0 && (
          <Notice tone="warning" title={`${inTheWay.total >= 100 ? '100 or more bookings are' : inTheWay.total === 1 ? '1 booking is' : `${inTheWay.total} bookings are`} already in this time`}>
            <ul>
              {inTheWay.items.map(b => (
                <li key={b.id}>{[dateTimeFormat.format(new Date(b.startsAt)), b.title, b.name].filter(Boolean).join(', ')}</li>
              ))}
            </ul>
            {inTheWay.total > inTheWay.items.length && <p>{`And ${inTheWay.total - inTheWay.items.length} more.`}</p>}
            <p>Adding time off doesn’t cancel them. Move, hand over or cancel each one in Bookings.</p>
          </Notice>
        )}
        {booked.error && <ErrorNote error={booked.error} title="Couldn’t check what is already booked" />}
        <Field id="f-note" label="Note" optional error={form.error('note')} hint="Only you and staff see it.">
          <input {...form.field('note')} autoComplete="off" placeholder="Holiday" />
        </Field>
        {(coverOptions.length > 1 || colleagues.error) && (
          <Field
            id="f-cover"
            label="Send clients to a colleague"
            optional
            error={form.error('cover')}
            hint={colleagues.error ? 'The list of colleagues could not load.' : 'Your booking pages then say you are away and link to them, while they have times free. Nobody’s booking is moved.'}>
            <Select {...form.field('cover')} options={coverOptions} />
          </Field>
        )}
        {covering && (
          <Notice tone={covering.tone} title={covering.title}>
            {covering.text}
          </Notice>
        )}
        {otherError && <ErrorNote error={save.error!} title="Not saved" />}
      </div>
    </Drawer>
  );
}

/* ---------------------------------- screen ---------------------------------- */

export function Availability() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const viewerId = me.data?.viewer.id ?? null;
  const readOnly = Boolean(abilities && !abilities.manageSchedules && !abilities.manageOwnSchedules);
  const hosts = useHostChoices(Boolean((abilities?.manageSchedules || readOnly) && abilities?.manageUsers));
  const canPickHost = hosts.canPick;
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();

  // The host shown: null = the viewer. Until one is picked, somebody who sets everybody's hours and has none of their own
  // (an admin, the owner) sees the first person clients can book (else the first host) instead of an empty list.
  const [picked, setPicked] = useState<number | null | undefined>(useSearch({from: '/availability'}).mine === 1 ? null : undefined);
  const mine = useQuery(schedulesQuery(null));
  const noHoursOfMine = picked === undefined && canPickHost && !hosts.teams.length && mine.data?.items.length === 0;
  const others = (hosts.data?.users ?? []).filter(u => u.id !== viewerId);
  const bookable = useQuery({...colleaguesQuery(null), enabled: noHoursOfMine});
  const first = others.find(u => u.id === bookable.data?.items[0]?.id) ?? others[0];
  const hostId = picked !== undefined ? picked : noHoursOfMine ? (first?.id ?? null) : null;
  const hostName = others.find(u => u.id === hostId)?.name;
  const schedules = useQuery(schedulesQuery(hostId));
  const choosing = noHoursOfMine && (hosts.isPending || bookable.isPending);
  const timeOff = useInfiniteQuery(timeOffQuery(hostId));
  const timeOffRows = timeOff.data?.pages.flatMap(page => page.items);

  const [scheduleDrawer, setScheduleDrawer] = useState<'new' | number | null>(null);
  const [holidaysOpen, setHolidaysOpen] = useState(false);
  const [whyOpen, setWhyOpen] = useState(false);
  const [timeOffDrawer, setTimeOffDrawer] = useState<'new' | TimeOff | null>(null);

  // Late in the year: who closed on holidays this year hasn't closed on any of the next one yet.
  const now = new Date();
  const nextYear = now.getFullYear() + 1;
  const defaultId = schedules.data?.items.find(s => s.isDefault)?.id ?? 0;
  const usual = useQuery({...scheduleQuery(defaultId), enabled: !readOnly && now.getMonth() >= 10 && defaultId > 0});
  const closedIn = (year: number) => Boolean(usual.data?.schedule.dateOverrides.some(o => o.date.startsWith(`${year}-`)));
  const holidaysMissing = now.getMonth() >= 10 && closedIn(nextYear - 1) && !closedIn(nextYear);

  const makeDefault = useMutation({
    mutationFn: (s: ScheduleSummary) => bookingApi.updateSchedule(s.id, {isDefault: true}),
    onSuccess: (_data, s) => {
      toast.success(`“${s.name}” is the default now.`);
      return queryClient.invalidateQueries({queryKey: ['schedules']});
    },
    onError: error => toast.danger(error.message),
  });
  const removeSchedule = useMutation({
    mutationFn: (id: number) => bookingApi.deleteSchedule(id),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['schedules']}),
  });
  const removeTimeOff = useMutation({
    mutationFn: (id: number) => bookingApi.deleteTimeOff(id),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['time-off']}),
  });

  const hostOptions = useMemo(() => {
    const list = (hosts.data?.users ?? []).filter(u => u.id !== viewerId).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}));
    return [{value: '', label: 'You'}, ...list];
  }, [hosts.data, viewerId]);

  const scheduleMenu = (s: ScheduleSummary): MenuItem[] => (readOnly ? [{label: 'View', icon: 'eye', onSelect: () => setScheduleDrawer(s.id)}] : editMenu(s));
  const editMenu = (s: ScheduleSummary): MenuItem[] => [
    {label: 'Edit', icon: 'pencil', onSelect: () => setScheduleDrawer(s.id)},
    ...(s.isDefault ? [] : [{label: 'Make default', icon: 'check' as const, onSelect: () => makeDefault.mutate(s)}]),
    'separator',
    {
      label: 'Delete',
      icon: 'trash',
      danger: true,
      // In use: the server refuses (409) too; the dialog says why before anyone tries.
      disabled: s.appointmentCount > 0,
      onSelect: () =>
        void confirm({
          title: `Delete “${s.name}”?`,
          body: s.isDefault
            ? 'It is removed for good, and your oldest other schedule becomes the default.'
            : 'It is removed for good. No service uses it.',
          confirmLabel: 'Delete schedule',
          pendingLabel: 'Deleting…',
          action: () => removeSchedule.mutateAsync(s.id),
        }).then(ok => ok && toast.success(`Deleted “${s.name}”.`)),
    },
  ];

  const scheduleColumns: Column<ScheduleSummary>[] = [
    {
      key: 'name',
      header: 'Schedule',
      cell: s => (
        <span className="cell-title">
          <button type="button" className="link-button" onClick={() => setScheduleDrawer(s.id)}>
            {s.name}
            <span className="visually-hidden">: {readOnly ? 'see the hours' : 'change the hours'}</span>
          </button>{' '}
          {s.isDefault && <Badge tone="brand">Default</Badge>}
        </span>
      ),
    },
    {
      key: 'hours',
      header: 'Hours',
      cell: s => {
        const lines = weekLines(s.weeklyHours);
        return lines.length ? (
          <span className="schedule-hours">
            {lines.map(line => (
              <span key={line}>{line}</span>
            ))}
          </span>
        ) : (
          <span className="muted">Closed every day</span>
        );
      },
    },
    {key: 'zone', header: 'Time zone', width: 'shrink', hideOnMobile: true, cell: s => s.timezone.replaceAll('_', ' ')},
    {
      key: 'used',
      header: 'Used by',
      width: 'shrink',
      cell: s => (s.appointmentCount ? plural(s.appointmentCount, 'service', 'services') : <span className="muted">No services</span>),
    },
    {key: 'actions', header: 'Actions', actions: true, cell: s => <Menu label={`Actions for ${s.name}`} items={scheduleMenu(s)} />},
  ];

  // Its actions (edit, delete) only for those who may change it.
  const timeOffActions: Column<TimeOff> = {
    key: 'actions',
    header: 'Actions',
    actions: true,
    cell: t => (
      <Menu
        label={`Actions for time off ${describeTimeOff(t)}`}
        items={[
          {label: 'Edit', icon: 'pencil', onSelect: () => setTimeOffDrawer(t)},
          'separator',
          {
            label: 'Delete',
            icon: 'trash',
            danger: true,
            onSelect: () =>
              void confirm({
                title: 'Delete this time off?',
                body: `${describeTimeOff(t)} becomes bookable again during the host’s hours.`,
                confirmLabel: 'Delete time off',
                pendingLabel: 'Deleting…',
                action: () => removeTimeOff.mutateAsync(t.id),
              }).then(ok => ok && toast.success('Time off deleted.')),
          },
        ]}
      />
    ),
  };
  const timeOffColumns: Column<TimeOff>[] = [
    {
      key: 'when',
      header: 'When',
      cell: t => (
        <>
          <span className="cell-title">{describeTimeOff(t)}</span>
          {t.cover && <span className="muted time-off-cover">{`Clients are sent to ${t.cover.name}`}</span>}
        </>
      ),
    },
    {key: 'note', header: 'Note', hideOnMobile: true, cell: t => t.note ?? <span className="muted">—</span>},
    ...(readOnly ? [] : [timeOffActions]),
  ];

  const scheduleBusy = (makeDefault.isPending && makeDefault.variables?.id) || (removeSchedule.isPending && removeSchedule.variables) || null;
  const full = (schedules.data?.items.length ?? 0) >= L.schedulesPerHost;

  return (
    <div className="app-page screen-availability">
      <PageHeader
        title="Availability"
        description="When clients can book: the hours of each week, and the days off."
        actions={
          <>
            <Button variant="secondary" icon="search" onClick={() => setWhyOpen(true)}>
              Why is a time missing?
            </Button>
            {readOnly ? (
              <ReadOnlyBadge />
            ) : (
              <Button icon="plus" onClick={() => setScheduleDrawer('new')} disabled={full}>
                New schedule
              </Button>
            )}
          </>
        }
      />
      {/* Alone here: nobody else to choose. */}
      {canPickHost && (hostOptions.length > 1 || hosts.error) && (
        <Card>
          <Field id="f-availability-host" label="Host" hint={hosts.error ? 'The list of people could not load; these are yours.' : undefined}>
            <Select
              id="f-availability-host"
              value={hostId ? String(hostId) : ''}
              onChange={event => setPicked(event.target.value ? Number(event.target.value) : null)}
              options={hostOptions}
              disabled={hosts.isPending}
            />
          </Field>
        </Card>
      )}
      <Card
        flush
        title={hostName ? `${hostName}’s schedules` : 'Schedules'}
        description={full ? `A host keeps at most ${L.schedulesPerHost} schedules.` : holidaysMissing ? `The public holidays of ${nextYear} are not in your schedules yet.` : 'Pick one in a service’s Availability; the default is where new services start.'}
        actions={
          readOnly || !schedules.data?.items.length ? undefined : (
            <Button variant="secondary" icon="calendar" onClick={() => setHolidaysOpen(true)}>
              Add public holidays
            </Button>
          )
        }>
        <DataTable
          caption="Schedules"
          columns={scheduleColumns}
          rows={choosing ? undefined : schedules.data?.items}
          rowKey={s => s.id}
          loading={choosing || schedules.isPending}
          error={schedules.error}
          busyKey={scheduleBusy}
          empty={
            <EmptyState
              icon="clock"
              title="No shared hours yet"
              action={
                readOnly ? undefined : (
                  <Button icon="plus" onClick={() => setScheduleDrawer('new')}>
                    New schedule
                  </Button>
                )
              }>
              Until there is one, each service keeps the hours set in it. Make a schedule to use the same hours in several services.
            </EmptyState>
          }
        />
      </Card>
      <Card
        flush
        title="Time off"
        description="Still to come, soonest first."
        actions={
          readOnly ? undefined : (
            <Button variant="secondary" icon="plus" onClick={() => setTimeOffDrawer('new')}>
              Add time off
            </Button>
          )
        }>
        <DataTable
          caption="Time off"
          columns={timeOffColumns}
          rows={timeOffRows}
          rowKey={t => t.id}
          loading={timeOff.isPending}
          error={timeOff.error}
          busyKey={removeTimeOff.isPending ? removeTimeOff.variables : null}
          empty={
            <EmptyState icon="calendar" title="No time off coming up">
              Add a holiday or a day away: none of the host’s services can be booked then.
            </EmptyState>
          }
        />
      </Card>
      <LoadMore query={timeOff} />
      <HostCalendarsCard key={hostId ?? 'me'} hostId={hostId} readOnly={readOnly} />
      <ScheduleDrawer open={scheduleDrawer !== null} editingId={typeof scheduleDrawer === 'number' ? scheduleDrawer : null} ownerId={hostId} ownerName={hostName} onClose={() => setScheduleDrawer(null)} readOnly={readOnly} />
      <WhyNotDrawer
        open={whyOpen}
        onClose={() => setWhyOpen(false)}
        onSchedule={id => {
          setWhyOpen(false);
          setScheduleDrawer(id);
        }}
      />
      {!readOnly && <HolidaysDrawer open={holidaysOpen} schedules={schedules.data?.items ?? []} onClose={() => setHolidaysOpen(false)} />}
      <TimeOffDrawer open={timeOffDrawer !== null} editing={typeof timeOffDrawer === 'object' ? timeOffDrawer : null} hostId={hostId} hostName={hostName} onClose={() => setTimeOffDrawer(null)} />
    </div>
  );
}
