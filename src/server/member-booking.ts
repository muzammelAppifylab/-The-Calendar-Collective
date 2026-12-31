import {Prisma} from '../generated/prisma/client';
import {PRICE_KEY_RE} from '../lib/booking';
import {joinPath, MEMBER_LIMITS, type MemberPlan, type MemberPlanChoices, type MemberRules, type MemberRulesInput} from '../lib/members';
import type {PrismaClient} from '../platform/db';
import {SiteKeyMissing} from '../platform/api';
import type {Viewer} from '../platform/types';
import {builtInPrices, readPick} from './payments/settings';

/**
 * Services for members (docs/API.md "Members"): only holders of some memberships may book one (`only`), or their membership
 * includes it (`free`). A visit is counted in `membership_uses` by the statement that books, on the row as it is at that
 * moment: two bookings at once queue on the row, so the last visit goes to one of them. Cancelling counts it back.
 * A membership that ends (`access_ends_at`) covers visits that start before that moment, included ones and members-only ones alike.
 */

/** The columns that say it (`memberRulesOf`, src/lib/members.ts). */
export const memberSelect = {memberPlans: true, membersOnly: true, memberFree: true, memberVisits: true} as const;

/** SQL: a membership `m` that opens things now. The same rule as `grantsAccess` (src/platform/payments.ts). */
export const OPEN = Prisma.sql`(m."status" IN ('active', 'trialing', 'past_due') OR m."access_ends_at" > (now() AT TIME ZONE 'UTC'))`;
/** SQL: the day the month `m` is in ends, counted from the day it renews (a yearly one has twelve); with no such day, the calendar month. */
export const PERIOD = Prisma.sql`COALESCE(slot_month_end(m."current_period_end", now() AT TIME ZONE 'UTC')::date, m."current_period_end"::date, (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month')::date)`;
/** SQL: `m` is one of the memberships the service `a` names. */
export const NAMED = Prisma.sql`a."member_plans" @> jsonb_build_array(jsonb_build_object('key', m."price_key"))`;
/** SQL: `m` still runs when a visit at `start` begins. */
export const LASTS = (start: Date) => Prisma.sql`(m."access_ends_at" IS NULL OR m."access_ends_at" > (${start}::timestamptz AT TIME ZONE 'UTC'))`;
/** SQL: `m` is this person's: bought signed in, or with their address once it is verified (anybody can type an address). */
export const ownedBy = (who: Member) => Prisma.sql`(m."user_id" = ${who.id} OR (${who.email}::text IS NOT NULL AND m."email" = ${who.email}::text))`;

export interface Member {
  id: number;
  /** Their address, only when it is verified. */
  email: string | null;
}
export const memberFrom = (viewer: Viewer): Member | null =>
  viewer.state === 'user' && viewer.id !== null ? {id: viewer.id, email: viewer.emailVerified && viewer.email ? viewer.email.toLowerCase() : null} : null;

/**
 * Their membership for this service, with what it took this period: the least used one first. Null = no member. For a visit at
 * `start`: one that still runs then before the others; `ends` = none does, and when this one is over. `until`: the last day of the period the count is for.
 */
export async function membershipFor(db: Pick<PrismaClient, '$queryRaw'>, viewer: Viewer, appointmentId: number, start: Date = new Date()): Promise<{id: number; used: number; ends: Date | null; until: string} | null> {
  const who = memberFrom(viewer);
  if (!who) return null;
  const rows = await db.$queryRaw<{id: number; used: number; ends: Date | null; until: string}[]>`
    SELECT m."id", COALESCE(u."used", 0)::int AS "used", CASE WHEN NOT ${LASTS(start)} THEN m."access_ends_at" AT TIME ZONE 'UTC' END AS "ends",
      to_char(${PERIOD}, 'YYYY-MM-DD') AS "until"
    FROM "appointments" a JOIN "memberships" m ON ${NAMED}
    LEFT JOIN "membership_uses" u ON u."membership_id" = m."id" AND u."appointment_id" = a."id" AND u."period_end" = ${PERIOD}
    WHERE a."id" = ${appointmentId} AND ${ownedBy(who)} AND ${OPEN}
    ORDER BY 3 DESC NULLS FIRST, 2, 1 LIMIT 1`;
  return rows[0] ? {id: Number(rows[0].id), used: Number(rows[0].used), ends: rows[0].ends, until: rows[0].until} : null;
}

/** Of these packages, the ones that cover nothing this person can book: every live service in them is for members they aren't one of. */
export async function closedPackages(db: Pick<PrismaClient, '$queryRaw'>, viewer: Viewer, only: Prisma.Sql = Prisma.sql`p."on_sale"`): Promise<number[]> {
  const who = memberFrom(viewer);
  if (!who) return [];
  const rows = await db.$queryRaw<{id: number}[]>`
    SELECT p."id" FROM "packages" p
    WHERE ${only} AND EXISTS (SELECT 1 FROM "package_services" ps JOIN "appointments" a ON a."id" = ps."appointment_id" WHERE ps."package_id" = p."id" AND a."status" = 'LIVE')
      AND NOT EXISTS (
        SELECT 1 FROM "package_services" ps JOIN "appointments" a ON a."id" = ps."appointment_id"
        WHERE ps."package_id" = p."id" AND a."status" = 'LIVE'
          AND (NOT a."members_only" OR EXISTS (SELECT 1 FROM "memberships" m WHERE ${NAMED} AND ${ownedBy(who)} AND ${OPEN})))
    ORDER BY 1 LIMIT 200`;
  return rows.map(r => Number(r.id));
}

/**
 * Of these addresses, the ones whose account can't book this service at every time, with the moment their membership ends (null:
 * they have none now). One that is nobody's account may be a member's other address, so it isn't among them.
 */
export async function memberEnds(db: Pick<PrismaClient, '$queryRaw'>, appointmentId: number, emails: string[]): Promise<Map<string, Date | null>> {
  const rows = await db.$queryRaw<{email: string; ends: Date | null}[]>`
    SELECT u."email", max(m."access_ends_at") AT TIME ZONE 'UTC' AS "ends"
    FROM "users" u LEFT JOIN ("appointments" a JOIN "memberships" m ON a."id" = ${appointmentId} AND ${NAMED} AND ${OPEN})
      ON m."user_id" = u."id" OR (u."email_verified_at" IS NOT NULL AND m."email" = u."email")
    WHERE u."email" = ANY(${emails}::text[])
    GROUP BY u."email" HAVING count(m."id") FILTER (WHERE m."access_ends_at" IS NULL) = 0`;
  return new Map(rows.map(r => [r.email, r.ends]));
}

/** Where somebody refused as no member can join, and come back from. A one-off meeting's page opens with its own link only. */
export const joinTo = (a: {slug: string; oneOff: boolean; members: MemberRules | null}): string => joinPath((a.members?.plans ?? []).map(p => p.key), a.oneOff ? null : `/book/${encodeURIComponent(a.slug)}/`);

/** Visits left of `rules.visits`; null = every time. */
export const visitsLeft = (rules: Pick<MemberRules, 'visits'>, used: number): number | null => (rules.visits === null ? null : Math.max(0, rules.visits - used));

/**
 * CTE `mu` for the statement that books: counts one visit of this membership in its period, only while `free` holds (the seat
 * is free), the membership is theirs, open and not over by the visit's `start`, and the service still includes it. The booking
 * needs it, and keeps its `id`.
 */
export const takeMemberVisit = (membershipId: number, who: Member, appointmentId: number, start: Date, free: Prisma.Sql) => ({
  cte: Prisma.sql`mu AS (
        INSERT INTO "membership_uses" ("membership_id", "appointment_id", "period_end", "used")
        SELECT m."id", a."id", ${PERIOD}, 1
        FROM "appointments" a JOIN "memberships" m ON ${NAMED}
        WHERE a."id" = ${appointmentId} AND a."member_free" AND m."id" = ${membershipId} AND ${ownedBy(who)} AND ${OPEN} AND ${LASTS(start)} AND ${free}
        ON CONFLICT ("membership_id", "appointment_id", "period_end") DO UPDATE SET "used" = "membership_uses"."used" + 1, "updated_at" = now()
          WHERE "membership_uses"."used" < COALESCE((SELECT "member_visits" FROM "appointments" WHERE "id" = ${appointmentId})::int, 2147483647)
        RETURNING "id"
      ),`,
  gate: Prisma.sql`AND EXISTS (SELECT 1 FROM mu)`,
  id: Prisma.sql`(SELECT "id" FROM mu)`,
});

/**
 * CTE `mub` for a statement that cancels the bookings in `source`: each visit a membership took goes back to the period it was
 * taken from. When it isn't the client who cancels (`byHost`), it goes into the period of now, so it is never lost with one that is over.
 */
export const memberVisitsBack = (source: Prisma.Sql, byHost: boolean): Prisma.Sql => Prisma.sql`
    mub AS (
      INSERT INTO "membership_uses" ("membership_id", "appointment_id", "period_end", "used")
      SELECT u."membership_id", u."appointment_id", ${byHost ? Prisma.sql`COALESCE((SELECT ${PERIOD} FROM "memberships" m WHERE m."id" = u."membership_id"), u."period_end")` : Prisma.sql`u."period_end"`} AS "day", GREATEST(-1000, -count(*)::int)
      FROM "bookings" b JOIN "membership_uses" u ON u."id" = b."membership_use_id"
      WHERE b."id" IN (SELECT "id" FROM ${source})
      GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
      ON CONFLICT ("membership_id", "appointment_id", "period_end") DO UPDATE SET "used" = GREATEST(-1000, "membership_uses"."used" + EXCLUDED."used"), "updated_at" = now()
      RETURNING "id"
    )`;

/** Until which day (`2026-12-31`, not included) a client who cancels gets this visit back to use; null = its period is over. */
export async function visitBackUntil(db: Pick<PrismaClient, '$queryRaw'>, useId: number | null): Promise<string | null> {
  if (!useId) return null;
  const [row] = await db.$queryRaw<{day: string}[]>`
    SELECT to_char(u."period_end", 'YYYY-MM-DD') AS "day" FROM "membership_uses" u JOIN "memberships" m ON m."id" = u."membership_id"
    WHERE u."id" = ${useId} AND u."period_end" = ${PERIOD} AND u."period_end" > (now() AT TIME ZONE 'UTC')::date AND ${OPEN}`;
  return row?.day ?? null;
}

/** SQL: the booking being moved wasn't taken from a membership or a subscription's slots that are over by `start`. */
export const memberLasts = (start: Date) => Prisma.sql`NOT EXISTS (
  SELECT 1 FROM "membership_uses" mv JOIN "memberships" m ON m."id" = mv."membership_id" WHERE mv."id" = "bookings"."membership_use_id" AND NOT ${LASTS(start)})
  AND NOT EXISTS (SELECT 1 FROM "client_packages" cv JOIN "memberships" m ON m."id" = cv."membership_id" WHERE cv."id" = "bookings"."client_package_id" AND NOT ${LASTS(start)})`;

/** When the membership this visit was taken from, or the subscription its slot is from, is over by `start`: when it ends; else null. */
export async function endsBefore(db: Pick<PrismaClient, '$queryRaw'>, useId: number | null, start: Date, packageId: number | null = null): Promise<Date | null> {
  if (!useId && !packageId) return null;
  const [row] = await db.$queryRaw<{ends: Date}[]>`
    SELECT m."access_ends_at" AT TIME ZONE 'UTC' AS "ends" FROM "memberships" m
    WHERE m."id" IN (SELECT "membership_id" FROM "membership_uses" WHERE "id" = ${useId}::int UNION ALL SELECT "membership_id" FROM "client_packages" WHERE "id" = ${packageId}::int) AND NOT ${LASTS(start)} LIMIT 1`;
  return row?.ends ?? null;
}

/** Their membership for this members-only service is over by `start`: when the last one ends. Null = one runs until then, or they have none now. */
export async function lastsUntil(db: Pick<PrismaClient, '$queryRaw'>, appointmentId: number, userId: number | null, start: Date): Promise<Date | null> {
  if (!userId) return null;
  const [row] = await db.$queryRaw<{ends: Date | null}[]>`
    SELECT max(m."access_ends_at") AT TIME ZONE 'UTC' AS "ends"
    FROM "users" u JOIN "appointments" a ON a."id" = ${appointmentId} AND a."members_only"
      JOIN "memberships" m ON ${NAMED} AND ${OPEN} AND (m."user_id" = u."id" OR (u."email_verified_at" IS NOT NULL AND m."email" = u."email"))
    WHERE u."id" = ${userId} HAVING bool_and(NOT ${LASTS(start)})`;
  return row?.ends ?? null;
}

/**
 * From when on its client can't move a booking to: the end of the membership or subscription it was booked with, or of the one its
 * members-only service asks for. Null: nothing of theirs ends by `by`. Not asked when the host wants another time.
 */
export async function moveEnds(db: Pick<PrismaClient, '$queryRaw'>, row: {userId: number | null; membershipUseId: number | null; clientPackageId: number | null}, service: {id: number; members?: {only: boolean} | null}, by: Date): Promise<Date | null> {
  const ends = await Promise.all([
    endsBefore(db, row.membershipUseId, by, row.clientPackageId),
    row.membershipUseId || !service.members?.only ? null : lastsUntil(db, service.id, row.userId, by),
  ]);
  return ends.reduce((first, end) => (!first || (end && end < first) ? end : first), null);
}

/* -------------------------------- the owner's choice -------------------------------- */

/**
 * The memberships on sale: the subscriptions of the site's built-in payments. The owner's own Stripe, PayPal or Ezypay takes
 * payments for bookings only, so it has none. Never throws: without a Site Key (a developer's computer) it says so.
 */
export async function memberPlanChoices(db: Pick<PrismaClient, 'providerSettings'>, requestUrl: string): Promise<MemberPlanChoices> {
  const [pick, catalogue] = await Promise.all([readPick(db), builtInPrices(requestUrl, {now: true}).catch(error => (error instanceof SiteKeyMissing ? 'unset' : null))]);
  const read = catalogue === 'unset' ? null : catalogue;
  const plans = !read?.ok
    ? []
    : read.data.prices.flatMap(p => (p.interval === 'month' || p.interval === 'year' ? [{key: p.key, name: p.name, amountCents: p.amountCents, currency: p.currency, interval: p.interval, ...(p.intervalCount > 1 ? {intervalCount: p.intervalCount} : {}), ...(p.trialDays > 0 ? {trialDays: p.trialDays} : {})}] : [])).slice(0, 100);
  return {plans, unavailable: read?.ok ? null : catalogue === 'unset' ? 'Payments aren’t set up on this site yet.' : 'Your memberships can’t be read right now. Those already chosen stay as they are.', ownProvider: pick !== 'platform'};
}

/** `members` of an edit, checked for shape. */
export function parseMembers(value: unknown): MemberRulesInput | null | {error: string} {
  if (value === null) return null;
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const plans = Array.isArray(v.plans) ? [...new Set(v.plans)] : [];
  if (!v.only && !v.free) return null;
  if (!plans.length) return {error: 'Choose at least one membership.'};
  if (plans.length > MEMBER_LIMITS.plans) return {error: `Choose at most ${MEMBER_LIMITS.plans} memberships.`};
  if (!plans.every((k): k is string => typeof k === 'string' && PRICE_KEY_RE.test(k))) return {error: 'Choose the memberships from the list.'};
  const visits = v.free === true && v.visits !== undefined && v.visits !== null ? v.visits : null;
  if (visits !== null && !(Number.isInteger(visits) && (visits as number) >= 1 && (visits as number) <= MEMBER_LIMITS.visits)) return {error: `Give members 1 to ${MEMBER_LIMITS.visits} slots a month, or let them book it free every time.`};
  return {plans, only: v.only === true, free: v.free === true, visits: visits as number | null};
}

/**
 * The columns an edit writes. A newly chosen membership has to be in the catalogue; one the service has already stays, whether
 * or not the catalogue can be read or still sells it: people keep a membership that is no longer on sale.
 */
export async function memberColumns(
  db: Pick<PrismaClient, 'providerSettings'>,
  requestUrl: string,
  sent: MemberRulesInput | null | undefined,
  stored: readonly MemberPlan[]
): Promise<{data: {memberPlans?: Prisma.InputJsonArray; membersOnly?: boolean; memberFree?: boolean; memberVisits?: number | null}} | {field: string} | {unavailable: string}> {
  if (sent === undefined) return {data: {}};
  if (sent === null) return {data: {memberPlans: [], membersOnly: false, memberFree: false, memberVisits: null}};
  const {plans, unavailable} = await memberPlanChoices(db, requestUrl);
  const names = new Map([...stored, ...plans].map(p => [p.key, p.name]));
  const unknown = sent.plans.find(k => !names.has(k));
  if (unknown && unavailable) return {unavailable: 'Your memberships can’t be read right now, so no new one can be chosen. Try again in a moment.'};
  if (unknown) return {field: `“${unknown}” is not a membership you sell.`};
  return {data: {memberPlans: sent.plans.map(key => ({key, name: names.get(key)!.slice(0, 120)})), membersOnly: sent.only, memberFree: sent.free, memberVisits: sent.visits}};
}
