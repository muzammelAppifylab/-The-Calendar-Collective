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

export const TRIGGERS = ['booked', 'before_start', 'at_start', 'rescheduled', 'ended', 'cancelled', 'no_show'] as const;
export type Trigger = (typeof TRIGGERS)[number];

export const RECIPIENTS = ['guest', 'host'] as const;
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
  no_show: 'When marked as a no-show',
};

/** What the offset means for each trigger (`at_start` has none). */
export const OFFSET_LABELS: Record<Trigger, string | null> = {
  booked: 'Minutes after the booking',
  before_start: 'Minutes before the start',
  at_start: null,
  rescheduled: 'Minutes after the change',
  ended: 'Minutes after the end',
  cancelled: 'Minutes after the cancellation',
  no_show: 'Minutes after it is marked',
};

/** Limits, the same in the validator, the CHECK constraints and the form. */
export const AUTOMATION_LIMITS = {
  subject: 150,
  body: 4000,
  /** 7 days, as the old reminder. `before_start` starts at 5 minutes; `at_start` is always 0. */
  offsetMin: {min: 0, max: 10080},
  beforeStartMin: 5,
  /** Rules for every appointment, and per appointment. */
  globalRules: 20,
  perAppointment: 10,
  position: {min: 0, max: 9999},
} as const;

/** The `{{tags}}` a subject or body may hold, with what each becomes (the dashboard's help list). */
export const VARIABLES = [
  {name: 'invitee_name', help: 'The guest’s full name', sample: 'Maria Lopez'},
  {name: 'invitee_first_name', help: 'The guest’s first name', sample: 'Maria'},
  {name: 'event', help: 'The appointment’s title', sample: 'Intro call'},
  {name: 'when', help: 'Date and time, in the reader’s time zone', sample: 'Monday, November 2, 2026 at 9:30 AM (Europe/London)'},
  {name: 'duration', help: 'How long it is', sample: '30 minutes'},
  {name: 'location', help: 'Where, or how to join', sample: 'Join: use the Join link in your confirmation email.'},
  {name: 'host_name', help: 'Who it is with (every host of a group meeting)', sample: 'Sam Rivera'},
  {name: 'booking_url', help: 'The appointment’s booking page (to book again)', sample: 'https://example.com/book/intro-call/'},
] as const;
export type VariableName = (typeof VARIABLES)[number]['name'];
const VARIABLE_NAMES: ReadonlySet<string> = new Set(VARIABLES.map(v => v.name));

/**
 * What is wrong with a subject or body's tags, or null. Every `{{` must open a known tag
 * (`{{ name }}`, spaces allowed): an unknown one would reach the reader as it is, and a lone `{{` is
 * refused by the platform.
 */
export function templateProblem(text: string): string | null {
  const rest = text.replace(/\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g, (whole, name: string) => (VARIABLE_NAMES.has(name) ? '' : whole));
  const unknown = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/.exec(rest);
  if (unknown) return `{{${unknown[1]}}} is not a variable. Use one from the list.`;
  if (rest.includes('{{') || rest.includes('}}')) return 'Write a variable as {{name}}, from the list.';
  return null;
}

/** The old reminder's words (before 2.2), for the default rules: the migration writes the same text. */
export const DEFAULT_TEXTS: Record<Recipient, {subject: string; body: string}> = {
  guest: {
    subject: 'Reminder: {{event}}',
    body: 'Hi {{invitee_name}},\n\nA reminder of your booking: {{event}}.\nWhen: {{when}}\n{{location}}',
  },
  host: {
    subject: 'Reminder: {{event}} with {{invitee_name}}',
    body: '{{event}} with {{invitee_name}}\nWhen: {{when}}\n{{location}}',
  },
};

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
  /** The site's rating email (Booking settings › Ratings): a "Rate your visit" button. Never set from here. */
  askRating: boolean;
  position: number;
  updatedAt: string;
}

/** `Before it starts · 60 minutes` */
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
      return minutes ? `${span} after: ${TRIGGER_LABELS[rule.trigger].toLowerCase()}` : TRIGGER_LABELS[rule.trigger];
  }
}
