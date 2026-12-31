import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useRef, useState} from 'react';

import {BOOKING_LIMITS as L, type Colleagues, type ScheduleDetail, type ScheduleSummary, type TimeOff} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi, type SchedulePayload, type TimeOffPayload} from '../booking-api';
import {formatTime, formatWhen} from '../booking-shared';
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
  Blank,
  Button,
  Card,
  Checkbox,
  type Column,
  DataTable,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  FilterSelect,
  LoadingBlock,
  LoadMore,
  Notice,
  NotNewest,
  Menu,
  type MenuItem,
  PageHeader,
  ReadOnlyBadge,
  ReadOnlyFields,
  rules,
  Select,
  Toolbar,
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

/** Without the keys React tells the rows apart by. */
const overridesOnly = (list: Override[]) => list.map(({key: _key, ...o}) => o);

const SCHEDULE_EMPTY = {name: '', timezone: 'UTC'};
const SCHEDULE_RULES = {
  name: [rules.required('Enter a name, like “Working hours”.'), rules.maxLength(L.scheduleName, `A name needs 1 to ${L.scheduleName} characters.`)],
};

function ScheduleDrawer({
  open,
  editingId,
  ownerId,
  first,
  known,
  onClose,
  readOnly,
}: {
  open: boolean;
  /** null = a new schedule. */
  editingId: number | null;
  /** Whose (null = the viewer's): only for a new one. */
  ownerId: number | null;
  /** The host has none yet: this one becomes the default whatever is ticked. */
  first: boolean;
  /** The shown host's schedules: two never get the same name. */
  known: ScheduleSummary[];
  onClose: () => void;
  /** Shown, never saved (`seeSetup` only). */
  readOnly: boolean;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const isNew = editingId === null;
  // Read again each time it opens: another tab may have saved it.
  const detail = useQuery({...scheduleQuery(editingId ?? 0), enabled: open && !isNew, staleTime: 0});
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const was = known.find(s => s.id === editingId);
  const nameFree = (name: string) =>
    (isNew || (was && !same(name, was.name))) && known.some(s => s.id !== editingId && same(name, s.name)) ? 'Another schedule has this name. Choose a different one.' : null;
  const form = useForm(SCHEDULE_EMPTY, {...SCHEDULE_RULES, name: [...SCHEDULE_RULES.name, nameFree]});
  const [week, setWeek] = useState<Range[][]>(DEFAULT_WEEK);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [makeDefault, setMakeDefault] = useState(false);
  const [tried, setTried] = useState(false);
  const [server, setServer] = useState<Record<string, string>>({});
  // A refused save: the first message in the hours comes into view, the drawer is long.
  const body = useRef<HTMLDivElement>(null);
  const [refused, setRefused] = useState(0);
  useEffect(() => {
    if (refused) body.current?.querySelector<HTMLElement>('.editor-error')?.focus();
  }, [refused]);

  // Fill it once per opening: defaults for a new one, the saved hours for an edit.
  const filledFor = useRef<number | 'new' | null>(null);
  /** Counts up when the newest copy was asked for: the form is filled again from it. */
  const [newest, setNewest] = useState(0);
  const editing: ScheduleDetail | undefined = detail.data?.schedule;
  /** The `updatedAt` of the copy the form was filled from: a save says so, and is refused when somebody saved since. */
  const seen = useRef<string | undefined>(undefined);
  /** What the form holds, and what it held when it was filled. */
  const content = JSON.stringify([form.values, week, overridesOnly(overrides), tripsPayload(trips), makeDefault]);
  const [clean, setClean] = useState<string | null>(null);
  useEffect(() => {
    if (!open) {
      filledFor.current = null;
      return;
    }
    // Never from an older copy: holidays added a moment ago would be saved away.
    const target = isNew ? 'new' : editing && !detail.isFetching && !detail.error ? editing.id : null;
    if (target === null || filledFor.current === target) return;
    filledFor.current = target;
    setTried(false);
    setServer({});
    save.reset();
    const saved = isNew ? undefined : editing;
    const values = saved ? {name: saved.name, timezone: saved.timezone} : {name: '', timezone: browserTimeZone()};
    const hours = saved ? weekOf(saved.weeklyHours) : DEFAULT_WEEK();
    const dates = saved ? overridesOf(saved.dateOverrides) : [];
    const away = saved ? tripsOf(saved.trips) : [];
    const usual = saved ? saved.isDefault : first;
    seen.current = saved?.updatedAt;
    form.reset(values);
    setWeek(hours);
    setOverrides(dates);
    setTrips(away);
    setMakeDefault(usual);
    setClean(JSON.stringify([values, hours, overridesOnly(dates), tripsPayload(away), usual]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isNew, editing, detail.isFetching, detail.error, newest]);
  const loadNewest = async () => {
    const {error} = await detail.refetch();
    if (error) return toast.danger('The newest could not load. Try again.');
    filledFor.current = null;
    setNewest(n => n + 1);
  };
  // Once it is filled, what was typed stays, also when a later read fails.
  const failed = !isNew && detail.error && filledFor.current !== editingId ? detail.error : null;
  const loading = !isNew && (!editing || (detail.isFetching && filledFor.current !== editingId));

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
            ? `Saved. ${plural(used, 'appointment uses', 'appointments use')} the new hours.`
            : 'Changes saved.'
      );
      onClose();
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      const {weeklyHours, dateOverrides, trips: wrongTrips, ...rest} = error.fields;
      setServer({...(weeklyHours ? {weeklyHours} : {}), ...(dateOverrides ? {dateOverrides} : {}), ...(wrongTrips ? {trips: wrongTrips} : {})});
      form.setServerErrors(rest);
      if (weeklyHours || dateOverrides || wrongTrips) setRefused(n => n + 1);
    },
  });

  const submit = form.submit(values => {
    setTried(true);
    if (checkWeek(week) || checkOverrides(overrides) || checkTrips(trips, form.values.timezone)) {
      setRefused(n => n + 1);
      return;
    }
    save.mutate({
      ...(isNew && ownerId ? {ownerId} : {}),
      ...(seen.current ? {seen: seen.current} : {}),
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
      unsaved={!readOnly && clean !== null && !loading && content !== clean}
      title={readOnly ? (editing?.name ?? 'Schedule') : isNew ? 'New schedule' : 'Edit schedule'}
      description={
        readOnly
          ? 'You can see this schedule but not change it.'
          : isNew
          ? 'Hours you can reuse: pick this schedule in any appointment’s Availability.'
          : editing?.appointmentCount
            ? editing.appointmentCount === 1 ? '1 appointment uses this schedule: saving changes its hours.' : `${editing.appointmentCount} appointments use this schedule: saving changes the hours of every one of them.`
            : 'No appointment uses this schedule yet.'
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
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={loading || Boolean(failed)}>
              {isNew ? 'Create schedule' : 'Save schedule'}
            </Button>
          </>
        )
      }>
      {failed ? (
        <ErrorNote error={failed} title="The schedule could not load" />
      ) : loading ? (
        <LoadingBlock rows={6} />
      ) : (
        // `appt-form`: the hours editor's styles, the same as in the appointment form.
        <ReadOnlyFields readOnly={readOnly}>
          <div ref={body} className="appt-form form-stack">
            <Field id="f-name" label="Name" error={form.error('name')}>
              <input {...form.field('name')} autoComplete="off" placeholder="Working hours" />
            </Field>
            <Field id="f-timezone" label="Time zone" error={form.error('timezone')} info="The hours below are in this zone; clients see times in their own.">
              <Select {...form.field('timezone')} options={timeZones.map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}))} />
            </Field>
            <Checkbox
              label="Default schedule"
              description={editing?.isDefault ? 'New appointments start on it. To change that, make another schedule the default.' : isNew && first ? 'New appointments start on it. The first schedule is always the default.' : 'New appointments start on it.'}
              checked={makeDefault}
              onChange={setMakeDefault}
              disabled={Boolean(editing?.isDefault) || (isNew && first)}
            />
            <HoursEditor week={week} setWeek={setWeek} overrides={overrides} setOverrides={setOverrides} weekError={weekError} overridesError={overridesError} />
            <TripsEditor trips={trips} setTrips={setTrips} error={tripsError} />
            {otherError &&
              (!isNew && save.error instanceof ApiError && save.error.code === 'changed' ? (
                <NotNewest error={save.error} pending={detail.isFetching} onLoad={() => void loadNewest()} />
              ) : (
                <ErrorNote error={save.error!} title="Not saved" />
              ))}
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
  if (!services.length) return {tone: 'warning', title: 'Clients will see no link', text: 'Only live appointments with one host send clients to a colleague. There are none here now.'};
  if (page || !rest.length)
    return {
      tone: 'info',
      title: `Clients see: Book with ${name}`,
      text: [same.length ? `${list(same)}: the link opens the same appointment of ${name}.` : '', rest.length ? `${list(rest)}: the link opens ${name}’s page.` : ''].filter(Boolean).join(' '),
    };
  const why = `${name} has no appointment with the same name and no public page. Give both appointments the same name, or ask ${name} to make a page under “Your page”.`;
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

/** "Thu, Dec 24" in the browser's zone, as Bookings writes a day; with its year when that isn't this one. */
const dayText = (d: Date) =>
  new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : {year: 'numeric'})}).format(d);
const dayTimeText = (d: Date) => `${dayText(d)}, ${formatTime(d.toISOString())}`;

/** How a block reads: whole days ("Thu, Dec 24 – Sat, Dec 26, all day") or from–to with times. */
function describeTimeOff(t: TimeOff): string {
  const start = new Date(t.startsAt);
  const end = new Date(t.endsAt);
  if (isMidnight(start) && isMidnight(end)) {
    const last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);
    return localDate(start) === localDate(last) ? `${dayText(start)}, all day` : `${dayText(start)} – ${dayText(last)}, all day`;
  }
  return `${dayTimeText(start)} – ${localDate(start) === localDate(end) ? formatTime(t.endsAt) : dayTimeText(end)}`;
}

function TimeOffDrawer({open, editing, hostId, onClose}: {open: boolean; editing: TimeOff | null; hostId: number | null; onClose: () => void}) {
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
      const lastDay = localDate(new Date(end.getFullYear(), end.getMonth(), end.getDate() - (whole ? 1 : 0)));
      form.reset({
        startDate: localDate(start),
        endDate: lastDay,
        startsAt: whole ? `${localDate(start)}T09:00` : localDateTime(start),
        endsAt: whole ? `${lastDay}T17:00` : localDateTime(end),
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
  /** The days chosen so far come along; only the times are new. */
  const switchAllDay = (on: boolean) => {
    setAllDay(on);
    if (on) {
      if (v.startsAt) form.set('startDate', v.startsAt.slice(0, 10));
      // Until midnight: the day before is the last one off.
      if (v.endsAt) form.set('endDate', v.endsAt.endsWith('T00:00') && v.endsAt > v.startsAt ? localDate(midnight(v.endsAt.slice(0, 10), -1)) : v.endsAt.slice(0, 10));
      return;
    }
    const until = v.endsAt.slice(11, 16);
    if (v.startDate) form.set('startsAt', `${v.startDate}T${v.startsAt.slice(11, 16) || '09:00'}`);
    if (v.endDate) form.set('endsAt', `${v.endDate}T${until && until !== '00:00' ? until : '17:00'}`);
  };
  /** A first day after the last one takes the last one with it. */
  const pickStart = (value: string) => {
    if (allDay) {
      form.set('startDate', value);
      if (value && v.endDate < value) form.set('endDate', value);
      return;
    }
    form.set('startsAt', value);
    if (value && v.endsAt && v.endsAt.slice(0, 10) < value.slice(0, 10)) form.set('endsAt', `${value.slice(0, 10)}T${v.endsAt.slice(11, 16)}`);
  };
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
      toast.success(editing ? 'Time off saved.' : inTheWay?.total ? 'Time off added. Now move or cancel what is already booked.' : hostId ? 'Time off added. Nobody can book them then.' : 'Time off added. Nobody can book you then.');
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
    if ('field' in range) {
      document.getElementById(`f-${range.field}`)?.focus();
      return;
    }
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
      title={editing ? 'Edit time off' : 'Add time off'}
      description={`${hostId ? 'Nobody can book them' : 'Nobody can book you'} during it. What is already booked stays, until you move or cancel it.`}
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
        <Checkbox label="All day" description={`Whole days, in your time zone (${browserTimeZone().replaceAll('_', ' ')}).`} checked={allDay} onChange={switchAllDay} />
        {allDay ? (
          <div className="form-grid">
            <Field id="f-startDate" label="First day" error={rangeError('startDate')}>
              <input {...form.field('startDate')} {...described('startDate')} type="date" onChange={event => pickStart(event.target.value)} />
            </Field>
            <Field id="f-endDate" label="Last day" error={rangeError('endDate')}>
              <input {...form.field('endDate')} {...described('endDate')} type="date" />
            </Field>
          </div>
        ) : (
          <div className="form-grid">
            <Field id="f-startsAt" label="Starts" error={rangeError('startsAt')} hint={`In your time zone (${browserTimeZone().replaceAll('_', ' ')}).`}>
              <input {...form.field('startsAt')} {...described('startsAt')} type="datetime-local" onChange={event => pickStart(event.target.value)} />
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
                <li key={b.id}>{[formatWhen(b.startsAt), b.title, b.name].filter(Boolean).join(', ')}</li>
              ))}
            </ul>
            {inTheWay.total > inTheWay.items.length && <p>{`And ${inTheWay.total - inTheWay.items.length} more.`}</p>}
            <p>Time off doesn’t cancel them. Move, hand over or cancel each one in Bookings.</p>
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

  // The host shown: null = the viewer.
  const [hostId, setHostId] = useState<number | null>(null);
  const schedules = useQuery(schedulesQuery(hostId));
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
      // In use: the server refuses (409) too.
      label: s.appointmentCount ? 'Delete (in use)' : 'Delete',
      icon: 'trash',
      danger: true,
      disabled: s.appointmentCount > 0,
      onSelect: () =>
        void confirm({
          title: `Delete “${s.name}”?`,
          body: s.isDefault
            ? 'It is removed for good, and your oldest other schedule becomes the default.'
            : 'It is removed for good. No appointment uses it.',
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
          </button>{' '}
          {s.isDefault && <Badge tone="brand">Default</Badge>}
        </span>
      ),
    },
    {key: 'zone', header: 'Time zone', width: 'shrink', hideOnMobile: true, cell: s => s.timezone.replaceAll('_', ' ')},
    {
      key: 'used',
      header: 'Used by',
      width: 'shrink',
      cell: s => (s.appointmentCount ? plural(s.appointmentCount, 'appointment', 'appointments') : <Blank label="No appointments" />),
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
                body: `${describeTimeOff(t)} becomes bookable again during ${hostId ? 'their' : 'your'} hours.`,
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
    {key: 'note', header: 'Note', hideOnMobile: true, cell: t => t.note ?? <Blank label="No note" />},
    ...(readOnly ? [] : [timeOffActions]),
  ];

  const scheduleBusy = (makeDefault.isPending && makeDefault.variables?.id) || (removeSchedule.isPending && removeSchedule.variables) || null;
  const full = (schedules.data?.items.length ?? 0) >= L.schedulesPerHost;

  return (
    <div className="app-page screen-availability">
      <PageHeader
        title="Availability"
        description="Hours, time off and connected calendars: together they decide when people can book."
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
      {canPickHost && hosts.error && <ErrorNote error={hosts.error} title="The other hosts could not load" />}
      {canPickHost && hostOptions.length > 1 && (
        <Toolbar label="Whose availability">
          <FilterSelect label="Host" icon="user" value={hostId ? String(hostId) : ''} onChange={value => setHostId(value ? Number(value) : null)} options={hostOptions} />
        </Toolbar>
      )}
      <Card
        flush
        title="Schedules"
        description={full ? `At most ${L.schedulesPerHost} schedules. Delete one to make another.` : holidaysMissing ? `The public holidays of ${nextYear} are not in your schedules yet.` : 'Pick one in an appointment’s Availability; the default is where new appointments start.'}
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
          rows={schedules.data?.items}
          rowKey={s => s.id}
          loading={schedules.isPending}
          error={schedules.error}
          busyKey={scheduleBusy}
          empty={
            <EmptyState
              icon="clock"
              title="No schedules yet"
              action={
                readOnly ? undefined : (
                  <Button icon="plus" onClick={() => setScheduleDrawer('new')}>
                    New schedule
                  </Button>
                )
              }>
              Make one for your usual hours, then use it in as many appointments as you like.
            </EmptyState>
          }
        />
      </Card>
      <Card
        flush
        title="Time off"
        description={hostId ? 'Nobody can book them then. Soonest first.' : 'Nobody can book you then. Soonest first.'}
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
            <p className="card-empty">No time off coming up.</p>
          }
        />
      </Card>
      <LoadMore query={timeOff} />
      <HostCalendarsCard key={hostId ?? 'me'} hostId={hostId} readOnly={readOnly} />
      <ScheduleDrawer open={scheduleDrawer !== null} editingId={typeof scheduleDrawer === 'number' ? scheduleDrawer : null} ownerId={hostId} first={schedules.data?.items.length === 0} known={schedules.data?.items ?? []} onClose={() => setScheduleDrawer(null)} readOnly={readOnly} />
      <WhyNotDrawer
        open={whyOpen}
        onClose={() => setWhyOpen(false)}
        onSchedule={id => {
          setWhyOpen(false);
          setScheduleDrawer(id);
        }}
        onHost={id => {
          setWhyOpen(false);
          // Their time off and calendars, when this viewer may choose them.
          if (id === viewerId) setHostId(null);
          else if (canPickHost && hostOptions.some(o => o.value === String(id))) setHostId(id);
        }}
      />
      {!readOnly && <HolidaysDrawer open={holidaysOpen} schedules={schedules.data?.items ?? []} onClose={() => setHolidaysOpen(false)} />}
      <TimeOffDrawer open={timeOffDrawer !== null} editing={typeof timeOffDrawer === 'object' ? timeOffDrawer : null} hostId={hostId} onClose={() => setTimeOffDrawer(null)} />
    </div>
  );
}
