import type {Assignment, BookingStatus, LocationKind} from '../lib/booking';
import {Icon, type IconName, type Tone} from './ui';

/**
 * Small pieces the booking screens share (appointments, bookings, embeds,
 * overview). Look: `src/styles/booking.css` (tags, status badges, agenda) and
 * docs/design/DESIGN-SYSTEM.md. No hex, no inline styles: a type's colour is
 * ONE `.tag-N` class.
 */

/** The six collective hues. */
export const TAGS = [1, 2, 3, 4, 5, 6] as const;
export type TagN = (typeof TAGS)[number];
export const TAG_NAMES: Record<TagN, string> = {1: 'Marigold', 2: 'Fern', 3: 'Lagoon', 4: 'Slate', 5: 'Plum', 6: 'Berry'};

/**
 * An appointment's colour: its stored `tag` (1..6, picked in the appointment drawer). One
 * saved without a tag (`null` = the default) follows its id, which is the creation order, so
 * it still keeps one colour everywhere; so do rows that carry no tag (a booking's appointment).
 */
export const tagOf = (appointment: {id: number; tag?: number | null}): TagN => {
  const stored = appointment.tag;
  if (stored && stored >= 1 && stored <= 6) return stored as TagN;
  return ((((appointment.id - 1) % 6) + 6) % 6 + 1) as TagN;
};
export const tagClass = (appointment: {id: number; tag?: number | null}) => `tag-${tagOf(appointment)}`;

/** What each kind of location is called in the dashboard (the host's view). */
export const LOCATION_LABELS: Record<LocationKind, string> = {
  IN_PERSON: 'In person',
  PHONE_INVITEE: 'Phone: you call the client',
  PHONE_HOST: 'Phone: the client calls you',
  LINK: 'Your meeting link',
  PLATFORM_MEETING: 'Online meeting (here)',
};
/** The same in the lists a place is chosen from: a pasted link is where Zoom, Meet and Teams go, so they are named. */
export const PLACE_CHOICES: Record<LocationKind, string> = {...LOCATION_LABELS, LINK: 'Zoom, Google Meet, Teams (paste your link)'};
export const LOCATION_ICONS: Record<LocationKind, IconName> = {
  IN_PERSON: 'map-pin',
  PHONE_INVITEE: 'phone',
  PHONE_HOST: 'phone',
  LINK: 'link',
  PLATFORM_MEETING: 'video',
};

/** A type's icon tile: `.type-tile.tag-N`. */
export function TypeTile({appointment, small}: {appointment: {id: number}; small?: boolean}) {
  return (
    <span className={`type-tile ${small ? 'is-sm ' : ''}${tagClass(appointment)}`} aria-hidden="true">
      <Icon name="calendar" size={small ? 16 : 18} />
    </span>
  );
}

/** Booking statuses: ONE map to tones and words (DESIGN-SYSTEM 6.8). */
export const BOOKING_STATUS: Record<BookingStatus, {label: string; tone: Tone; data: string; icon: IconName}> = {
  CONFIRMED: {label: 'Confirmed', tone: 'success', data: 'confirmed', icon: 'check'},
  PENDING_PAYMENT: {label: 'Pending payment', tone: 'warning', data: 'pending', icon: 'clock'},
  PENDING_APPROVAL: {label: 'Request', tone: 'warning', data: 'pending', icon: 'clock'},
  CANCELLED: {label: 'Cancelled', tone: 'neutral', data: 'cancelled', icon: 'x'},
  NO_SHOW: {label: 'No-show', tone: 'danger', data: 'no-show', icon: 'user-x'},
};

/** Icon + word, never colour alone (`.booking-status[data-status]`). */
export function BookingStatusBadge({status}: {status: BookingStatus}) {
  const info = BOOKING_STATUS[status] ?? BOOKING_STATUS.CONFIRMED;
  return (
    <span className="booking-status" data-status={info.data}>
      <Icon name={info.icon} size={14} className="booking-status-icon" />
      {info.label}
    </span>
  );
}

/** "45 min", "1 h", "1 h 30 min". */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** "Group · 8 seats" / "1:1". */
export const capacityLabel = (capacity: number) => (capacity > 1 ? `Group · ${capacity} seats` : '1:1');

/** The public booking page of an appointment. */
export const bookingUrl = (slug: string) => `${window.location.origin}/book/${encodeURIComponent(slug)}/`;

/** "£45.00" from minor units. */
export const formatMoney = (amountCents: number, currency: string) => {
  try {
    const format = new Intl.NumberFormat(undefined, {style: 'currency', currency});
    // Yen have no cents: the smallest unit is the currency's own.
    return format.format(amountCents / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
  } catch {
    return `${(amountCents / 100).toFixed(2)} ${currency}`;
  }
};

/** Hand a file to the browser's downloads. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Copy text to the clipboard; false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** `YYYY-MM-DD` of an instant in the browser's zone. */
export const localDateKey = (iso: string | Date) => {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const timeFormat = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit'});
export const formatTime = (iso: string) => timeFormat.format(new Date(iso));
export const formatTimeRange = (start: string, end: string) => `${formatTime(start)}–${formatTime(end)}`;
/** The year too, half a year or more away in another one: "Wed, Dec 30" of which year? */
const yearOf = (at: Date) => (at.getFullYear() !== new Date().getFullYear() && Math.abs(at.getTime() - Date.now()) > 180 * 86_400_000 ? {year: 'numeric' as const} : {});
export const formatDay = (iso: string) => {
  const at = new Date(iso);
  return new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short', ...yearOf(at)}).format(at);
};
export const formatWhen = (iso: string) => {
  const at = new Date(iso);
  return new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short', ...yearOf(at), hour: 'numeric', minute: '2-digit'}).format(at);
};

/** "Now" while it runs, "In 25 min" when it starts within the hour, else null. */
export function whenChip(start: string, end: string, now: number): {label: string; now: boolean} | null {
  const s = new Date(start).getTime();
  const e = new Date(end).getTime();
  if (now >= s && now < e) return {label: 'Now', now: true};
  const minutes = Math.ceil((s - now) / 60_000);
  if (minutes > 0 && minutes <= 60) return {label: `In ${minutes} min`, now: false};
  return null;
}

/** Who meets the client, on a service's card. */
export const ASSIGNMENT_LABELS: Record<Assignment, string> = {
  SINGLE: 'One host',
  ROUND_ROBIN: 'Round robin',
  COLLECTIVE: 'Collective',
  FIXED_ROTATING: 'Fixed host and round robin',
};
