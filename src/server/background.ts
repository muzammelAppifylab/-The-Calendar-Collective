import {defineBackground} from '../platform/background';
import {getDb} from '../platform/db';
import {runBookingCleanup, runBookingEmail, runBookingReminder} from './booking-notices';

/**
 * This site's BACKGROUND JOBS: one handler per list (docs/agent/background-jobs.md).
 *
 *   send:      sendJob(c.req.url, 'booking-reminders', {bookingId}, {at, key: `remind-${id}`, label})
 *   schedule:  background.json  {"schedules": {"daily-summary": {"every": "day", "at": "07:00", "tz": "Europe/London"}}}
 *
 * A handler gets the job's data (JSON) and returns when done. Throw to try again later;
 * throw `DontRetry` (from ../platform/background) when trying again cannot help. It may run more
 * than once: make it safe to repeat. Load what you need by id from the Site Database here; never
 * put a whole record (or a secret) in the data.
 *
 * The booking lists (src/server/booking-notices.ts): `booking-emails` (confirmation, cancelled,
 * rescheduled, no-show), `booking-reminders` (X minutes before), `booking-cleanup` (schedule).
 */

function database() {
  const db = getDb();
  // Tried again later, once the Site Database answers.
  if (!db) throw new Error('The Site Database is off.');
  return db;
}

export const background = defineBackground({
  'booking-emails': data => runBookingEmail(database(), data),
  'booking-reminders': data => runBookingReminder(database(), data),
  'booking-cleanup': () => runBookingCleanup(database()),
});
