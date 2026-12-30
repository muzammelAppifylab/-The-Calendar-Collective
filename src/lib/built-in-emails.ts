import type {AutomationRule, Trigger} from './automations';

/**
 * The emails a booking sends by itself (src/server/booking-notices.ts), as the dashboard's Emails screen lists them beside
 * the owner's own. Browser-safe. Their words are ours; only the client's "cancelled" and "no-show" ones can be turned off
 * (per service, `notify_cancelled` and `notify_no_show`): a client who isn't told of the rest would come at the wrong time.
 */
export type EmailGroup = 'visit' | 'changes' | 'requests' | 'payments' | 'waiting';

export const EMAIL_GROUPS: {value: EmailGroup; label: string; triggers: readonly Trigger[]}[] = [
  {value: 'visit', label: 'Before and after', triggers: ['booked', 'before_start', 'at_start', 'ended', 'no_show']},
  {value: 'changes', label: 'Changes', triggers: ['rescheduled', 'cancelled', 'guests_changed']},
  {value: 'requests', label: 'Requests', triggers: ['requested', 'approved', 'declined']},
  {value: 'payments', label: 'Payments', triggers: ['paid', 'refund_owed']},
  // No automation can be about it: only ours.
  {value: 'waiting', label: 'Waiting list', triggers: []},
];

/** The two with a switch, as the Site API names them. */
export type BuiltInSwitch = 'cancelled' | 'noShow';

/** For how many services each is on (`GET /site-api/automations/built-in`). */
export type BuiltInSwitches = {services: number} & Record<BuiltInSwitch, number>;

export interface BuiltInEmail {
  /** The trigger of the same moment, or a name of its own where there is none (`after` says when that is). */
  id: string;
  group: EmailGroup;
  /** Right after this moment of its group; null: before them all. */
  after?: Trigger | null;
  when: string;
  /** What the client gets; null: nothing. */
  guest: string | null;
  /** What the hosts get, each as they chose; null: nothing. */
  host: string | null;
  /** The switch of the client's email; none: always sent. */
  turns?: BuiltInSwitch;
}

export const BUILT_IN_EMAILS: readonly BuiltInEmail[] = [
  {id: 'booked', group: 'visit', when: 'When it is booked', guest: 'Confirmation, with a link to change or cancel', host: 'New booking'},
  {id: 'recording_ready', group: 'visit', after: 'ended', when: 'When a recording is ready', guest: null, host: 'A recording to save, and once more before it is deleted'},
  {id: 'recording_saved', group: 'visit', after: 'ended', when: 'When a saved recording can be watched', guest: 'A link to watch it, if the appointment shares it with them', host: null},
  {id: 'low_rating', group: 'visit', after: 'ended', when: 'When a client gives a low rating', guest: null, host: 'A low rating'},
  {id: 'no_show', group: 'visit', when: 'When it is marked as a no-show', guest: 'We missed you', host: null, turns: 'noShow'},
  {id: 'no_show_undone', group: 'visit', after: 'no_show', when: 'When a no-show was a mistake', guest: 'Our mistake, if they were told', host: null},
  {id: 'rescheduled', group: 'changes', when: 'When it is rescheduled', guest: 'The new time', host: 'The new time'},
  {id: 'cancelled', group: 'changes', when: 'When it is cancelled', guest: 'Cancelled', host: 'Cancelled', turns: 'cancelled'},
  {id: 'changed', group: 'changes', when: 'When the host or the place changes', guest: 'The new host, address, number or link', host: 'The same'},
  {id: 'requested', group: 'requests', when: 'When a request comes in', guest: 'Request sent', host: 'New request, to answer'},
  {id: 'request_waiting', group: 'requests', after: 'requested', when: 'When a request is still not answered', guest: null, host: 'A reminder, once'},
  {id: 'request_withdrawn', group: 'requests', after: 'requested', when: 'When a client takes back a request', guest: null, host: 'Request taken back'},
  {id: 'approved', group: 'requests', when: 'When a request is approved', guest: 'Confirmation', host: 'New booking'},
  {id: 'declined', group: 'requests', when: 'When a request is declined or not answered', guest: 'Not booked', host: 'Only when nobody answered'},
  {id: 'to_pay', group: 'payments', after: null, when: 'When a request is approved but still to be paid', guest: 'A link to pay, and until when', host: null},
  {id: 'pay_reminder', group: 'payments', after: null, when: 'When an approved request is still not paid', guest: 'A reminder to pay, once', host: null},
  {id: 'not_paid', group: 'payments', after: null, when: 'When an approved request is not paid in time', guest: 'Not booked', host: 'Not paid in time'},
  {id: 'paid_late', group: 'payments', after: 'paid', when: 'When they pay too late to be booked', guest: 'Not booked, and the payment is refunded', host: 'Refund owed, always sent'},
  {id: 'refund_owed', group: 'payments', when: 'When a refund is owed', guest: 'In the “Cancelled” email', host: 'In the “Cancelled” email, always sent'},
  {id: 'waiting_joined', group: 'waiting', when: 'When they join the waiting list', guest: 'You are on the list, with a link to leave it', host: null},
  {id: 'waiting_offer', group: 'waiting', when: 'When a time opens for them', guest: 'The time, and until when it is kept', host: null},
  {id: 'waiting_taken', group: 'waiting', when: 'When your team books the time kept for them', guest: 'It is taken, and they stay on the list', host: null},
];

/** Where a moment stands in its group, in the order they happen: what comes `after` one is between it and the next. */
export function momentOrder(triggers: readonly Trigger[], moment: Pick<BuiltInEmail, 'id' | 'after'>): number {
  if (moment.after === null) return -1;
  const n = triggers.indexOf((moment.after ?? moment.id) as Trigger);
  return n < 0 ? triggers.length : moment.after ? n + 0.5 : n;
}

/** An own email this soon after the moment comes together with the built-in one. */
const TOGETHER_MIN = 60;

/** The built-in email that goes to the same person at the same moment. A booking paid online or approved is confirmed then. */
const SAME: Record<'guest' | 'host', Partial<Record<Trigger, string>>> = {
  guest: {
    booked: 'confirmation',
    approved: 'confirmation',
    paid: 'confirmation',
    rescheduled: '“Rescheduled” email',
    cancelled: '“Cancelled” email',
    no_show: '“We missed you” email',
    requested: '“Request sent” email',
    declined: '“Not booked” email',
    refund_owed: '“Cancelled” email',
  },
  host: {
    booked: '“New booking” email',
    approved: '“New booking” email',
    paid: '“New booking” email',
    rescheduled: '“Rescheduled” email',
    cancelled: '“Cancelled” email',
    requested: '“New request” email',
    refund_owed: '“Cancelled” email',
  },
};

/** What the reader of this own email gets from the site at the same moment, or null. `on`: the two switches, for its services. */
export function secondEmail(rule: Pick<AutomationRule, 'trigger' | 'recipient' | 'offsetMin'>, on: Record<BuiltInSwitch, boolean>): string | null {
  if (rule.recipient === 'address' || rule.offsetMin >= TOGETHER_MIN) return null;
  if (rule.recipient === 'guest' && ((rule.trigger === 'no_show' && !on.noShow) || ((rule.trigger === 'cancelled' || rule.trigger === 'refund_owed') && !on.cancelled))) return null;
  return SAME[rule.recipient][rule.trigger] ?? null;
}
