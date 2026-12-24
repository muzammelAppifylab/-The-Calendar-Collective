import {validator} from 'hono/validator';

import {BOOKING_LIMITS as L} from '../lib/booking';
import {parseHostKeys} from '../lib/choose-hosts';
import {parseExtras} from '../lib/combos';
import {problem} from '../platform/guards';
import {daysBetween, isCalendarDate, isTimeZone} from './slots';

/**
 * What a read of free times is asked with: the public page's, a move's and the staff's. In a file of its own, which reads
 * no route: `routes/appointments.ts` and `routes/bookings.ts` read each other, so whichever loads first would find the
 * other's still missing (`tests/routes-loaded.test.ts`).
 */
export const slotsQuery = validator('query', (value, c) => {
  const from = typeof value.from === 'string' ? value.from : '';
  const to = typeof value.to === 'string' ? value.to : '';
  const tz = typeof value.tz === 'string' ? value.tz : '';
  // One of the appointment's durations (checked against it in the route); none = its default.
  const duration = value.duration === undefined || value.duration === '' ? null : Number(value.duration);
  const fields: Record<string, string> = {};
  if (duration !== null && (!Number.isSafeInteger(duration) || duration < L.durationMin.min || duration > L.durationMin.max)) {
    fields.duration = 'Choose one of the durations offered.';
  }
  if (!isCalendarDate(from)) fields.from = 'Give a start date like 2026-11-02.';
  if (!isCalendarDate(to)) fields.to = 'Give an end date like 2026-11-30.';
  if (!isTimeZone(tz)) fields.tz = 'Give a time zone like Europe/London.';
  const hosts = parseHostKeys(value.hosts);
  if (hosts === undefined) fields.hosts = 'Choose who joins again.';
  const extras = parseExtras(value.with);
  if (!extras) fields.extras = 'Choose the services again.';
  if (!Object.keys(fields).length) {
    const span = daysBetween(from, to);
    if (span < 0 || span >= L.slotRangeDays) fields.to = `Ask for 1 to ${L.slotRangeDays} days at a time.`;
  }
  if (Object.keys(fields).length) return c.json({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields}, 422);
  // `first`: what the booking page shows before anybody turns a page (counted when it is empty).
  // `match`: which of the answers was given to the question that picks a host (its place in the list; match.ts).
  const match = typeof value.match === 'string' && /^\d{1,3}$/.test(value.match) ? Number(value.match) : null;
  return {from, to, tz, duration, hosts: hosts ?? null, extras: extras ?? [], first: value.first === '1', match};
});
