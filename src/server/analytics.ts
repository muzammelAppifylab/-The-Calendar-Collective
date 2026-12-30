import {Prisma} from '../generated/prisma/client';
import {
  ANALYTICS_LIMITS as L,
  type AnalyticsAppointmentRow,
  type AnalyticsDay,
  type AnalyticsHostRow,
  type AnalyticsReport,
  STATS_TIMEZONE,
  type StatCounts,
} from '../lib/analytics';
import {runsJobsLocally, sendJob} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {baseUrl} from './booking-notices';
import {asReach, serviceSql, type Who} from './reach';
import {addDays, dateIn, daysBetween} from './slots';

/**
 * Analytics (docs/CALENDLY-PARITY-DESIGN.md step 2.7): what happened to bookings each day, per appointment
 * and per host. The PAST comes from `booking_daily_stats`, built by the `stats-rollup` schedule (daily at
 * 04:00 in `STATS_TIMEZONE`); the days after the rollup's last day (today, and yesterday until 04:00) are
 * counted LIVE from `bookings`, at most `liveDays` of them, on the event-time indexes. Both come from ONE
 * definition (`dailyCountsSql`), and the boundary is `platform_settings.stats_through`, read in the same
 * statement as the rows: a day is either rolled up or live, never both, never neither (within `liveDays`).
 *
 * Each event counts on the day it happened (src/lib/analytics.ts): made (`created_at`), cancelled by the
 * invitee or a host (`cancelled_at`), moved (`rescheduled_at`, the last move), marked no-show
 * (`no_show_at`). Once a day is over nothing can be added to it, so a rolled-up day stays right; the one
 * exception is a paid booking confirmed after its hold ran out (rare: it counts only if it was confirmed
 * before its day was rolled up).
 *
 * Rows: per (day, appointment) one row for every host (`host_id` 0: each booking once, the totals), plus
 * one per host the booking was booked with (`booking_hosts`, and `bookings.host_id`): a collective booking
 * counts once in the totals and once for each of its hosts.
 *
 * Who sees what (`site:booking:read` / `_own`, as the bookings list): `all` sees every row; `own` sees the
 * bookings of appointments they own (`appointments.host_id`: that appointment's host-0 rows) and the
 * bookings they were booked with on other appointments (their own host rows), each booking once; the
 * per-host table shows only themselves. An admin of a team (`reach.ts`) sees the team's services whole, and the rows of its
 * people on services that belong to no team; the per-host table then shows the team.
 */

/** Days built per rollup statement: a bounded piece of work (≈ a second on a site with 10k bookings a day). */
export const ROLLUP_BATCH_DAYS = 15;
/** Stop starting batches after this long (a run has 60 s). */
export const ROLLUP_BUDGET_MS = 40_000;
/** Extra runs while a backfill is unfinished (keyed per day, so never more than this many). */
export const ROLLUP_MAX_CONTINUATIONS = 3;
export const ROLLUP_LIST = 'stats-rollup';

/** Sending jobs (tests replace it). */
export const rollupDeps = {send: sendJob};

const tz = STATS_TIMEZONE;

/**
 * SQL for the counts of the events in [lo, hi) (two timestamptz expressions), per (day, appointment, host):
 * rows `day`, `appointment_id`, `host_id`, `created`, `cancelled`, `rescheduled`, `no_show`. Each event
 * time is read on its own index (a range scan; the nullable ones are partial indexes).
 */
export function dailyCountsSql(lo: Prisma.Sql, hi: Prisma.Sql, appointmentId: number | null = null): Prisma.Sql {
  const only = appointmentId === null ? Prisma.empty : Prisma.sql`AND b."appointment_id" = ${appointmentId}`;
  return Prisma.sql`
    SELECT e."day", e."appointment_id", k."host_id",
      sum(e."c")::int AS "created", sum(e."x")::int AS "cancelled", sum(e."r")::int AS "rescheduled", sum(e."n")::int AS "no_show"
    FROM (
      SELECT b."id", b."appointment_id", b."host_id", (b."created_at" AT TIME ZONE ${tz})::date AS "day", 1 AS "c", 0 AS "x", 0 AS "r", 0 AS "n"
      FROM "bookings" b
      WHERE b."created_at" >= ${lo} AND b."created_at" < ${hi} ${only}
        -- A request is a booking from the day its host said yes (below), so a day already counted never changes.
        AND b."status" <> 'PENDING_APPROVAL' AND b."approved_at" IS NULL AND b."pay_asked_at" IS NULL
        -- An unpaid hold that ran out, or whose checkout failed, was never a booking; nor was a request nobody said yes to.
        AND NOT (b."status" = 'CANCELLED' AND COALESCE(b."cancel_reason", '') IN ('payment_failed', 'payment_timeout', 'paid_slot_taken', 'declined', 'withdrawn', 'not_answered'))
      UNION ALL
      SELECT b."id", b."appointment_id", b."host_id", (b."approved_at" AT TIME ZONE ${tz})::date, 1, 0, 0, 0
      FROM "bookings" b
      WHERE b."approved_at" >= ${lo} AND b."approved_at" < ${hi} ${only}
      UNION ALL
      SELECT b."id", b."appointment_id", b."host_id", (b."cancelled_at" AT TIME ZONE ${tz})::date, 0, 1, 0, 0
      FROM "bookings" b
      WHERE b."cancelled_at" >= ${lo} AND b."cancelled_at" < ${hi} ${only}
        AND b."status" = 'CANCELLED' AND COALESCE(b."cancel_reason", '') NOT IN ('payment_failed', 'payment_timeout', 'paid_slot_taken', 'declined', 'withdrawn', 'not_answered')
      UNION ALL
      SELECT b."id", b."appointment_id", b."host_id", (b."rescheduled_at" AT TIME ZONE ${tz})::date, 0, 0, 1, 0
      FROM "bookings" b
      WHERE b."rescheduled_at" >= ${lo} AND b."rescheduled_at" < ${hi} ${only}
      UNION ALL
      SELECT b."id", b."appointment_id", b."host_id", (b."no_show_at" AT TIME ZONE ${tz})::date, 0, 0, 0, 1
      FROM "bookings" b
      WHERE b."no_show_at" >= ${lo} AND b."no_show_at" < ${hi} ${only} AND b."status" = 'NO_SHOW'
    ) e
    CROSS JOIN LATERAL (
      SELECT 0 AS "host_id"
      UNION
      SELECT bh."host_id" FROM "booking_hosts" bh WHERE bh."booking_id" = e."id" AND bh."host_id" > 0
      UNION
      SELECT e."host_id" WHERE e."host_id" > 0
    ) k
    GROUP BY e."day", e."appointment_id", k."host_id"`;
}

/** The instant a local day starts in `STATS_TIMEZONE` (SQL, from a `YYYY-MM-DD` parameter). */
const dayStart = (day: string) => Prisma.sql`((${day}::date)::timestamp AT TIME ZONE ${tz})`;

/* -------------------------------- rollup -------------------------------- */

export interface RollupResult {
  /** The days this run built (`from`..`to`), null when none. */
  from: string | null;
  to: string | null;
  /** Rows inserted or changed, and rows removed (a day whose counts went away). */
  written: number;
  deleted: number;
  /** Days are left (a long backfill): a continuation was asked for. */
  more: boolean;
}

/**
 * Builds the days `[from, to]` in ONE statement: their counts upserted (a row only written when it
 * changed), rows those days no longer have removed, and `stats_through` / `stats_from` moved in the same
 * statement, so a read sees the days and the boundary together.
 */
export async function rollupDays(db: Pick<PrismaClient, '$queryRaw'>, from: string, to: string): Promise<{written: number; deleted: number}> {
  const [row] = await db.$queryRaw<{written: number; deleted: number}[]>`
    WITH f AS (${dailyCountsSql(dayStart(from), dayStart(addDays(to, 1)))}),
    del AS (
      DELETE FROM "booking_daily_stats" s
      WHERE s."day" >= ${from}::date AND s."day" <= ${to}::date
        AND NOT EXISTS (SELECT 1 FROM f WHERE f."day" = s."day" AND f."appointment_id" = s."appointment_id" AND f."host_id" = s."host_id")
      RETURNING 1
    ),
    up AS (
      INSERT INTO "booking_daily_stats" AS s ("day", "appointment_id", "host_id", "created", "cancelled", "rescheduled", "no_show")
      SELECT f."day", f."appointment_id", f."host_id", f."created", f."cancelled", f."rescheduled", f."no_show" FROM f
      ON CONFLICT ("day", "appointment_id", "host_id") DO UPDATE SET
        "created" = EXCLUDED."created", "cancelled" = EXCLUDED."cancelled", "rescheduled" = EXCLUDED."rescheduled", "no_show" = EXCLUDED."no_show"
      WHERE (s."created", s."cancelled", s."rescheduled", s."no_show") IS DISTINCT FROM
        (EXCLUDED."created", EXCLUDED."cancelled", EXCLUDED."rescheduled", EXCLUDED."no_show")
      RETURNING 1
    ),
    mark AS (
      INSERT INTO "platform_settings" AS p ("id", "stats_from", "stats_through", "updated_at")
      VALUES (1, ${from}::date, ${to}::date, now())
      ON CONFLICT ("id") DO UPDATE SET
        "stats_from" = LEAST(COALESCE(p."stats_from", EXCLUDED."stats_from"), EXCLUDED."stats_from"),
        "stats_through" = GREATEST(COALESCE(p."stats_through", EXCLUDED."stats_through"), EXCLUDED."stats_through")
      -- A rerun moves neither: nothing written.
      WHERE p."stats_from" IS DISTINCT FROM LEAST(COALESCE(p."stats_from", EXCLUDED."stats_from"), EXCLUDED."stats_from")
        OR p."stats_through" IS DISTINCT FROM GREATEST(COALESCE(p."stats_through", EXCLUDED."stats_through"), EXCLUDED."stats_through")
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM up)::int AS written, (SELECT count(*) FROM del)::int AS deleted, (SELECT count(*) FROM mark)::int AS marked`;
  return {written: row?.written ?? 0, deleted: row?.deleted ?? 0};
}

/**
 * One rollup run: from the day after the last one built (the first run: the last `backfillDays` days)
 * through yesterday, `ROLLUP_BATCH_DAYS` per statement, oldest first, within `ROLLUP_BUDGET_MS`. Yesterday
 * is always built again, so a second run the same day writes nothing new (the upsert skips equal rows).
 * Days more than `backfillDays` back are never built (a schedule paused that long leaves them at zero).
 */
export async function runStatsRollup(db: PrismaClient, opts: {now?: () => number; budgetMs?: number} = {}): Promise<RollupResult> {
  const now = opts.now ?? Date.now;
  const stopAt = now() + (opts.budgetMs ?? ROLLUP_BUDGET_MS);
  const through = addDays(dateIn(now(), tz), -1);
  const oldest = addDays(through, -(L.backfillDays - 1));
  const [state] = await db.$queryRaw<{through: string | null}[]>`
    SELECT to_char("stats_through", 'YYYY-MM-DD') AS through FROM "platform_settings" WHERE "id" = 1`;
  let next = state?.through ? addDays(state.through, 1) : oldest;
  if (next > through) next = through;
  if (next < oldest) next = oldest;
  const result: RollupResult = {from: null, to: null, written: 0, deleted: 0, more: false};
  while (next <= through) {
    if (result.from !== null && now() >= stopAt) break;
    const end = [addDays(next, ROLLUP_BATCH_DAYS - 1), through].sort()[0]!;
    const done = await rollupDays(db, next, end);
    result.from ??= next;
    result.to = end;
    result.written += done.written;
    result.deleted += done.deleted;
    next = addDays(end, 1);
  }
  result.more = next <= through;
  return result;
}

/** The `stats-rollup` job: a run, then (live, a backfill left unfinished) a keyed continuation. */
export async function runStatsRollupJob(db: PrismaClient, data: unknown): Promise<RollupResult> {
  const raw = Number((data as {k?: unknown} | null)?.k ?? 0);
  const k = Number.isSafeInteger(raw) && raw > 0 ? Math.min(raw, ROLLUP_MAX_CONTINUATIONS) : 0;
  const result = await runStatsRollup(db);
  if (result.more && k < ROLLUP_MAX_CONTINUATIONS && !runsJobsLocally()) {
    const next = k + 1;
    await rollupDeps
      .send(baseUrl(), ROLLUP_LIST, {k: next}, {key: `stats-${result.to}-c${next}`, label: `Analytics, earlier days (part ${next + 1})`})
      .catch(error => console.info(`[analytics] rollup continuation not sent (${(error as Error).message.slice(0, 120)}); tomorrow's run goes on.`));
  }
  console.info(`[analytics] rollup ${result.from ?? '-'}..${result.to ?? '-'}: ${result.written} rows written, ${result.deleted} removed${result.more ? ', more to do' : ''}`);
  return result;
}

/* -------------------------------- read -------------------------------- */

export type AnalyticsScope = {all: true} | {all: false; me: Who};

export interface AnalyticsQuery {
  from: string;
  to: string;
  /** Today in `STATS_TIMEZONE` (the route's clock). */
  today: string;
  appointmentId: number | null;
  hostId: number | null;
  scope: AnalyticsScope;
}

type Counts = {created: number; cancelled: number; rescheduled: number; no_show: number};
type ReadRow = {
  through: string | null;
  since: string | null;
  live_from: string;
  series: (Counts & {day: string})[] | null;
  appointments: (Counts & {id: number; title: string | null; tag: number | null})[] | null;
  hosts: (Counts & {id: number; name: string | null})[] | null;
};

const countsOf = (r: Counts): StatCounts => ({created: r.created, cancelled: r.cancelled, rescheduled: r.rescheduled, noShow: r.no_show});
const sumsSql = Prisma.sql`sum(r."created")::int AS "created", sum(r."cancelled")::int AS "cancelled", sum(r."rescheduled")::int AS "rescheduled", sum(r."no_show")::int AS "no_show"`;
/** The four counts as JSON pairs, one fixed text per table of the report (`days d`, `appts a`, `hosts h`). */
const COUNTS_JSON = {
  d: Prisma.sql`'created', d."created", 'cancelled', d."cancelled", 'rescheduled', d."rescheduled", 'no_show', d."no_show"`,
  a: Prisma.sql`'created', a."created", 'cancelled', a."cancelled", 'rescheduled', a."rescheduled", 'no_show', a."no_show"`,
  h: Prisma.sql`'created', h."created", 'cancelled', h."cancelled", 'rescheduled', h."rescheduled", 'no_show', h."no_show"`,
};

/**
 * The report for `[from, to]` in ONE statement: the rollup's rows for the days through `stats_through`,
 * the live counts for the days after it (from `max(stats_through + 1, today - liveDays + 1)`), both
 * filtered to what the viewer may see, then the series, the per-appointment and the per-host sums.
 */
export async function readAnalytics(db: Pick<PrismaClient, '$queryRaw'>, q: AnalyticsQuery): Promise<AnalyticsReport> {
  const who = asReach(q.scope.all ? 0 : q.scope.me);
  const me = who.me;
  const team = who.groups.length ? [...who.hosts] : null;
  const liveFloor = addDays(q.today, -(L.liveDays - 1));
  // Which rows make the totals (`t`: each booking once) and the per-host table (`h`).
  // A team's: on a service of nobody's team, its people's own rows; everybody at once (collective), one of them only.
  const inTeam = Prisma.sql`(r."host_id" = ANY(${team ?? []}::int[]) AND r."appointment_id" IN (SELECT "id" FROM free))`;
  const total = q.hostId !== null
    ? team && q.hostId !== me
      ? Prisma.sql`r."host_id" = ${q.hostId} AND (r."appointment_id" IN (SELECT "id" FROM mine) OR ${inTeam})`
      : Prisma.sql`r."host_id" = ${q.hostId}`
    : team
      ? Prisma.sql`((r."host_id" = 0 AND r."appointment_id" IN (SELECT "id" FROM mine)) OR (r."appointment_id" NOT IN (SELECT "id" FROM mine)
          AND (r."host_id" = ${me} OR (${inTeam} AND NOT EXISTS (SELECT 1 FROM free f WHERE f."id" = r."appointment_id" AND f.lead <> r."host_id")))))`
    : q.scope.all
      ? Prisma.sql`r."host_id" = 0`
      : Prisma.sql`((r."host_id" = 0 AND r."appointment_id" IN (SELECT "id" FROM mine)) OR (r."host_id" = ${me} AND r."appointment_id" NOT IN (SELECT "id" FROM mine)))`;
  const host = q.scope.all
    ? q.hostId !== null ? Prisma.sql`r."host_id" = ${q.hostId}` : Prisma.sql`r."host_id" > 0`
    : team
      ? Prisma.sql`(${q.hostId === null || q.hostId === me ? Prisma.sql`r."host_id" = ${me}` : Prisma.sql`false`} OR (${q.hostId === null ? Prisma.sql`true` : Prisma.sql`r."host_id" = ${q.hostId}`}
          AND r."host_id" = ANY(${team}::int[]) AND (r."appointment_id" IN (SELECT "id" FROM mine) OR r."appointment_id" IN (SELECT "id" FROM free))))`
      : Prisma.sql`r."host_id" = ${me}`;
  const appointment = q.appointmentId === null ? Prisma.sql`true` : Prisma.sql`r."appointment_id" = ${q.appointmentId}`;
  const cap = L.breakdownRows + 1;
  const [row] = await db.$queryRaw<ReadRow[]>`
    WITH st AS (
      SELECT max(p."stats_through") AS through, max(p."stats_from") AS since FROM "platform_settings" p WHERE p."id" = 1
    ),
    w AS (
      SELECT st.through, st.since,
        LEAST(${q.to}::date, COALESCE(st.through, ${q.from}::date - 1)) AS roll_to,
        GREATEST(${q.from}::date, COALESCE(st.through + 1, ${q.from}::date), ${liveFloor}::date) AS live_from
      FROM st
    ),
    mine AS (SELECT a."id" FROM "appointments" a WHERE ${q.scope.all ? Prisma.sql`false` : serviceSql(who)}),
    -- For a team only: the services of no team, and (collective) whose row stands for the meeting.
    free AS (
      SELECT a."id", CASE WHEN a."assignment" = 'COLLECTIVE' THEN (
        SELECT CASE WHEN bool_or(h."user_id" = ${me}) THEN ${me}::int ELSE min(h."user_id") END
        FROM "appointment_hosts" h WHERE h."appointment_id" = a."id" AND (h."user_id" = ${me} OR h."user_id" = ANY(${team ?? []}::int[]))
      ) END AS lead
      FROM "appointments" a WHERE a."group_id" IS NULL AND ${team !== null}
    ),
    src AS (
      SELECT s."day", s."appointment_id", s."host_id", s."created", s."cancelled", s."rescheduled", s."no_show"
      FROM "booking_daily_stats" s
      WHERE s."day" >= ${q.from}::date AND s."day" <= (SELECT roll_to FROM w)
      UNION ALL
      SELECT l."day", l."appointment_id", l."host_id", l."created", l."cancelled", l."rescheduled", l."no_show"
      FROM (${dailyCountsSql(
        Prisma.sql`((SELECT live_from FROM w)::timestamp AT TIME ZONE ${tz})`,
        Prisma.sql`((${q.to}::date + 1)::timestamp AT TIME ZONE ${tz})`,
        q.appointmentId
      )}) l
    ),
    rows AS (
      SELECT r.*, ${total} AS t, ${host} AS h FROM src r WHERE ${appointment}
    ),
    days AS (SELECT r."day", ${sumsSql} FROM rows r WHERE r.t GROUP BY r."day"),
    appts AS (
      SELECT r."appointment_id" AS id, ${sumsSql} FROM rows r WHERE r.t GROUP BY r."appointment_id"
      ORDER BY "created" DESC, r."appointment_id" LIMIT ${cap}
    ),
    hosts AS (
      SELECT r."host_id" AS id, ${sumsSql} FROM rows r WHERE r.h GROUP BY r."host_id"
      ORDER BY "created" DESC, r."host_id" LIMIT ${cap}
    )
    SELECT
      to_char((SELECT through FROM w), 'YYYY-MM-DD') AS through,
      to_char((SELECT since FROM w), 'YYYY-MM-DD') AS since,
      to_char((SELECT live_from FROM w), 'YYYY-MM-DD') AS live_from,
      (SELECT json_agg(json_build_object('day', to_char(d."day", 'YYYY-MM-DD'), ${COUNTS_JSON.d}) ORDER BY d."day") FROM days d) AS series,
      (SELECT json_agg(json_build_object('id', a.id, 'title', ap."title", 'tag', ap."tag", ${COUNTS_JSON.a}) ORDER BY a."created" DESC, a.id)
        FROM appts a LEFT JOIN "appointments" ap ON ap."id" = a.id) AS appointments,
      (SELECT json_agg(json_build_object('id', h.id, 'name', u."name", ${COUNTS_JSON.h}) ORDER BY h."created" DESC, h.id)
        FROM hosts h LEFT JOIN "users" u ON u."id" = h.id) AS hosts`;

  const byDay = new Map((row?.series ?? []).map(d => [d.day, countsOf(d)]));
  const series: AnalyticsDay[] = [];
  const summary: StatCounts = {created: 0, cancelled: 0, rescheduled: 0, noShow: 0};
  for (let day = q.from; day <= q.to; day = addDays(day, 1)) {
    const c = byDay.get(day) ?? {created: 0, cancelled: 0, rescheduled: 0, noShow: 0};
    series.push({day, ...c});
    summary.created += c.created;
    summary.cancelled += c.cancelled;
    summary.rescheduled += c.rescheduled;
    summary.noShow += c.noShow;
  }
  const appointments: AnalyticsAppointmentRow[] = (row?.appointments ?? []).map(a => ({id: a.id, title: a.title, tag: a.tag, ...countsOf(a)}));
  const hosts: AnalyticsHostRow[] = (row?.hosts ?? []).map(h => ({id: h.id, name: h.name, ...countsOf(h)}));

  // Days neither rolled up nor counted live: after the rollup's last day, before the live window.
  const through = row?.through ?? null;
  const liveFrom = row?.live_from ?? q.from;
  const gapFrom = through === null ? q.from : [addDays(through, 1), q.from].sort().at(-1)!;
  const gapTo = [addDays(liveFrom, -1), q.to].sort()[0]!;
  return {
    from: q.from,
    to: q.to,
    timezone: tz,
    scope: q.scope.all ? 'all' : team ? 'group' : 'own',
    summary,
    series,
    appointments: {items: appointments.slice(0, L.breakdownRows), more: appointments.length > L.breakdownRows},
    hosts: {items: hosts.slice(0, L.breakdownRows), more: hosts.length > L.breakdownRows},
    gap: gapFrom <= gapTo ? {from: gapFrom, to: gapTo} : null,
    countsFrom: row?.since ?? null,
  };
}

/** Today in the analytics zone. */
export const statsToday = (now: number = Date.now()) => dateIn(now, tz);

/** Whole days in `[from, to]`. */
export const rangeLength = (from: string, to: string) => daysBetween(from, to) + 1;
