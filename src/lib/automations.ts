/**
 * Automations: emails a booking sends by rule (docs/CALENDLY-PARITY-DESIGN.md step 2.2). Shared by the
 * Site API (`src/server/routes/automations.ts`, `src/server/automations.ts`) and the dashboard
 * (`src/portal/screens/automations.tsx`). Browser-safe: no server imports.
 *
 * A rule (`notification_rules`) says WHEN (a trigger and an offset), to WHOM (the guest or the host)
 * and WHAT (a subject and a plain-text body with `{{variable}}` tags). The platform fills each
 * recipient's values in and escapes them (`docs/agent/email.md` "Each person's own values"): the
 * server never builds html per person.
 */

import {LOCATION_KINDS, LOCATION_LABELS, type LocationKind} from './booking';
import type {ContactAction} from './contact-actions';
import type {OwnTexts} from './own-texts';

export const TRIGGERS = [
  'booked',
  'before_start',
  'at_start',
  'ended',
  'rescheduled',
  'cancelled',
  'no_show',
  'requested',
  'approved',
  'declined',
  'paid',
  'refund_owed',
  'guests_changed',
] as const;
export type Trigger = (typeof TRIGGERS)[number];

/** `address`: a fixed one, like the front desk, that confirmed by a link first (`notice_addresses`). */
export const RECIPIENTS = ['guest', 'host', 'address'] as const;
export type Recipient = (typeof RECIPIENTS)[number];

/** Triggers timed from the meeting (they move when it is rescheduled). */
export const TIMED_TRIGGERS: ReadonlySet<Trigger> = new Set(['before_start', 'at_start', 'ended']);

export const TRIGGER_LABELS: Record<Trigger, string> = {
  booked: 'When it is booked',
  before_start: 'Before it starts',
  at_start: 'When it starts',
  rescheduled: 'When it is rescheduled',
  ended: 'After it ends',
  cancelled: 'When it is cancelled',
  no_show: 'When it is marked as a no-show',
  requested: 'When a request comes in',
  approved: 'When a request is approved',
  declined: 'When a request is declined',
  paid: 'When it is paid online',
  refund_owed: 'When a refund is owed',
  guests_changed: 'When the guest list changes',
};

/** What the offset means for each trigger (`at_start` has none). */
export const OFFSET_LABELS: Record<Trigger, string | null> = {
  booked: 'How long after the booking',
  before_start: 'How long before the start',
  at_start: null,
  rescheduled: 'How long after the change',
  ended: 'How long after the end',
  cancelled: 'How long after the cancellation',
  no_show: 'How long after it is marked',
  requested: 'How long after the request',
  approved: 'How long after the approval',
  declined: 'How long after the answer',
  paid: 'How long after the payment',
  refund_owed: 'How long after the cancellation',
  guests_changed: 'How long after the change',
};

/** The offset is typed in one of these, and stored in minutes. */
export const OFFSET_UNITS = [
  {label: 'minutes', minutes: 1},
  {label: 'hours', minutes: 60},
  {label: 'days', minutes: 1440},
] as const;

/** The biggest unit that says these minutes in a whole number: 120 is 2 hours. */
export const offsetUnit = (minutes: number): number => (minutes > 0 ? ([1440, 60].find(u => minutes % u === 0) ?? 1) : 1);

/** Limits, the same in the validator, the CHECK constraints and the form. */
export const AUTOMATION_LIMITS = {
  subject: 150,
  body: 4000,
  /** 30 days. `before_start` starts at 5 minutes; `at_start` is always 0. */
  offsetMin: {min: 0, max: 43_200},
  beforeStartMin: 5,
  /** Rules for every appointment, and per appointment. */
  globalRules: 20,
  perAppointment: 10,
  position: {min: 0, max: 9999},
  /** "Only if": all must be true. */
  conditions: 3,
  /** Services, hosts or lengths one condition may name. */
  conditionValues: 20,
  conditionText: 200,
  /** Earlier names of a renamed answer that are still known. */
  answerNames: 5,
  answerFallback: 80,
  /** Fixed addresses a site keeps. */
  addresses: 10,
  addressLabel: 60,
} as const;

/** The `{{tags}}` a subject or body may hold: what each is called in the editor's “Insert” list, and what it becomes. */
export const VARIABLES = [
  {name: 'invitee_name', label: 'Client’s full name', sample: 'Maria Lopez'},
  {name: 'invitee_first_name', label: 'Client’s first name', sample: 'Maria'},
  {name: 'event', label: 'Appointment', sample: 'Intro call'},
  {name: 'when', label: 'Date and time', sample: 'Monday, November 2, 2026 at 9:30 AM (Europe/London)'},
  {name: 'duration', label: 'Length', sample: '30 minutes'},
  {name: 'location', label: 'Place, or how to join', sample: 'Join: use the Join link in your confirmation email.'},
  {name: 'host_name', label: 'Host', sample: 'Sam Rivera'},
  {name: 'booking_url', label: 'Link to book again', sample: 'https://example.com/book/intro-call/'},
] as const;
export type VariableName = (typeof VARIABLES)[number]['name'];
/** As an email's template declares them: a link may stand in an `href`. */
export const TEMPLATE_VARIABLES = VARIABLES.map(({name}) => (name === 'booking_url' ? {name, url: true} : {name}));
const VARIABLE_NAMES: ReadonlySet<string> = new Set(VARIABLES.map(v => v.name));

/** A booking's answer to one question of the service: `{{answer_12}}`. */
export const answerTag = (questionId: number) => `answer_${questionId}`;
const ANSWER_TAG = /^answer_([1-9]\d{0,9})$/;

/** The questions a text asks the answers of. */
export function answersIn(text: string): number[] {
  const ids = [...text.matchAll(/\{\{\s*answer_([1-9]\d{0,9})\s*\}\}/g)].map(m => Number(m[1]));
  return [...new Set(ids)];
}

/**
 * What is wrong with a subject or body's tags, or null. Every `{{` must open a known tag
 * (`{{ name }}`, spaces allowed): an unknown one would reach the reader as it is, and a lone `{{` is
 * refused by the platform. `questions`: the service's own, whose answers may be used (`{{answer_<id>}}`).
 */
export function templateProblem(text: string, questions: ReadonlySet<number> | null = null): string | null {
  const known = (name: string) => VARIABLE_NAMES.has(name) || Boolean(questions?.has(Number(ANSWER_TAG.exec(name)?.[1])));
  const rest = text.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (whole, name: string) => (known(name) ? '' : whole));
  const unknown = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/.exec(rest);
  if (unknown && ANSWER_TAG.test(unknown[1]!)) return `{{${unknown[1]}}} is not a question of this appointment. Use “Insert” to pick one.`;
  if (unknown) return `{{${unknown[1]}}} can’t be filled in. Use “Insert” to pick what can.`;
  if (rest.includes('{{') || rest.includes('}}')) return 'Take out {{ and }}, or use “Insert” to add a name or a time.';
  return null;
}

/** A subject or body for reading in a list: `Reminder: [appointment]`. `question`: a question's words, when known. */
export const readableTags = (text: string, question?: (id: number) => string | undefined): string =>
  text.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (whole, name: string) => {
    const known = VARIABLES.find(v => v.name === name);
    if (known) return `[${known.label.toLowerCase()}]`;
    const id = Number(ANSWER_TAG.exec(name)?.[1]);
    return id ? `[${question?.(id) ?? 'their answer'}]` : whole;
  });

/* ------------------------------ only if ------------------------------ */

/** What must be true when the email is sent. `answer`, for a rule of one service only; `service`, for one of every service. */
export type Condition =
  | {kind: 'service'; ids: number[]}
  | {kind: 'host'; ids: number[]}
  | {kind: 'length'; minutes: number[]}
  | {kind: 'place'; places: LocationKind[]}
  | {kind: 'price'; is: 'paid' | 'free'}
  | {kind: 'visit'; is: 'first' | 'again'}
  | {kind: 'booked_by'; is: 'client' | 'staff'}
  /** `was`: the names this answer had before it was renamed; bookings made then keep them. */
  | {kind: 'answer'; questionId: number; is: boolean; value: string; was?: string[]}
  /** They haven't pressed "Yes, I'm coming". */
  | {kind: 'not_coming'}
  /** They have no later booking. */
  | {kind: 'not_rebooked'};
export type ConditionKind = Condition['kind'];

/** An email that brings a client back is marketing: it goes only to who said yes to news, with a way to stop it (docs/agent/email.md). */
export const bringsBack = (rule: {recipient: string; conditions: readonly {kind: string}[]}): boolean => rule.recipient === 'guest' && rule.conditions.some(c => c.kind === 'not_rebooked');

export const CONDITION_LABELS: Record<ConditionKind, string> = {
  service: 'It is one of these appointments',
  host: 'It is with one of these hosts',
  length: 'It is this long',
  place: 'They meet here',
  price: 'It is paid or free',
  visit: 'First appointment, or came before',
  booked_by: 'Who booked it',
  answer: 'Their answer to a question',
  not_coming: 'They haven’t said they are coming',
  not_rebooked: 'They haven’t booked again',
};

const either = <T extends string>(value: unknown, of: readonly T[]) => ((of as readonly unknown[]).includes(value) ? (value as T) : null);

/** The conditions as they are stored, or what is wrong. `one`: the rule belongs to one service. Pure. */
export function parseConditions(raw: unknown, one: boolean): {conditions: Condition[]} | {error: string} {
  const L = AUTOMATION_LIMITS;
  if (!Array.isArray(raw)) return {error: 'Send the conditions as a list.'};
  if (raw.length > L.conditions) return {error: `At most ${L.conditions} conditions.`};
  const ids = (value: unknown, max = 2_147_483_647) =>
    Array.isArray(value) && value.length > 0 && value.length <= L.conditionValues && value.every(n => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= max)
      ? [...new Set(value as number[])]
      : null;
  const conditions: Condition[] = [];
  for (const item of raw) {
    const v = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    let made: Condition | null = null;
    switch (v.kind) {
      case 'service': {
        const list = ids(v.ids);
        if (one) return {error: 'This one is for one appointment already.'};
        if (!list) return {error: 'Choose at least one appointment.'};
        made = {kind: 'service', ids: list};
        break;
      }
      case 'host': {
        const list = ids(v.ids);
        if (!list) return {error: 'Choose at least one host.'};
        made = {kind: 'host', ids: list};
        break;
      }
      case 'length': {
        const list = ids(v.minutes, 1440);
        if (!list) return {error: 'Give the length in minutes, like 30.'};
        made = {kind: 'length', minutes: list};
        break;
      }
      case 'place': {
        const list = Array.isArray(v.places) ? [...new Set(v.places)] : [];
        if (!list.length || list.some(p => !either(p, LOCATION_KINDS))) return {error: 'Choose at least one place.'};
        made = {kind: 'place', places: list as LocationKind[]};
        break;
      }
      case 'price':
        made = either(v.is, ['paid', 'free']) && {kind: 'price', is: v.is as 'paid' | 'free'};
        break;
      case 'visit':
        made = either(v.is, ['first', 'again']) && {kind: 'visit', is: v.is as 'first' | 'again'};
        break;
      case 'booked_by':
        made = either(v.is, ['client', 'staff']) && {kind: 'booked_by', is: v.is as 'client' | 'staff'};
        break;
      case 'answer': {
        const id = ids([v.questionId]);
        const value = typeof v.value === 'string' ? v.value.trim() : '';
        if (!one) return {error: 'Answers can be checked for one appointment only.'};
        if (!id) return {error: 'Choose a question.'};
        if (!value || value.length > L.conditionText) return {error: `Write the answer to look for, at most ${L.conditionText} characters.`};
        const was = Array.isArray(v.was) ? v.was.filter((w): w is string => typeof w === 'string' && w !== '' && w.length <= L.conditionText).slice(-L.answerNames) : [];
        made = {kind: 'answer', questionId: id[0]!, is: v.is !== false, value, ...(was.length ? {was} : {})};
        break;
      }
      case 'not_coming':
      case 'not_rebooked':
        made = {kind: v.kind};
        break;
    }
    if (!made) return {error: 'Choose what must be true.'};
    if (made.kind !== 'answer' && conditions.some(c => c.kind === made!.kind)) return {error: 'Use each condition once.'};
    conditions.push(made);
  }
  return {conditions};
}

/** What a booking is, for its conditions. `came` and `again`: read only when a condition asks. */
export interface ConditionFacts {
  appointmentId: number;
  hostIds: readonly number[];
  minutes: number;
  place: LocationKind;
  paid: boolean;
  byStaff: boolean;
  coming: boolean;
  /** They came before this one. */
  came: boolean;
  /** They have a later one. */
  again: boolean;
  answers: readonly {questionId?: number | null; value?: string | null; values?: readonly string[] | null}[];
}

const same = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** Whether every condition is true. Pure. */
export function conditionsMet(conditions: readonly Condition[], f: ConditionFacts): boolean {
  return conditions.every(c => {
    switch (c.kind) {
      case 'service':
        return c.ids.includes(f.appointmentId);
      case 'host':
        return f.hostIds.some(id => c.ids.includes(id));
      case 'length':
        return c.minutes.includes(f.minutes);
      case 'place':
        return c.places.includes(f.place);
      case 'price':
        return f.paid === (c.is === 'paid');
      case 'visit':
        return f.came === (c.is === 'again');
      case 'booked_by':
        return f.byStaff === (c.is === 'staff');
      case 'answer': {
        const said = f.answers.find(a => a.questionId === c.questionId);
        const has = Boolean(said && [c.value, ...(c.was ?? [])].some(name => said.values?.some(v => same(v, name)) || same(said.value ?? '', name)));
        return has === c.is;
      }
      case 'not_coming':
        return !f.coming;
      case 'not_rebooked':
        return !f.again;
      // One a newer version wrote: never sent on a guess.
      default:
        return false;
    }
  });
}

/** Names for a sentence: `a service`, or the ones known. */
export interface ConditionNames {
  service: (id: number) => string | undefined;
  host: (id: number) => string | undefined;
  question: (id: number) => string | undefined;
}

const orList = (items: string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`);

/** `only if it is their first appointment and it is with Ana`; empty without conditions. */
export function describeConditions(conditions: readonly Condition[], names: ConditionNames): string {
  if (!conditions.length) return '';
  const say = (c: Condition): string => {
    switch (c.kind) {
      case 'service':
        return `it is ${orList(c.ids.map(id => names.service(id) ?? 'a chosen appointment'))}`;
      case 'host':
        return `it is with ${orList(c.ids.map(id => names.host(id) ?? 'a chosen host'))}`;
      case 'length':
        return `it is ${orList(c.minutes.map(String))} minutes long`;
      case 'place':
        return `the place is “${orList(c.places.map(p => LOCATION_LABELS[p]))}”`;
      case 'price':
        return c.is === 'paid' ? 'it has a price' : 'it is free';
      case 'visit':
        return c.is === 'first' ? 'it is their first appointment' : 'they came before';
      case 'booked_by':
        return c.is === 'staff' ? 'staff booked it' : 'the client booked it';
      case 'answer':
        return `“${names.question(c.questionId) ?? 'a question'}” ${c.is ? 'is' : 'is not'} “${c.value}”`;
      case 'not_coming':
        return 'they haven’t said they are coming';
      default:
        return 'they haven’t booked again';
    }
  };
  const parts = conditions.map(say);
  return `only if ${parts.length < 2 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`}`;
}

/** The old reminder's words (before 2.2), for the default rules: the migration writes the same text. */
export const DEFAULT_TEXTS: Record<'guest' | 'host', {subject: string; body: string}> = {
  guest: {
    subject: 'Reminder: {{event}}',
    body: 'Hi {{invitee_name}},\n\nA reminder of your booking: {{event}}.\nWhen: {{when}}\n{{location}}',
  },
  host: {
    subject: 'Reminder: {{event}} with {{invitee_name}}',
    body: '{{event}} with {{invitee_name}}\nWhen: {{when}}\n{{location}}',
  },
};

const facts = 'When: {{when}}\n{{location}}';
const toGuest = (subject: string, ...lines: string[]) => ({subject, body: `Hi {{invitee_name}},\n\n${lines.join('\n')}`});
const again = 'You can book another time any day.\n{{booking_url}}';
const toHost = (what: string) => ({subject: `${what}: {{event}} with {{invitee_name}}`, body: DEFAULT_TEXTS.host.body});

/**
 * What a new automation starts with, by who gets it and when (a fixed address reads what a host does). While nobody rewrote
 * a client's, each reads it in their own language: `ruleText` (src/server/automations.ts) says the same in all of them.
 */
export const READY_TEXTS: Record<'guest' | 'host', Record<Trigger, {subject: string; body: string}>> = {
  guest: {
    booked: toGuest('Your booking: {{event}}', 'Thank you for booking {{event}}.', facts),
    before_start: DEFAULT_TEXTS.guest,
    at_start: toGuest('Starting now: {{event}}', 'Your booking starts now: {{event}}.', '{{location}}'),
    ended: toGuest('Thank you: {{event}}', 'Thank you for coming to {{event}}.'),
    rescheduled: toGuest('Rescheduled: {{event}}', 'Your booking for {{event}} is now on {{when}}.', '{{location}}'),
    cancelled: toGuest('Cancelled: {{event}}', 'Your booking for {{event}} on {{when}} is cancelled.', again),
    no_show: toGuest('We missed you: {{event}}', 'We missed you at {{event}} on {{when}}.', 'If something came up, you can book again any time.', '{{booking_url}}'),
    requested: toGuest('Request sent: {{event}}', 'Your request is with the host. It is not booked yet: you get an email as soon as they answer.'),
    approved: toGuest('Confirmed: {{event}}', 'Your booking is confirmed.', facts),
    declined: toGuest('Not booked: {{event}}', 'The host can’t take your request for {{event}} on {{when}}.', again),
    paid: toGuest('Payment received: {{event}}', 'We have received your payment for {{event}}. Thank you!', facts),
    refund_owed: toGuest('Cancelled: {{event}}', 'Your booking for {{event}} on {{when}} is cancelled.', 'Your payment will be refunded.'),
    guests_changed: toGuest('Your booking: {{event}}', 'The guest list of your booking has changed: {{event}}.', facts),
  },
  host: {
    booked: toHost('New booking'),
    before_start: DEFAULT_TEXTS.host,
    at_start: toHost('Starting now'),
    ended: toHost('Finished'),
    rescheduled: toHost('Rescheduled'),
    cancelled: toHost('Cancelled'),
    no_show: toHost('No-show'),
    requested: toHost('New request'),
    approved: toHost('Approved'),
    declined: toHost('Declined'),
    paid: toHost('Paid'),
    refund_owed: toHost('Refund owed'),
    guests_changed: toHost('Guest list changed'),
  },
};
/** What ours said before: a rule that still says it was never rewritten either. */
const FORMER_BODIES: Partial<Record<Trigger, string>> = {
  no_show: toGuest('', 'You were marked as not attending {{event}} on {{when}}.', again).body,
};
/** Which of our own texts for clients this is, untouched. */
export const readyTrigger = (field: 'subject' | 'body', text: string): Trigger | undefined =>
  TRIGGERS.find(trigger => READY_TEXTS.guest[trigger][field] === text || (field === 'body' && FORMER_BODIES[trigger] === text));
/** One of our own texts for clients, untouched: every language has it already. */
export const isReadyText = (field: 'subject' | 'body', text: string) => readyTrigger(field, text) !== undefined;

export const readyText = (trigger: Trigger, recipient: Recipient) => READY_TEXTS[recipient === 'guest' ? 'guest' : 'host'][trigger];

/** The site's own rating email (`askRating`). */
export const RATING_TEXT = {
  subject: 'How was {{event}}?',
  body: 'Hi {{invitee_first_name}},\n\nThank you for coming to {{event}}. How was it?\n\nIt takes a few seconds, and it helps us do better.',
};

/** What "Back to the standard text" fills in, by what the form says now; null: it is still one of ours, or it sends no email. */
export function standardText({trigger, recipient, askRating, action, subject, body}: Pick<AutomationRule, 'trigger' | 'recipient' | 'askRating' | 'action' | 'subject' | 'body'>): {subject: string; body: string} | null {
  if (action) return null;
  const ours = askRating ? RATING_TEXT : readyText(trigger, recipient);
  const kept = (field: 'subject' | 'body', text: string) => text === ours[field] || (recipient === 'guest' && !askRating && isReadyText(field, text));
  return kept('subject', subject.trim()) && kept('body', body.trim()) ? null : ours;
}

/** One rule, as the Site API answers it. */
export interface AutomationRule {
  id: number;
  /** null = every appointment. */
  appointmentId: number | null;
  trigger: Trigger;
  offsetMin: number;
  recipient: Recipient;
  subject: string;
  body: string;
  active: boolean;
  /** A client's "before it starts" email with a "Yes, I'm coming" button. */
  askAttending: boolean;
  /** The site's rating email (Booking settings › Ratings): a "Rate your appointment" button. Never set from here. */
  askRating: boolean;
  /** Recipient `address` only. */
  addressId: number | null;
  conditions: Condition[];
  /** Written where a question has no answer. */
  answerFallback: string;
  /** The subject, the body and `answerFallback` in other languages (src/lib/own-texts.ts); left out while nothing is written. */
  texts?: OwnTexts;
  /** It changes the client's contact and sends nothing (src/lib/contact-actions.ts); left out for a message. */
  action?: ContactAction;
  /** With `action`, in the list only. */
  runs?: RuleRuns;
  position: number;
  updatedAt: string;
}

/** What became of the newest runs of a rule that changes contacts: the last change, and how many of `of` changed nothing. */
export interface RuleRuns {
  lastAt: string | null;
  of: number;
  skipped: number;
}

/** A fixed address emails may go to. */
export interface NoticeAddressItem {
  id: number;
  label: string;
  /** Whole only for holders of `site:booking:emails`; masked otherwise. */
  email: string;
  confirmed: boolean;
  askedAt: string;
  /** Automations that use it. */
  used: number;
}

/** `1 hour before it starts`, `2 days after it is booked` */
export function describeWhen(rule: Pick<AutomationRule, 'trigger' | 'offsetMin'>): string {
  const minutes = rule.offsetMin;
  const span =
    minutes % 1440 === 0 && minutes > 0
      ? `${minutes / 1440} day${minutes === 1440 ? '' : 's'}`
      : minutes % 60 === 0 && minutes > 0
        ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}`
        : `${minutes} minute${minutes === 1 ? '' : 's'}`;
  switch (rule.trigger) {
    case 'before_start':
      return `${span} before it starts`;
    case 'at_start':
      return 'When it starts';
    case 'ended':
      return minutes ? `${span} after it ends` : 'When it ends';
    default:
      return minutes ? TRIGGER_LABELS[rule.trigger].replace(/^When/, `${span} after`) : TRIGGER_LABELS[rule.trigger];
  }
}
