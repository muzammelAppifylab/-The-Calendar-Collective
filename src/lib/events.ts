import {CLOCK, clockTag, dateTag} from './i18n/dates';
import {SOURCE} from './i18n/languages';
import type {BrowserSay, Say} from './i18n/translate';
import type {Money, SaleStatus} from './sales';

/** Events with a sign-up page, an agenda and tickets (docs/FEATURE-LIST.md K16): what the pages, the Site API and the dashboard share. Browser-safe. */
export const EVENT_LIMITS = {
  title: 120,
  description: 5000,
  place: 500,
  agenda: 30,
  agendaTitle: 160,
  speaker: 120,
  kinds: 10,
  kindName: 60,
  /** Tickets of one kind for one person. */
  perPerson: 20,
  seats: 100_000,
  /** Days ahead an event may be, and days it may last. */
  aheadDays: 730,
  lastsDays: 31,
  /** The site's own room is open this long at most (docs/agent/meetings.md), and can be opened this early. */
  roomMin: 300,
  roomEarlyMin: 60,
  /** People in it at once, whoever opens it included (src/platform/meetings.ts); a smaller package holds fewer. */
  roomPeople: 300,
  /** Minutes seats are kept while somebody pays. */
  holdMin: 30,
  name: 80,
  page: 20,
  people: 50,
  /** Somebody's own list: this many to come, and this many past or cancelled. */
  mine: 50,
  /** Below this many, a page says how many are left. */
  fewLeft: 10,
} as const;

/** `ADDRESS`: shown to everybody. `LINK`: only on the ticket page. `ROOM`: the site's own webinar room. */
export const PLACE_KINDS = ['ADDRESS', 'LINK', 'ROOM'] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];
export type EventStatus = 'DRAFT' | 'LIVE' | 'CANCELLED';

/** What the page of an event says about signing up. */
export type SignUpState = 'open' | 'soon' | 'full' | 'closed' | 'over' | 'cancelled';

/** Whether anybody can sign up now, leaving seats aside. Pure. */
export function signUpState(e: {status: string; startsAt: Date | string; endsAt: Date | string; opensAt: Date | string | null; closesAt: Date | string | null}, now = Date.now()): Exclude<SignUpState, 'full'> {
  const at = (d: Date | string) => new Date(d).getTime();
  if (e.status === 'CANCELLED') return 'cancelled';
  if (at(e.endsAt) <= now) return 'over';
  if (e.opensAt && at(e.opensAt) > now) return 'soon';
  return at(e.closesAt ?? e.startsAt) <= now ? 'closed' : 'open';
}

/** Seats somebody can still have of one kind; null = as many as they like. Pure. */
export function seatsLeft(event: {seats: number | null; taken: number}, kind: {seats: number | null; taken: number}): number | null {
  const left = [event, kind].flatMap(x => (x.seats === null ? [] : [Math.max(0, x.seats - x.taken)]));
  return left.length ? Math.min(...left) : null;
}

/** The most tickets an event can sell; null = no end. Pure. */
export function mostTickets(e: {seats: number | null; kinds: {seats: number | null}[]}): number | null {
  const kinds = e.kinds.reduce<number | null>((sum, k) => (sum === null || k.seats === null ? null : sum + k.seats), 0);
  return e.seats === null ? kinds : kinds === null ? e.seats : Math.min(e.seats, kinds);
}

/** From when the site's room can be opened: before the start, but never so early that it would close before the event ends. Pure. */
export const roomOpensAt = (e: {startsAt: Date | string; endsAt: Date | string}) =>
  Math.max(new Date(e.startsAt).getTime() - EVENT_LIMITS.roomEarlyMin * 60_000, new Date(e.endsAt).getTime() - EVENT_LIMITS.roomMin * 60_000);

/* ------------------------------- the code ------------------------------- */

/** No letter or digit that looks like another one. */
export const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
export const CODE_LENGTH = 8;
/** `K7QM2XRA` → `K7QM-2XRA` */
export const codeText = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;
/** What somebody typed or scanned, as it is stored; null when it can't be a code. The ticket's QR holds a link that ends in it. */
export function readCode(typed: unknown): string | null {
  if (typeof typed !== 'string' || typed.length > 500) return null;
  const text = /[?&]code=([^&#]+)/.exec(typed)?.[1] ?? typed;
  const code = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.length === CODE_LENGTH && [...code].every(ch => CODE_LETTERS.includes(ch)) ? code : null;
}

/* ------------------------------- the pages ------------------------------- */

export interface EventPlace {
  kind: PlaceKind;
  /** The address; null for the kinds that aren't shown to everybody. */
  text: string | null;
}

/** `/events/`: one event. */
export interface EventCard {
  slug: string;
  title: string;
  banner: string | null;
  startsAt: string;
  endsAt: string;
  timezone: string;
  place: EventPlace;
  /** Every ticket is free. */
  free: boolean;
}

export interface TicketKind {
  id: number;
  name: string;
  free: boolean;
  /** What one costs now; null = free, or not for sale right now. */
  price: Money | null;
  /** How many are left, once there are few; 0 = none, null = enough. */
  left: number | null;
  /** The most one person can take now. */
  max: number;
}

/** `/events/<slug>/`. */
export interface EventPage extends EventCard {
  description: string;
  agenda: {at: string; title: string; speaker: string}[];
  state: SignUpState;
  opensAt: string | null;
  closesAt: string | null;
  kinds: TicketKind[];
  /** Without an account: free tickets, paid ones. */
  guests: {free: boolean; paid: boolean};
  /** False: emails aren't going out, so the page doesn't promise one. */
  emails: boolean;
}

export type SignUpStatus = 'HELD' | 'CONFIRMED' | 'CANCELLED';
/** `expired`: not paid in time. `left`: they gave it back. `full`: paid too late. `refunded`: what they paid went back. `staff`, `event`: called off for them, for everybody. */
export type LostReason = 'expired' | 'left' | 'full' | 'refunded' | 'staff' | 'event';

/** `/ticket/<ref>/`: one person's own page. */
export interface TicketPage {
  event: {title: string; slug: string; startsAt: string; endsAt: string; timezone: string; place: EventPlace; cancelled: boolean; over: boolean};
  status: SignUpStatus;
  reason: LostReason | null;
  name: string;
  ticket: string;
  quantity: number;
  free: boolean;
  /** Once it is theirs. */
  code: string | null;
  /** What the QR code at the door holds. */
  scan: string | null;
  /** Until when unpaid seats are kept. */
  heldUntil: string | null;
  /** What there is to pay; null = nothing, or not for sale right now. */
  price: Money | null;
  /** The payment this browser came back from (`?checkout=`). */
  payment: {status: SaleStatus; amount: Money} | null;
  refund: 'owed' | 'sent' | null;
  /** Once it is theirs: the owner's own link, the site's room. */
  link: string | null;
  room: 'waiting' | 'open' | null;
  calendarUrl: string | null;
  /** They can give it back themselves. */
  canLeave: boolean;
  /** What they signed up in, when that was kept. */
  language?: string;
}

/** Somebody's own tickets of one kind, in their list. */
export interface MyTicket {
  id: number;
  /** `/ticket/<ref>/`; null without the site's secret. */
  path: string | null;
  title: string;
  startsAt: string;
  endsAt: string;
  place: EventPlace;
  ticket: string;
  quantity: number;
  status: SignUpStatus;
  /** Not paid yet: until when the seats are kept. */
  heldUntil: string | null;
  /** Theirs (or kept while they pay), and not over. */
  upcoming: boolean;
}

/* ------------------------------- the dashboard ------------------------------- */

export interface AgendaInput {
  /** `2026-11-02T10:00`, on the clock of the event's time zone. */
  at: string;
  title: string;
  speaker: string;
}
export interface KindInput {
  /** One that is there already. */
  id: number | null;
  name: string;
  /** Null = free. */
  priceKey: string | null;
  /** Null = as many as the event has; 0 = not sold any more. */
  seats: number | null;
  perPerson: number;
}

/** What staff save. Every time is on the clock of `timezone`, as `2026-11-02T10:00`. */
export interface EventInput {
  title: string;
  description: string;
  /** Left out = as it is. */
  bannerFileId?: string | null;
  startsAt: string;
  endsAt: string;
  timezone: string;
  place: {kind: PlaceKind; value: string};
  opensAt: string | null;
  closesAt: string | null;
  seats: number | null;
  /** Whose time it takes; null = nobody's. Left out = as it is (a new one: whoever makes it). */
  hostId?: number | null;
  /** One reminder a day before. Left out = as it is (a new one: yes). */
  remind?: boolean;
  live: boolean;
  agenda: AgendaInput[];
  kinds: KindInput[];
}

export interface EventRow {
  id: number;
  title: string;
  slug: string;
  status: EventStatus;
  startsAt: string;
  endsAt: string;
  timezone: string;
  seats: number | null;
  /** Seats that are somebody's, and seats kept while they pay. */
  confirmed: number;
  held: number;
  arrived: number;
  /** Payments that have to go back. */
  refunds: number;
}

/** The email to everybody with a ticket: it moved, it is off, or it is tomorrow. */
export interface EventNotice {
  kind: 'moved' | 'cancelled' | 'reminder';
  status: 'sending' | 'sent' | 'stopped';
  problem: string | null;
  total: number;
  sent: number;
  at: string;
}

export interface EventDetail extends EventRow {
  /** `/events/<slug>/`, once it is there. */
  path: string | null;
  banner: {fileId: string; url: string} | null;
  /** As the form shows it. */
  form: EventInput;
  /** `locked`: somebody has it, is paying for it or paid for it, so its price stays. */
  kinds: (KindInput & {id: number; confirmed: number; held: number; locked: boolean})[];
  /** Somebody signed up once, whatever became of it: it can be cancelled, not deleted. */
  used: boolean;
  /** Sent back when it is saved: somebody else's change in between is not overwritten. */
  seen: string;
  /** People whose ticket is theirs. */
  people: number;
  notice: EventNotice | null;
  /** Bookings its host has at that time. */
  hostBookings: number;
  /** The site's room can be opened now. */
  roomOpen: boolean;
  canEdit: boolean;
}

export interface EventPerson {
  id: number;
  name: string;
  /** In full only for holders of `site:booking:emails`; masked otherwise. */
  email: string | null;
  ticket: string;
  quantity: number;
  status: SignUpStatus;
  reason: LostReason | null;
  code: string;
  arrived: number;
  arrivedAt: string | null;
  createdAt: string;
  /** They asked to be forgotten. */
  erased: boolean;
  /** What they paid; null = nothing. */
  paid: Money | null;
  refund: 'owed' | 'sent' | null;
  /** Payments of theirs that have to go back, to be marked once they did. */
  owed: number[];
}

export const PEOPLE_FILTERS = ['coming', 'here', 'cancelled'] as const;
export type PeopleFilter = (typeof PEOPLE_FILTERS)[number];

/* ------------------------------- in words ------------------------------- */

const format = (options: Intl.DateTimeFormatOptions, timeZone: string, tag = dateTag()) => {
  try {
    return new Intl.DateTimeFormat(tag, {...options, timeZone});
  } catch {
    return new Intl.DateTimeFormat(tag, {...options, timeZone: 'UTC'});
  }
};
const DAY = {weekday: 'long', day: 'numeric', month: 'long', year: 'numeric'} as const;

/** `Monday 2 November 2026`: put together here, as browsers disagree on the comma. `t`, here and below: in a client's language. */
export function eventDay(at: string, timeZone: string, t?: BrowserSay): string {
  if (t && t.lang !== SOURCE) return format(DAY, timeZone, t.tag).format(new Date(at));
  const parts = format(DAY, timeZone).formatToParts(new Date(at));
  return (['weekday', 'day', 'month', 'year'] as const).map(type => parts.find(p => p.type === type)?.value ?? '').join(' ');
}
/** `10:00 AM`, as the booking pages and emails write it. */
export const eventHour = (at: string, timeZone: string, t?: BrowserSay) => format(CLOCK, timeZone, clockTag(t)).format(new Date(at));

/** `Monday 2 November 2026, 10:00 AM to 12:00 PM`, or with both days when it ends on another one. Pure. */
export function eventWhen(startsAt: string, endsAt: string, timeZone: string, t?: BrowserSay): string {
  const [from, to] = [eventDay(startsAt, timeZone, t), eventDay(endsAt, timeZone, t)];
  const [start, end] = [eventHour(startsAt, timeZone, t), eventHour(endsAt, timeZone, t)];
  if (t) return from === to ? t('event.when', {date: from, from: start, until: end}) : t('event.days', {date: from, from: start, last: to, until: end});
  return from === to ? `${from}, ${start} to ${end}` : `${from}, ${start} to ${to}, ${end}`;
}

/** `Europe/London` → `London time`: beside the hours, as everybody sees the event's own clock. */
export function zoneText(timeZone: string, t?: Say): string {
  if (timeZone === 'UTC') return 'UTC';
  const city = timeZone.split('/').at(-1)!.replace(/_/g, ' ');
  return t ? t('event.zone', {city}) : `${city} time`;
}

export const placeText = (place: EventPlace, t: Say) => place.text ?? t('where.online');
export const seatsText = (n: number) => `${n} ${n === 1 ? 'seat' : 'seats'}`;

/** A time on the event's clock (`2026-11-02T10:00`), moved by as much as the start went `from` → `to`. Pure. */
export function movedAlong(at: string, from: string, to: string): string {
  const time = (text: string) => new Date(`${text}Z`).getTime();
  const moved = new Date(time(at) + time(to) - time(from));
  return Number.isNaN(moved.getTime()) || moved.getUTCFullYear() > 9999 ? at : moved.toISOString().slice(0, 16);
}
