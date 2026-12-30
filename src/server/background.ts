import {defineBackground} from '../platform/background';
import {getDb} from '../platform/db';
import {runStatsRollupJob} from './analytics';
import {runRetiredReminder} from './automations';
import {runBookingCleanup, runBookingEmail} from './booking-notices';
import {askForCalendarSync, runCalendarSync} from './calendar-sync';
import {purgeCampaigns, runCampaign, startAutoMessages, wakeCampaigns} from './campaigns';
import {connectCleanup} from './connect';
import {eventCleanup, runTicketEmails} from './event-notices';
import {purgeContactLeftovers, sendContactReminders} from './contact-reminders';
import {runEffectsJob, scheduleNextRun} from './effects';
import {purgeExports, runExportJob} from './exports';
import {sendMonthly} from './monthly';
import {recordingNotices} from './recordings';
import {bookEndedPolls, runPollBooking, tellEndedPolls} from './poll-booking';
import {pollCleanup} from './polls';
import {giveSlots} from './slots-monthly';
import {sendUnfinished} from './unfinished';
import {waitlistCleanup} from './waitlist';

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
 *   booking-effects    the outbox drain (src/server/effects.ts): a keyed kick after each booking change,
 *                      keyed continuations, and one job for the minute the next row is due (no schedule); meetings, emails, the
 *                      automation emails that are due (src/server/automations.ts) and the webhook
 *                      deliveries that are due (src/server/webhooks/deliver.ts)
 *   booking-cleanup    (schedule, every 15 minutes) the outbox's next run asked for again, holds, the rate-limit ledger, confirmations to queue again, old notices,
 *                      single-use links 30 days after they expire, webhook deliveries after 30 days, form answers after 90, the files
 *                      of CSV exports a day after they were made; staff's own reminders about contacts that are due;
 *                      the new month's slots of subscriptions (src/server/slots-monthly.ts); recordings to save or to watch (src/server/recordings.ts); automatic emails to contacts, the one about an unfinished booking, the monthly summary
 *   booking-reminders  RETIRED in step 2.2: old jobs still waiting arm their booking's notices
 *   booking-emails     old per-change jobs from before the outbox: each queues its booking for the drain
 *   stats-rollup       (schedule, daily 04:00 UTC = STATS_TIMEZONE) analytics: yesterday's counts into
 *                      booking_daily_stats (src/server/analytics.ts); the first run builds the last 90 days,
 *                      in batches, with keyed continuations; a rerun writes nothing new
 *   calendar-sync      reads the hosts' Google calendars that are due (src/server/calendar-sync.ts); asked for by
 *                      booking-cleanup, only on a site whose owner added the key and with a calendar connected
 *   booking-exports    one CSV export a person asked for (src/server/exports.ts): reads their list in batches
 *                      of 1,000 and stores the file; sent by POST /site-api/exports, keyed `export-<id>`
 *   contact-emails     {id}: one email to many contacts who said yes, a part of 1,000 at a time (src/server/campaigns.ts);
 *                      asked for by "Send" and, when it waits, by booking-cleanup; also the email to everybody with a ticket
 *   poll-booking       {id}: books the best time of a meeting poll just after its last day to answer, where staff asked for it
 *                      (src/server/poll-booking.ts); lost ones go with booking-cleanup
 *   event-emails       {id}: the email one person's ticket is owed (src/server/event-notices.ts); lost ones go with booking-cleanup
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
  'booking-cleanup': async () => {
    const db = database();
    // Each runs even when another failed, and the job is then tried again. `scheduleNextRun`: the backstop for a kick or a
    // wake the platform refused. `purgeExports`: CSV files a day old (step 2.9).
    const failed: unknown[] = [];
    for (const step of [runBookingCleanup, purgeExports, () => scheduleNextRun(db, null), askForCalendarSync, sendContactReminders, purgeContactLeftovers, giveSlots]) {
      try {
        await step(db);
      } catch (error) {
        failed.push(error);
      }
    }
    // Each off until the owner (or the reader) turned it on; one that fails doesn't hold back the rest.
    for (const step of [recordingNotices, sendUnfinished, startAutoMessages, wakeCampaigns, sendMonthly, purgeCampaigns, bookEndedPolls, tellEndedPolls, pollCleanup, waitlistCleanup, connectCleanup, eventCleanup]) {
      await step(db).catch((error: Error) => console.warn(`[cleanup] ${step.name}: ${error.message}`.slice(0, 200)));
    }
    if (failed.length) throw failed[0];
  },
  'stats-rollup': async data => {
    await runStatsRollupJob(database(), data);
  },
  'calendar-sync': async data => {
    await runCalendarSync(database(), data);
  },
  'booking-exports': async (data, job) => {
    await runExportJob(database(), data, job);
  },
  'contact-emails': async data => {
    await runCampaign(database(), data);
  },
  'poll-booking': async data => {
    await runPollBooking(database(), data);
  },
  'event-emails': async data => {
    await runTicketEmails(database(), data);
  },
});
