import {Prisma} from '../generated/prisma/client';
import {PRICE_KEY_RE} from '../lib/booking';
import {MEMBER_LIMITS, type MemberPlan, type MemberPlanChoices, type MemberRules, type MemberRulesInput} from '../lib/members';
import type {PrismaClient} from '../platform/db';
import {listPrices} from '../platform/payments';
import type {Viewer} from '../platform/types';
import {readPick} from './payments/settings';

/**
 * Services for members (docs/API.md "Members"): only holders of some memberships may book one (`only`), or their membership
 * includes it (`free`). A visit is counted in `membership_uses` by the statement that books, on the row as it is at that
 * moment: two bookings at once queue on the row, so the last visit goes to one of them. Cancelling counts it back.
 */

/** The columns that say it (`memberRulesOf`, src/lib/members.ts). */
export const memberSelect = {memberPlans: true, membersOnly: true, memberFree: true, memberVisits: true} as const;

/** SQL: a membership `m` that opens things now. The same rule as `grantsAccess` (src/platform/payments.ts). */
const OPEN = Prisma.sql`(m."status" IN ('active', 'trialing', 'past_due') OR m."access_ends_at" > (now() AT TIME ZONE 'UTC'))`;
/** SQL: the day the billing period `m` is in ends; one with no such day counts by calendar month. */
const PERIOD = Prisma.sql`COALESCE(m."current_period_end"::date, (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '1 month')::date)`;
/** SQL: `m` is one of the memberships the service `a` names. */
const NAMED = Prisma.sql`a."member_plans" @> jsonb_build_array(jsonb_build_object('key', m."price_key"))`;
/** SQL: `m` is this person's: bought signed in, or with their address once it is verified (anybody can type an address). */
const ownedBy = (who: Member) => Prisma.sql`(m."user_id" = ${who.id} OR (${who.email}::text IS NOT NULL AND m."email" = ${who.email}::text))`;

export interface Member {
  id: number;
  /** Their address, only when it is verified. */
  email: string | null;
}
export const memberFrom = (viewer: Viewer): Member | null =>
  viewer.state === 'user' && viewer.id !== null ? {id: viewer.id, email: viewer.emailVerified && viewer.email ? viewer.email.toLowerCase() : null} : null;

/** Their membership for this service, with what it took this period: the least used one first. Null = no member. */
export async function membershipFor(db: Pick<PrismaClient, '$queryRaw'>, viewer: Viewer, appointmentId: number): Promise<{id: number; used: number} | null> {
  const who = memberFrom(viewer);
  if (!who) return null;
  const rows = await db.$queryRaw<{id: number; used: number}[]>`
    SELECT m."id", COALESCE(u."used", 0)::int AS "used"
    FROM "appointments" a JOIN "memberships" m ON ${NAMED}
    LEFT JOIN "membership_uses" u ON u."membership_id" = m."id" AND u."appointment_id" = a."id" AND u."period_end" = ${PERIOD}
    WHERE a."id" = ${appointmentId} AND ${ownedBy(who)} AND ${OPEN}
    ORDER BY 2, 1 LIMIT 1`;
  return rows[0] ? {id: Number(rows[0].id), used: Number(rows[0].used)} : null;
}

/**
 * Of these addresses, the ones whose account has no open membership for this service: they can't book it now. One that is
 * nobody's account may be a member's other address, so it isn't among them.
 */
export async function notMembers(db: Pick<PrismaClient, '$queryRaw'>, appointmentId: number, emails: string[]): Promise<Set<string>> {
  const rows = await db.$queryRaw<{email: string}[]>`
    SELECT u."email" FROM "users" u
    WHERE u."email" = ANY(${emails}::text[]) AND NOT EXISTS (
      SELECT 1 FROM "appointments" a JOIN "memberships" m ON ${NAMED}
      WHERE a."id" = ${appointmentId} AND (m."user_id" = u."id" OR (u."email_verified_at" IS NOT NULL AND m."email" = u."email")) AND ${OPEN})`;
  return new Set(rows.map(r => r.email));
}

/** Visits left of `rules.visits`; null = every time. */
export const visitsLeft = (rules: Pick<MemberRules, 'visits'>, used: number): number | null => (rules.visits === null ? null : Math.max(0, rules.visits - used));

/**
 * CTE `mu` for the statement that books: counts one visit of this membership in its period, only while `free` holds (the seat
 * is free), the membership is theirs and open, and the service still includes it. The booking needs it, and keeps its `id`.
 */
export const takeMemberVisit = (membershipId: number, who: Member, appointmentId: number, free: Prisma.Sql) => ({
  cte: Prisma.sql`mu AS (
        INSERT INTO "membership_uses" ("membership_id", "appointment_id", "period_end", "used")
        SELECT m."id", a."id", ${PERIOD}, 1
        FROM "appointments" a JOIN "memberships" m ON ${NAMED}
        WHERE a."id" = ${appointmentId} AND a."member_free" AND m."id" = ${membershipId} AND ${ownedBy(who)} AND ${OPEN} AND ${free}
        ON CONFLICT ("membership_id", "appointment_id", "period_end") DO UPDATE SET "used" = "membership_uses"."used" + 1, "updated_at" = now()
          WHERE "membership_uses"."used" < COALESCE((SELECT "member_visits" FROM "appointments" WHERE "id" = ${appointmentId})::int, 2147483647)
        RETURNING "id"
      ),`,
  gate: Prisma.sql`AND EXISTS (SELECT 1 FROM mu)`,
  id: Prisma.sql`(SELECT "id" FROM mu)`,
});

/** CTE `mub` for a statement that cancels the bookings in `source`: each visit a membership took goes back to the period it was taken from. */
export const memberVisitsBack = (source: Prisma.Sql): Prisma.Sql => Prisma.sql`
    mub AS (
      UPDATE "membership_uses" u SET "used" = GREATEST(0, u."used" - g."n"), "updated_at" = now()
      FROM (
        SELECT b."membership_use_id" AS "id", count(*)::int AS "n" FROM "bookings" b
        WHERE b."id" IN (SELECT "id" FROM ${source}) AND b."membership_use_id" IS NOT NULL GROUP BY 1
      ) g
      WHERE u."id" = g."id"
      RETURNING u."id"
    )`;

/* -------------------------------- the owner's choice -------------------------------- */

/**
 * The memberships on sale: the subscriptions of the site's built-in payments. The owner's own Stripe, PayPal or Ezypay takes
 * payments for bookings only, so it has none. Never throws: without a Site Key (a developer's computer) it says so.
 */
export async function memberPlanChoices(db: Pick<PrismaClient, 'providerSettings'>, requestUrl: string): Promise<MemberPlanChoices> {
  const [pick, catalogue] = await Promise.all([readPick(db), listPrices(requestUrl, {ttlSeconds: 60}).catch(() => null)]);
  const plans = !catalogue?.ok
    ? []
    : catalogue.data.prices.flatMap(p => (p.interval === 'month' || p.interval === 'year' ? [{key: p.key, name: p.name, amountCents: p.amountCents, currency: p.currency, interval: p.interval}] : [])).slice(0, 100);
  return {plans, unavailable: catalogue?.ok ? null : 'Your memberships can’t be read right now. Those already chosen stay as they are.', ownProvider: pick !== 'platform'};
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
  if (visits !== null && !(Number.isInteger(visits) && (visits as number) >= 1 && (visits as number) <= MEMBER_LIMITS.visits)) return {error: `Members can book it free 1 to ${MEMBER_LIMITS.visits} times, or every time.`};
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
