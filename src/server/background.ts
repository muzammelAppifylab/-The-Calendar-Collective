import {defineBackground} from '../platform/background';
import {getDb} from '../platform/db';
import {runBookingCleanup, runBookingEmail, runBookingReminder} from './booking-notices';
import {runEffectsJob} from './effects';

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
 * The booking lists:
 *   booking-effects    the outbox drain (src/server/effects.ts): every minute (schedule), a keyed kick
 *                      after each booking change, and keyed continuations; meetings, emails, reminders
 *   booking-reminders  X minutes before the start (src/server/booking-notices.ts), sent by the drain
 *   booking-cleanup    (schedule) holds, the rate-limit ledger, confirmations to queue again
 *   booking-emails     old per-change jobs from before the outbox: each queues its booking for the drain
 */

function database() {
  const db = getDb();
  // Tried again later, once the Site Database answers.
  if (!db) throw new Error('The Site Database is off.');
  return db;
}

export const background = defineBackground({
  'booking-effects': async data => {
    await runEffectsJob(database(), data);
  },
  'booking-emails': data => runBookingEmail(database(), data),
  'booking-reminders': data => runBookingReminder(database(), data),
  'booking-cleanup': () => runBookingCleanup(database()),
});
