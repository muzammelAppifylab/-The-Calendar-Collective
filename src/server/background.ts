import {defineBackground} from '../platform/background';
import {getDb} from '../platform/db';
import {runStatsRollupJob} from './analytics';
import {runRetiredReminder} from './automations';
import {runBookingCleanup, runBookingEmail} from './booking-notices';
import {runEffectsJob} from './effects';

/**
 * This site's BACKGROUND JOBS: one handler per list (docs/agent/background-jobs.md).
 *
 *   send:      sendJob(c.req.url, 'booking-effects', {}, {key: `fx-${minute}`, label})
 *   schedule:  background.json  {"schedules": {"daily-summary": {"every": "day", "at": "07:00", "tz": "Europe/London"}}}
 *
 * A handler gets the job's data (JSON) and returns when done. Throw to try again later;
 * throw `DontRetry` (from ../platform/background) when trying again cannot help. It may run more
 * than once: make it safe to repeat. Load what you need by id from the Site Database here; never
 * put a whole record (or a secret) in the data.
 *
 * The booking lists:
 *   booking-effects    the outbox drain (src/server/effects.ts): every minute (schedule), a keyed kick
 *                      after each booking change, and keyed continuations; meetings, emails, the
 *                      automation emails that are due (src/server/automations.ts) and the webhook
 *                      deliveries that are due (src/server/webhooks/deliver.ts)
 *   booking-cleanup    (schedule) holds, the rate-limit ledger, confirmations to queue again, old notices,
 *                      single-use links 30 days after they expire, webhook deliveries after 30 days
 *   booking-reminders  RETIRED in step 2.2: old jobs still waiting arm their booking's notices
 *   booking-emails     old per-change jobs from before the outbox: each queues its booking for the drain
 *   stats-rollup       (schedule, daily 04:00 UTC = STATS_TIMEZONE) analytics: yesterday's counts into
 *                      booking_daily_stats (src/server/analytics.ts); the first run builds the last 90 days,
 *                      in batches, with keyed continuations; a rerun writes nothing new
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
  'booking-reminders': data => runRetiredReminder(database(), data),
  'booking-cleanup': () => runBookingCleanup(database()),
  'stats-rollup': async data => {
    await runStatsRollupJob(database(), data);
  },
});
