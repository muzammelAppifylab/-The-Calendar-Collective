import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {useEffect, useMemo, useRef, useState} from 'react';

import {
  type AppointmentAdmin,
  type Assignment,
  type BookingLayout,
  type RecordingFor,
  BOOKING_LIMITS as L,
  cutoffText,
  DURATION_PRESETS,
  type EmailRule,
  isChoiceKind,
  isRotating,
  LOCATION_HAS_VALUE,
  LOCATION_KINDS,
  type LocationKind,
  normalizePhone,
  type PlaceChange,
  QUESTION_KINDS,
  type QuestionKind,
  SLUG_RE,
  MOVE_PAST_DAYS,
  durationText,
} from '../../lib/booking';
import type {ApprovalRule} from '../../lib/approval';
import {answersOf, CALENDAR_TAGS, calendarWords, isAskable, parseDomains} from '../../lib/booking-page';
import type {ComboChoice} from '../../lib/combos';
import {parsePin, pinInDoubt, pinText} from '../../lib/map-pin';
import {sameMembers} from '../../lib/members';
import {isPriced, keepOffered, type LengthPrice, type PayWhere} from '../../lib/prices';
import {ApiError} from '../api';
import {BannerPicker} from '../banner-picker';
import {AddPrice} from '../add-price';
import {type AppointmentPayload, bookingApi} from '../booking-api';
import {ASSIGNMENT_LABELS, formatMoney, LOCATION_ICONS, PLACE_CHOICES, TAG_NAMES, type TagN, tagOf, TAGS} from '../booking-shared';
import {
  checkOverrides,
  checkWeek,
  clockLabel,
  DEFAULT_WEEK,
  HoursEditor,
  nextKey,
  type Override,
  overridesOf,
  overridesPayload,
  type Range,
  timeZones,
  weekOf,
  weeklyPayload,
} from '../hours-editor';
import {checkExtras, type Extra, ExtraHoursEditor, extrasOf, extrasPayload, LimitInputs, LIMIT_KEYS, LIMIT_RULES, LIMITS_EMPTY, limitsPayload, limitValuesOf} from '../hours-extras';
import {TAG_LIMITS} from '../../lib/host-tags';
import {type ManagedPart, withoutLocked} from '../../lib/managed';
import {choiceKey, keepChoices, type OwnTexts} from '../../lib/own-texts';
import {slugify} from '../../lib/slug';
import {checkPool, PoolEditor, poolPayload, type PoolRow, poolRows} from '../pool-editor';
import {appointmentQuery, browserTimeZone, meetingsReadyQuery, combosQuery, pricesQuery, scheduleQuery, schedulesQuery, videoRoomQuery, waitingServicesQuery} from '../queries';
import {weekendNeeds} from '../../lib/booking-window';
import {matchQuery} from '../tag-api';
import {useHostChoices} from '../team-api';
import {Locked} from './locked';
import {OtherLanguages} from './other-languages';
import {RESUME_HINT, tomorrow} from './pause-dialog';
import {PinField} from './pin-field';
import {ServiceTeam} from './service-team';
import {useMe} from '../shared';
import {LengthPrices} from './length-prices';
import {MembersField, membersPayload, membersProblem, membersSummary, type MembersValue, membersValue, NO_MEMBERS} from './members-field';
import {ComboField, combosOf, notTogether, RepeatField} from '../together-editor';
import {
  Button,
  Checkbox,
  Drawer,
  ErrorNote,
  Field,
  FormattedTextarea,
  FormGroup,
  Icon,
  IconButton,
  InfoTip,
  LoadingBlock,
  Notice,
  NotNewest,
  RadioCards,
  ReadOnlyBadge,
  ReadOnlyFields,
  rules,
  Select,
  useConfirm,
  useForm,
  useLeaveGuard,
  useToast,
} from '../ui';

/**
 * The create / edit drawer for an appointment. Create is a wizard:
 *   1. what is required (title, duration, location, availability, host),
 *   2. the extras: closed groups, each saying in one line what it does now; Save publishes it (LIVE) or keeps it a
 *      draft. Every extra starts off, or as most services want it.
 * Edit shows both together in the same drawer.
 *
 * Every rule mirrors `parseAppointment` in `src/server/routes/appointments.ts`
 * (limits from `BOOKING_LIMITS`); the server checks again and its field errors
 * land on the same fields.
 */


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

/** What the client sees, under the kind picker. */
const QUESTION_KIND_HINTS: Partial<Record<QuestionKind, string>> = {
  select: 'A dropdown list; the client picks one.',
  radio: 'Every choice shown in a list; the client picks one.',
  checkboxes: 'Every choice shown with a tick box; the client picks as many as apply.',
  checkbox: 'One tick box with the question as its label. Required = the client must tick it.',
};

/** `id`: the saved question's (kept on save, so answers and open booking pages keep pointing at it); none = new. */
/** `showIf`: asked only after an earlier question (its `key`) has this answer. */
/** `texts`: the question and its choices in other languages. */
export type Question = {key: number; id?: number; label: string; kind: QuestionKind; required: boolean; options: string; showIf: {key: number; answer: string} | null; texts?: OwnTexts};
/** A row of the locations editor: `value` is the address, the host's number or link (unused for the others). */
/** No `kind` yet: a new service where our own rooms can't open. */
/** `pin`: the address's pin as typed or pasted ('' = none). `pinFor`: the address it was given for (`pinInDoubt`). */
type Place = {key: number; kind: LocationKind | ''; value: string; pin: string; pinFor: string};

/** Under each kind in the locations editor. */
const LOCATION_HINTS: Record<LocationKind, string> = {
  PLATFORM_MEETING: 'A meeting room on this site, made for each booking; clients join from their confirmation email.',
  LINK: 'Your own https link (Zoom, Google Meet, Teams…). Only clients who booked see it.',
  PHONE_INVITEE: 'Clients give their number when they book, and you call them. Only you and your team see it.',
  PHONE_HOST: 'Clients get this number once they have booked, and call you.',
  IN_PERSON: 'Shown on the booking page, unless you keep it for people who booked (below).',
};
const VALUE_LABELS: Partial<Record<LocationKind, string>> = {IN_PERSON: 'Address', PHONE_HOST: 'Your phone number', LINK: 'Meeting link'};
const VALUE_PLACEHOLDERS: Partial<Record<LocationKind, string>> = {
  IN_PERSON: '12 Market Street, Bristol BS1 1AA',
  PHONE_HOST: '+44 20 7946 0000',
  LINK: 'https://meet.example.com/your-room',
};

/** Durations offered next to the default ("Also offer"); any other one saved before shows too. */
const EXTRA_DURATIONS = [15, 30, 45, 60, 90, 120] as const;

const pinPayload = (text: string) => {
  const read = text.trim() ? parsePin(text) : null;
  return read && 'pin' in read ? {pin: read.pin} : {};
};

/** What is wrong with one location, and in which of its fields. */
function placeProblem(p: Place): {field: 'kind' | 'value' | 'pin'; message: string} | null {
  if (!p.kind) return {field: 'kind', message: 'Choose where it happens.'};
  const value = p.value.trim();
  if (p.kind === 'IN_PERSON' && (!value || value.length > L.locationText)) {
    return {field: 'value', message: `Add the address for an in-person location (at most ${L.locationText} characters).`};
  }
  if (p.kind === 'IN_PERSON' && p.pin.trim() && 'problem' in parsePin(p.pin)) return {field: 'pin', message: 'Check the map pin, or leave it empty.'};
  if (p.kind === 'IN_PERSON' && pinInDoubt(p)) return {field: 'pin', message: 'The address changed: remove its map pin, or keep it.'};
  if (p.kind === 'PHONE_HOST' && !normalizePhone(value)) return {field: 'value', message: 'Add the number to call with its country code, like +44 20 7946 0000.'};
  if (p.kind === 'LINK' && (value.length > L.url || httpsUrl('x')(value) !== null || !value)) return {field: 'value', message: 'The meeting link must be an https:// link.'};
  return null;
}

/** The same checks as `parseLocations` on the server. */
function checkPlaces(list: Place[]): string | null {
  if (list.length < 1 || list.length > L.locations) return `Add 1 to ${L.locations} locations.`;
  for (const p of list) {
    const problem = placeProblem(p);
    if (problem) return problem.message;
  }
  const keys = list.map(p => `${p.kind}|${p.kind && LOCATION_HAS_VALUE.has(p.kind) ? (p.kind === 'PHONE_HOST' ? normalizePhone(p.value) : p.value.trim()) : ''}`);
  if (new Set(keys).size !== keys.length) return 'Add each location once.';
  return null;
}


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
  title: '',
  slug: '',
  duration: '30',
  durationCustom: '',
  timezone: 'UTC',
  /** `DAYS` or `WEEKDAYS` ahead of today, or between two `DATES`. */
  windowKind: 'DAYS',
  bookingFrom: '',
  bookingUntil: '',
  lockTimezone: false,
  policyText: '',
  paused: false,
  pausedText: '',
  pausedUntil: '',
  emailRule: 'ANY',
  emailDomains: '',
  hideAddress: false,
  recordMeeting: false,
  recordingFor: 'STAFF',
  roomPeople: '',
  calendarTitle: '',
  calendarText: '',
  replyTo: '',
  redirectDetails: false,
  requireAccount: false,
  approval: 'OFF',
  approvalNoticeMin: String(L.approvalNoticeMin.default),
  approveThenPay: false,
  payWithinHours: '24',
  /** '0' = one time only. */
  offerTimes: '0',
  holdMin: '0',
  waitMin: '0',
  connectNow: false,
  payWhere: 'ONLINE',
  bookingLayout: 'MONTH',
  bookingWindowDays: String(L.bookingWindowDays.default),
  slotStepMin: '',
  minNotice: '4',
  minNoticeUnit: 'h',
  hostId: '',
  teamId: '',
  description: '',
  bufferBeforeMin: '0',
  bufferAfterMin: '0',
  group: false,
  capacity: '8',
  notifyCancelled: true,
  notifyNoShow: true,
  /** Step 2.5: guests on by default (as Calendly). */
  allowGuests: true,
  allowRepeat: false,
  maxUpcoming: '',
  allowCancel: true,
  allowMove: true,
  movePastDays: '0',
  /** Minutes. */
  cutoff: String(L.changeCutoffMin),
  reminder: true,
  reminderMin: '60',
  hostReminders: false,
  confirmationRedirectUrl: '',
  ...LIMITS_EMPTY,
  startTimes: 'STEP',
  visibility: 'PUBLIC',
  position: '0',
  assignment: 'SINGLE',
  rrMode: 'AVAILABILITY',
  /** '' = every host joins. */
  chooseMin: '',
  chooseMax: '',
  /** '' = one booking at a time. */
  seriesMax: '',
  /** The ids of the services it can be combined with: '3,8'. */
  combos: '',
};
type Values = typeof EMPTY;

const ASSIGNMENT_OPTIONS = [
  {value: 'SINGLE', label: 'One host'},
  {value: 'ROUND_ROBIN', label: 'Round robin: the next free host from a pool'},
  {value: 'COLLECTIVE', label: 'Collective: every host in the pool together'},
  {value: 'FIXED_ROTATING', label: 'Fixed and round robin: the same host every time, and the next free one'},
];

/** Stands for "how far ahead": `err` says it in days or weekdays, whichever is chosen. */
const AHEAD = 'ahead';

const RULES = {
  title: [rules.required('Enter a title, like “Intro call”.'), rules.maxLength(L.title, `A title needs 1 to ${L.title} characters.`)],
  slug: [
    rules.maxLength(L.slug),
    rules.pattern(SLUG_RE, 'Use lower-case letters, digits and dashes, like intro-call.'),
  ],
  durationCustom: [intIn(L.durationMin.min, L.durationMin.max, `Choose a duration from ${L.durationMin.min} to ${L.durationMin.max} minutes.`)],
  bookingWindowDays: [
    // Said in the kind chosen, days or weekdays, by `err`.
    rules.required(AHEAD),
    intIn(L.bookingWindowDays.min, L.bookingWindowDays.max, AHEAD),
  ],
  minNotice: [rules.required('Enter the minimum notice (0 for none).'), rules.wholeNumber('Use a whole number, like 4.')],
  description: [rules.maxLength(L.description, `A description needs at most ${L.description} characters.`)],
  bufferBeforeMin: [rules.required('Enter 0 for no gap.'), intIn(L.bufferMin.min, L.bufferMin.max, `A gap is 0 to ${L.bufferMin.max} minutes.`)],
  bufferAfterMin: [rules.required('Enter 0 for no gap.'), intIn(L.bufferMin.min, L.bufferMin.max, `A gap is 0 to ${L.bufferMin.max} minutes.`)],
  capacity: [intIn(L.capacity.min + 1, L.capacity.max, `A group has ${L.capacity.min + 1} to ${L.capacity.max} seats per time.`)],
  reminderMin: [intIn(L.reminderMin.min, L.reminderMin.max, `A reminder goes ${L.reminderMin.min} to ${L.reminderMin.max} minutes before.`)],
  confirmationRedirectUrl: [rules.maxLength(L.url), httpsUrl('Your thank-you page must be an https:// link.')],
  ...LIMIT_RULES,
  policyText: [rules.maxLength(L.policyText)],
  pausedText: [rules.maxLength(L.pausedText)],
  calendarTitle: [rules.maxLength(L.calendarTitle)],
  calendarText: [rules.maxLength(L.calendarText)],
  replyTo: [rules.email(), rules.maxLength(254)],
  position: [rules.required('Enter 0 to put it first.'), intIn(L.position.min, L.position.max, `Choose a place from ${L.position.min} to ${L.position.max}.`)],
};

const APPROVAL_OPTIONS: {value: ApprovalRule; label: string}[] = [
  {value: 'OFF', label: 'Never: it is booked at once'},
  {value: 'ALWAYS', label: 'Every booking'},
  {value: 'SHORT_NOTICE', label: 'Only when it starts soon'},
  {value: 'FREE_EMAIL', label: 'Only with a free email address (Gmail, Yahoo…)'},
];
/** Choices in a list, with the saved one when it is another. */
const withSaved = (list: readonly number[], saved: string) => (list.includes(Number(saved)) ? list : [...list, Number(saved)].sort((a, b) => a - b));
const SOON_MINUTES = [120, 240, 720, 1440, 2880, 4320, 10080] as const;
/** How many upcoming bookings one client may have (`maxUpcoming`). */
const MAX_UPCOMING = [2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 50];
const PAY_WHERE_OPTIONS: {value: PayWhere; label: string}[] = [
  {value: 'ONLINE', label: 'Online, when they book'},
  {value: 'LOCATION', label: 'At the location'},
  {value: 'CHOICE', label: 'The client chooses'},
];
const HOLD_MINUTES = [0, 5, 10, 15] as const;
const OFFER_TIMES = [0, 3, 5] as const;
/** How long before the start changes close. */
const CUTOFF_MINUTES = [0, 60, 120, 240, 720, 1440, 2880] as const;

/** Fields on step 2 (create): a server error on one of them sends the wizard back there. */
const STEP2_FIELDS = new Set([
  'title',
  'tag',
  'durationCustom',
  'durationOptions',
  'locations',
  'timezone',
  'hideAddress',
  'recordMeeting',
  'recordingFor',
  'roomPeople',
  'hostId',
  'teamId',
  'assignment',
  'hosts',
  'rrMode',
  'chooseMin',
  'chooseMax',
  'scheduleId',
  'weeklyHours',
  'dateOverrides',
  'extraHours',
]);
/** The lists of the form, which are not among its `Values`: each says its own error. */
const LISTS = ['weeklyHours', 'dateOverrides', 'extraHours', 'questions', 'priceKeys', 'members', 'lengthPrices', 'tag', 'scheduleId', 'hosts', 'locations', 'durationOptions', 'banner'];
/** Server field → form field. */
const SERVER_FIELD: Record<string, string> = {groupId: 'teamId', bannerFileId: 'banner', durationMin: 'durationCustom', minNoticeMin: 'minNotice', cancelCutoffMin: 'cutoff'};
/** The form has a place where this error of the server shows. */
const hasPlace = (key: string) => key === 'texts' || key.startsWith('texts.') || LISTS.includes(SERVER_FIELD[key] ?? key) || (SERVER_FIELD[key] ?? key) in EMPTY;




export const optionsOf = (q: Question) =>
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
    if (q.showIf) {
      const at = list.indexOf(q);
      const parent = list.findIndex(x => x.key === q.showIf!.key);
      if (parent > at) return `Question ${at + 1} follows question ${parent + 1}, so it must come after it.`;
      if (parent < 0 || !answersOf({kind: list[parent]!.kind, options: optionsOf(list[parent]!)}).includes(q.showIf.answer)) {
        return `Question ${at + 1} follows an answer that is no longer there. Choose it again.`;
      }
    }
  }
  return null;
}



/** "Start times every": how far apart the start times are; '' = the meeting's length. */
const SLOT_STEPS = [5, 10, 15, 20, 30, 45, 60, 75, 90, 105, 120];

function noticeOf(minutes: number): {minNotice: string; minNoticeUnit: NoticeUnit} {
  if (minutes && minutes % 1440 === 0) return {minNotice: String(minutes / 1440), minNoticeUnit: 'd'};
  if (minutes && minutes % 60 === 0) return {minNotice: String(minutes / 60), minNoticeUnit: 'h'};
  return {minNotice: String(minutes), minNoticeUnit: 'min'};
}

/** The drawer's state from a saved appointment. */
function fromAppointment(a: AppointmentAdmin) {
  const preset = (DURATION_PRESETS as readonly number[]).includes(a.durationMin);
  const questionKeys = a.questions.map(() => nextKey());
  return {
    values: {
      ...EMPTY,
      title: a.title,
      slug: a.slug,
      duration: preset ? String(a.durationMin) : 'custom',
      durationCustom: preset ? '' : String(a.durationMin),
      timezone: a.timezone,
      bookingWindowDays: String(a.bookingWindowDays),
      windowKind: a.bookingFrom ? 'DATES' : a.windowWeekdays ? 'WEEKDAYS' : 'DAYS',
      bookingFrom: a.bookingFrom ?? '',
      bookingUntil: a.bookingUntil ?? '',
      lockTimezone: a.lockTimezone,
      policyText: a.policyText,
      paused: a.paused,
      pausedText: a.pausedText,
      pausedUntil: a.pausedUntil ?? '',
      emailRule: a.emailRule,
      emailDomains: a.emailDomains.join('\n'),
      hideAddress: a.hideAddress,
      recordMeeting: a.recordMeeting,
      recordingFor: a.recordingFor,
      roomPeople: a.roomPeople === null ? '' : String(a.roomPeople),
      calendarTitle: a.calendarTitle,
      calendarText: a.calendarText,
      replyTo: a.replyTo ?? '',
      redirectDetails: a.redirectDetails,
      requireAccount: a.requireAccount,
      approval: a.approval,
      approvalNoticeMin: String(a.approvalNoticeMin),
      approveThenPay: a.approveThenPay,
      payWithinHours: String(a.payWithinHours),
      offerTimes: String(a.offerTimes),
      holdMin: String(a.holdMin),
      waitMin: String(a.waitMin),
      connectNow: a.connectNow,
      payWhere: a.payWhere,
      bookingLayout: a.bookingLayout,
      slotStepMin: a.slotStepMin === null ? '' : String(a.slotStepMin),
      ...noticeOf(a.minNoticeMin),
      hostId: a.host ? String(a.host.id) : '',
      teamId: a.group ? String(a.group.id) : '',
      description: a.description,
      bufferBeforeMin: String(a.bufferBeforeMin),
      bufferAfterMin: String(a.bufferAfterMin),
      group: a.capacity > 1,
      capacity: a.capacity > 1 ? String(a.capacity) : '8',
      notifyCancelled: a.notifyCancelled,
      notifyNoShow: a.notifyNoShow,
      allowGuests: a.allowGuests,
      allowRepeat: a.allowRepeat,
      maxUpcoming: a.maxUpcoming === null ? '' : String(a.maxUpcoming),
      allowCancel: a.allowCancel,
      allowMove: a.allowMove,
      movePastDays: String(a.movePastDays),
      cutoff: String(a.cancelCutoffMin ?? L.changeCutoffMin),
      // Its reminders are automations once it exists (the Emails screen); the form keeps defaults.
      reminder: true,
      reminderMin: '60',
      hostReminders: false,
      confirmationRedirectUrl: a.confirmationRedirectUrl ?? '',
      ...limitValuesOf(a),
      startTimes: a.startTimes,
      visibility: a.visibility,
      position: String(a.position),
      assignment: a.assignment,
      rrMode: a.rrMode,
      chooseMin: a.chooseMin ? String(a.chooseMin) : '',
      chooseMax: a.chooseMax ? String(a.chooseMax) : '',
      seriesMax: a.seriesMax ? String(a.seriesMax) : '',
      combos: a.combos.join(),
    } satisfies Values,
    pool: poolRows(a),
    week: weekOf(a.weeklyHours),
    overrides: overridesOf(a.dateOverrides),
    extras: extrasOf(a.extraHours),
    scheduleId: a.scheduleId === null ? '' : String(a.scheduleId),
    questions: a.questions.map(
      (q, i): Question => ({
        key: questionKeys[i]!,
        id: q.id,
        label: q.label,
        kind: q.kind,
        required: q.required,
        options: q.options.join('\n'),
        showIf: q.showIf && questionKeys[q.showIf.position] !== undefined ? {key: questionKeys[q.showIf.position]!, answer: q.showIf.answer} : null,
        texts: q.texts,
      })
    ),
    texts: a.texts,
    banner: a.banner,
    priceKeys: a.priceKeys,
    members: membersValue(a.members),
    lengthPrices: a.lengthPrices,
    places: a.locations.map((l): Place => ({key: nextKey(), kind: l.kind, value: l.value ?? '', pin: l.pin ? pinText(l.pin) : '', pinFor: l.value ?? ''})),
    extraDurations: a.durationOptions.slice(1),
  };
}

/** "Ask this": always, or only after an earlier question got one of its answers. Nothing when no earlier one can be followed. */
function FollowOn({questions, index, onChange}: {questions: Question[]; index: number; onChange: (showIf: Question['showIf']) => void}) {
  const q = questions[index]!;
  const answers = (x: Question) => answersOf({kind: x.kind, options: optionsOf(x)});
  const parents = questions.slice(0, index).filter(x => isAskable(x.kind) && x.label.trim() && answers(x).length);
  if (!parents.length && !q.showIf) return null;
  const parent = parents.find(x => x.key === q.showIf?.key);
  const nameOf = (x: Question) => `${questions.indexOf(x) + 1}. ${x.label.trim()}`;
  return (
    <div className="form-grid">
      <div className="field">
        <label htmlFor={`q-${q.key}-if`}>Ask this</label>
        <Select
          id={`q-${q.key}-if`}
          value={q.showIf ? String(q.showIf.key) : ''}
          onChange={event => {
            const next = parents.find(x => String(x.key) === event.target.value);
            onChange(next ? {key: next.key, answer: answers(next)[0]!} : null);
          }}
          options={[
            {value: '', label: 'Always'},
            ...parents.map(x => ({value: String(x.key), label: `After “${nameOf(x)}”`})),
            ...(q.showIf && !parent ? [{value: String(q.showIf.key), label: 'After a question that can’t be followed'}] : []),
          ]}
        />
      </div>
      {q.showIf && parent && (
        <div className="field">
          <label htmlFor={`q-${q.key}-if-answer`}>When the answer is</label>
          <Select
            id={`q-${q.key}-if-answer`}
            value={q.showIf.answer}
            onChange={event => onChange({key: parent.key, answer: event.target.value})}
            options={[
              ...answers(parent).map(answer => ({value: answer, label: answer})),
              ...(answers(parent).includes(q.showIf.answer) ? [] : [{value: q.showIf.answer, label: `${q.showIf.answer} (no longer there)`}]),
            ]}
          />
        </div>
      )}
    </div>
  );
}

export function AppointmentDrawer({
  open,
  mode,
  editing,
  loading,
  loadError,
  onClose,
  onSaved,
  readOnly = false,
  template = false,
  teamId,
  note,
}: {
  open: boolean;
  /** A new one is a template for hosts to have a copy of (`templates.tsx`). */
  template?: boolean;
  /** The team a new template belongs to, when a team's admin makes it. */
  teamId?: number;
  mode: 'new' | 'edit';
  /** Shown, never saved: the viewer only sees the setup (`seeSetup`, the store demo). */
  readOnly?: boolean;
  /** The appointment to edit (null while it loads, and when creating). */
  editing: AppointmentAdmin | null;
  /** The appointment to edit is still loading. */
  loading?: boolean;
  loadError?: Error | null;
  /** Said above the fields: what a copy doesn't have. */
  note?: React.ReactNode;
  onClose: () => void;
  onSaved: (appointment: AppointmentAdmin, created: boolean) => void;
}) {
  const me = useMe();
  const abilities = me.data?.abilities;
  const viewerId = me.data?.viewer.id ?? null;
  // A read-only viewer sees the host and schedule an appointment has (the pickers list them, disabled).
  // What an admin's template sets: a template has no host of its own; a host's copy shows the locked parts, and leaves them.
  const isTemplate = template || Boolean(editing?.isTemplate);
  const managed = editing?.managed ?? null;
  const lock = (part: ManagedPart) => Boolean(managed?.locks.includes(part));
  const picksAnyone = Boolean((abilities?.manageAppointments || readOnly) && abilities?.manageUsers);
  const hosts = useHostChoices(picksAnyone, open);
  const canPickHost = hosts.canPick && !isTemplate && !managed;
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();

  const form = useForm<Values>(EMPTY, RULES);
  const [step, setStep] = useState<2 | 3>(2);
  const [tried, setTried] = useState(false);
  /** Counts up each time the drawer is filled: what it holds then is what "changed" is measured from. */
  const [filled, setFilled] = useState(0);
  /** Counts up when the newest copy was asked for: the form is filled again from it. */
  const [newest, setNewest] = useState(0);
  const [week, setWeek] = useState<Range[][]>(DEFAULT_WEEK);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [overrides, setOverrides] = useState<Override[]>([]);
  const [extras, setExtras] = useState<Extra[]>([]);
  // The availability schedule its hours come from ('' = its own hours, edited below). A new
  // appointment starts on its host's default schedule until the person picks something.
  const [scheduleId, setScheduleIdState] = useState('');
  const schedulePicked = useRef(false);
  const setScheduleId = (value: string) => {
    schedulePicked.current = true;
    setScheduleIdState(value);
  };
  const [questions, setQuestions] = useState<Question[]>([]);
  // Its own texts in other languages; undefined = none, and nothing about them is sent.
  const [texts, setTexts] = useState<OwnTexts | undefined>(undefined);
  const [places, setPlaces] = useState<Place[]>([]);
  // The durations offered besides the default (one-to-one only).
  const [extraDurations, setExtraDurations] = useState<number[]>([]);
  const [priceKeys, setPriceKeys] = useState<string[]>([]);
  const [members, setMembers] = useState<MembersValue>(NO_MEMBERS);
  const [lengthPrices, setLengthPrices] = useState<LengthPrice[]>([]);
  const [pool, setPool] = useState<PoolRow[]>([]);
  const [banner, setBanner] = useState<AppointmentAdmin['banner']>(null);
  // Its picture is on its way up: saving now would leave it out.
  const [bannerBusy, setBannerBusy] = useState(false);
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
  const placePicked = useRef(false);

  const isNew = mode === 'new';
  // Our own rooms open only with a meetings package (null = the platform didn't say, which is never shown as "no").
  const meetings = useQuery({...meetingsReadyQuery, enabled: open && !readOnly && Boolean(abilities?.manageBookingSettings || abilities?.seeSetup)});
  const noRooms = meetings.data?.available === false;
  /** It meets in this site's own room: only then is there something to record. */
  const hasRoom = places.some(p => p.kind === 'PLATFORM_MEETING');
  // Only said when it is known: the form never waits for it.
  const videoRoom = useQuery({...videoRoomQuery, enabled: open && !readOnly && hasRoom && Boolean(form.values.recordMeeting)}).data?.room;
  useEffect(() => {
    if (!open || !isNew || !noRooms) return;
    // Only the place we picked ourselves: whatever they chose stays.
    setPlaces(current => (current.length === 1 && current[0]!.kind === 'PLATFORM_MEETING' && !placePicked.current ? [{...current[0]!, kind: ''}] : current));
  }, [open, isNew, noRooms]);
  const prices = useQuery({...pricesQuery, enabled: open && (step === 3 || !isNew)});

  // Fill the drawer each time it opens (create: defaults; edit: the saved appointment).
  const openedFor = useRef<number | 'new' | null>(null);
  /** The `updatedAt` of the copy the form was filled from: a save says so, and is refused when somebody saved since. */
  const seen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!open) {
      openedFor.current = null;
      return;
    }
    if (!isNew && !editing) return; // still loading
    const target = isNew ? 'new' : editing!.id;
    if (openedFor.current === target) return;
    openedFor.current = target;
    seen.current = isNew ? undefined : editing!.updatedAt;
    setTried(false);
    setArrayServer({});
    setFilled(n => n + 1);
    save.reset();
    if (!isNew && editing) {
      const state = fromAppointment(editing);
      form.reset(state.values);
      setWeek(state.week);
      setOverrides(state.overrides);
      setExtras(state.extras);
      setScheduleIdState(state.scheduleId);
      schedulePicked.current = true;
      setQuestions(state.questions);
      setTexts(state.texts);
      setPlaces(state.places);
      setExtraDurations(state.extraDurations);
      setPriceKeys(state.priceKeys);
      setMembers(state.members);
      setLengthPrices(state.lengthPrices);
      setPool(state.pool);
      setBanner(state.banner);
      setTag(tagOf(editing));
      setSaveAs(editing.status);
      setStep(2);
    } else {
      form.reset({...EMPTY, timezone: browserTimeZone(), hostId: viewerId ? String(viewerId) : ''});
      setWeek(DEFAULT_WEEK());
      setHoursOpen(false);
      setOverrides([]);
      setExtras([]);
      setScheduleIdState('');
      schedulePicked.current = false;
      setQuestions([]);
      setTexts(undefined);
      placePicked.current = false;
      setPlaces([{key: nextKey(), kind: noRooms ? '' : 'PLATFORM_MEETING', value: '', pin: '', pinFor: ''}]);
      setExtraDurations([]);
      setPriceKeys([]);
      setMembers(NO_MEMBERS);
      setLengthPrices([]);
      setPool([]);
      setBanner(null);
      setTag(null);
      setSaveAs('LIVE');
      setStep(2);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing, isNew, newest]);

  const v = form.values;
  const content = JSON.stringify([
    v, week, overrides, extras, questions, texts, extraDurations, priceKeys, members, lengthPrices, pool, banner, tag,
    // Chosen for them on a new one, until they choose.
    isNew && !schedulePicked.current ? '' : scheduleId,
    isNew && !placePicked.current ? places.map(p => [p.value, p.pin]) : places,
  ]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const clean = useMemo(() => content, [filled]);
  const changed = content !== clean;
  // An answer of the server about a list goes once that list is changed.
  const edited: Record<string, unknown> = {weeklyHours: week, dateOverrides: overrides, extraHours: extras, questions, priceKeys, members, lengthPrices, tag, scheduleId, hosts: pool, locations: places, durationOptions: extraDurations, banner};
  const editedBefore = useRef(edited);
  useEffect(() => {
    const touched = Object.keys(edited).filter(name => edited[name] !== editedBefore.current[name]);
    editedBefore.current = edited;
    if (touched.length) setArrayServer(current => (touched.some(name => current[name]) ? Object.fromEntries(Object.entries(current).filter(([name]) => !touched.includes(name))) : current));
  });
  // Schedules are the host's: the picker lists the chosen host's (all of them for `manageSchedules`,
  // only the viewer's own for `manageOwnSchedules`); the server checks the pair again.
  const hostNumber = v.hostId ? Number(v.hostId) : viewerId;
  // Who waits now, for the warning when the list is switched off (whoever sees no bookings isn't told).
  const listOff = Boolean(editing?.waitMin && (v.waitMin === '0' || (v.assignment === 'COLLECTIVE' && v.chooseMin)));
  const lists = useQuery({...waitingServicesQuery, enabled: open && !readOnly && Boolean(editing?.waitMin) && Boolean(abilities?.seeBookings || abilities?.seeOwnBookings)});
  const listed = lists.data?.items.find(s => s.id === editing?.id)?.people ?? 0;
  // An answer picks the host: the waiting list isn't used.
  const matching = useQuery({...matchQuery(editing?.id ?? 0), enabled: open && editing !== null && !isTemplate && isRotating(String(v.assignment) as AppointmentAdmin['assignment']) && (v.waitMin !== '0' || Boolean(v.connectNow))});
  // One host gives way to another: their bookings go along, and everyone is told (the form says so first).
  const newHost = Boolean(editing && editing.assignment === 'SINGLE' && v.assignment === 'SINGLE' && v.hostId && editing.host?.id !== Number(v.hostId));
  const upcoming = useQuery({
    queryKey: ['appointments', 'upcoming', editing?.id ?? 0],
    queryFn: () => bookingApi.upcomingBookings(editing!.id),
    enabled: open && newHost,
  });
  const canPickSchedule = !isTemplate && Boolean(readOnly || abilities?.manageSchedules || (abilities?.manageOwnSchedules && (hostNumber === viewerId || (!picksAnyone && hosts.data?.users.some(u => u.id === hostNumber)))));
  const schedules = useQuery({
    ...schedulesQuery(hostNumber === viewerId ? null : hostNumber),
    enabled: open && canPickSchedule && hostNumber !== null,
  });
  // Its hours, only to say when a short window can miss them.
  const scheduleHours = useQuery({...scheduleQuery(Number(scheduleId) || 0), enabled: open && canPickSchedule && Boolean(scheduleId) && v.windowKind !== 'DATES' && Number(v.bookingWindowDays) < 7});
  const combos = useQuery({...combosQuery(hostNumber === viewerId ? null : hostNumber), enabled: open && v.assignment === 'SINGLE' && hostNumber !== null});
  const combinable = v.assignment === 'SINGLE' && !isTemplate ? combos.data?.services.filter(s => s.id !== editing?.id) : undefined;
  // The booking page leaves out one that lets other people in (`extrasOf`, src/server/chains.ts).
  const apart = (c: ComboChoice) => !sameMembers(members, c.members);
  // The host's list arrived: a new appointment takes the default; a schedule that isn't this host's
  // (the host changed) gives way to the new host's default, or the appointment's own hours.
  useEffect(() => {
    const items = schedules.data?.items;
    if (!open || !items) return;
    const fallback = items.find(item => item.isDefault);
    if (!schedulePicked.current) setScheduleIdState(fallback ? String(fallback.id) : '');
    else if (scheduleId && !items.some(item => String(item.id) === scheduleId)) setScheduleIdState(fallback ? String(fallback.id) : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedules.data, open]);
  // Round robin / collective: one seat per time, a pool of hosts (set by people who manage others).
  const pooled = v.assignment !== 'SINGLE';
  const durationMin = v.duration === 'custom' ? Number(v.durationCustom) : Number(v.duration);
  // Several durations are for one-to-one appointments (pooled ones always are).
  const oneToOne = !v.group || pooled;
  const lengths = oneToOne ? [...new Set([durationMin, ...extraDurations])] : [];
  const paid = isPriced({priceKeys, lengthPrices: keepOffered(lengthPrices, lengths)});
  const durationChoices = [...new Set([...EXTRA_DURATIONS, ...extraDurations])].filter(m => m !== durationMin).sort((x, y) => x - y);

  // Checks the rules alone cannot express (they depend on other fields), live once tried.
  const extra = useMemo(() => {
    const errors: Record<string, string> = {};
    if (v.duration === 'custom' && !String(v.durationCustom).trim()) errors.durationCustom = 'Enter the length in minutes.';
    const placeError = checkPlaces(places);
    if (placeError) errors.locations = placeError;
    const people = String(v.roomPeople).trim();
    // Only while there is a room: a field nobody sees must not stop the save.
    if (hasRoom && people && !(/^\d+$/.test(people) && Number(people) >= L.roomPeople.min && Number(people) <= L.roomPeople.max)) errors.roomPeople = `A room takes ${L.roomPeople.min} to ${L.roomPeople.max} people, or leave it empty.`;
    const hostsIn = v.assignment === 'COLLECTIVE' ? Math.max(1, pool.length) : v.assignment === 'FIXED_ROTATING' ? pool.filter(p => p.fixed).length + 1 : 1;
    const needed = (v.group && !pooled ? Number(v.capacity) || 1 : 1) + hostsIn;
    if (hasRoom && Number(v.roomPeople) >= L.roomPeople.min && Number(v.roomPeople) < needed) errors.roomPeople = `Allow at least ${needed} people: everybody booked at one time, and the ${hostsIn > 1 ? 'hosts' : 'host'}.`;
    const notice = Number(v.minNotice) * NOTICE_UNITS[v.minNoticeUnit as NoticeUnit];
    if (/^\d+$/.test(String(v.minNotice)) && notice > L.minNoticeMin.max) errors.minNotice = `Minimum notice is 0 to ${L.minNoticeMin.max / 1440} days.`;
    if (v.windowKind === 'WEEKDAYS' && Number(v.bookingWindowDays) > L.windowWeekdays) errors.bookingWindowDays = AHEAD;
    if (v.windowKind === 'DATES') {
      if (!v.bookingFrom) errors.bookingFrom = 'Choose the first day people can book.';
      if (!v.bookingUntil) errors.bookingUntil = 'Choose the last day people can book.';
      else if (v.bookingFrom && v.bookingUntil < v.bookingFrom) errors.bookingUntil = 'The last day comes before the first one.';
      else if (v.bookingFrom && (Date.parse(String(v.bookingUntil)) - Date.parse(String(v.bookingFrom))) / 86_400_000 >= L.bookingRangeDays) errors.bookingUntil = 'Choose dates at most a year apart.';
    }
    if (v.emailRule !== 'ANY') {
      const {domains, bad} = parseDomains(String(v.emailDomains));
      if (bad) errors.emailDomains = `“${bad.slice(0, 60)}” is not a domain. Write it like example.com.`;
      else if (!domains.length) errors.emailDomains = 'Add at least one domain, like example.com.';
      else if (domains.length > L.emailDomains) errors.emailDomains = `Add at most ${L.emailDomains} domains.`;
    }
    if (v.group && !pooled && !String(v.capacity).trim()) errors.capacity = 'Enter how many people can book the same time.';
    if (isNew && v.reminder && !String(v.reminderMin).trim()) errors.reminderMin = 'Enter how many minutes before the reminder goes.';
    if (canPickHost && !v.hostId) errors.hostId = 'Choose a host.';
    const poolError = pooled ? checkPool(String(v.assignment), pool, String(v.rrMode)) : null;
    if (poolError) errors.hosts = poolError;
    // Its own hours count only while no schedule is linked (they are hidden and not sent then).
    const weekError = scheduleId ? null : checkWeek(week);
    if (weekError) errors.weeklyHours = weekError;
    const overrideError = scheduleId ? null : checkOverrides(overrides);
    if (overrideError) errors.dateOverrides = overrideError;
    const extrasError = pooled ? checkExtras(extras) : null;
    if (extrasError) errors.extraHours = extrasError;
    const questionError = checkQuestions(questions);
    if (questionError) errors.questions = questionError;
    if (priceKeys.length > L.priceKeys) errors.priceKeys = `Choose up to ${L.priceKeys} different prices.`;
    const membersError = membersProblem(members, paid);
    if (membersError) errors.members = membersError;
    return errors;
  }, [v, week, overrides, extras, questions, places, priceKeys, members, paid, canPickHost, scheduleId, pool, pooled, isNew, hasRoom]);

  /** `form.field` plus the cross-field errors: aria-invalid / -describedby follow what is shown. */
  const fld = (name: keyof Values & string) => {
    const error = err(name);
    return {...form.field(name), 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? `f-${name}-error` : `f-${name}-hint`};
  };

  const err = (name: string): string | undefined => {
    const said = form.error(name as keyof Values) ?? arrayServer[name] ?? (tried ? extra[name] : undefined);
    if (said !== AHEAD) return said;
    const [unit, max] = v.windowKind === 'WEEKDAYS' ? ['weekdays', L.windowWeekdays] : ['days', L.bookingWindowDays.max];
    return String(v.bookingWindowDays).trim() ? `People can book ${L.bookingWindowDays.min} to ${max} ${unit} ahead.` : `Say how many ${unit} ahead people can book.`;
  };

  /** The first location that is wrong, once that is said: its own field is marked and gets the focus. */
  const wrongPlace = err('locations') ? places.find(p => placeProblem(p)) : undefined;
  const wrongAt = (p: Place, field: 'kind' | 'value') => (p === wrongPlace && placeProblem(p)?.field === field) || undefined;

  /** A field a rule says no to, whether it shows or not. */
  const broken = (name: keyof typeof RULES) => (RULES[name] as readonly ((value: string) => string | null)[]).some(rule => rule(String(v[name])) !== null);
  const stepBroken = () => (Object.keys(RULES) as (keyof typeof RULES)[]).some(name => STEP2_FIELDS.has(name) && broken(name));
  /** Hidden now: never left holding a value that can't be saved, where nobody can see it. */
  const hide = (name: keyof typeof RULES) => {
    if (broken(name)) form.set(name, EMPTY[name]);
  };

  const stepErrors = (target: 2 | 3) =>
    Object.keys(extra).filter(name => (target === 2 ? STEP2_FIELDS.has(name) : !STEP2_FIELDS.has(name)));

  const focusFirstError = () =>
    requestAnimationFrame(() => {
      const node = bodyRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] input, [data-invalid] select, [data-invalid] textarea, .editor-error');
      node?.focus?.();
      node?.scrollIntoView?.({block: 'center'});
    });

  const payload = (): Partial<AppointmentPayload> => {
    const notice = Number(v.minNotice) * NOTICE_UNITS[v.minNoticeUnit as NoticeUnit];
    const body: AppointmentPayload = {
      status: saveAsRef.current,
      visibility: v.visibility === 'UNLISTED' ? 'UNLISTED' : 'PUBLIC',
      position: Number(v.position),
      title: String(v.title).trim(),
      tag,
      ...(String(v.slug).trim() ? {slug: String(v.slug).trim().toLowerCase()} : !isNew && !isTemplate ? {slug: ''} : {}),
      durationMin,
      // A group slot has one length; one-to-one: the default first, then the others offered.
      durationOptions: oneToOne ? [...new Set([durationMin, ...extraDurations])] : [],
      locations: places.flatMap(p => (p.kind ? [{...p, kind: p.kind}] : [])).map(p => ({kind: p.kind, value: LOCATION_HAS_VALUE.has(p.kind) ? p.value.trim() : null, ...(p.kind === 'IN_PERSON' ? pinPayload(p.pin) : {})})),
      ...(v.hostId ? {hostId: Number(v.hostId)} : {}),
      // Sent only when it changes: whoever may not choose teams never touches it.
      ...(String(v.teamId) === String(editing && !isNew ? (editing.group?.id ?? '') : '') ? {} : {groupId: v.teamId ? Number(v.teamId) : null}),
      // Only people who manage others edit the pool: anyone else's save leaves it as it is.
      ...(canPickHost
        ? {
            assignment: v.assignment as AppointmentPayload['assignment'],
            rrMode: v.rrMode as AppointmentPayload['rrMode'],
            hosts: pooled ? poolPayload(pool) : [],
            chooseMin: v.assignment === 'COLLECTIVE' && v.chooseMin ? Number(v.chooseMin) : null,
            chooseMax: v.assignment === 'COLLECTIVE' && v.chooseMin ? Number(v.chooseMax) : null,
          }
        : {}),
      description: String(v.description).trim(),
      bufferBeforeMin: Number(v.bufferBeforeMin),
      bufferAfterMin: Number(v.bufferAfterMin),
      timezone: String(v.timezone),
      bookingWindowDays: Number(v.bookingWindowDays),
      windowWeekdays: v.windowKind === 'WEEKDAYS',
      slotStepMin: v.slotStepMin ? Number(v.slotStepMin) : null,
      minNoticeMin: notice,
      capacity: v.group && !pooled ? Number(v.capacity) : 1,
      confirmationRedirectUrl: String(v.confirmationRedirectUrl).trim() || null,
      notifyCancelled: Boolean(v.notifyCancelled),
      notifyNoShow: Boolean(v.notifyNoShow),
      allowGuests: Boolean(v.allowGuests),
      allowRepeat: Boolean(v.allowRepeat),
      maxUpcoming: v.allowRepeat && v.maxUpcoming ? Number(v.maxUpcoming) : null,
      seriesMax: Number(v.seriesMax) || 0,
      // Not read yet, or a team's: left as it is.
      ...(combinable ? {combos: combosOf(String(v.combos), combinable)} : {}),
      allowCancel: Boolean(v.allowCancel),
      allowMove: Boolean(v.allowMove),
      movePastDays: v.allowMove ? Number(v.movePastDays) : 0,
      bookingFrom: v.windowKind === 'DATES' ? String(v.bookingFrom) : null,
      bookingUntil: v.windowKind === 'DATES' ? String(v.bookingUntil) : null,
      lockTimezone: Boolean(v.lockTimezone),
      policyText: String(v.policyText).trim(),
      ...(isTemplate ? {} : {paused: Boolean(v.paused), pausedText: String(v.pausedText).trim(), pausedUntil: (v.paused && String(v.pausedUntil)) || null}),
      emailRule: v.emailRule as EmailRule,
      emailDomains: v.emailRule === 'ANY' ? [] : parseDomains(String(v.emailDomains)).domains,
      hideAddress: Boolean(v.hideAddress) && places.some(p => p.kind === 'IN_PERSON'),
      recordMeeting: Boolean(v.recordMeeting) && hasRoom,
      recordingFor: v.recordingFor as RecordingFor,
      roomPeople: hasRoom && String(v.roomPeople).trim() ? Number(v.roomPeople) : null,
      calendarTitle: String(v.calendarTitle).trim(),
      calendarText: String(v.calendarText).trim(),
      replyTo: String(v.replyTo).trim() || null,
      redirectDetails: Boolean(v.redirectDetails) && Boolean(String(v.confirmationRedirectUrl).trim()),
      requireAccount: Boolean(v.requireAccount),
      members: membersPayload(members, paid),
      approval: v.approval as ApprovalRule,
      approvalNoticeMin: Number(v.approvalNoticeMin),
      approveThenPay: Boolean(v.approveThenPay),
      payWithinHours: Number(v.payWithinHours),
      offerTimes: Number(v.offerTimes),
      holdMin: Number(v.holdMin),
      waitMin: Number(v.waitMin),
      connectNow: Boolean(v.connectNow),
      payWhere: v.payWhere as PayWhere,
      bookingLayout: v.bookingLayout as BookingLayout,
      bannerFileId: banner?.fileId ?? null,
      cancelCutoffMin: Number(v.cutoff),
      // Only a new appointment: its first reminder becomes its first automations.
      ...(isNew ? {reminderMin: v.reminder ? Number(v.reminderMin) : null, hostReminders: Boolean(v.reminder) && Boolean(v.hostReminders)} : {}),
      ...limitsPayload(v),
      startTimes: v.startTimes === 'FIT' ? 'FIT' : 'STEP',
      ...(pooled ? {extraHours: extrasPayload(extras)} : {}),
      ...(canPickSchedule ? {scheduleId: scheduleId ? Number(scheduleId) : null} : {}),
      ...(scheduleId ? {} : {weeklyHours: weeklyPayload(week), dateOverrides: overridesPayload(overrides)}),
      questions: questions.map(q => ({
        ...(q.id ? {id: q.id} : {}),
        label: q.label.trim(),
        kind: q.kind,
        required: q.required,
        options: isChoiceKind(q.kind) ? optionsOf(q) : [],
        showIf: q.showIf ? {position: questions.findIndex(x => x.key === q.showIf!.key), answer: q.showIf.answer} : null,
        ...(q.texts ? {texts: q.texts} : {}),
      })),
      ...(texts ? {texts} : {}),
      priceKeys,
      lengthPrices: keepOffered(lengthPrices, oneToOne ? [...new Set([durationMin, ...extraDurations])] : []),
    };
    return isNew && template ? {...withoutLocked(body, {isTemplate, managed: null}), isTemplate: true, ...(teamId ? {groupId: teamId} : {})} : withoutLocked(body, {isTemplate, managed});
  };

  const offerPlaces = async (appointment: AppointmentAdmin, places: (PlaceChange & {bookings: number})[]) => {
    for (const place of places) {
      const what = place.kind === 'IN_PERSON' ? 'address' : place.kind === 'PHONE_HOST' ? 'phone number' : 'meeting link';
      const many = `${place.bookings} upcoming ${place.bookings === 1 ? 'booking' : 'bookings'}`;
      let changed = 0;
      const ok = await confirm({
        title: `Update ${many} too?`,
        body: `${place.bookings === 1 ? 'It still has' : 'They still have'} the old ${what} of “${appointment.title}”. Each client with an email is told the new one: ${place.to}`,
        confirmLabel: 'Update and email them',
        cancelLabel: 'Keep the old one',
        pendingLabel: 'Updating…',
        tone: 'primary',
        action: async () => {
          ({changed} = await bookingApi.movePlaces(appointment.id, {kind: place.kind, from: place.from}));
        },
      });
      if (ok) {
        void queryClient.invalidateQueries({queryKey: ['bookings']});
        toast.success(`Updated ${changed} ${changed === 1 ? 'booking' : 'bookings'}.`);
      }
    }
  };

  const save = useMutation({
    mutationFn: async (body: Partial<AppointmentPayload>): Promise<{appointment: AppointmentAdmin; places?: (PlaceChange & {bookings: number})[]}> => {
      if (editing) return bookingApi.updateAppointment(editing.id, {...body, seen: seen.current});
      if (!firstHours) return bookingApi.createAppointment(body as AppointmentPayload);
      // The service first: when it can't be saved, no schedule is left behind.
      const made = await bookingApi.createAppointment(body as AppointmentPayload);
      try {
        const {schedule} = await bookingApi.createSchedule({
          ...(hostNumber && hostNumber !== viewerId ? {ownerId: hostNumber} : {}),
          name: 'Usual hours',
          timezone: String(v.timezone),
          isDefault: true,
          weeklyHours: weeklyPayload(week),
          dateOverrides: overridesPayload(overrides),
        });
        void queryClient.invalidateQueries({queryKey: ['schedules']});
        return await bookingApi.updateAppointment(made.appointment.id, {scheduleId: schedule.id});
      } catch {
        // It keeps the same hours as its own.
        return made;
      }
    },
    onSuccess: answer => {
      const {appointment} = answer;
      void queryClient.invalidateQueries({queryKey: ['appointments']});
      // A new host takes the bookings along.
      if (!isNew) void queryClient.invalidateQueries({queryKey: ['bookings']});
      toast.success(
        isNew
          ? template
            ? `“${appointment.title}” is saved. Choose who gets a copy.`
            : appointment.status === 'LIVE'
            ? `“${appointment.title}” is live.`
            : `Saved “${appointment.title}” as a draft.`
          : editing && editing.status !== 'LIVE' && appointment.status === 'LIVE'
            ? `“${appointment.title}” is live.${appointment.paused ? ' Its bookings are still paused.' : ''}`
            : editing && editing.slug !== appointment.slug
              ? `Changes saved. Its booking link is now /book/${appointment.slug}/.`
              : 'Changes saved.'
      );
      onSaved(appointment, isNew);
      // Bookings keep the place they were made with: offer to bring them along.
      if (answer.places?.length) void offerPlaces(appointment, answer.places);
    },
    onError: error => {
      if (!(error instanceof ApiError) || !Object.keys(error.fields).length) return;
      const scalar: Record<string, string> = {};
      const arrays: Record<string, string> = {};
      for (const [key, message] of Object.entries(error.fields)) {
        const name = SERVER_FIELD[key] ?? key;
        if (LISTS.includes(name)) arrays[name] = message;
        else scalar[name] = message;
      }
      form.setServerErrors(scalar as Partial<Record<keyof Values, string>>);
      setArrayServer(arrays);
      if (isNew && Object.keys(error.fields).some(key => STEP2_FIELDS.has(SERVER_FIELD[key] ?? key))) setStep(2);
      focusFirstError();
    },
  });

  // Somebody saved it meanwhile: what is typed here stays to be read until they ask for the newest.
  const [reloading, setReloading] = useState(false);
  const loadNewest = async () => {
    setReloading(true);
    try {
      await queryClient.fetchQuery({...appointmentQuery(editing!.id), staleTime: 0});
      // Filled again, as when it opens, once the answer is drawn.
      openedFor.current = null;
      setTimeout(() => setNewest(n => n + 1));
    } catch {
      toast.danger('The newest could not load. Try again.');
    } finally {
      setReloading(false);
    }
  };

  const next = () => {
    setTried(true);
    // Shows what is wrong. Only this step's own fields hold it up: one of the next step isn't here to be put right.
    form.submit(() => {})();
    if (stepBroken() || stepErrors(2).length) return focusFirstError();
    setTried(false);
    setStep(3);
    bodyRef.current?.closest('.drawer-body')?.scrollTo?.({top: 0});
  };

  const submit = () => {
    setTried(true);
    setArrayServer({});
    let ready = false;
    form.submit(() => {
      ready = Object.keys(extra).length === 0;
    })();
    if (ready) return send();
    if (isNew && (stepBroken() || stepErrors(2).length)) setStep(2);
    // Its section opens by itself, with this draw.
    focusFirstError();
  };

  const send = () => {
    // People on the list are left waiting for nothing: say how many first.
    if (listOff && listed > 0) {
      return void confirm({
        title: listed === 1 ? '1 person is on this waiting list' : `${listed} people are on this waiting list`,
        body: 'With the list off they are offered no more times, and they aren’t told: their own page says the list is closed. You can still give them a time, or take them off, from the appointment’s ⋯ menu.',
        confirmLabel: 'Turn the list off',
        tone: 'primary',
      }).then(ok => ok && save.mutate(payload()));
    }
    save.mutate(payload());
  };

  const onSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (readOnly) return;
    if (bannerBusy) return;
    if (isNew && step < 3) next();
    else submit();
  };

  const mayLeave = () =>
    confirm({
      title: 'Leave without saving?',
      body: isNew ? 'What you filled in is lost.' : 'What you changed is lost. It stays as it was saved last.',
      confirmLabel: 'Don’t save',
      cancelLabel: 'Keep editing',
    });
  const close = () => {
    if (save.isPending) return;
    if (readOnly || loading || loadError || !changed) return onClose();
    void mayLeave().then(ok => ok && onClose());
  };
  // Back, a link or a reload while there are changes: asked as well. Closing it (saved or not) only shuts the drawer, so nothing asks twice.
  const unsaved = open && openedFor.current !== null && !readOnly && !loading && !loadError && changed;
  // Another tab of the same screen keeps the drawer: it goes too.
  useLeaveGuard(unsaved, onClose, mayLeave);

  // ---- editors ----
  const setQuestion = (key: number, patch: Partial<Question>) =>
    setQuestions(current => current.map(q => (q.key === key ? {...q, ...patch} : q)));
  /** Taken out: what followed it is asked always again. */
  const removeQuestion = (key: number) =>
    setQuestions(current => current.filter(q => q.key !== key).map(q => (q.showIf?.key === key ? {...q, showIf: null} : q)));
  const setPlace = (key: number, patch: Partial<Place>) => setPlaces(current => current.map(p => (p.key === key ? {...p, ...patch} : p)));
  const movePlace = (index: number, by: -1 | 1) =>
    setPlaces(current => {
      const to = index + by;
      if (to < 0 || to >= current.length) return current;
      const copy = [...current];
      [copy[index], copy[to]] = [copy[to]!, copy[index]!];
      return copy;
    });
  const moveQuestion = (index: number, by: -1 | 1) =>
    setQuestions(current => {
      const to = index + by;
      if (to < 0 || to >= current.length) return current;
      const copy = [...current];
      [copy[index], copy[to]] = [copy[to]!, copy[index]!];
      return copy;
    });

  const hostOptions = useMemo(() => {
    const list = (hosts.data?.users ?? []).filter(u => u.canHost !== false).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}));
    const current = editing?.host;
    if (current && !list.some(o => o.value === String(current.id))) list.unshift({value: String(current.id), label: current.name});
    if (hosts.data && viewerId && isNew && !list.some(o => o.value === String(viewerId))) list.unshift({value: String(viewerId), label: me.data?.viewer.name || 'You'});
    return [{value: '', label: 'Choose a host…'}, ...list];
  }, [hosts.data, editing, viewerId, isNew, me.data]);
  /** Nobody else to choose, and one host: there is nothing to ask. */
  const oneHost = Boolean(hosts.data) && !hosts.error && v.assignment === 'SINGLE' && hostOptions.length === 2 && hostOptions[1]!.value === v.hostId ? hostOptions[1]! : null;

  const scheduleOptions = useMemo(() => {
    const list = (schedules.data?.items ?? []).map(item => ({
      value: String(item.id),
      label: `${item.name} (${item.timezone.replaceAll('_', ' ')})${item.isDefault ? ', default' : ''}`,
    }));
    // A linked schedule the list doesn't show (still loading, or not the viewer's to list).
    if (scheduleId && !list.some(o => o.value === scheduleId)) list.unshift({value: scheduleId, label: 'A schedule from Availability'});
    return [...list, {value: '', label: 'Custom hours for this appointment'}];
  }, [schedules.data, scheduleId]);
  /** No schedule yet: the hours set here become their first one, so the next service starts with them. */
  const firstHours = isNew && !template && canPickSchedule && !scheduleId && schedules.data?.items.length === 0;
  const linked = schedules.data?.items.find(item => String(item.id) === scheduleId);
  /** Weekend hours a short window doesn't always reach: how far ahead it should be. One host: a team has its own hours each. */
  const openDays = scheduleId ? (scheduleHours.data?.schedule.weeklyHours.map(h => h.weekday) ?? []) : week.flatMap((ranges, d) => (ranges.length ? [d] : []));
  /** Every day they chose is over, where its hours are. */
  const datesOver = v.windowKind === 'DATES' && Boolean(v.bookingUntil) && String(v.bookingUntil) < new Intl.DateTimeFormat('en-CA', {timeZone: linked?.timezone ?? String(v.timezone)}).format(new Date());
  const weekend = !pooled && v.windowKind !== 'DATES' && /^[1-9]\d{0,2}$/.test(String(v.bookingWindowDays)) ? weekendNeeds(openDays, Number(v.bookingWindowDays), v.windowKind === 'WEEKDAYS') : null;

  const oneTimePrices = (prices.data?.prices ?? []).filter(p => p.interval === 'one_time');
  /** Ticked, and no longer in the price list: shown until it is unticked. */
  const gonePrices = prices.data ? priceKeys.filter(key => !oneTimePrices.some(p => p.key === key)) : [];

  // ---- sections ----
  const requiredStep = (
    <>
      <fieldset className="form-section">
        <legend>The basics</legend>
        <div className="form-stack">
          <Locked when={lock('title')}>
          <Field id="f-title" label="Title" error={err('title')} info="Clients see it on the booking page.">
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
          </Locked>
          <Locked when={lock('length')}>
          <RadioCards
            legend="Duration"
            name="duration"
            value={v.duration as string}
            onChange={value => {
              form.set('duration', value);
              if (value !== 'custom') hide('durationCustom');
            }}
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
          {oneToOne && (
            <fieldset className="duration-extras" data-invalid={err('durationOptions') ? true : undefined}>
              <legend>
                <span className="field-label-row">
                  Also offer<span className="muted"> (optional)</span>
                  <InfoTip id="durations-hint" label="About several durations">
                    Clients choose how long when they book; the duration above comes first. Up to {L.durationOptions - 1} more, for one-to-one appointments.
                  </InfoTip>
                </span>
              </legend>
              <div className="duration-extras-list">
                {durationChoices.map(m => {
                  const checked = extraDurations.includes(m);
                  return (
                    <Checkbox
                      key={m}
                      label={`${m} min`}
                      checked={checked}
                      disabled={!checked && extraDurations.filter(d => d !== durationMin).length >= L.durationOptions - 1}
                      onChange={on => setExtraDurations(current => (on ? [...current, m].sort((x, y) => x - y) : current.filter(d => d !== m)))}
                    />
                  );
                })}
              </div>
              {err('durationOptions') && (
                <p className="field-error editor-error" role="alert" tabIndex={-1}>
                  {err('durationOptions')}
                </p>
              )}
            </fieldset>
          )}
          </Locked>
        </div>
      </fieldset>

      <fieldset className="form-section">
        <legend>
          <span className="field-label-row">
            Locations
            <InfoTip id="locations-hint" label="About locations">
              Where or how it happens. With more than one, clients choose when they book, in this order. Up to {L.locations}.
            </InfoTip>
          </span>
        </legend>
        <Locked when={lock('places')}>
        <ol className="questions-list" data-invalid={err('locations') && !wrongPlace ? true : undefined}>
          {places.map((p, i) => (
            <li key={p.key} className="question-row">
              {places.length > 1 && (
                <div className="question-head">
                  <span className="question-number num">{i + 1}</span>
                  <div className="question-actions">
                    <IconButton icon="arrow-up" size="sm" label={`Move location ${i + 1} up`} disabled={i === 0} onClick={() => movePlace(i, -1)} />
                    <IconButton icon="arrow-down" size="sm" label={`Move location ${i + 1} down`} disabled={i === places.length - 1} onClick={() => movePlace(i, 1)} />
                    <IconButton
                      icon="trash"
                      size="sm"
                      label={`Remove location ${i + 1}`}
                      onClick={() => setPlaces(current => current.filter(x => x.key !== p.key))}
                    />
                  </div>
                </div>
              )}
              <div className="form-grid">
                <div className="field">
                  <label htmlFor={`loc-${p.key}-kind`}>
                    <span className="appt-type-option">
                      <Icon name={p.kind ? LOCATION_ICONS[p.kind] : 'map-pin'} size={16} /> Kind
                    </span>
                  </label>
                  <Select
                    id={`loc-${p.key}-kind`}
                    value={p.kind}
                    onChange={e => {
                      placePicked.current = true;
                      setPlace(p.key, {kind: e.target.value as LocationKind});
                    }}
                    options={[...(p.kind ? [] : [{value: '', label: 'Choose where'}]), ...LOCATION_KINDS.map(kind => ({value: kind, label: PLACE_CHOICES[kind]}))]}
                    aria-invalid={wrongAt(p, 'kind')}
                    aria-describedby={`loc-${p.key}-hint`}
                  />
                </div>
                {p.kind && LOCATION_HAS_VALUE.has(p.kind) && (
                  <div className="field">
                    <label htmlFor={`loc-${p.key}-value`}>{VALUE_LABELS[p.kind]}</label>
                    {p.kind === 'IN_PERSON' ? (
                      <textarea id={`loc-${p.key}-value`} rows={2} value={p.value} maxLength={L.locationText + 20} placeholder={VALUE_PLACEHOLDERS[p.kind]} aria-invalid={wrongAt(p, 'value')} aria-describedby={wrongAt(p, 'value') && 'f-locations-error'} onBlur={() => !p.pinFor.trim() && setPlace(p.key, {pinFor: p.value})} onChange={e => setPlace(p.key, {value: e.target.value})} />
                    ) : (
                      <input
                        id={`loc-${p.key}-value`}
                        value={p.value}
                        maxLength={p.kind === 'LINK' ? L.url + 20 : 40}
                        inputMode={p.kind === 'LINK' ? 'url' : 'tel'}
                        placeholder={VALUE_PLACEHOLDERS[p.kind]}
                        aria-invalid={wrongAt(p, 'value')}
                        aria-describedby={wrongAt(p, 'value') && 'f-locations-error'}
                        onChange={e => setPlace(p.key, {value: e.target.value})}
                      />
                    )}
                  </div>
                )}
              </div>
              {p.kind === 'IN_PERSON' && <PinField id={`loc-${p.key}-pin`} value={p.pin} tried={tried} doubt={pinInDoubt(p)} onChange={pin => setPlace(p.key, {pin, pinFor: p.value})} onKeep={() => setPlace(p.key, {pinFor: p.value})} />}
              <p className="field-hint" id={`loc-${p.key}-hint`}>
                {p.kind ? LOCATION_HINTS[p.kind] : 'Online, by phone or in person.'}
              </p>
              {p.kind === 'LINK' && <p className="field-hint">Recording from here works only with “{PLACE_CHOICES.PLATFORM_MEETING}”.</p>}
              {p.kind === 'PLATFORM_MEETING' && noRooms && (
                <Notice tone="warning" title="Online meetings can’t start yet">
                  They need a meetings package: the site owner adds it in the dashboard where they manage this site, under Plugins, Meetings. Until then, choose another place.
                </Notice>
              )}
            </li>
          ))}
        </ol>
        {err('locations') && (
          <p className="field-error editor-error" id="f-locations-error" role="alert" tabIndex={-1}>
            {err('locations')}
          </p>
        )}
        <div>
          <Button
            variant="secondary"
            size="sm"
            icon="plus"
            disabled={places.length >= L.locations}
            onClick={() => setPlaces(current => [...current, {key: nextKey(), kind: current.some(x => x.kind === 'IN_PERSON') ? 'PHONE_INVITEE' : 'IN_PERSON', value: '', pin: '', pinFor: ''}])}>
            Add a location
          </Button>
        </div>
        {places.some(p => p.kind === 'IN_PERSON') && (
          <Checkbox
            label="Show the address only after booking"
            description="For a home or a private studio. Clients see “In person” first, and the address in their confirmation."
            checked={Boolean(v.hideAddress)}
            onChange={on => form.set('hideAddress', on)}
          />
        )}
        {hasRoom && (
          <div className="form-groups">
            <FormGroup
              title="Meeting room"
              summary={`${v.recordMeeting ? (v.recordingFor === 'CLIENT' ? 'Recorded, the client can watch' : 'Recorded, for staff only') : 'Not recorded'} · ${String(v.roomPeople).trim() ? `at most ${v.roomPeople} people` : 'room for everybody booked'}`}
              invalid={Boolean(err('recordingFor') || err('roomPeople'))}>
              <Checkbox
                label="Record the meeting"
                description="Rooms are made with recording on. Clients read that before they book, in their emails and on their booking’s page. A recording is kept for 30 days: its host gets an email when it is ready, to save it from the booking. A saved one stays with your videos and uses their hours."
                checked={Boolean(v.recordMeeting)}
                onChange={on => form.set('recordMeeting', on)}
              />
              {Boolean(v.recordMeeting) && (videoRoom === 'off' || videoRoom === 'full') && (
                <Notice tone="warning" title={videoRoom === 'full' ? 'There is no room for more videos' : 'Recordings can’t be saved yet'}>
                  {videoRoom === 'full' ? 'Your saved videos use all your hours. ' : 'Saving one needs video on your account. '}
                  The site owner adds {videoRoom === 'full' ? 'hours, or deletes videos,' : 'it'} in EzyStudio, under Storage. Until then a recording can’t be watched, and is deleted after 30 days.
                </Notice>
              )}
              <div className="form-grid">
                {Boolean(v.recordMeeting) && (
                  <Field id="f-recordingFor" label="Who can watch" error={err('recordingFor')} hint={`${v.recordingFor === 'CLIENT' ? `${v.group ? 'Everybody booked at that time can watch' : 'The client watches'} from their booking’s page, once the recording is saved; they get an email then. ` : ''}Recording and who can watch count for meetings made from now on. For one that is booked, change who can watch in the booking.`}>
                    <Select
                      {...fld('recordingFor')}
                      options={[
                        {value: 'STAFF', label: 'Staff only'},
                        {value: 'CLIENT', label: 'Staff and the client'},
                      ]}
                    />
                  </Field>
                )}
                <Field id="f-roomPeople" label="People in the room at most" optional error={err('roomPeople')} hint="Empty: enough for everybody booked. Meetings that are booked already keep what they have.">
                  <input {...fld('roomPeople')} inputMode="numeric" />
                </Field>
              </div>
            </FormGroup>
          </div>
        )}
        </Locked>
      </fieldset>

      <fieldset className="form-section">
        <legend>Availability</legend>
        <div className="form-stack">
          {isTemplate && <p className="field-hint">A host with hours of their own keeps those, unless you lock the hours.</p>}
          <Locked when={lock('hours')}>
          {(canPickSchedule || scheduleId) && !firstHours && (
            <Field
              id="f-scheduleId"
              label="Hours"
              error={err('scheduleId')}
              info="A schedule from the Availability screen is shared: editing it changes every appointment that uses it. Custom hours belong to this appointment only."
              hint={schedules.error ? 'The schedules could not load.' : undefined}>
              <Select
                id="f-scheduleId"
                value={scheduleId}
                onChange={event => setScheduleId(event.target.value)}
                options={scheduleOptions}
                disabled={!canPickSchedule || (schedules.isPending && canPickSchedule)}
                aria-invalid={err('scheduleId') ? true : undefined}
                aria-describedby={err('scheduleId') ? 'f-scheduleId-error' : 'f-scheduleId-hint'}
              />
            </Field>
          )}
          {scheduleId ? (
            <p className="field-hint">
              {linked ? `Bookable during “${linked.name}”, in ${linked.timezone.replaceAll('_', ' ')}.` : 'Bookable during the hours of its schedule.'}{' '}
              Change those hours, date-specific hours and time off on <Link to="/availability">Availability</Link>.
            </p>
          ) : firstHours && !hoursOpen && !err('weeklyHours') && !err('timezone') ? (
            <p className="field-hint">
              {`Mon to Fri, ${clockLabel('09:00')} to ${clockLabel('17:00')}, ${String(v.timezone).replaceAll('_', ' ')}. `}
              <Button type="button" variant="link" size="sm" onClick={() => setHoursOpen(true)}>
                Change
              </Button>
            </p>
          ) : (
            <>
              {firstHours && <p className="field-hint">Saved as your usual hours: your next appointment starts with them.</p>}
              <Field id="f-timezone" label="Time zone" error={err('timezone')} info="The weekly hours below are in this zone; clients see times in their own.">
                <Select {...fld('timezone')} options={timeZones.map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}))} />
              </Field>
              <HoursEditor
                week={week}
                setWeek={setWeek}
                overrides={overrides}
                setOverrides={setOverrides}
                weekError={err('weeklyHours')}
                overridesError={err('dateOverrides')}
              />
            </>
          )}
          </Locked>
          {pooled && <ExtraHoursEditor extras={extras} setExtras={setExtras} error={err('extraHours')} />}
        </div>
      </fieldset>

      {!isTemplate && (
      <fieldset className="form-section">
        <legend>Host</legend>
        {managed ? (
          <p className="muted">{`${editing?.host?.name ?? 'A host'}’s copy of the template “${managed.template}”.`}</p>
        ) : canPickHost ? (
          <div className="form-stack">
            <ServiceTeam value={String(v.teamId)} onChange={id => form.set('teamId', id)} current={isNew ? null : (editing?.group ?? null)} mine={hosts.teams} enabled={open} error={err('teamId')} />
            {oneHost ? (
              <p className="muted">
                {oneHost.value === String(viewerId) ? 'You host it.' : `${oneHost.label} hosts it.`}
                {picksAnyone && ' To share it with other people, give them the Host role under Users first.'}
              </p>
            ) : (
              <>
                <Field id="f-assignment" label="Who meets the client" error={err('assignment')}>
                  <Select
                    {...fld('assignment')}
                    onChange={event => {
                      form.set('assignment', event.target.value);
                      if (event.target.value !== 'SINGLE') hide('capacity');
                    }}
                    options={ASSIGNMENT_OPTIONS}
                  />
                </Field>
                <Field
                  id="f-hostId"
                  label={pooled ? 'Who looks after it' : 'Who hosts it'}
                  error={err('hostId')}
                  info={pooled ? 'They manage the appointment, and meet clients only if they are among the hosts below.' : 'Their other bookings block these times too.'}
                  hint={hosts.error ? 'The list of people could not load; you host it.' : picksAnyone ? 'Somebody missing? Give them the Host role under Users.' : undefined}
                >
                  <Select {...fld('hostId')} options={hostOptions} disabled={hosts.isPending} />
                </Field>
              </>
            )}
            {newHost && Boolean(upcoming.data?.bookings) && (
              <Notice tone="warning" title={`${upcoming.data!.bookings} upcoming ${upcoming.data!.bookings === 1 ? 'booking moves' : 'bookings move'} too`}>
                Saving gives {upcoming.data!.bookings === 1 ? 'it' : 'them'} to the new host. Clients with an email and both hosts are told.
              </Notice>
            )}
            {pooled && (
              <PoolEditor
                assignment={v.assignment as Exclude<Assignment, 'SINGLE'>}
                rrMode={String(v.rrMode)}
                onMode={mode => form.set('rrMode', mode)}
                pool={pool}
                setPool={setPool}
                people={(hosts.data?.users ?? []).filter(u => u.canHost !== false || pool.some(p => p.userId === u.id))}
                places={places.flatMap(p => p.kind || [])}
                loading={hosts.isPending}
                error={err('hosts') ?? err('chooseMin') ?? err('chooseMax') ?? err('rrMode')}
                choose={{min: String(v.chooseMin), max: String(v.chooseMax)}}
                onChoose={next => {
                  form.set('chooseMin', next.min);
                  form.set('chooseMax', next.max);
                }}
              />
            )}
          </div>
        ) : (
          <p className="muted">
            {editing && editing.assignment !== 'SINGLE'
              ? `${ASSIGNMENT_LABELS[editing.assignment]} among ${editing.hosts.map(h => h.name).join(', ')}.`
              : editing?.host && editing.host.id !== viewerId
                ? `Hosted by ${editing.host.name}.`
                : 'You host it.'}
          </p>
        )}
      </fieldset>
      )}
    </>
  );

  const words = (parts: (string | false | null | undefined)[]) => {
    const line = parts.filter(Boolean).join(' · ');
    return line.charAt(0).toUpperCase() + line.slice(1);
  };
  const amount = (value: unknown, unit: unknown) => cutoffText(Number(value) * NOTICE_UNITS[unit as NoticeUnit]);
  // As the server decides (`connectAllowed`): free, one client, one host, the site's own room, no account.
  const connectPossible = !paid && !(v.group && !pooled) && v.assignment !== 'COLLECTIVE' && v.assignment !== 'FIXED_ROTATING' && !v.requireAccount && !members.only && places.some(p => p.kind === 'PLATFORM_MEETING');
  /** Never on a paid service or a group session (the server's rule: `offersAllowed`). */
  const offersPossible = !paid && !(v.group && !pooled);
  /** Why it can't be booked several times over in one go; null = it can. */
  const alone = notTogether({paid, group: Boolean(v.group) && !pooled, approval: v.approval !== 'OFF', offers: offersPossible && v.offerTimes !== '0'});
  const cutoffMin = Number(v.cutoff);
  const domains = parseDomains(String(v.emailDomains)).domains;
  const invalid = (...names: string[]) => names.some(name => Boolean(err(name)));
  const shortDay = (date: unknown) => (date ? new Intl.DateTimeFormat(undefined, {day: 'numeric', month: 'short', timeZone: 'UTC'}).format(new Date(`${date}T00:00:00Z`)) : '…');
  const hostWord = hosts.data?.users.find(u => String(u.id) === v.hostId)?.name || editing?.host?.name || me.data?.viewer.name || 'you';
  const example = calendarWords(
    {title: String(v.title).trim() || 'Intro call', calendarTitle: String(v.calendarTitle), calendarText: String(v.calendarText)},
    {client: v.group && !pooled ? null : 'Ana', host: hostWord}
  );

  const optionalStep = (
    <div className="form-groups">
      <FormGroup
        title="Booking page"
        summary={words([v.paused && (v.pausedUntil ? `Bookings paused until ${shortDay(v.pausedUntil)}` : 'Bookings paused'), v.visibility === 'UNLISTED' ? 'Only people with the link' : 'Listed for everyone', v.description && 'description', banner && 'picture', v.bookingLayout !== 'MONTH' && 'times by the week', v.confirmationRedirectUrl && 'your own thank-you page'])}
        invalid={invalid('description', 'slug', 'visibility', 'position', 'banner', 'bookingLayout', 'confirmationRedirectUrl', 'pausedText', 'pausedUntil')}>
        <div className="form-stack">
          {!isTemplate && (
            <Checkbox
              label="Pause bookings"
              description="Its page stays up and says you are not taking bookings right now. Bookings already made stay, and you can still book for a client."
              checked={Boolean(v.paused)}
              onChange={on => {
                form.set('paused', on);
                if (!on) hide('pausedText');
              }}
            />
          )}
          {!isTemplate && Boolean(v.paused) && (
            <Field id="f-pausedUntil" label="Resume on" optional error={err('pausedUntil')} hint={RESUME_HINT}>
              <input {...fld('pausedUntil')} type="date" min={tomorrow()} />
            </Field>
          )}
          {!isTemplate && Boolean(v.paused) && (
            <Field id="f-pausedText" label="What clients read while it is paused" optional error={err('pausedText')} hint="Shown under “Not taking bookings right now”.">
              <textarea {...fld('pausedText')} rows={2} placeholder="Call us if it is urgent." />
            </Field>
          )}
          <Locked when={lock('texts')}>
          <Field id="f-description" label="Description" optional error={err('description')} info="What clients should know before they book.">
            <FormattedTextarea {...fld('description')} rows={4} />
          </Field>
          </Locked>
          {!isTemplate && <BannerPicker value={banner} onChange={setBanner} onBusy={setBannerBusy} error={err('banner')} readOnly={readOnly} />}
          {!isTemplate && (
          <Field id="f-slug" label="Booking link" optional error={err('slug')} info={`Letters, digits and dashes: /book/${String(v.slug).trim() || (String(v.title).trim() ? slugify(String(v.title)) : 'intro-call')}/. Empty: made from the title.${isNew ? '' : ' After a change the old link stops working.'} To send a link with a client’s name filled in, use “Link for one client” in the appointment’s ⋯ menu.`}>
            <input {...fld('slug')} autoComplete="off" placeholder="intro-call" />
          </Field>
          )}
          <Locked when={lock('texts')}>
          <RadioCards
            legend="Who can find it"
            name="visibility"
            value={v.visibility as 'PUBLIC' | 'UNLISTED'}
            onChange={value => form.set('visibility', value)}
            options={[
              {value: 'PUBLIC', title: <span className="appt-type-option"><Icon name="globe" size={16} /> Public</span>, description: 'Listed on the host’s page and in search.'},
              {value: 'UNLISTED', title: <span className="appt-type-option"><Icon name="link" size={16} /> Unlisted</span>, description: 'Only people with its link can see and book it.'},
            ]}
          />
          {err('visibility') && (
            <p className="field-error editor-error" role="alert" tabIndex={-1}>
              {err('visibility')}
            </p>
          )}
          <Field id="f-bookingLayout" label="How times are shown" error={err('bookingLayout')} hint={v.bookingLayout === 'MONTH' ? undefined : 'On a phone, clients choose a day of the week, then a time.'}>
            <Select
              {...fld('bookingLayout')}
              options={[
                {value: 'MONTH', label: 'Month: choose a day, then a time'},
                {value: 'WEEK', label: 'Week: the week’s times, hour by hour'},
                {value: 'COLUMN', label: 'Columns: a list of times for each day'},
              ]}
            />
          </Field>
          </Locked>
          <Field id="f-position" label="Place on the host’s page" error={err('position')} info={`${L.position.min} to ${L.position.max}: lower comes first; equal places keep the oldest first.`}>
            <input {...fld('position')} inputMode="numeric" />
          </Field>
          <Locked when={lock('texts')}>
          <Field id="f-confirmationRedirectUrl" label="Your own thank-you page" optional error={err('confirmationRedirectUrl')} info="An https:// page of yours. Our confirmation has a button that takes clients there.">
            <input {...fld('confirmationRedirectUrl')} inputMode="url" placeholder="https://example.com/thanks" />
          </Field>
          {Boolean(String(v.confirmationRedirectUrl).trim()) && (
            <Checkbox
              label="Send the booking’s details to that page"
              description="The title, time, host and the client’s name and email are added to its address. Turn it on only for a page you trust."
              checked={Boolean(v.redirectDetails)}
              onChange={on => form.set('redirectDetails', on)}
            />
          )}
          </Locked>
        </div>
      </FormGroup>

      <FormGroup
        title="Questions"
        summary={words(['Name and email', questions.length > 0 && `${questions.length} ${questions.length === 1 ? 'question' : 'questions'} of yours`, Boolean(v.allowGuests) && !(v.group && !pooled) && 'may bring guests'])}
        invalid={invalid('questions')}>
        <Locked when={lock('questions')}>
        <p className="field-hint">Clients always give their name and email. Add anything else you need, in order.</p>
        <ol className="questions-list">
          {questions.map((q, i) => (
            <li key={q.key} className="question-row">
              <div className="question-head">
                <span className="question-number num">{i + 1}</span>
                <div className="question-actions">
                  {questions.length > 1 && (
                    <>
                      <IconButton icon="arrow-up" size="sm" label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => moveQuestion(i, -1)} />
                      <IconButton icon="arrow-down" size="sm" label={`Move question ${i + 1} down`} disabled={i === questions.length - 1} onClick={() => moveQuestion(i, 1)} />
                    </>
                  )}
                  <IconButton icon="trash" size="sm" label={`Remove question ${i + 1}`} onClick={() => removeQuestion(q.key)} />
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
                  <textarea id={`q-${q.key}-options`} rows={3} value={q.options} onChange={e => setQuestion(q.key, {options: e.target.value, texts: keepChoices(q.texts, optionsOf(q), optionsOf({...q, options: e.target.value}))})} placeholder={'Morning\nAfternoon'} aria-describedby={`q-${q.key}-options-hint`} />
                </div>
              )}
              <FollowOn questions={questions} index={i} onChange={showIf => setQuestion(q.key, {showIf})} />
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
            onClick={() => setQuestions(current => [...current, {key: nextKey(), label: '', kind: 'text', required: false, options: '', showIf: null}])}>
            Add a question
          </Button>
        </div>
        <Checkbox
          label={`Let the person booking add up to ${L.guests} guests`}
          description={
            v.group && !pooled
              ? 'Not with group slots: each person books their own seat.'
              : 'We don’t email guests: the confirmation has each one’s calendar file and joining link to forward. Only the person who booked can change it.'
          }
          checked={Boolean(v.allowGuests) && !(v.group && !pooled)}
          disabled={Boolean(v.group) && !pooled}
          onChange={on => form.set('allowGuests', on)}
        />
        </Locked>
      </FormGroup>

      <FormGroup
        title="Who can book"
        summary={words([
          v.emailRule === 'ANY' ? 'Any email address' : !domains.length ? 'Domains to add' : `${v.emailRule === 'ALLOW' ? 'Only' : 'Not'} ${domains.slice(0, 2).join(', ')}${domains.length > 2 ? ` and ${domains.length - 2} more` : ''}`,
          v.requireAccount && 'clients sign in',
          membersSummary(members, paid),
          v.allowRepeat ? (v.maxUpcoming ? `up to ${v.maxUpcoming} upcoming each` : 'several times ahead') : 'one upcoming booking each',
          Boolean(v.seriesMax) && !alone && `may repeat up to ${v.seriesMax} times`,
          Boolean(combinable && combosOf(String(v.combos), combinable).length) && !alone && 'with other appointments',
        ])}
        invalid={invalid('emailRule', 'emailDomains', 'members', 'maxUpcoming', 'seriesMax', 'combos')}>
        <Locked when={lock('rules')}>
        <div className="form-stack">
          <Field id="f-emailRule" label="Email addresses" error={err('emailRule')}>
            <Select
              {...fld('emailRule')}
              options={[
                {value: 'ANY', label: 'Any address can book'},
                {value: 'ALLOW', label: 'Only addresses at these domains'},
                {value: 'BLOCK', label: 'Any address, except at these domains'},
              ]}
            />
          </Field>
          {v.emailRule !== 'ANY' && (
            <Field id="f-emailDomains" label="Domains" error={err('emailDomains')} hint="One per line, like example.com. Bookings you or your team make for a client are not checked.">
              <textarea {...fld('emailDomains')} rows={3} spellCheck={false} placeholder="example.com" />
            </Field>
          )}
          <Checkbox
            label="Clients sign in to book"
            description="They sign in or create an account first, with an email address that was checked by a code."
            checked={Boolean(v.requireAccount)}
            onChange={on => form.set('requireAccount', on)}
          />
          <MembersField value={members} onChange={setMembers} paid={paid} oneAtATime={!v.allowRepeat} apart={alone ? [] : (combinable ?? []).filter(c => combosOf(String(v.combos), [c]).length > 0 && apart(c)).map(c => c.title)} error={err('members')} />
          <Field id="f-maxUpcoming" label="Upcoming bookings per client" error={err('maxUpcoming')} hint="More than one is for lessons or treatments people come back for. Bookings you make for them count too.">
            <Select
              id="f-maxUpcoming"
              value={!v.allowRepeat ? 'one' : v.maxUpcoming ? String(v.maxUpcoming) : 'any'}
              onChange={event => {
                form.set('allowRepeat', event.target.value !== 'one');
                form.set('maxUpcoming', /^\d+$/.test(event.target.value) ? event.target.value : '');
              }}
              options={[
                {value: 'one', label: 'One at a time'},
                ...withSaved(MAX_UPCOMING, v.maxUpcoming || '2').map(n => ({value: String(n), label: `Up to ${n}`})),
                {value: 'any', label: 'No limit'},
              ]}
            />
          </Field>
          {(v.assignment === 'SINGLE' || v.assignment === 'ROUND_ROBIN') && (
            <RepeatField
              value={String(v.seriesMax)}
              onChange={value => form.set('seriesMax', value)}
              why={alone}
              windowDays={v.windowKind === 'DATES' ? null : Number(v.bookingWindowDays) || null}
              weekdays={v.windowKind === 'WEEKDAYS'}
              maxUpcoming={v.allowRepeat && v.maxUpcoming ? Number(v.maxUpcoming) : null}
              error={err('seriesMax')}
            />
          )}
        </div>
        </Locked>
        {combinable && <ComboField value={String(v.combos)} onChange={value => form.set('combos', value)} why={alone} choices={combinable} signIn={Boolean(v.requireAccount)} apart={apart} error={err('combos')} />}
      </FormGroup>

      <FormGroup
        title="Time rules"
        summary={words([
          v.windowKind === 'DATES' ? `${shortDay(v.bookingFrom)} to ${shortDay(v.bookingUntil)}` : `Up to ${v.bookingWindowDays} ${v.windowKind === 'WEEKDAYS' ? 'weekday' : 'day'}${Number(v.bookingWindowDays) === 1 ? '' : 's'} ahead`,
          Number(v.minNotice) > 0 ? `${amount(v.minNotice, v.minNoticeUnit)} notice` : 'no notice needed',
          (Number(v.bufferBeforeMin) > 0 || Number(v.bufferAfterMin) > 0) && 'gaps',
          v.startTimes === 'FIT' && 'close to other meetings',
          LIMIT_KEYS.some(k => v[k]) && 'limits',
          Boolean(v.lockTimezone) && 'fixed time zone',
        ])}
        invalid={invalid('bookingWindowDays', 'bookingFrom', 'bookingUntil', 'slotStepMin', 'minNotice', 'bufferBeforeMin', 'bufferAfterMin', ...LIMIT_KEYS)}>
        <Locked when={lock('times')}>
        <div className="form-grid">
          <Field id="f-windowKind" label="When people can book">
            <Select
              id="f-windowKind"
              value={String(v.windowKind)}
              onChange={event => {
                form.set('windowKind', event.target.value);
                if (event.target.value === 'DATES') hide('bookingWindowDays');
              }}
              options={[
                {value: 'DAYS', label: 'A number of days ahead'},
                {value: 'WEEKDAYS', label: 'A number of weekdays ahead'},
                {value: 'DATES', label: 'Between two dates'},
              ]}
            />
          </Field>
          {v.windowKind !== 'DATES' && (
            <Field id="f-bookingWindowDays" label={v.windowKind === 'WEEKDAYS' ? 'Weekdays ahead' : 'Days ahead'} error={err('bookingWindowDays')} hint={v.windowKind === 'WEEKDAYS' ? 'Monday to Friday count. Weekends in between can still be booked if your hours allow it.' : undefined}>
              <input {...fld('bookingWindowDays')} inputMode="numeric" />
            </Field>
          )}
        </div>
        {weekend && (
          <Notice tone="warning" title="On some days clients will see no free time">
            {`The hours are only at the weekend, which ${v.bookingWindowDays} ${v.windowKind === 'WEEKDAYS' ? 'weekdays' : 'days'} ahead doesn’t always reach. Use ${weekend} or more.`}
          </Notice>
        )}
        {v.windowKind === 'DATES' && (
          <div className="form-grid">
            <Field id="f-bookingFrom" label="First day" error={err('bookingFrom')}>
              <input {...fld('bookingFrom')} type="date" />
            </Field>
            <Field id="f-bookingUntil" label="Last day" error={err('bookingUntil')}>
              <input {...fld('bookingUntil')} type="date" min={String(v.bookingFrom) || undefined} />
            </Field>
          </div>
        )}
        {datesOver && !err('bookingUntil') && <Notice tone="warning">These dates have passed, so nobody can book.</Notice>}
        <div className="form-grid">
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
          <Field id="f-startTimes" label="Start times" hint={v.startTimes === 'FIT' ? 'On a day with a meeting, clients see only the times right next to it and at the ends of your hours. Empty days show all times.' : undefined}>
            <Select
              {...fld('startTimes')}
              options={[
                {value: 'STEP', label: 'All day, evenly spaced'},
                {value: 'FIT', label: 'Close to other meetings'},
              ]}
            />
          </Field>
          <Field id="f-slotStepMin" label={v.startTimes === 'FIT' ? 'On an empty day, every' : 'Start times every'} error={err('slotStepMin')} info="How far apart the start times are, like 9:00, 9:30, 10:00.">
            <Select
              {...fld('slotStepMin')}
              options={[
                {value: '', label: durationMin > 0 ? `As long as the meeting (${durationMin} min)` : 'As long as the meeting'},
                ...SLOT_STEPS.map(m => ({value: String(m), label: `${m} minutes`})),
                ...(v.slotStepMin && !SLOT_STEPS.includes(Number(v.slotStepMin)) ? [{value: String(v.slotStepMin), label: `${v.slotStepMin} minutes`}] : []),
              ]}
            />
          </Field>
          <Field id="f-bufferBeforeMin" label="Gap before (minutes)" error={err('bufferBeforeMin')}>
            <input {...fld('bufferBeforeMin')} inputMode="numeric" />
          </Field>
          <Field id="f-bufferAfterMin" label="Gap after (minutes)" error={err('bufferAfterMin')}>
            <input {...fld('bufferAfterMin')} inputMode="numeric" />
          </Field>
        </div>
        </Locked>
        <Locked when={lock('limits')}>
        <fieldset className="form-section">
          <legend>
            <span className="field-label-row">
              Meeting limits
              <InfoTip id="limits-hint" label="About meeting limits">
                The most meetings of this appointment people can book, counted in its time zone (weeks run Monday to Sunday). A group slot counts as one meeting. Leave a field empty for no limit. Your own limits across all your appointments are under Appointments, Meeting limits.
              </InfoTip>
            </span>
          </legend>
          <div className="form-stack">
            <LimitInputs field={fld} error={err} values={v} />
          </div>
        </fieldset>
        </Locked>
        <Locked when={lock('times')}>
        <Checkbox
          label="Always show times in this appointment’s time zone"
          description="For something people come to in person. Off: each client sees their own time zone."
          checked={Boolean(v.lockTimezone)}
          onChange={on => form.set('lockTimezone', on)}
        />
        </Locked>
      </FormGroup>

      <FormGroup title="Group sessions" summary={v.group && !pooled ? `${v.capacity} seats per time` : 'One person per time'} invalid={invalid('capacity')}>
        <Locked when={lock('length')}>
        <div className="form-stack">
          <Checkbox
            label="Several people can book the same time"
            description={pooled ? 'Not with round robin or collective: one client per time.' : 'A class, a workshop, a group call.'}
            checked={Boolean(v.group) && !pooled}
            disabled={pooled}
            onChange={on => {
              form.set('group', on);
              if (!on) hide('capacity');
            }}
          />
          {v.group && !pooled && (
            <Field id="f-capacity" label="Seats per time" error={err('capacity')}>
              <input {...fld('capacity')} inputMode="numeric" />
            </Field>
          )}
          {v.group && !pooled && durationMin > 0 && extraDurations.some(m => m !== durationMin) && (
            <p className="field-hint">{`A group session has one length, ${durationText(durationMin)}. The other lengths you ticked are not offered.`}</p>
          )}
        </div>
        </Locked>
      </FormGroup>

      <FormGroup title="Payment" summary={words([
          priceKeys.length ? `${priceKeys.length} ${priceKeys.length === 1 ? 'price' : 'prices'}` : paid ? '' : 'Free',
          keepOffered(lengthPrices, lengths).length > 0 && 'a price for each length',
          paid && v.payWhere !== 'ONLINE' && (v.payWhere === 'LOCATION' ? 'paid at the location' : 'paid online or at the location'),
        ])} invalid={invalid('priceKeys', 'lengthPrices', 'payWhere')}>
        <Locked when={lock('price')}>
        {!prices.isPending && !prices.error && oneTimePrices.length > 0 && <p className="field-hint">None ticked: free. Clients pick one of the ticked prices when they book.</p>}
        {prices.isPending ? (
          <LoadingBlock rows={1} />
        ) : prices.error ? (
          <Notice tone="warning" title="Prices could not load">
            {priceKeys.length ? `It keeps its ${priceKeys.length} price${priceKeys.length === 1 ? '' : 's'}. ` : 'It stays free. '}
            {prices.error.message}
          </Notice>
        ) : oneTimePrices.length === 0 && !gonePrices.length ? (
          <p className="field-hint">
            Free. {abilities?.managePayments ? <AddPrice /> : 'To charge for it, the site owner adds a one-time price first.'}
          </p>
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
            {gonePrices.map(key => (
              <Checkbox key={key} label={`${key} (not for sale now)`} description="It is no longer in your price list. Untick it." checked onChange={() => setPriceKeys(current => current.filter(k => k !== key))} />
            ))}
          </div>
        )}
        {err('priceKeys') && (
          <p className="field-error editor-error" role="alert" tabIndex={-1}>
            {err('priceKeys')}
          </p>
        )}
        {lengths.length > 1 && (oneTimePrices.length > 0 || lengthPrices.length > 0) && (
          <LengthPrices lengths={lengths} prices={oneTimePrices} value={lengthPrices} onChange={setLengthPrices} error={err('lengthPrices')} />
        )}
        {paid && (
          <Field
            id="f-payWhere"
            label="Where clients pay"
            error={err('payWhere')}
            hint={v.payWhere === 'ONLINE' ? undefined : 'Paid at the location, it is booked at once. Mark it as paid in the booking.'}>
            <Select {...fld('payWhere')} options={PAY_WHERE_OPTIONS} />
          </Field>
        )}
        </Locked>
      </FormGroup>

      <FormGroup
        title="Before it is booked"
        summary={words([
          paid && v.payWhere === 'ONLINE' && v.approveThenPay ? 'You approve, then the client pays' : !paid && v.approval !== 'OFF' ? (v.approval === 'ALWAYS' ? 'You approve every booking' : v.approval === 'SHORT_NOTICE' ? 'You approve last-minute bookings' : 'You approve free email addresses') : 'Booked at once',
          offersPossible && v.offerTimes !== '0' && `clients may offer ${v.offerTimes} times`,
          v.holdMin !== '0' && `times kept ${v.holdMin} minutes`,
          v.waitMin !== '0' && 'waiting list',
          connectPossible && v.connectNow && 'clients may talk to you now',
        ])}
        invalid={invalid('approval', 'approvalNoticeMin', 'payWithinHours', 'offerTimes', 'holdMin', 'waitMin')}>
        <Locked when={lock('rules')}>
        <div className="form-stack">
          {paid && v.payWhere === 'ONLINE' ? (
            <>
              <Checkbox
                label="Approve first, then the client pays"
                description="Nothing is charged when they ask. When you approve, they get an email with a link to pay, and paying books it."
                checked={Boolean(v.approveThenPay)}
                onChange={on => form.set('approveThenPay', on)}
              />
              {Boolean(v.approveThenPay) && (
                <Field id="f-payWithinHours" label="Time to pay after you approve" error={err('payWithinHours')} hint="The time is kept for them until then, never past the start. Not paid by then, it opens up for others.">
                  <Select {...fld('payWithinHours')} options={L.payWithinHours.map(n => ({value: String(n), label: `${n} hours`}))} />
                </Field>
              )}
            </>
          ) : paid ? (
            <p className="field-hint">
              {`${v.payWhere === 'LOCATION' ? 'It is booked at once, and they pay at the location.' : 'It is booked at once, or once it is paid when they choose to pay online.'} Choose “Online, when they book” under “Where clients pay” to approve requests first.`}
            </p>
          ) : (
            <>
              <Field id="f-approval" label="Ask me to approve" error={err('approval')} hint={v.approval === 'OFF' ? undefined : offersPossible && v.offerTimes !== '0' ? 'You approve or decline each one.' : 'You approve or decline each one. The time is kept for them until you answer.'}>
                <Select {...fld('approval')}
                  onChange={event => {
                    form.set('approval', event.target.value);
                    // Several times are offered to somebody who picks one: with nobody asked, there is nothing to pick.
                    if (event.target.value === 'OFF') form.set('offerTimes', '0');
                  }}
                  options={APPROVAL_OPTIONS} />
              </Field>
              {v.approval === 'SHORT_NOTICE' && (
                <Field id="f-approvalNoticeMin" label="Soon means in less than" error={err('approvalNoticeMin')}>
                  <Select {...fld('approvalNoticeMin')} options={withSaved(SOON_MINUTES, v.approvalNoticeMin).map(n => ({value: String(n), label: cutoffText(n)}))} />
                </Field>
              )}
            </>
          )}
          {offersPossible && (v.approval !== 'OFF' || v.offerTimes !== '0') && (
            <Field id="f-offerTimes" label="Let clients offer several times" error={err('offerTimes')} hint={v.offerTimes === '0' ? undefined : 'You pick one when you approve. None of the times is kept for them until then.'}>
              <Select
                {...fld('offerTimes')}
                options={withSaved(OFFER_TIMES, v.offerTimes).map(n => ({value: String(n), label: n ? `Up to ${n} times` : 'No, one time'}))}
              />
            </Field>
          )}
          <Field id="f-holdMin" label="Keep the time while they fill in the form" error={err('holdMin')} hint={v.holdMin === '0' ? undefined : 'Nobody else can choose that time meanwhile.'}>
            <Select {...fld('holdMin')} options={withSaved(HOLD_MINUTES, v.holdMin).map(n => ({value: String(n), label: n ? `${n} minutes` : 'No'}))} />
          </Field>
          <Field id="f-waitMin" label="Waiting list" error={err('waitMin')} hint={
            v.waitMin === '0'
              ? listOff && listed > 0 ? `${listed === 1 ? '1 person is' : `${listed} people are`} waiting now. They are offered nothing more once this is saved.` : undefined
              : v.assignment === 'COLLECTIVE' && v.chooseMin
                ? 'Not used while clients choose who joins.'
                : matching.data?.match
                  ? 'Not used: this appointment matches clients to a host by an answer, so we can’t know whose time to keep.'
                  : 'When a time opens, the first person it suits gets an email. Not booked in that time, it goes to the next one. See who waits in the appointment’s ⋯ menu, or on Bookings.'
          }>
            <Select {...fld('waitMin')} options={L.waitMin.map(n => ({value: String(n), label: n ? `Yes, keep a time for ${durationText(n)}` : 'No'}))} />
          </Field>
          {connectPossible && (
            <Checkbox
              label="Clients can ask to talk now"
              description={matching.data?.match ? 'Not used: this appointment matches clients to a host by an answer first.' : 'Shown only while a host has pressed “I’m available now” on the Overview.'}
              checked={Boolean(v.connectNow)}
              onChange={on => form.set('connectNow', on)}
            />
          )}
        </div>
        </Locked>
      </FormGroup>

      <FormGroup
        title="Changes and cancelling"
        summary={words([
          v.allowCancel || v.allowMove ? cutoffMin > 0 ? `Until ${cutoffText(cutoffMin)} before the start` : 'Until the start' : 'Only by you',
          Boolean(v.allowMove) && !v.allowCancel && 'moving only',
          Boolean(v.allowCancel) && !v.allowMove && 'cancelling only',
          v.policyText && 'your own policy',
        ])}
        invalid={invalid('cutoff', 'policyText', 'movePastDays')}>
        <Locked when={lock('changes')}>
        <div className="form-stack">
          <Checkbox label="Clients can cancel online" checked={Boolean(v.allowCancel)} onChange={on => form.set('allowCancel', on)} />
          <Checkbox label="Clients can move their booking online" checked={Boolean(v.allowMove)} onChange={on => form.set('allowMove', on)} />
          {Boolean(v.allowMove) && (
            <Field id="f-movePastDays" label="Let clients move a booking that has passed" error={err('movePastDays')} hint={v.movePastDays === '0' ? 'For somebody who forgot and wants to come another day.' : 'Not a paid one, one that was recorded, nor one you marked as a no-show.'}>
              <Select {...fld('movePastDays')} options={MOVE_PAST_DAYS.map(n => ({value: String(n), label: n ? `Up to ${n} ${n === 1 ? 'day' : 'days'} after` : 'No'}))} />
            </Field>
          )}
          {(Boolean(v.allowCancel) || Boolean(v.allowMove)) && (
            <Field id="f-cutoff" label="Changes close" error={err('cutoff')} info="How long before the start clients can no longer cancel or move online. You can at any time.">
              <Select {...fld('cutoff')} options={withSaved(CUTOFF_MINUTES, String(v.cutoff)).map(n => ({value: String(n), label: n ? `${cutoffText(n)} before the start` : 'At the start'}))} />
            </Field>
          )}
          <Field id="f-policyText" label="Your cancellation policy" optional error={err('policyText')} hint="Shown above the Book button and on the client’s booking page.">
            <textarea {...fld('policyText')} rows={3} placeholder="Please give us a day’s notice. Late cancellations are not refunded." />
          </Field>
        </div>
        </Locked>
      </FormGroup>

      <FormGroup
        title="Emails and calendar"
        summary={words([isNew && (v.reminder ? `Reminder${/^[1-9]\d*$/.test(String(v.reminderMin)) ? ` ${cutoffText(Number(v.reminderMin))} before` : ''}` : 'No reminder'), v.notifyCancelled && v.notifyNoShow ? 'emails for a cancellation and a no-show' : v.notifyCancelled ? 'no email for a no-show' : v.notifyNoShow ? 'no email for a cancellation' : 'no email for a cancellation or a no-show', (v.calendarTitle || v.calendarText) && 'your own calendar entry', v.replyTo && 'its own reply address'])}
        invalid={invalid('reminderMin', 'calendarTitle', 'calendarText', 'replyTo')}>
        <div className="form-stack">
          <Locked when={lock('texts')}>
          <Checkbox label="Email the client when a booking is cancelled" checked={Boolean(v.notifyCancelled)} onChange={on => form.set('notifyCancelled', on)} />
          <Checkbox label="Email the client when marked as a no-show" checked={Boolean(v.notifyNoShow)} onChange={on => form.set('notifyNoShow', on)} />
          </Locked>
          {isNew ? (
            <>
              <Checkbox
                label="Send the client a reminder"
                description="Change its words, or add more reminders and follow-ups, on the Emails screen."
                checked={Boolean(v.reminder)}
                onChange={on => {
                  form.set('reminder', on);
                  if (!on) hide('reminderMin');
                }}
              />
              {v.reminder && (
                <>
                  <Field id="f-reminderMin" label="Minutes before the start" error={err('reminderMin')}>
                    <input {...fld('reminderMin')} inputMode="numeric" />
                  </Field>
                  <Checkbox label="Remind the host too" description="At the same time as the client’s reminder." checked={Boolean(v.hostReminders)} onChange={on => form.set('hostReminders', on)} />
                </>
              )}
            </>
          ) : (
            <p className="muted">
              Reminders and follow-ups, and every other email of this appointment:{' '}
              <Link to="/emails" search={{appointment: editing?.id}}>
                see its emails
              </Link>
              .
            </p>
          )}
          <Locked when={lock('texts')}>
          <Field id="f-replyTo" label="Replies go to" optional error={err('replyTo')} hint="When a client replies to an email about this appointment. Empty: the contact address in Booking settings.">
            <input {...fld('replyTo')} type="email" autoComplete="off" placeholder="name@example.com" />
          </Field>
          <Field
            id="f-calendarTitle"
            label="Calendar entry title"
            optional
            error={err('calendarTitle')}
            hint={`Write ${CALENDAR_TAGS.slice(0, -1).join(', ')} or ${CALENDAR_TAGS.at(-1)}, and each booking fills it in. Now: “${example.title}”`}>
            <input {...fld('calendarTitle')} autoComplete="off" placeholder="{service} with {host}" />
          </Field>
          <Field id="f-calendarText" label="Calendar entry text" optional error={err('calendarText')} hint="In the client’s and the host’s calendar, above the booking’s links. The same words work here.">
            <textarea {...fld('calendarText')} rows={3} placeholder="Bring your notes. Parking is behind the building." />
          </Field>
          </Locked>
        </div>
      </FormGroup>

      <OtherLanguages
        readOnly={readOnly}
        errors={save.error instanceof ApiError ? save.error.fields : undefined}
        parts={[
          {
            texts,
            onChange: setTexts,
            fields: [
              {field: 'title', label: 'Title', typed: String(v.title), max: L.title, locked: lock('title')},
              {field: 'description', label: 'Description', typed: String(v.description), max: L.description, long: true, formatted: true, locked: lock('texts')},
              {field: 'policyText', label: 'Your cancellation policy', typed: String(v.policyText), max: L.policyText, long: true, locked: lock('changes')},
              {field: 'pausedText', label: 'While bookings are paused', typed: v.paused ? String(v.pausedText) : '', max: L.pausedText, long: true},
              {field: 'calendarTitle', label: 'Calendar entry title', typed: String(v.calendarTitle), max: L.calendarTitle, locked: lock('texts')},
              {field: 'calendarText', label: 'Calendar entry text', typed: String(v.calendarText), max: L.calendarText, long: true, locked: lock('texts')},
              {field: 'matchText', label: 'When no host fits their answer', typed: editing?.matchText ?? '', max: TAG_LIMITS.nobodyText, long: true},
            ],
          },
          ...questions.map((q, i) => ({
            texts: q.texts,
            onChange: (next: OwnTexts) => setQuestion(q.key, {texts: next}),
            fields: [
              {field: 'label', label: `Question ${i + 1}`, typed: q.label, max: L.questionLabel, locked: lock('questions')},
              ...(isChoiceKind(q.kind) ? optionsOf(q).map(o => ({field: choiceKey(o), label: `Question ${i + 1}, the choice “${o}”`, typed: o, max: L.optionLength, locked: lock('questions')})) : []),
            ],
          })),
        ]}
      />
    </div>
  );

  const steps = ['Essentials', 'Extras'];
  const stepIndex = step - 2;
  /** Not about one field, or about one this form has no place for: said at the end of the form, never kept quiet. */
  const saveFailed = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).some(hasPlace));

  /** A draft can be published from here too, as a new one can. */
  const goesLive = !isNew && !isTemplate && editing?.status === 'DRAFT';

  const footer = readOnly ? (
    <>
      <ReadOnlyBadge />
      <Button variant="secondary" onClick={close}>
        Close
      </Button>
    </>
  ) : isNew ? (
    <>
      {step === 3 ? (
        <Button variant="secondary" icon="arrow-left" onClick={() => setStep(2)} disabled={save.isPending}>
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
      ) : template ? (
        <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
          Save template
        </Button>
      ) : (
        <>
          <Button variant="ghost" type="submit" onClick={() => setSaveAs('DRAFT')} pending={save.isPending && saveAs === 'DRAFT'} pendingLabel="Saving…" disabled={save.isPending || bannerBusy}>
            Save as draft
          </Button>
          <Button type="submit" onClick={() => setSaveAs('LIVE')} pending={save.isPending && saveAs === 'LIVE'} pendingLabel="Publishing…" disabled={save.isPending || bannerBusy}>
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
      <Button
        type="submit"
        variant={goesLive ? 'secondary' : 'primary'}
        onClick={() => editing && setSaveAs(editing.status)}
        pending={save.isPending && !(goesLive && saveAs === 'LIVE')}
        pendingLabel="Saving…"
        disabled={save.isPending || loading || Boolean(loadError) || bannerBusy || !changed}>
        Save changes
      </Button>
      {goesLive && (
        <Button type="submit" onClick={() => setSaveAs('LIVE')} pending={save.isPending && saveAs === 'LIVE'} pendingLabel="Publishing…" disabled={save.isPending || loading || Boolean(loadError) || bannerBusy}>
          Save and go live
        </Button>
      )}
    </>
  );

  return (
    <Drawer
      open={open}
      onClose={close}
      ownCloseCheck
      dismissible={!save.isPending}
      title={readOnly ? (editing?.title ?? 'Appointment') : isNew ? (template ? 'New template' : 'New appointment') : isTemplate ? 'Edit template' : 'Edit appointment'}
      description={
        readOnly
          ? 'You can see this appointment but not change it.'
          : isTemplate
          ? 'Nobody books a template. What you lock is the same on every host’s copy; a change here reaches them all.'
          : isNew
          ? 'Two short steps. Nobody can book it until you go live.'
          : loading || loadError
          ? undefined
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
            {note}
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
            <ReadOnlyFields readOnly={readOnly}>
              <div className="form-stack">
                {(!isNew || step === 2) && requiredStep}
                {(!isNew || step === 3) && optionalStep}
                {saveFailed &&
                  (editing && save.error instanceof ApiError && save.error.code === 'changed' ? (
                    <NotNewest error={save.error} pending={reloading} onLoad={() => void loadNewest()} />
                  ) : (
                    <ErrorNote error={save.error!} />
                  ))}
              </div>
            </ReadOnlyFields>
          </>
        )}
      </div>
    </Drawer>
  );
}
