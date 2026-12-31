import type {BookingLocation, BookingStatus} from './booking';
import {CLOCK, clockTag} from './i18n/dates';
import {type Say, SLOT} from './i18n/translate';
import type {OwnTexts} from './own-texts';

/**
 * The booking a payment was for, as its own buyer sees it on the thanks pages (`/thanks/`,
 * `/thanks-provider/`; `src/server/paid-booking.ts` makes it, `PaymentOutcome.astro` shows it).
 */
export interface PaidBooking {
  id: number;
  status: BookingStatus;
  /** `paid_slot_taken`: the time went to someone else while the buyer paid. */
  cancelReason: string | null;
  needsRefund: boolean;
  /** ISO instants (UTC). */
  startsAt: string;
  endsAt: string;
  /** The booking's own time zone (the one it was booked in). */
  timezone: string;
  /** `bookAgain`: its page takes another booking. `changes`: they may cancel or move it by themselves. */
  appointment: {title: string; texts?: OwnTexts; slug: string; tag: number | null; bookAgain: boolean; changes: boolean};
  /** As the client may see it: the host's link once confirmed, their own number masked. */
  location: BookingLocation;
  /** Who it is with; null when nobody is named. */
  host: string | null;
  /** Unpaid: the time is kept for them until then (ISO); null once it is paid or gone. */
  heldUntil: string | null;
  /** Approved by its host first, and still to be paid: the way back to that request, where it can be paid again; null = anything else. */
  backPath: string | null;
  /** Google's "add to calendar" link; null unless the booking is confirmed. */
  googleUrl: string | null;
  /** The owner's own thank-you page, with the booking's details when they asked for them; null = none, or not confirmed. */
  nextUrl: string | null;
}

/** What a payment came to, for the person who paid. */
export type PaymentState =
  | 'booked'
  | 'paid'
  | 'slot_taken'
  | 'cancelled'
  | 'waiting'
  | 'refunded'
  | 'failed'
  | 'missing';

/**
 * The payment's status and its booking (only its owner gets one) → what the page says. "Booked" needs a
 * confirmed booking: money that arrived for one still on hold is `waiting`, never a promise. Pure.
 */
export function paymentState(checkout: {status: string} | null, booking: Pick<PaidBooking, 'status' | 'cancelReason'> | null): PaymentState {
  if (!checkout) return 'missing';
  if (checkout.status === 'open') return 'waiting';
  if (checkout.status === 'refunded') return 'refunded';
  if (checkout.status !== 'paid') return 'failed';
  if (!booking) return 'paid';
  if (booking.status === 'PENDING_PAYMENT') return 'waiting';
  if (booking.status === 'CANCELLED') return booking.cancelReason === 'paid_slot_taken' ? 'slot_taken' : 'cancelled';
  return 'booked';
}

/** `Thursday 24 December 2026`, `2:00 PM – 2:45 PM`, `Europe/London`: in the booking's own time zone. */
export function paidWhen(b: Pick<PaidBooking, 'startsAt' | 'endsAt' | 'timezone'>, t?: Say): {date: string; time: string; zone: string} {
  const start = new Date(b.startsAt);
  const timeZone = b.timezone;
  const date = new Intl.DateTimeFormat(t?.tag ?? 'en-GB', {weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone}).format(start);
  const day = t && t.lang !== 'en' ? date : date.replace(',', '');
  const time = new Intl.DateTimeFormat(clockTag(t), {...CLOCK, timeZone});
  return {date: day, time: `${time.format(start)} – ${time.format(new Date(b.endsAt))}`, zone: timeZone.replaceAll('_', ' ')};
}

/** "3:00 PM", with the day before it when that isn't today: until when a time is kept, in the booking's own time zone. */
export function heldTime(until: Date, timeZone: string, t: Say, now = new Date()): string {
  const day = new Intl.DateTimeFormat('en-CA', {timeZone});
  const date = day.format(until) === day.format(now) ? {} : ({weekday: 'short', day: 'numeric', month: 'short'} as const);
  return new Intl.DateTimeFormat(clockTag(t), {...date, ...CLOCK, timeZone}).format(until);
}

/** Where, in words, for the client. */
export function paidWhere(location: BookingLocation, say: (text: string) => string = text => text, t?: Say): string {
  if (t) return whereInWords(location, say, t);
  switch (location.kind) {
    case 'IN_PERSON':
      return location.value || (location.later ? 'In person: you’ll get the address after booking' : say('In person: the host will tell you where'));
    case 'PHONE_HOST':
      return location.value ? `${say('Phone call: call the host on')} ${location.value}` : say('Phone call: you call the host');
    case 'PHONE_INVITEE':
      return `${say('Phone call: the host calls you')}${location.value ? ` on ${location.value}` : ''}`;
    default:
      return 'Online: the joining link is in your confirmation email';
  }
}

function whereInWords({kind, value, later}: BookingLocation, say: (text: string) => string, t: Say): string {
  // Only our sentence takes the owner's words, never the number in it.
  const on = (key: 'where.callHost' | 'where.hostCallsOn', number: string) => say(t(key, {number: SLOT})).replace(SLOT, () => number);
  switch (kind) {
    case 'IN_PERSON':
      return value || (later ? t('where.inPersonLater') : say(t('where.hostTells')));
    case 'PHONE_HOST':
      return value ? on('where.callHost', value) : say(t('place.PHONE_HOST'));
    case 'PHONE_INVITEE':
      return value ? on('where.hostCallsOn', value) : say(t('where.hostCalls'));
    default:
      return t('where.linkInEmail');
  }
}
