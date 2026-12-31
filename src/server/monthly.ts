import {STATS_TIMEZONE} from '../lib/analytics';
import {grants, scopeOf} from '../platform/auth/codenames';
import {DontRetry} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {readAnalytics, statsToday} from './analytics';
import {sendNotice} from './booking-notices';
import {withOwnerAddress} from './owner-address';
import {PERMISSIONS} from './permissions';
import {readReach} from './reach';
import {addDays} from './slots';

/**
 * Last month in one email, to staff who asked for it (Your account › Emails, off to begin with; FEATURE-LIST K46): what they
 * may see in Analytics, everybody's bookings, their own or their team's too, beside the month before.
 *
 * Sent on the 1st (STATS_TIMEZONE) once the night's count is in; on the 2nd or 3rd when the 1st was missed. Claimed per
 * person before it goes (`monthly_sent`), so two runs send one.
 */
const FROM_HOUR = 6;
const LAST_DAY = 3;
const PER_RUN = 25;

/** Tests swap this. */
export const monthlyDeps = {now: () => Date.now()};

const compared = (now: number, before: number) => {
  if (now === before) return 'the same as the month before';
  return `${Math.abs(now - before)} ${now > before ? 'more' : 'fewer'} than the month before`;
};
const monthName = (day: string) => new Intl.DateTimeFormat('en-GB', {month: 'long', year: 'numeric', timeZone: 'UTC'}).format(new Date(`${day}T00:00:00Z`));
const dayName = (day: string) => new Intl.DateTimeFormat('en-GB', {weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC'}).format(new Date(`${day}T00:00:00Z`));

export async function sendMonthly(db: PrismaClient): Promise<number> {
  const now = monthlyDeps.now();
  const today = statsToday(now);
  if (Number(today.slice(8)) > LAST_DAY || Number(new Intl.DateTimeFormat('en-GB', {hour: '2-digit', hourCycle: 'h23', timeZone: STATS_TIMEZONE}).format(now)) < FROM_HOUR) return 0;
  const first = `${today.slice(0, 8)}01`;
  const to = addDays(first, -1);
  const from = `${to.slice(0, 8)}01`;
  const earlierTo = addDays(from, -1);
  const earlierFrom = `${earlierTo.slice(0, 8)}01`;
  const claimed = await db.$queryRaw<{user_id: number}[]>`
    UPDATE "notice_choices" SET "monthly_sent" = ${from}::date
    WHERE "user_id" IN (SELECT "user_id" FROM "notice_choices" WHERE "monthly" AND ("monthly_sent" IS NULL OR "monthly_sent" < ${from}::date) ORDER BY "user_id" LIMIT ${PER_RUN})
      AND ("monthly_sent" IS NULL OR "monthly_sent" < ${from}::date)
    RETURNING "user_id"`;
  if (!claimed.length) return 0;
  const people = await withOwnerAddress(
    db,
    await db.user.findMany({
      where: {id: {in: claimed.map(c => c.user_id)}, status: 'active'},
      select: {id: true, email: true, roles: {select: {role: {select: {permissions: {select: {permission: {select: {codename: true}}}, take: 500}}}}, take: 50}},
      take: PER_RUN,
    })
  );
  let sent = 0;
  for (const person of people) {
    const held = new Set(person.roles.flatMap(r => r.role.permissions.map(p => p.permission.codename)));
    const scope = grants(held, PERMISSIONS.BOOKING_READ) ? 'all' : scopeOf(held, PERMISSIONS.BOOKING_READ);
    // No longer staff, or nowhere to send it.
    if (scope === 'none' || !person.email) continue;
    try {
      const ask = {today, appointmentId: null, hostId: null, scope: scope === 'all' ? ({all: true} as const) : ({all: false, me: await readReach(db, person.id)} as const)};
      const [month, before] = await Promise.all([readAnalytics(db, {...ask, from, to}), readAnalytics(db, {...ask, from: earlierFrom, to: earlierTo})]);
      // Days not counted yet: a number that is too low helps nobody.
      if (month.gap) throw new Error('last month is not counted yet');
      const s = month.summary;
      const busiest = [...month.series].sort((x, y) => y.created - x.created)[0];
      const service = month.appointments.items[0];
      const lines = [
        `${scope === 'all' ? 'All bookings' : month.scope === 'group' ? 'Your bookings and your team’s' : 'Your bookings'} in ${monthName(from)}:`,
        '',
        `Booked: ${s.created} (${compared(s.created, before.summary.created)})`,
        `Cancelled: ${s.cancelled} (${compared(s.cancelled, before.summary.cancelled)})`,
        `Didn’t come: ${s.noShow} (${compared(s.noShow, before.summary.noShow)})`,
        ...(service?.created ? [`Booked most: {{service}}, ${service.created === 1 ? 'once' : `${service.created} times`}`] : []),
        ...(busiest?.created ? [`Busiest day for bookings: ${dayName(busiest.day)}, ${busiest.created}`] : []),
        '',
        'You can turn this email off in Your account, under Emails.',
      ];
      await sendNotice({
        to: person.email,
        subject: `Your bookings in ${monthName(from)}`,
        key: `monthly-${person.id}-${from.slice(0, 7)}`,
        text: lines.join('\n'),
        path: `/dashboard/analytics?from=${from}&to=${to}`,
        button: 'See the numbers',
        template: {ref: 'monthly-summary', variables: service?.created ? {service: service.title ?? 'a deleted service'} : {}},
      });
      sent++;
    } catch (error) {
      if (error instanceof DontRetry) continue;
      // The next run tries again: the email's key is the person's and the month's.
      await db.noticeChoice.updateMany({where: {userId: person.id}, data: {monthlySent: null}});
      console.warn(`[bookings] monthly summary of ${person.id}: ${(error as Error).message}`.slice(0, 200));
    }
  }
  return sent;
}
