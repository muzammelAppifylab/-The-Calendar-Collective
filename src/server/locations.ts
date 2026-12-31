import {
  type AppointmentLocationInput,
  BOOKING_LIMITS as L,
  type BookingLocation,
  isLocationKind,
  maskPhone,
} from '../lib/booking';
import type {Say} from '../lib/i18n/translate';
import {mapsLink, type Pin} from '../lib/map-pin';

/**
 * Where a booking meets (docs/CALENDLY-PARITY-DESIGN.md §3.2, step 2.4). An appointment lists 1 to 5
 * locations (`appointment_locations`, in the host's order); the invitee picks one and the booking keeps
 * it (`bookings.location_kind` / `location_value`, as it was then: a later edit of the appointment never
 * moves a booking). The chosen kind decides the meeting step: only `PLATFORM_MEETING` gets a platform
 * meeting (`effects.ts`).
 *
 * Two kinds of older rows are read the way they behaved before:
 *   - an appointment with no `appointment_locations` row (saved by the code still running between
 *     Migrate and Deploy): its old columns' one location (`legacyLocation`);
 *   - a booking with no `location_kind` (booked before this step): its appointment's first location.
 *
 * Who sees what: an address, the host's number and (once confirmed) the host's link go to the invitee;
 * the invitee's own number is shown in full only to the hosts and staff, masked (`•••• 0000`) anywhere
 * the invitee's link reaches (the manage page, the calendar file, the invitee's emails).
 */

export type StoredLocation = AppointmentLocationInput;

/** Prisma: an appointment's locations, in order (one join, no extra query). */
export const locationsSelect = {select: {kind: true, value: true, pinLat: true, pinLng: true}, orderBy: {position: 'asc' as const}, take: L.locations};
/** Prisma: the old columns, read only when an appointment has no location rows. */
export const legacySelect = {locationKind: true, locationText: true, meetingUrl: true} as const;
/** Prisma: what a booking's location needs from its appointment (its first location, the old columns). */
export const appointmentLocationSelect = {...legacySelect, hideAddress: true, locations: {...locationsSelect, take: 1}} as const;
/** Prisma: the same for the client's own view: all of its locations, to find the pin of the booking's address (`withPin`). */
export const clientLocationSelect = {...legacySelect, hideAddress: true, locations: locationsSelect} as const;

type Legacy = {locationKind: string; locationText: string | null; meetingUrl: string | null};
/** A location's row; `pinLat` and `pinLng` are Prisma decimals. */
type LocationRow = {kind: string; value: string | null; pinLat?: unknown; pinLng?: unknown};

/** A row's pin, as numbers. */
export const pinOf = (row: {pinLat?: unknown; pinLng?: unknown}): Pin | null => (row.pinLat == null || row.pinLng == null ? null : {lat: Number(row.pinLat), lng: Number(row.pinLng)});

/** An appointment's location from before step 2.4: in person at the address, the host's link, or the platform. */
export function legacyLocation(a: Legacy): StoredLocation {
  if (a.locationKind === 'IN_PERSON') return {kind: 'IN_PERSON', value: a.locationText?.trim() || null};
  const url = a.meetingUrl?.trim();
  return url ? {kind: 'LINK', value: url} : {kind: 'PLATFORM_MEETING', value: null};
}

/** An appointment's locations: its rows, or (none) its old columns' one. Unknown kinds are dropped. */
export function locationsOf(a: Legacy & {locations: LocationRow[]}): StoredLocation[] {
  const rows = a.locations.flatMap((l): StoredLocation[] => {
    const pin = pinOf(l);
    return isLocationKind(l.kind) ? [{kind: l.kind, value: l.value, ...(pin ? {pin} : {})}] : [];
  });
  return rows.length ? rows : [legacyLocation(a)];
}

/** The location a booking meets at: the one it chose, or (booked before step 2.4) its appointment's first. */
export function bookingLocationOf(
  b: {locationKind: string | null; locationValue: string | null},
  a: Legacy & {locations: LocationRow[]}
): StoredLocation {
  if (b.locationKind && isLocationKind(b.locationKind)) return {kind: b.locationKind, value: b.locationValue};
  return locationsOf(a)[0]!;
}

/** With the pin its service has for this very address; an address changed since, or a host's own one, has none. */
export function withPin(location: StoredLocation, of: readonly StoredLocation[]): StoredLocation {
  const pin = location.kind === 'IN_PERSON' && location.value ? of.find(l => l.kind === 'IN_PERSON' && l.value === location.value)?.pin : undefined;
  return {kind: location.kind, value: location.value, ...(pin ? {pin} : {})};
}

/** True when the booking meets in the platform's meeting room (the only kind that gets one). */
export const isPlatformMeeting = (location: StoredLocation) => location.kind === 'PLATFORM_MEETING';

/**
 * What the invitee may see of a booking's location: the host's link only once the booking is CONFIRMED
 * (as `meeting_url` before), their own number masked, a platform meeting without a value (joined through
 * `/b/<token>/join`). `hideAddress`: the service gives its address only once the booking is confirmed.
 */
export function forInvitee(location: StoredLocation, confirmed: boolean, hideAddress: boolean): BookingLocation {
  switch (location.kind) {
    case 'IN_PERSON':
      return hideAddress && !confirmed ? {kind: 'IN_PERSON', value: null, later: true} : {kind: 'IN_PERSON', value: location.value, ...(location.value && location.pin ? {pin: location.pin} : {})};
    case 'LINK':
    case 'PHONE_HOST':
      return {kind: location.kind, value: confirmed ? location.value : null};
    case 'PHONE_INVITEE':
      return {kind: 'PHONE_INVITEE', value: location.value ? maskPhone(location.value) : null};
    case 'PLATFORM_MEETING':
      return {kind: 'PLATFORM_MEETING', value: null};
    default:
      return {kind: location.kind, value: location.value};
  }
}

/**
 * The email line saying where, or how to join. `platform`: the booking has a platform meeting; `join`:
 * the absolute link to our join page (made from the token in the client’s own link). `forHost`: the hosts'
 * own emails (the invitee's number in full). `say`: our sentences in the owner's words, for a client's email; `t`: in the
 * client's language instead (with those words, `ClientLanguage.own`).
 */
export function whereLine(location: StoredLocation, meeting: {platform: boolean; join?: string; recorded?: boolean}, forHost = false, say: (text: string) => string = text => text, t?: Say): string {
  if (t && !forHost) return whereIn(location, meeting, t);
  switch (location.kind) {
    case 'IN_PERSON':
      return location.value ? `Where: ${location.value}` : say('Where: in person (the host will tell you where).');
    case 'PHONE_HOST':
      return forHost ? `Phone: the client calls you on ${location.value}.` : `${say('Phone: call the host on')} ${location.value}.`;
    case 'PHONE_INVITEE':
      if (forHost) return location.value ? `Phone: call the client on ${location.value}.` : 'Phone: call the client.';
      return location.value ? `${say('Phone: the host calls you on your number ending')} ${location.value.slice(-4)}.` : say('Phone: the host calls you.');
    case 'LINK':
      return `Join: ${location.value}`;
    default:
      if (meeting.platform && forHost && !meeting.join) return 'Join: from this booking in your dashboard.';
      if (meeting.platform) return meeting.join ? `Join: ${meeting.join}` : 'Join: use the Join link in your confirmation email.';
      return say('Join: online. The host will send the joining link before the start.');
  }
}

/** Under a client's "Where:", when its address has a pin: the written address may not be enough to find it. */
export const mapLine = (location: StoredLocation, t: Say): string[] => (location.kind === 'IN_PERSON' && location.value && location.pin ? [t('mail.map', {link: mapsLink(location.value, location.pin)})] : []);

function whereIn(location: StoredLocation, meeting: {platform: boolean; join?: string; recorded?: boolean}, t: Say): string {
  switch (location.kind) {
    case 'IN_PERSON':
      return location.value ? [t('mail.where', {place: location.value}), ...mapLine(location, t)].join('\n') : t('mail.whereAsk');
    case 'PHONE_HOST':
      return location.value ? t('mail.callHost', {number: location.value}) : t('mail.callLater');
    case 'PHONE_INVITEE':
      return location.value ? t('mail.hostCallsOn', {digits: location.value.slice(-4)}) : t('mail.hostCalls');
    case 'LINK':
      return location.value ? t('mail.join', {link: location.value}) : t('mail.joinLater');
    default:
      if (meeting.platform) return `${meeting.join ? t('mail.join', {link: meeting.join}) : t('mail.joinEmail')}${meeting.recorded ? `\n${t('mail.recorded')}` : ''}`;
      return t('mail.joinLater');
  }
}

/**
 * The calendar's location field (the invitee's file, Google's add link): the address, the host's number,
 * the host's link, our join page; the invitee's own number never (anyone the file is shared with sees it).
 */
export function calendarLocation(location: StoredLocation, joinUrl: string | null, say: (text: string) => string = text => text, t?: Say): string | null {
  switch (location.kind) {
    case 'IN_PERSON':
      return location.value ?? (t ? t('place.IN_PERSON') : 'In person');
    case 'PHONE_HOST':
      return t ? t('where.phone', {number: location.value ?? ''}) : `Phone: ${location.value}`;
    case 'PHONE_INVITEE':
      return t ? t('place.PHONE_INVITEE') : say('Phone call: the host calls you');
    case 'LINK':
      return location.value;
    default:
      return joinUrl ?? (t ? t('where.online') : 'Online');
  }
}
