import {
  type AppointmentLocationInput,
  BOOKING_LIMITS as L,
  type BookingLocation,
  isLocationKind,
  maskPhone,
} from '../lib/booking';
import type {Say} from '../lib/i18n/translate';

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
export const locationsSelect = {select: {kind: true, value: true}, orderBy: {position: 'asc' as const}, take: L.locations};
/** Prisma: the old columns, read only when an appointment has no location rows. */
export const legacySelect = {locationKind: true, locationText: true, meetingUrl: true} as const;
/** Prisma: what a booking's location needs from its appointment (its first location, the old columns). */
export const appointmentLocationSelect = {...legacySelect, hideAddress: true, locations: {...locationsSelect, take: 1}} as const;

type Legacy = {locationKind: string; locationText: string | null; meetingUrl: string | null};

/** An appointment's location from before step 2.4: in person at the address, the host's link, or the platform. */
export function legacyLocation(a: Legacy): StoredLocation {
  if (a.locationKind === 'IN_PERSON') return {kind: 'IN_PERSON', value: a.locationText?.trim() || null};
  const url = a.meetingUrl?.trim();
  return url ? {kind: 'LINK', value: url} : {kind: 'PLATFORM_MEETING', value: null};
}

/** An appointment's locations: its rows, or (none) its old columns' one. Unknown kinds are dropped. */
export function locationsOf(a: Legacy & {locations: Array<{kind: string; value: string | null}>}): StoredLocation[] {
  const rows = a.locations.filter((l): l is StoredLocation => isLocationKind(l.kind));
  return rows.length ? rows : [legacyLocation(a)];
}

/** The location a booking meets at: the one it chose, or (booked before step 2.4) its appointment's first. */
export function bookingLocationOf(
  b: {locationKind: string | null; locationValue: string | null},
  a: Legacy & {locations: Array<{kind: string; value: string | null}>}
): StoredLocation {
  if (b.locationKind && isLocationKind(b.locationKind)) return {kind: b.locationKind, value: b.locationValue};
  return locationsOf(a)[0]!;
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
      return hideAddress && !confirmed ? {kind: 'IN_PERSON', value: null, later: true} : {kind: 'IN_PERSON', value: location.value};
    case 'LINK':
      return {kind: 'LINK', value: confirmed ? location.value : null};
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
 * the absolute link to our join page (only the confirmation has the token for it); `here`: the email links to the booking itself. `forHost`: the hosts'
 * own emails (the invitee's number in full). `say`: our sentences in the owner's words, for a client's email; `t`: in the
 * client's language instead (with those words, `ClientLanguage.own`).
 */
export function whereLine(location: StoredLocation, meeting: {platform: boolean; join?: string; here?: boolean}, forHost = false, say: (text: string) => string = text => text, t?: Say): string {
  if (t && !forHost) return whereIn(location, meeting, t);
  switch (location.kind) {
    case 'IN_PERSON':
      if (!location.value && forHost) return 'Where: in person. The service has no address, so tell the client where.';
      return location.value ? `Where: ${location.value}` : say('Where: in person (the host will tell you where).');
    case 'PHONE_HOST':
      return forHost ? `Phone: the guest calls you on ${location.value}.` : `${say('Phone: call the host on')} ${location.value}.`;
    case 'PHONE_INVITEE':
      if (forHost) return location.value ? `Phone: call the guest on ${location.value}.` : 'Phone: call the guest.';
      return location.value ? `${say('Phone: the host calls you on your number ending')} ${location.value.slice(-4)}.` : say('Phone: the host calls you.');
    case 'LINK':
      return `Join: ${location.value}`;
    default:
      // A host has no confirmation email: they start the meeting from the booking.
      if (forHost && !meeting.join) return meeting.platform ? 'Join: open the booking in your dashboard and press Start meeting.' : 'Online: send the client a joining link before the start.';
      if (meeting.platform) return meeting.join ? `Join: ${meeting.join}` : 'Join: use the Join link in your confirmation email.';
      return say('Join: online. The host will send the joining link before the start.');
  }
}

function whereIn(location: StoredLocation, meeting: {platform: boolean; join?: string; here?: boolean}, t: Say): string {
  switch (location.kind) {
    case 'IN_PERSON':
      return location.value ? t('mail.where', {place: location.value}) : t('mail.whereAsk');
    case 'PHONE_HOST':
      return t('mail.callHost', {number: location.value ?? ''});
    case 'PHONE_INVITEE':
      return location.value ? t('mail.hostCallsOn', {digits: location.value.slice(-4)}) : t('mail.hostCalls');
    case 'LINK':
      return t('mail.join', {link: location.value ?? ''});
    default:
      if (meeting.platform) return meeting.join ? t('mail.join', {link: meeting.join}) : t(meeting.here ? 'mail.joinHere' : 'mail.joinEmail');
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
