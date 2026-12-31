import type {PrismaClient} from '../platform/db';
import {sendNotice} from './booking-notices';

/**
 * Visitors who open a booking page and find no free time at all (`platform_settings.tell_no_times`, on for a new site; nothing is sent without an address). Counted
 * per service and day (UTC), nothing about the visitor; the 15-minute cleanup tells the site, at most once a week for one
 * service, once a day has had `ENOUGH` of them or is over.
 */
const ENOUGH = 3;
const DAY_MS = 86_400_000;
const KEEP_DAYS = 30;
/** Emails one cleanup run sends. */
const PER_RUN = 20;

/** Counts one. ONE statement, after the answer, and never its problem: a failure is only logged. */
export async function noteEmptySearch(db: PrismaClient, appointmentId: number): Promise<void> {
  try {
    await db.$executeRaw`
      INSERT INTO "empty_searches" AS e ("appointment_id", "day")
      SELECT a."id", (now() AT TIME ZONE 'UTC')::date
      FROM "appointments" a JOIN "platform_settings" p ON p."id" = 1 AND p."tell_no_times"
      WHERE a."id" = ${appointmentId} AND a."status" = 'LIVE' AND NOT a."one_off"
      ON CONFLICT ("appointment_id", "day") DO UPDATE SET "hits" = LEAST(e."hits" + 1, 1000000)`;
  } catch (error) {
    console.warn(`[bookings] an empty search was not counted: ${(error as Error).message}`);
  }
}

const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** The cleanup's part: old counts go, and the site is told about services nobody can book. */
export async function tellEmptySearches(db: PrismaClient, now = new Date()): Promise<void> {
  await db.$executeRaw`DELETE FROM "empty_searches" WHERE "day" < (${new Date(now.getTime() - KEEP_DAYS * DAY_MS)}::timestamptz AT TIME ZONE 'UTC')::date`;
  const settings = await db.platformSetting.findUnique({where: {id: 1}, select: {tellNoTimes: true, ownerEmail: true, contactEmail: true}});
  const to = settings?.ownerEmail ?? settings?.contactEmail;
  if (!settings?.tellNoTimes || !to) return;
  const today = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  // Claimed before it is sent, so two runs at once never both tell. The newest day of each service, from the last two.
  const claimed = await db.$queryRaw<{appointment_id: number; day: Date; hits: number; title: string}[]>`
    WITH due AS (
      SELECT DISTINCT ON (e."appointment_id") e."appointment_id", e."day"
      FROM "empty_searches" e
      WHERE e."day" >= (${new Date(today.getTime() - DAY_MS)}::timestamptz AT TIME ZONE 'UTC')::date AND (e."hits" >= ${ENOUGH} OR e."day" < (${today}::timestamptz AT TIME ZONE 'UTC')::date)
        AND NOT EXISTS (
          SELECT 1 FROM "empty_searches" x WHERE x."appointment_id" = e."appointment_id" AND x."emailed_at" > ${new Date(now.getTime() - 7 * DAY_MS)})
      ORDER BY e."appointment_id", e."day" DESC
      LIMIT ${PER_RUN}
    )
    UPDATE "empty_searches" e SET "emailed_at" = ${now}
    FROM due, "appointments" a
    WHERE e."appointment_id" = due."appointment_id" AND e."day" = due."day" AND e."emailed_at" IS NULL
      AND a."id" = e."appointment_id" AND a."status" = 'LIVE'
    RETURNING e."appointment_id", e."day", e."hits", a."title"`;
  for (const row of claimed) {
    const day = new Date(row.day);
    const when = day.getTime() === today.getTime() ? 'today' : 'yesterday';
    try {
      await sendNotice({
        to,
        subject: `No free times for ${row.title}`,
        key: `empty-search-${row.appointment_id}-${day.toISOString().slice(0, 10)}`,
        text: [
          `Visitors looked for a time for ${row.title} ${times(Number(row.hits))} ${when} and found none.`,
          '',
          'Open Availability and press “Why is a time missing?”: choose the service and a time, and it says what is in the way. Often it is too few hours, or a service that can’t be booked far enough ahead.',
          '',
          'You get this at most once a week for each service. You can turn it off in Booking settings.',
        ].join('\n'),
        path: '/dashboard/availability',
        button: 'Open Availability',
      });
    } catch (error) {
      // Not sent: the next run tries again.
      await db.emptySearch.updateMany({where: {appointmentId: row.appointment_id, day}, data: {emailedAt: null}});
      console.warn(`[bookings] empty searches: ${(error as Error).message}`);
      return;
    }
  }
}

