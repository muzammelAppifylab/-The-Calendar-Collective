import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useRef, useState} from 'react';

import {
  type AppointmentAdmin,
  BOOKING_LIMITS as L,
  DATE_RE,
  DURATION_PRESETS,
  isChoiceKind,
  QUESTION_KINDS,
  type QuestionKind,
  SLUG_RE,
  timeToMinutes,
} from '../../lib/booking';
import {ApiError} from '../api';
import {type AppointmentPayload, bookingApi} from '../booking-api';
import {formatMoney, LOCATION_ICONS, TAG_NAMES, type TagN, tagOf, TAGS} from '../booking-shared';
import {browserTimeZone, hostsQuery, pricesQuery} from '../queries';
import {useMe} from '../shared';
import {
  Button,
  Checkbox,
  Drawer,
  ErrorNote,
  Field,
  Icon,
  IconButton,
  InfoTip,
  LoadingBlock,
  Menu,
  type MenuItem,
  Notice,
  RadioCards,
  rules,
  Select,
  Switch,
  useForm,
  useToast,
} from '../ui';

/**
 * The create / edit drawer for an appointment. Create is a wizard:
 *   1. the type (Standard or Magic Slot; Magic Slot only for `manageMagicSlots`),
 *   2. what is required (title, duration, location, availability, host),
 *   3. the optional sections; Save publishes it (LIVE) or keeps it a draft.
 * Edit shows steps 2 and 3 together in the same drawer.
 *
 * Every rule mirrors `parseAppointment` in `src/server/routes/appointments.ts`
 * (limits from `BOOKING_LIMITS`); the server checks again and its field errors
 * land on the same fields.
 */

const WEEKDAYS = [
  {day: 1, name: 'Monday', short: 'Mon'},
  {day: 2, name: 'Tuesday', short: 'Tue'},
  {day: 3, name: 'Wednesday', short: 'Wed'},
  {day: 4, name: 'Thursday', short: 'Thu'},
  {day: 5, name: 'Friday', short: 'Fri'},
  {day: 6, name: 'Saturday', short: 'Sat'},
  {day: 0, name: 'Sunday', short: 'Sun'},
] as const;

const QUESTION_KIND_LABELS: Record<QuestionKind, string> = {
  text: 'Short answer',
  long_text: 'Paragraph',
  email: 'Email address',
  phone: 'Phone number',
  number: 'Number',
  date: 'Date',
  url: 'Website link',
  select: 'Dropdown (pick one)',
  radio: 'Multiple choice (pick one)',
  checkboxes: 'Checkboxes (pick any)',
  checkbox: 'Single tick box (e.g. "I agree")',
};

/** What the guest sees, under the kind picker. */
const QUESTION_KIND_HINTS: Partial<Record<QuestionKind, string>> = {
  select: 'A dropdown list; the guest picks one.',
  radio: 'Every choice shown in a list; the guest picks one.',
  checkboxes: 'Every choice shown with a tick box; the guest picks as many as apply.',
  checkbox: 'One tick box with the question as its label. Required = the guest must tick it.',
};

type Range = {start: string; end: string};
type Override = {key: number; date: string; closed: boolean; start: string; end: string};
type Question = {key: number; label: string; kind: QuestionKind; required: boolean; options: string};

let keySeq = 1;
const nextKey = () => keySeq++;

const DEFAULT_WEEK = (): Range[][] =>
  Array.from({length: 7}, (_, day) => (day >= 1 && day <= 5 ? [{start: '09:00', end: '17:00'}] : []));

const NOTICE_UNITS = {min: 1, h: 60, d: 1440} as const;
type NoticeUnit = keyof typeof NOTICE_UNITS;

/** Whole numbers in a range, as text (empty passes: `required` says when it is needed). */
const intIn = (min: number, max: number, message: string) => (value: string) =>
  !value.trim() ? null : /^\d+$/.test(value.trim()) && Number(value) >= min && Number(value) <= max ? null : message;

const httpsUrl = (message: string) => (value: string) => {
  const s = value.trim();
  if (!s) return null;
  try {
    const url = new URL(s);
    return url.protocol === 'https:' && url.hostname ? null : message;
  } catch {
    return message;
  }
};

const EMPTY = {
  type: 'STANDARD',
  title: '',
  slug: '',
  duration: '30',
  durationCustom: '',
  locationKind: 'ONLINE',
  locationText: '',
  meetingUrl: '',
  timezone: 'UTC',
  bookingWindowDays: String(L.bookingWindowDays.default),
  slotStepMin: '',
  minNotice: '4',
  minNoticeUnit: 'h',
  hostId: '',
  description: '',
  bufferBeforeMin: '0',
  bufferAfterMin: '0',
  group: false,
  capacity: '8',
  notifyCancelled: true,
  notifyNoShow: true,
  reminder: true,
  reminderMin: '60',
  hostReminders: false,
  confirmationRedirectUrl: '',
  maxPerDay: '',
  maxPerWeek: '',
  maxPerMonth: '',
};
type Values = typeof EMPTY;

const RULES = {
  title: [rules.required('Enter a title, like “Intro call”.'), rules.maxLength(L.title, `A title needs 1 to ${L.title} characters.`)],
  slug: [
    rules.maxLength(L.slug),
    rules.pattern(SLUG_RE, 'Use lower-case letters, digits and dashes, like intro-call.'),
  ],
  durationCustom: [intIn(L.durationMin.min, L.durationMin.max, `Choose a duration from ${L.durationMin.min} to ${L.durationMin.max} minutes.`)],
  locationText: [rules.maxLength(L.locationText, `An address needs at most ${L.locationText} characters.`)],
  meetingUrl: [rules.maxLength(L.url), httpsUrl('The meeting link must be an https:// link.')],
  bookingWindowDays: [
    rules.required('Say how many days ahead people can book.'),
    intIn(L.bookingWindowDays.min, L.bookingWindowDays.max, `People can book ${L.bookingWindowDays.min} to ${L.bookingWindowDays.max} days ahead.`),
  ],
  minNotice: [rules.required('Enter the minimum notice (0 for none).'), rules.wholeNumber('Use a whole number, like 4.')],
  description: [rules.maxLength(L.description, `A description needs at most ${L.description} characters.`)],
  bufferBeforeMin: [rules.required('Enter 0 for no buffer.'), intIn(L.bufferMin.min, L.bufferMin.max, `A buffer is 0 to ${L.bufferMin.max} minutes.`)],
  bufferAfterMin: [rules.required('Enter 0 for no buffer.'), intIn(L.bufferMin.min, L.bufferMin.max, `A buffer is 0 to ${L.bufferMin.max} minutes.`)],
  capacity: [intIn(L.capacity.min, L.capacity.max, `Seats per slot are ${L.capacity.min} to ${L.capacity.max}.`)],
  reminderMin: [intIn(L.reminderMin.min, L.reminderMin.max, `A reminder goes ${L.reminderMin.min} to ${L.reminderMin.max} minutes before.`)],
  confirmationRedirectUrl: [rules.maxLength(L.url), httpsUrl('The redirect must be an https:// link.')],
  maxPerDay: [intIn(L.meetingLimit.min, L.meetingLimit.max, `Allow ${L.meetingLimit.min} to ${L.meetingLimit.max} meetings a day, or leave it empty.`)],
  maxPerWeek: [intIn(L.meetingLimit.min, L.meetingLimit.max, `Allow ${L.meetingLimit.min} to ${L.meetingLimit.max} meetings a week, or leave it empty.`)],
  maxPerMonth: [intIn(L.meetingLimit.min, L.meetingLimit.max, `Allow ${L.meetingLimit.min} to ${L.meetingLimit.max} meetings a month, or leave it empty.`)],
};

/** Fields on step 2 (create): a server error on one of them sends the wizard back there. */
const STEP2_FIELDS = new Set([
  'title',
  'tag',
  'durationCustom',
  'locationKind',
  'locationText',
  'meetingUrl',
  'timezone',
  'bookingWindowDays',
  'slotStepMin',
  'minNotice',
  'hostId',
  'weeklyHours',
  'dateOverrides',
]);
/** Server field → form field. */
const SERVER_FIELD: Record<string, string> = {durationMin: 'durationCustom', minNoticeMin: 'minNotice'};

const overlaps = (ranges: Array<[number, number]>) => {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  return sorted.some((r, i) => i > 0 && r[0] < sorted[i - 1]![1]);
};

/** Weekly hours, as the server checks them. */
function checkWeek(week: Range[][]): string | null {
  const count = week.reduce((n, day) => n + day.length, 0);
  if (count > L.weeklyHours) return `Add at most ${L.weeklyHours} ranges.`;
  for (const day of week) {
    const mins: Array<[number, number]> = [];
    for (const r of day) {
      const s = timeToMinutes(r.start);
      const e = timeToMinutes(r.end);
      if (s === null || e === null || s >= e || s >= 1440) return 'Each range needs a start before its end, like 09:00 to 17:00.';
      mins.push([s, e]);
    }
    if (overlaps(mins)) return 'Ranges on the same day must not overlap.';
  }
  return null;
}

function checkOverrides(list: Override[]): string | null {
  if (list.length > L.dateOverrides) return `Add at most ${L.dateOverrides} date changes.`;
  for (const o of list) {
    if (!DATE_RE.test(o.date)) return 'Each date change needs a date like 2026-12-24.';
    if (o.closed) continue;
    const s = timeToMinutes(o.start);
    const e = timeToMinutes(o.end);
    if (s === null || e === null || s >= e || s >= 1440) return 'Each date change is closed, or has a start before its end.';
  }
  for (const date of new Set(list.map(o => o.date))) {
    const day = list.filter(o => o.date === date);
    if (day.some(o => o.closed) && day.length > 1) return 'A closed date cannot also have hours.';
    if (overlaps(day.map(o => [timeToMinutes(o.start)!, timeToMinutes(o.end)!]))) return 'Hours on the same date must not overlap.';
  }
  return null;
}

const optionsOf = (q: Question) =>
  q.options
    .split('\n')
    .map(o => o.trim())
    .filter(Boolean);

function checkQuestions(list: Question[]): string | null {
  if (list.length > L.questions) return `Add at most ${L.questions} questions.`;
  for (const q of list) {
    const label = q.label.trim();
    if (!label || label.length > L.questionLabel) return `Each question needs 1 to ${L.questionLabel} characters.`;
    if (isChoiceKind(q.kind)) {
      const options = optionsOf(q);
      if (
        options.length < 2 ||
        options.length > L.questionOptions ||
        options.some(o => o.length > L.optionLength) ||
        new Set(options).size !== options.length
      ) {
        return `A choice question needs 2 to ${L.questionOptions} different choices of at most ${L.optionLength} characters.`;
      }
    }
  }
  return null;
}

const timeZones = (() => {
  try {
    const list = (Intl as unknown as {supportedValuesOf?: (key: string) => string[]}).supportedValuesOf?.('timeZone');
    if (list?.length) return list.includes('UTC') ? list : ['UTC', ...list];
  } catch {
    // Older browser: the short list below.
  }
  return ['UTC', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles', 'Asia/Dhaka', 'Asia/Tokyo', 'Australia/Sydney'];
})();

/** `00:00` .. `24:00` in 15-minute steps: the hours dropdowns (starts drop 24:00, ends drop 00:00). */
const QUARTERS = Array.from({length: 97}, (_, i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`);
const clockFormat = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit', timeZone: 'UTC'});
const clockLabel = (value: string) => {
  const minutes = timeToMinutes(value);
  if (minutes === null) return value;
  return minutes === 1440 ? 'Midnight' : clockFormat.format(Date.UTC(2000, 0, 1, 0, minutes));
};

/** One end of a range: a dropdown of quarter hours; a saved time off that grid (09:10) stays in the list. */
function TimeSelect({id, label, value, end, onChange}: {id: string; label: string; value: string; end?: boolean; onChange: (value: string) => void}) {
  const grid = end ? QUARTERS.slice(1) : QUARTERS.slice(0, -1);
  const values = !value || grid.includes(value) ? grid : [...grid, value].sort();
  return (
    <div className="field hours-time">
      <label className="visually-hidden" htmlFor={id}>
        {label}
      </label>
      <Select id={id} value={value} onChange={e => onChange(e.target.value)} options={values.map(v => ({value: v, label: clockLabel(v)}))} />
    </div>
  );
}

/** Time-slot interval: how far apart the start times are; '' = the meeting's length. */
const SLOT_STEPS = [5, 10, 15, 20, 30, 45, 60, 75, 90, 105, 120];

function noticeOf(minutes: number): {minNotice: string; minNoticeUnit: NoticeUnit} {
  if (minutes && minutes % 1440 === 0) return {minNotice: String(minutes / 1440), minNoticeUnit: 'd'};
  if (minutes && minutes % 60 === 0) return {minNotice: String(minutes / 60), minNoticeUnit: 'h'};
  return {minNotice: String(minutes), minNoticeUnit: 'min'};
}

/** The drawer's state from a saved appointment. */
function fromAppointment(a: AppointmentAdmin) {
  const preset = (DURATION_PRESETS as readonly number[]).includes(a.durationMin);
  const week: Range[][] = Array.from({length: 7}, () => []);
  for (const w of a.weeklyHours) week[w.weekday]?.push({start: w.start, end: w.end});
  return {
    values: {
      ...EMPTY,
      type: a.type,
      title: a.title,
      slug: a.slug,
      duration: preset ? String(a.durationMin) : 'custom',
      durationCustom: preset ? '' : String(a.durationMin),
      locationKind: a.locationKind,
      locationText: a.locationText ?? '',
      meetingUrl: a.meetingUrl ?? '',
      timezone: a.timezone,
      bookingWindowDays: String(a.bookingWindowDays),
      slotStepMin: a.slotStepMin === null ? '' : String(a.slotStepMin),
      ...noticeOf(a.minNoticeMin),
      hostId: a.host ? String(a.host.id) : '',
      description: a.description,
      bufferBeforeMin: String(a.bufferBeforeMin),
      bufferAfterMin: String(a.bufferAfterMin),
      group: a.capacity > 1,
      capacity: a.capacity > 1 ? String(a.capacity) : '8',
      notifyCancelled: a.notifyCancelled,
      notifyNoShow: a.notifyNoShow,
      reminder: a.reminderMin !== null,
      reminderMin: a.reminderMin !== null ? String(a.reminderMin) : '60',
      hostReminders: a.hostReminders,
      confirmationRedirectUrl: a.confirmationRedirectUrl ?? '',
      maxPerDay: a.maxPerDay === null ? '' : String(a.maxPerDay),
      maxPerWeek: a.maxPerWeek === null ? '' : String(a.maxPerWeek),
      maxPerMonth: a.maxPerMonth === null ? '' : String(a.maxPerMonth),
    } satisfies Values,
    week,
    overrides: a.dateOverrides.map(o => ({key: nextKey(), date: o.date, closed: o.closed, start: o.start ?? '09:00', end: o.end ?? '17:00'})),
    questions: a.questions.map(q => ({key: nextKey(), label: q.label, kind: q.kind, required: q.required, options: q.options.join('\n')})),
    priceKeys: a.priceKeys,
  };
}

export function AppointmentDrawer({
  open,
  mode,
  editing,
  loading,
  loadError,
  onClose,
  onSaved,
}: {
  open: boolean;
  mode: 'new' | 'edit';
  /** The appointment to edit (null while it loads, and when creating). */
  editing: AppointmentAdmin | null;
  /** The appointment to edit is still loading. */
  loading?: boolean;
  loadError?: Error | null;
  onClose: () => void;
  onSaved: (appointment: AppointmentAdmin, created: boolean) => void;
}) {
  const me = useMe();
  const abilities = me.data?.abilities;
  const viewerId = me.data?.viewer.id ?? null;
  const canMagic = Boolean(abilities?.manageMagicSlots);
  const canPickHost = Boolean(abilities?.manageAppointments && abilities?.manageUsers);
  const queryClient = useQueryClient();
  const toast = useToast();

  const form = useForm<Values>(EMPTY, RULES);
  const [step, setStep] = useState<1 | 2 | 3>(canMagic ? 1 : 2);
  const [tried, setTried] = useState(false);
  const [week, setWeek] = useState<Range[][]>(DEFAULT_WEEK);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [priceKeys, setPriceKeys] = useState<string[]>([]);
  // The colour tag: null = not picked (the default colour; an old type keeps its id's colour).
  const [tag, setTag] = useState<TagN | null>(null);
  const [arrayServer, setArrayServer] = useState<Record<string, string>>({});
  const [saveAs, setSaveAsState] = useState<'LIVE' | 'DRAFT'>('LIVE');
  // Read by the submit in the same click as the button that set it (state would still be stale).
  const saveAsRef = useRef<'LIVE' | 'DRAFT'>('LIVE');
  const setSaveAs = (status: 'LIVE' | 'DRAFT') => {
    saveAsRef.current = status;
    setSaveAsState(status);
  };
  const bodyRef = useRef<HTMLDivElement>(null);

  const isNew = mode === 'new';
  const hosts = useQuery({...hostsQuery, enabled: open && canPickHost});
  const prices = useQuery({...pricesQuery, enabled: open && (step === 3 || !isNew)});

  // Fill the drawer each time it opens (create: defaults; edit: the saved appointment).
  const openedFor = useRef<number | 'new' | null>(null);
  useEffect(() => {
    if (!open) {
      openedFor.current = null;
      return;
    }
    if (!isNew && !editing) return; // still loading
    const target = isNew ? 'new' : editing!.id;
    if (openedFor.current === target) return;
    openedFor.current = target;
    setTried(false);
    setArrayServer({});
    save.reset();
    if (!isNew && editing) {
      const state = fromAppointment(editing);
      form.reset(state.values);
      setWeek(state.week);
      setOverrides(state.overrides);
      setQuestions(state.questions);
      setPriceKeys(state.priceKeys);
      setTag(tagOf(editing));
      setSaveAs(editing.status);
      setStep(2);
    } else {
      form.reset({...EMPTY, timezone: browserTimeZone(), hostId: viewerId ? String(viewerId) : ''});
      setWeek(DEFAULT_WEEK());
      setOverrides([]);
      setQuestions([]);
      setPriceKeys([]);
      setTag(null);
      setSaveAs('LIVE');
      setStep(canMagic ? 1 : 2);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing, isNew]);

  const v = form.values;
  const durationMin = v.duration === 'custom' ? Number(v.durationCustom) : Number(v.duration);

  // Checks the rules alone cannot express (they depend on other fields), live once tried.
  const extra = useMemo(() => {
    const errors: Record<string, string> = {};
    if (v.duration === 'custom' && !String(v.durationCustom).trim()) errors.durationCustom = 'Enter the length in minutes.';
    if (v.locationKind === 'IN_PERSON' && !String(v.locationText).trim()) errors.locationText = 'Add the address for an in-person appointment.';
    const notice = Number(v.minNotice) * NOTICE_UNITS[v.minNoticeUnit as NoticeUnit];
    if (/^\d+$/.test(String(v.minNotice)) && notice > L.minNoticeMin.max) errors.minNotice = `Minimum notice is 0 to ${L.minNoticeMin.max / 1440} days.`;
    if (v.group && !String(v.capacity).trim()) errors.capacity = `Enter the seats per slot (${L.capacity.min + 1} or more for a group).`;
    if (v.reminder && !String(v.reminderMin).trim()) errors.reminderMin = 'Enter how many minutes before the reminder goes.';
    if (canPickHost && !v.hostId) errors.hostId = 'Choose a host.';
    const weekError = checkWeek(week);
    if (weekError) errors.weeklyHours = weekError;
    const overrideError = checkOverrides(overrides);
    if (overrideError) errors.dateOverrides = overrideError;
    const questionError = checkQuestions(questions);
    if (questionError) errors.questions = questionError;
    if (priceKeys.length > L.priceKeys) errors.priceKeys = `Choose up to ${L.priceKeys} different prices.`;
    return errors;
  }, [v, week, overrides, questions, priceKeys, canPickHost]);

  /** `form.field` plus the cross-field errors: aria-invalid / -describedby follow what is shown. */
  const fld = (name: keyof Values & string) => {
    const error = err(name);
    return {...form.field(name), 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? `f-${name}-error` : `f-${name}-hint`};
  };

  const err = (name: string): string | undefined =>
    form.error(name as keyof Values) ?? arrayServer[name] ?? (tried ? extra[name] : undefined);

  const stepErrors = (target: 2 | 3) =>
    Object.keys(extra).filter(name => (target === 2 ? STEP2_FIELDS.has(name) : !STEP2_FIELDS.has(name)));

  const focusFirstError = () =>
    requestAnimationFrame(() => {
      const node = bodyRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] input, [data-invalid] select, [data-invalid] textarea, .editor-error');
      node?.focus?.();
      node?.scrollIntoView?.({block: 'center'});
    });

  const payload = (): AppointmentPayload => {
    const notice = Number(v.minNotice) * NOTICE_UNITS[v.minNoticeUnit as NoticeUnit];
    return {
      type: v.type as AppointmentPayload['type'],
      status: saveAsRef.current,
      title: String(v.title).trim(),
      tag,
      ...(String(v.slug).trim() ? {slug: String(v.slug).trim().toLowerCase()} : {}),
      durationMin,
      locationKind: v.locationKind as AppointmentPayload['locationKind'],
      locationText: v.locationKind === 'IN_PERSON' ? String(v.locationText).trim() : null,
      meetingUrl: v.locationKind === 'ONLINE' && String(v.meetingUrl).trim() ? String(v.meetingUrl).trim() : null,
      ...(v.hostId ? {hostId: Number(v.hostId)} : {}),
      description: String(v.description).trim(),
      bufferBeforeMin: Number(v.bufferBeforeMin),
      bufferAfterMin: Number(v.bufferAfterMin),
      timezone: String(v.timezone),
      bookingWindowDays: Number(v.bookingWindowDays),
      slotStepMin: v.slotStepMin ? Number(v.slotStepMin) : null,
      minNoticeMin: notice,
      capacity: v.group ? Number(v.capacity) : 1,
      confirmationRedirectUrl: String(v.confirmationRedirectUrl).trim() || null,
      notifyCancelled: Boolean(v.notifyCancelled),
      notifyNoShow: Boolean(v.notifyNoShow),
      reminderMin: v.reminder ? Number(v.reminderMin) : null,
      hostReminders: Boolean(v.hostReminders),
      maxPerDay: String(v.maxPerDay).trim() ? Number(v.maxPerDay) : null,
      maxPerWeek: String(v.maxPerWeek).trim() ? Number(v.maxPerWeek) : null,
      maxPerMonth: String(v.maxPerMonth).trim() ? Number(v.maxPerMonth) : null,
      weeklyHours: week.flatMap((day, weekday) => day.map(r => ({weekday, start: r.start, end: r.end}))),
      dateOverrides: overrides.map(o => (o.closed ? {date: o.date, closed: true} : {date: o.date, closed: false, start: o.start, end: o.end})),
      questions: questions.map(q => ({
        label: q.label.trim(),
        kind: q.kind,
        required: q.required,
        options: isChoiceKind(q.kind) ? optionsOf(q) : [],
      })),
      priceKeys,
    };
  };

  const save = useMutation({
    mutationFn: (body: AppointmentPayload) => (editing ? bookingApi.updateAppointment(editing.id, body) : bookingApi.createAppointment(body)),
    onSuccess: ({appointment}) => {
      void queryClient.invalidateQueries({queryKey: ['appointments']});
      toast.success(
        isNew
          ? appointment.status === 'LIVE'
            ? `“${appointment.title}” is live.`
            : `Saved “${appointment.title}” as a draft.`
          : 'Changes saved.'
      );
      onSaved(appointment, isNew);
    },
    onError: error => {
      if (!(error instanceof ApiError) || !Object.keys(error.fields).length) return;
      const scalar: Record<string, string> = {};
      const arrays: Record<string, string> = {};
      for (const [key, message] of Object.entries(error.fields)) {
        const name = SERVER_FIELD[key] ?? key;
        if (['weeklyHours', 'dateOverrides', 'questions', 'priceKeys', 'tag'].includes(name)) arrays[name] = message;
        else scalar[name] = message;
      }
      form.setServerErrors(scalar as Partial<Record<keyof Values, string>>);
      setArrayServer(arrays);
      if (isNew && Object.keys(error.fields).some(key => STEP2_FIELDS.has(SERVER_FIELD[key] ?? key))) setStep(2);
      if (isNew && error.fields.type) setStep(canMagic ? 1 : 2);
      focusFirstError();
    },
  });

  const next = () => {
    if (step === 1) return setStep(2);
    form.submit(() => {
      setTried(true);
      if (stepErrors(2).length) return focusFirstError();
      setStep(3);
      bodyRef.current?.closest('.drawer-body')?.scrollTo?.({top: 0});
    })();
  };

  const submit = form.submit(() => {
    setTried(true);
    if (Object.keys(extra).length) {
      if (isNew && stepErrors(2).length) setStep(2);
      return focusFirstError();
    }
    save.mutate(payload());
  });

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isNew && step < 3) next();
    else submit();
  };

  const close = () => {
    if (!save.isPending) onClose();
  };

  // ---- editors ----
  const setRange = (weekday: number, index: number, patch: Partial<Range>) =>
    setWeek(current => current.map((day, d) => (d === weekday ? day.map((r, i) => (i === index ? {...r, ...patch} : r)) : day)));
  const addRange = (weekday: number) =>
    setWeek(current =>
      current.map((day, d) => {
        if (d !== weekday) return day;
        const last = day.at(-1);
        const start = last ? last.end : '09:00';
        const startMin = timeToMinutes(start) ?? 540;
        const end = startMin + 60 < 1440 ? `${String(Math.floor((startMin + 60) / 60)).padStart(2, '0')}:${String((startMin + 60) % 60).padStart(2, '0')}` : '24:00';
        return [...day, last ? {start, end} : {start: '09:00', end: '17:00'}];
      })
    );
  const removeRange = (weekday: number, index: number) =>
    setWeek(current => current.map((day, d) => (d === weekday ? day.filter((_, i) => i !== index) : day)));
  const toggleDay = (weekday: number, on: boolean) =>
    setWeek(current => current.map((day, d) => (d === weekday ? (on ? [{start: '09:00', end: '17:00'}] : []) : day)));
  /** Copy one day's ranges onto other days (the copy-to menu on each row). */
  const copyDay = (from: number, to: number[]) =>
    setWeek(current => current.map((day, d) => (to.includes(d) && d !== from ? current[from]!.map(r => ({...r})) : day)));
  const copyMenu = (from: number): MenuItem[] => [
    {label: 'Copy to weekdays (Mon–Fri)', icon: 'copy', onSelect: () => copyDay(from, [1, 2, 3, 4, 5])},
    {label: 'Copy to every day', icon: 'copy', onSelect: () => copyDay(from, [0, 1, 2, 3, 4, 5, 6])},
    'separator',
    ...WEEKDAYS.filter(w => w.day !== from).map(w => ({label: `Copy to ${w.name}`, onSelect: () => copyDay(from, [w.day])})),
  ];
  const addOverride = () => setOverrides(current => [...current, {key: nextKey(), date: '', closed: true, start: '09:00', end: '17:00'}]);

  const setOverride = (key: number, patch: Partial<Override>) =>
    setOverrides(current => current.map(o => (o.key === key ? {...o, ...patch} : o)));
  const setQuestion = (key: number, patch: Partial<Question>) =>
    setQuestions(current => current.map(q => (q.key === key ? {...q, ...patch} : q)));
  const moveQuestion = (index: number, by: -1 | 1) =>
    setQuestions(current => {
      const to = index + by;
      if (to < 0 || to >= current.length) return current;
      const copy = [...current];
      [copy[index], copy[to]] = [copy[to]!, copy[index]!];
      return copy;
    });

  const hostOptions = useMemo(() => {
    const list = (hosts.data?.users ?? []).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}));
    const current = editing?.host;
    if (current && !list.some(o => o.value === String(current.id))) list.unshift({value: String(current.id), label: current.name});
    return [{value: '', label: 'Choose a host…'}, ...list];
  }, [hosts.data, editing]);

  const oneTimePrices = (prices.data?.prices ?? []).filter(p => p.interval === 'one_time');

  // ---- sections ----
  const typeStep = (
    <RadioCards
      legend="What kind of appointment?"
      name="appointment-type"
      value={v.type as 'STANDARD' | 'MAGIC_SLOT'}
      onChange={type => form.set('type', type)}
      columns={1}
      options={[
        {
          value: 'STANDARD',
          title: (
            <span className="appt-type-option">
              <Icon name="calendar" size={18} /> Standard
            </span>
          ),
          description: 'A booking page with its own link. One-to-one or a group, free or paid.',
        },
        ...(canMagic
          ? [
              {
                value: 'MAGIC_SLOT' as const,
                title: (
                  <span className="appt-type-option">
                    <Icon name="sparkles" size={18} /> Magic Slot
                  </span>
                ),
                description: 'The same booking, embeddable on any website: inline or as a floating “Book a time” button.',
              },
            ]
          : []),
      ]}
    />
  );

  const requiredStep = (
    <>
      <fieldset className="form-section">
        <legend>The basics</legend>
        <div className="form-stack">
          <Field id="f-title" label="Title" error={err('title')} info="Guests see it on the booking page.">
            <input {...fld('title')} autoComplete="off" placeholder="Intro call" />
          </Field>
          <fieldset className="tag-picker" aria-describedby={err('tag') ? 'tag-error' : 'tag-hint'}>
            <legend>
              <span className="field-label-row">
                Colour
                <InfoTip id="tag-hint" label="About colour">
                  Marks it in the dashboard and on its booking page. Not picked: a colour is chosen for you.
                </InfoTip>
              </span>
            </legend>
            <div className="tag-swatches">
              {TAGS.map(n => (
                <label key={n} className={`tag-swatch tag-${n}`} title={TAG_NAMES[n]}>
                  <input type="radio" name="appointment-tag" value={n} checked={tag === n} onChange={() => setTag(n)} className="tag-swatch-input" />
                  <span className="tag-swatch-mark" aria-hidden="true">
                    <Icon name="check" size={14} />
                  </span>
                  <span className="visually-hidden">{TAG_NAMES[n]}</span>
                </label>
              ))}
            </div>
            {err('tag') && (
              <p className="field-error editor-error" id="tag-error" role="alert" tabIndex={-1}>
                {err('tag')}
              </p>
            )}
          </fieldset>
          <RadioCards
            legend="Duration"
            name="duration"
            value={v.duration as string}
            onChange={value => form.set('duration', value)}
            columns={3}
            options={[...DURATION_PRESETS.map(m => ({value: String(m), title: `${m} min`})), {value: 'custom', title: 'Custom'}]}
          />
          {v.duration === 'custom' ? (
            <Field id="f-durationCustom" label="Length in minutes" error={err('durationCustom')} info={`${L.durationMin.min} to ${L.durationMin.max} minutes.`}>
              <input {...fld('durationCustom')} inputMode="numeric" placeholder="90" />
            </Field>
          ) : (
            err('durationCustom') && (
              <p className="field-error" role="alert">
                {err('durationCustom')}
              </p>
            )
          )}
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>Location</legend>
        <div className="form-stack">
          <RadioCards
            legend="Where does it happen?"
            name="location-kind"
            value={v.locationKind as 'IN_PERSON' | 'ONLINE'}
            onChange={kind => form.set('locationKind', kind)}
            options={[
              {value: 'ONLINE', title: <span className="appt-type-option"><Icon name={LOCATION_ICONS.ONLINE} size={16} /> Online</span>, description: 'A meeting link, sent once the booking is confirmed.'},
              {value: 'IN_PERSON', title: <span className="appt-type-option"><Icon name={LOCATION_ICONS.IN_PERSON} size={16} /> In person</span>, description: 'An address, shown on the booking page.'},
            ]}
          />
          {v.locationKind === 'IN_PERSON' ? (
            <Field id="f-locationText" label="Address" error={err('locationText')}>
              <textarea {...fld('locationText')} rows={2} placeholder="12 Market Street, Bristol BS1 1AA" />
            </Field>
          ) : (
            <Field id="f-meetingUrl" label="Meeting link" optional error={err('meetingUrl')} info="An https:// link (Zoom, Google Meet, Teams…). Only booked guests see it.">
              <input {...fld('meetingUrl')} inputMode="url" placeholder="https://meet.example.com/your-room" />
            </Field>
          )}
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>Availability</legend>
        <div className="form-stack">
          <Field id="f-timezone" label="Time zone" error={err('timezone')} info="The weekly hours below are in this zone; guests see times in their own.">
            <Select {...fld('timezone')} options={timeZones.map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}))} />
          </Field>

          <div className="hours-editor" role="group" aria-labelledby="hours-title" aria-describedby={err('weeklyHours') ? 'hours-error' : undefined}>
            <div className="editor-head">
              <p className="editor-title" id="hours-title">
                Weekly hours
              </p>
            </div>
            <ul className="hours-days">
              {WEEKDAYS.map(({day, name}) => {
                const rangeCount = week.reduce((n, d) => n + d.length, 0);
                const ranges = week[day] ?? [];
                const on = ranges.length > 0;
                // Another range starts where the last one ends, so none fits after midnight.
                const canAdd = rangeCount < L.weeklyHours && (timeToMinutes(ranges.at(-1)?.end ?? '') ?? 0) < 1440;
                return (
                  <li key={day} className="hours-day" data-off={on ? undefined : ''}>
                    <div className="hours-toggle">
                      <Switch label={name} checked={on} onChange={value => toggleDay(day, value)} />
                    </div>
                    {on ? (
                      <div className="hours-ranges">
                        {ranges.map((range, i) => (
                          <div key={i} className="hours-range">
                            <TimeSelect id={`wh-${day}-${i}-s`} label={`${name} range ${i + 1} start`} value={range.start} onChange={start => setRange(day, i, {start})} />
                            <span className="hours-dash" aria-hidden="true">
                              –
                            </span>
                            <TimeSelect id={`wh-${day}-${i}-e`} label={`${name} range ${i + 1} end`} value={range.end} end onChange={end => setRange(day, i, {end})} />
                            {/* The first line adds and copies; each later line only removes itself. */}
                            <div className="hours-tools">
                              {i === 0 ? (
                                <>
                                  <IconButton icon="plus" size="sm" label={`Add another range on ${name}`} disabled={!canAdd} onClick={() => addRange(day)} />
                                  <Menu icon="copy" label={`Copy ${name}'s hours to other days`} items={copyMenu(day)} />
                                </>
                              ) : (
                                <IconButton icon="trash" size="sm" label={`Remove ${name} range ${i + 1}`} onClick={() => removeRange(day, i)} />
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <span className="hours-off">Unavailable</span>
                    )}
                  </li>
                );
              })}
            </ul>
            {err('weeklyHours') ? (
              <p className="field-error editor-error" id="hours-error" role="alert" tabIndex={-1}>
                {err('weeklyHours')}
              </p>
            ) : (
              week.every(day => !day.length) && (
                <p className="field-hint">No weekly hours: only the dates you add below can be booked.</p>
              )
            )}
          </div>

          <div className="overrides-editor" role="group" aria-labelledby="overrides-title" aria-describedby="overrides-hint">
            <div className="editor-head">
              <div className="field-label-row">
                <p className="editor-title" id="overrides-title">
                  Date-specific hours
                </p>
                <InfoTip id="overrides-hint" label="About date-specific hours">
                  Close a holiday, or open different hours on one date.
                </InfoTip>
              </div>
              <Button variant="secondary" size="sm" icon="plus" disabled={overrides.length >= L.dateOverrides} onClick={addOverride}>
                Add date
              </Button>
            </div>
            {overrides.length > 0 && (
              <ul className="overrides-list">
                {overrides.map((o, i) => (
                  <li key={o.key} className="override-row">
                    <div className="field override-date">
                      <label className="visually-hidden" htmlFor={`ov-${o.key}-d`}>
                        Date change {i + 1}: date
                      </label>
                      <input id={`ov-${o.key}-d`} type="date" value={o.date} onChange={e => setOverride(o.key, {date: e.target.value})} />
                    </div>
                    <div className="override-hours">
                      {o.closed ? (
                        <span className="hours-off">Unavailable</span>
                      ) : (
                        <div className="hours-range">
                          <TimeSelect id={`ov-${o.key}-s`} label={`Date change ${i + 1}: start`} value={o.start} onChange={start => setOverride(o.key, {start})} />
                          <span className="hours-dash" aria-hidden="true">
                            –
                          </span>
                          <TimeSelect id={`ov-${o.key}-e`} label={`Date change ${i + 1}: end`} value={o.end} end onChange={end => setOverride(o.key, {end})} />
                        </div>
                      )}
                      <Checkbox label="Closed all day" checked={o.closed} onChange={closed => setOverride(o.key, {closed})} />
                    </div>
                    <IconButton icon="x" size="sm" label={`Remove date change ${i + 1}`} onClick={() => setOverrides(current => current.filter(x => x.key !== o.key))} />
                  </li>
                ))}
              </ul>
            )}
            {err('dateOverrides') && (
              <p className="field-error editor-error" role="alert" tabIndex={-1}>
                {err('dateOverrides')}
              </p>
            )}
          </div>

          <div className="form-grid">
            <Field id="f-slotStepMin" label="Time-slot interval" error={err('slotStepMin')} info="How far apart the start times are, like 9:00, 9:30, 10:00.">
              <Select
                {...fld('slotStepMin')}
                options={[
                  {value: '', label: `Use meeting length (${durationMin > 0 ? `${durationMin} min` : 'default'})`},
                  ...SLOT_STEPS.map(m => ({value: String(m), label: `${m} minutes`})),
                  ...(v.slotStepMin && !SLOT_STEPS.includes(Number(v.slotStepMin)) ? [{value: String(v.slotStepMin), label: `${v.slotStepMin} minutes`}] : []),
                ]}
              />
            </Field>
            <Field id="f-bookingWindowDays" label="Booking window (days)" error={err('bookingWindowDays')} info="How far ahead people can book.">
              <input {...fld('bookingWindowDays')} inputMode="numeric" />
            </Field>
            <div className="field" data-invalid={err('minNotice') ? '' : undefined}>
              <div className="field-label-row">
                <label htmlFor="f-minNotice">Minimum notice</label>
                <InfoTip id="f-minNotice-hint" label="About minimum notice">
                  No bookings closer to now than this.
                </InfoTip>
              </div>
              <div className="input-with-unit">
                <input {...fld('minNotice')} inputMode="numeric" aria-invalid={err('minNotice') ? true : undefined} aria-describedby={err('minNotice') ? 'f-minNotice-error' : 'f-minNotice-hint'} />
                <Select
                  aria-label="Minimum notice unit"
                  value={String(v.minNoticeUnit)}
                  onChange={e => form.set('minNoticeUnit', e.target.value)}
                  options={[
                    {value: 'min', label: 'minutes'},
                    {value: 'h', label: 'hours'},
                    {value: 'd', label: 'days'},
                  ]}
                />
              </div>
              {err('minNotice') && (
                <p className="field-error" id="f-minNotice-error" role="alert">
                  {err('minNotice')}
                </p>
              )}
            </div>
          </div>
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>Host</legend>
        {canPickHost ? (
          <Field id="f-hostId" label="Who hosts it" error={err('hostId')} info="Their other bookings block these times too." hint={hosts.error ? 'The list of people could not load; you host it.' : undefined}>
            <Select {...fld('hostId')} options={hostOptions} disabled={hosts.isPending} />
          </Field>
        ) : (
          <p className="muted">{editing?.host && editing.host.id !== viewerId ? `Hosted by ${editing.host.name}.` : 'You host it.'}</p>
        )}
      </fieldset>
    </>
  );

  const optionalStep = (
    <>
      <fieldset className="form-section">
        <legend>Description and link</legend>
        <div className="form-stack">
          <Field id="f-description" label="Description" optional error={err('description')} info="What guests should know before they book.">
            <textarea {...fld('description')} rows={4} />
          </Field>
          <Field id="f-slug" label="Booking link" optional error={err('slug')} info={`Letters, digits and dashes: /book/${String(v.slug).trim() || 'intro-call'}/. Empty: made from the title.`}>
            <input {...fld('slug')} autoComplete="off" placeholder="intro-call" />
          </Field>
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>Buffers</legend>
        <div className="form-grid">
          <Field id="f-bufferBeforeMin" label="Before (minutes)" error={err('bufferBeforeMin')}>
            <input {...fld('bufferBeforeMin')} inputMode="numeric" />
          </Field>
          <Field id="f-bufferAfterMin" label="After (minutes)" error={err('bufferAfterMin')}>
            <input {...fld('bufferAfterMin')} inputMode="numeric" />
          </Field>
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>
          <span className="field-label-row">
            Meeting limits
            <InfoTip id="limits-hint" label="About meeting limits">
              The most meetings of this appointment people can book, counted in its time zone (weeks run Monday to Sunday). A group slot counts as one meeting. Leave a field empty for no limit. Your own limits across all your appointments are under Appointments, Meeting limits.
            </InfoTip>
          </span>
        </legend>
        <div className="form-grid">
          <Field id="f-maxPerDay" label="A day" optional error={err('maxPerDay')}>
            <input {...fld('maxPerDay')} inputMode="numeric" placeholder="No limit" />
          </Field>
          <Field id="f-maxPerWeek" label="A week" optional error={err('maxPerWeek')}>
            <input {...fld('maxPerWeek')} inputMode="numeric" placeholder="No limit" />
          </Field>
          <Field id="f-maxPerMonth" label="A month" optional error={err('maxPerMonth')}>
            <input {...fld('maxPerMonth')} inputMode="numeric" placeholder="No limit" />
          </Field>
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>
          <span className="field-label-row">
            Invitee questions
            <InfoTip id="questions-hint" label="About invitee questions">
              Guests always give their name and email. Add anything else you need, in order.
            </InfoTip>
          </span>
        </legend>
        <ol className="questions-list">
          {questions.map((q, i) => (
            <li key={q.key} className="question-row">
              <div className="question-head">
                <span className="question-number num">{i + 1}</span>
                <div className="question-actions">
                  <IconButton icon="arrow-up" size="sm" label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => moveQuestion(i, -1)} />
                  <IconButton icon="arrow-down" size="sm" label={`Move question ${i + 1} down`} disabled={i === questions.length - 1} onClick={() => moveQuestion(i, 1)} />
                  <IconButton icon="trash" size="sm" label={`Remove question ${i + 1}`} onClick={() => setQuestions(current => current.filter(x => x.key !== q.key))} />
                </div>
              </div>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor={`q-${q.key}-label`}>Question</label>
                  <input id={`q-${q.key}-label`} value={q.label} maxLength={L.questionLabel + 20} onChange={e => setQuestion(q.key, {label: e.target.value})} placeholder="What would you like to talk about?" />
                </div>
                <div className="field">
                  <label htmlFor={`q-${q.key}-kind`}>Answer</label>
                  <Select
                    id={`q-${q.key}-kind`}
                    value={q.kind}
                    onChange={e => setQuestion(q.key, {kind: e.target.value as QuestionKind})}
                    options={QUESTION_KINDS.map(kind => ({value: kind, label: QUESTION_KIND_LABELS[kind]}))}
                  />
                </div>
              </div>
              {QUESTION_KIND_HINTS[q.kind] && <p className="field-hint">{QUESTION_KIND_HINTS[q.kind]}</p>}
              {isChoiceKind(q.kind) && (
                <div className="field">
                  <div className="field-label-row">
                    <label htmlFor={`q-${q.key}-options`}>Choices</label>
                    <InfoTip id={`q-${q.key}-options-hint`} label="About choices">
                      One per line, 2 to {L.questionOptions}.
                    </InfoTip>
                  </div>
                  <textarea id={`q-${q.key}-options`} rows={3} value={q.options} onChange={e => setQuestion(q.key, {options: e.target.value})} placeholder={'Morning\nAfternoon'} aria-describedby={`q-${q.key}-options-hint`} />
                </div>
              )}
              <Checkbox label="Required" checked={q.required} onChange={required => setQuestion(q.key, {required})} />
            </li>
          ))}
        </ol>
        {err('questions') && (
          <p className="field-error editor-error" role="alert" tabIndex={-1}>
            {err('questions')}
          </p>
        )}
        <div>
          <Button
            variant="secondary"
            size="sm"
            icon="plus"
            disabled={questions.length >= L.questions}
            onClick={() => setQuestions(current => [...current, {key: nextKey(), label: '', kind: 'text', required: false, options: ''}])}>
            Add a question
          </Button>
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>Group slots</legend>
        <div className="form-stack">
          <Checkbox label="Several people can book the same time" description="A class, a workshop, a group call." checked={Boolean(v.group)} onChange={on => form.set('group', on)} />
          {v.group && (
            <Field id="f-capacity" label="Seats per time" error={err('capacity')}>
              <input {...fld('capacity')} inputMode="numeric" />
            </Field>
          )}
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>
          <span className="field-label-row">
            Payment
            {!prices.isPending && !prices.error && oneTimePrices.length > 0 && (
              <InfoTip id="prices-hint" label="About payment">
                None ticked: free. Guests pick one of the ticked prices when they book.
              </InfoTip>
            )}
          </span>
        </legend>
        {prices.isPending ? (
          <LoadingBlock rows={1} />
        ) : prices.error ? (
          <Notice tone="warning" title="Prices could not load">
            {priceKeys.length ? `It keeps its ${priceKeys.length} price${priceKeys.length === 1 ? '' : 's'}. ` : 'It stays free. '}
            {prices.error.message}
          </Notice>
        ) : oneTimePrices.length === 0 ? (
          <p className="field-hint">Free. Add a one-time price to the site's payments catalogue to charge for it.</p>
        ) : (
          <div className="form-stack">
            {oneTimePrices.map(price => (
              <Checkbox
                key={price.key}
                label={`${price.name} · ${formatMoney(price.amountCents, price.currency)}`}
                checked={priceKeys.includes(price.key)}
                disabled={!priceKeys.includes(price.key) && priceKeys.length >= L.priceKeys}
                onChange={on => setPriceKeys(current => (on ? [...current, price.key] : current.filter(k => k !== price.key)))}
              />
            ))}
          </div>
        )}
        {err('priceKeys') && (
          <p className="field-error editor-error" role="alert" tabIndex={-1}>
            {err('priceKeys')}
          </p>
        )}
      </fieldset>

      <fieldset className="form-section">
        <legend>Notifications</legend>
        <div className="form-stack">
          <Checkbox label="Email the guest when a booking is cancelled" checked={Boolean(v.notifyCancelled)} onChange={on => form.set('notifyCancelled', on)} />
          <Checkbox label="Email the guest when marked as a no-show" checked={Boolean(v.notifyNoShow)} onChange={on => form.set('notifyNoShow', on)} />
          <Checkbox label="Send the guest a reminder" checked={Boolean(v.reminder)} onChange={on => form.set('reminder', on)} />
          {v.reminder && (
            <Field id="f-reminderMin" label="Minutes before the start" error={err('reminderMin')}>
              <input {...fld('reminderMin')} inputMode="numeric" />
            </Field>
          )}
          <Checkbox label="Remind the host too" description="At the same time as the guest's reminder." checked={Boolean(v.hostReminders)} onChange={on => form.set('hostReminders', on)} />
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>After booking</legend>
        <Field id="f-confirmationRedirectUrl" label="Redirect to" optional error={err('confirmationRedirectUrl')} info="An https:// page guests go to after booking, instead of the confirmation.">
          <input {...fld('confirmationRedirectUrl')} inputMode="url" placeholder="https://example.com/thanks" />
        </Field>
      </fieldset>
    </>
  );

  const steps = canMagic && isNew ? ['Type', 'Essentials', 'Extras'] : ['Essentials', 'Extras'];
  const stepIndex = canMagic && isNew ? step - 1 : step - 2;
  const saveFailed = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);

  const footer = isNew ? (
    <>
      {step > (canMagic ? 1 : 2) ? (
        <Button variant="secondary" icon="arrow-left" onClick={() => setStep(s => (s - 1) as 1 | 2 | 3)} disabled={save.isPending}>
          Back
        </Button>
      ) : (
        <Button variant="secondary" onClick={close} disabled={save.isPending}>
          Cancel
        </Button>
      )}
      {step < 3 ? (
        <Button type="submit" iconEnd="arrow-right">
          Next
        </Button>
      ) : (
        <>
          <Button variant="ghost" type="submit" onClick={() => setSaveAs('DRAFT')} pending={save.isPending && saveAs === 'DRAFT'} pendingLabel="Saving…" disabled={save.isPending}>
            Save as draft
          </Button>
          <Button type="submit" onClick={() => setSaveAs('LIVE')} pending={save.isPending && saveAs === 'LIVE'} pendingLabel="Publishing…" disabled={save.isPending}>
            Save and go live
          </Button>
        </>
      )}
    </>
  ) : (
    <>
      <Button variant="secondary" onClick={close} disabled={save.isPending}>
        Cancel
      </Button>
      <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={loading || Boolean(loadError)}>
        Save changes
      </Button>
    </>
  );

  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      title={isNew ? 'New appointment' : 'Edit appointment'}
      description={
        isNew
          ? 'Three short steps. Saving it publishes the booking page.'
          : editing?.status === 'LIVE'
            ? 'It is live: changes show on the booking page at once.'
            : 'It is a draft: nobody can book it yet.'
      }
      onSubmit={onSubmit}
      footer={footer}>
      <div className="appt-form" ref={bodyRef}>
        {loadError ? (
          <ErrorNote error={loadError} />
        ) : loading ? (
          <LoadingBlock rows={5} />
        ) : (
          <>
            {isNew && (
              <ol className="wizard-steps" aria-label="Steps">
                {steps.map((label, i) => (
                  <li key={label} className="wizard-step" aria-current={i === stepIndex ? 'step' : undefined} data-done={i < stepIndex ? '' : undefined}>
                    <span className="wizard-step-mark num">{i < stepIndex ? <Icon name="check" size={14} /> : i + 1}</span>
                    {label}
                  </li>
                ))}
              </ol>
            )}
            <div className="form-stack">
              {isNew && step === 1 && typeStep}
              {(!isNew || step === 2) && requiredStep}
              {(!isNew || step === 3) && optionalStep}
              {saveFailed && <ErrorNote error={save.error!} />}
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}
