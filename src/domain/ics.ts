/**
 * Calendar files and "Add to Google Calendar" links for a booking (docs/CALENDLY-PARITY-DESIGN.md §4,
 * "Emails and `.ics`"). Pure: no database, no clock (the caller passes `now`).
 *
 * One VEVENT per booking, UID = `booking-<id>@<site host>`, SEQUENCE = the booking's `version` (+1 on
 * every reschedule and cancel), so a calendar app that opens the file again (a reschedule, a CANCEL)
 * replaces its entry instead of adding a second one.
 *
 * Times are written in UTC (`…Z`): no VTIMEZONE block (Outlook is picky about those), and summer time
 * can't shift anything, as the instant is already resolved. The booker's zone goes in X-WR-TIMEZONE as
 * a display hint for Apple and Google.
 *
 * People who are invited (a booking's guests, step 2.5) are ATTENDEE lines: `mailto:` the address, CN
 * their name (or the address), quoted, with no `"` inside (RFC 5545 §3.2: a parameter value can't hold one).
 *
 * RFC 5545: CRLF line ends, TEXT escaping of `\ ; ,` and new lines, folding at 75 octets in UTF-8
 * without splitting a character.
 */
import type {Say} from '../lib/i18n/translate';

export const ICS_PRODID = '-//The Calendar Collective//Booking//EN';
const MAX_LINE_OCTETS = 75;

export interface IcsInput {
  uid: string;
  title: string;
  description?: string | null;
  startAt: Date;
  endAt: Date;
  /** The booker's IANA zone (a display hint). */
  timezone?: string | null;
  location?: string | null;
  url?: string | null;
  /** PUBLISH for a booking that stands, CANCEL once it is cancelled. */
  method?: 'PUBLISH' | 'CANCEL';
  /** The booking's version: higher on every change, so apps replace their copy. */
  sequence: number;
  /** DTSTAMP: when this file was made. */
  now: Date;
  /** People invited: one ATTENDEE line each. */
  attendees?: IcsAttendee[];
}

export interface IcsAttendee {
  email: string;
  name?: string | null;
}

/** A parameter value (CN): quoted, with no `"` or line break inside. */
const paramValue = (value: string) => `"${value.replace(/["\r\n]+/g, ' ').trim()}"`;

/** `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN="Ana":mailto:ana@example.com` */
export function attendeeLine(a: IcsAttendee): string {
  return `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN=${paramValue(a.name || a.email)}:mailto:${oneLine(a.email).replace(/\s+/g, '')}`;
}

/** `booking-42@bookings.example.com` */
export function bookingUid(bookingId: number, siteHost: string): string {
  return `booking-${bookingId}@${siteHost.toLowerCase()}`;
}

/** `20261106T103000Z` */
export function toUtcBasic(instant: Date): string {
  return instant.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** TEXT value escaping (RFC 5545 §3.3.11). */
export function escapeIcsText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
}

/** Values that are not TEXT (a URI, an id, a zone) can't be escaped, only kept on one line. */
const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ');

function utf8Length(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
}

/** One content line folded into physical lines of at most 75 octets (RFC 5545 §3.1). */
export function foldLine(line: string): string {
  const out: string[] = [];
  let current = '';
  let octets = 0;
  for (const char of line) {
    const size = utf8Length(char);
    // A continuation line starts with a space, which counts toward the 75.
    if (octets + size > MAX_LINE_OCTETS) {
      out.push(current);
      current = ' ';
      octets = 1;
    }
    current += char;
    octets += size;
  }
  out.push(current);
  return out.join('\r\n');
}

export function buildIcs(input: IcsInput): string {
  const method = input.method ?? 'PUBLISH';
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${ICS_PRODID}`, 'CALSCALE:GREGORIAN', `METHOD:${method}`];
  if (input.timezone) lines.push(`X-WR-TIMEZONE:${oneLine(input.timezone)}`);
  lines.push(
    'BEGIN:VEVENT',
    `UID:${oneLine(input.uid)}`,
    `SEQUENCE:${Math.max(0, Math.trunc(input.sequence))}`,
    `DTSTAMP:${toUtcBasic(input.now)}`,
    `DTSTART:${toUtcBasic(input.startAt)}`,
    `DTEND:${toUtcBasic(input.endAt)}`,
    `SUMMARY:${escapeIcsText(input.title)}`
  );
  if (input.description) lines.push(`DESCRIPTION:${escapeIcsText(input.description)}`);
  if (input.location) lines.push(`LOCATION:${escapeIcsText(input.location)}`);
  if (input.url) lines.push(`URL:${oneLine(input.url)}`);
  for (const a of input.attendees ?? []) lines.push(attendeeLine(a));
  lines.push(`STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`, 'END:VEVENT', 'END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

export interface GoogleCalendarInput {
  title: string;
  details?: string | null;
  startAt: Date;
  endAt: Date;
  location?: string | null;
  timezone?: string | null;
}

/** The "Add to Google Calendar" template link (no sign-in, no API). */
export function googleCalendarUrl(input: GoogleCalendarInput): string {
  const params: Array<[string, string]> = [
    ['action', 'TEMPLATE'],
    ['text', input.title],
    ['dates', `${toUtcBasic(input.startAt)}/${toUtcBasic(input.endAt)}`],
  ];
  if (input.details) params.push(['details', input.details]);
  if (input.location) params.push(['location', input.location]);
  if (input.timezone) params.push(['ctz', input.timezone]);
  const query = params.map(([k, v]) => `${k}=${k === 'dates' ? v : encodeURIComponent(v)}`).join('&');
  return `https://calendar.google.com/calendar/render?${query}`;
}

export interface BookingIcsInput {
  /** The client's language: what the two links are called; none = English. */
  t?: Say;
  id: number;
  /** `CONFIRMED`, `CANCELLED`, `NO_SHOW`… a CANCELLED booking's file cancels the entry. */
  status: string;
  startsAt: Date;
  endsAt: Date;
  /** The booker's zone. */
  timezone: string;
  /** +1 on every reschedule and cancel: the file's SEQUENCE. */
  version: number;
  title: string;
  /** The owner's own text for the entry, before the links; null = none. */
  text?: string | null;
  location: string | null;
  /** Where to join (our join page, or the host's own link); null in person. */
  joinUrl: string | null;
  /** The invitee's manage page; null in a guest's file (a guest can't change the booking). */
  manageUrl: string | null;
  /** What can be done there now: what its link is called. Left out: both. */
  changes?: 'both' | 'cancel' | 'move' | null;
  /** Its guests (the invitee's file: every guest; a guest's file: that guest). */
  attendees?: IcsAttendee[];
  /** This site's host, for the UID. */
  siteHost: string;
  now: Date;
}

/** Several bookings' files as one: the first one's header, and every event. A cancelled one stays in it as cancelled. */
export function joinIcs(files: readonly string[]): string {
  const events = files.map(file => file.slice(file.indexOf('BEGIN:VEVENT'), file.indexOf('END:VCALENDAR')));
  const published = files.find(file => file.includes('METHOD:PUBLISH')) ?? files[0]!;
  return `${published.slice(0, published.indexOf('BEGIN:VEVENT'))}${events.join('')}END:VCALENDAR\r\n`;
}

/** The line with the way to its manage page. */
const manageLine = ({t, manageUrl: link, changes = 'both'}: BookingIcsInput): string | null => {
  if (!link) return null;
  if (t) return changes === 'both' ? t('entry.change', {link}) : t(`entry.link.${changes ?? 'none'}`, {link});
  return `${changes === 'both' ? 'Change or cancel' : changes === 'cancel' ? 'Cancel' : changes === 'move' ? 'Change' : 'See your booking'}: ${link}`;
};

/** The calendar file of one booking, as its invitee's link (or a guest's) serves it. */
export function bookingIcs(b: BookingIcsInput): string {
  const cancelled = b.status === 'CANCELLED';
  const description = [!cancelled && b.text ? `${b.text}\n` : null, !cancelled && b.joinUrl ? (b.t ? b.t('mail.join', {link: b.joinUrl}) : `Join: ${b.joinUrl}`) : null, manageLine(b)].filter(Boolean).join('\n');
  return buildIcs({
    uid: bookingUid(b.id, b.siteHost),
    title: b.title,
    description,
    startAt: b.startsAt,
    endAt: b.endsAt,
    timezone: b.timezone,
    location: b.location,
    url: b.manageUrl,
    method: cancelled ? 'CANCEL' : 'PUBLISH',
    sequence: b.version,
    now: b.now,
    attendees: b.attendees,
  });
}
