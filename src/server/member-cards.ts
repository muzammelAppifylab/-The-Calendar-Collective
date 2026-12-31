import {Prisma} from '../generated/prisma/client';
import {type MembershipCard, plansOf} from '../lib/members';
import type {PrismaClient} from '../platform/db';
import {listPrices} from '../platform/payments';
import {type Member, NAMED, OPEN, ownedBy, PERIOD} from './member-booking';
import {giveSlots} from './slots-monthly';

/**
 * The memberships a person has, with what each gives them now: for themselves (`GET /site-api/member-booking/memberships`) and on
 * the contact card (routes/contact-membership.ts). Three bounded reads and the catalogue, which is kept for a minute.
 */

const CARDS = 10;
const SERVICES = 200;

interface Row {
  id: number;
  subscription_id: string;
  price_key: string;
  status: string;
  renews: Date | null;
  ends: Date | null;
  open: boolean;
  theirs: boolean;
}

/** `who`: whose; `address`: also those bought with it by nobody known, which staff see as not theirs to use yet. `services` (SQL on `a`): the ones to tell about. */
export async function membershipCards(db: PrismaClient, requestUrl: string, who: Member | null, address: string | null, services: Prisma.Sql): Promise<MembershipCard[]> {
  // This month's slots, when it has just begun.
  if (who) await giveSlots(db, {who});
  const theirs = who ? ownedBy(who) : Prisma.sql`false`;
  const rows = await db.$queryRaw<Row[]>`
    SELECT m."id", m."subscription_id", m."price_key", m."status", m."current_period_end" AT TIME ZONE 'UTC' AS "renews", m."access_ends_at" AT TIME ZONE 'UTC' AS "ends",
      ${OPEN} IS TRUE AS "open", ${theirs} IS TRUE AS "theirs"
    FROM "memberships" m WHERE ${theirs} OR (${address}::text IS NOT NULL AND m."email" = ${address}::text)
    ORDER BY 7 DESC, m."id" DESC LIMIT ${CARDS}`;
  if (!rows.length) return [];
  const open = rows.filter(r => r.open).map(r => r.id);
  const [gives, slots, names] = await Promise.all([
    open.length
      ? db.$queryRaw<{membership: number; id: number; slug: string; title: string; only: boolean; free: boolean; visits: number | null; used: number}[]>`
          SELECT m."id" AS "membership", a."id", a."slug", a."title", a."members_only" AS "only", a."member_free" AS "free", a."member_visits"::int AS "visits", COALESCE(u."used", 0)::int AS "used"
          FROM "memberships" m JOIN "appointments" a ON ${NAMED} AND (a."members_only" OR a."member_free")
          LEFT JOIN "membership_uses" u ON u."membership_id" = m."id" AND u."appointment_id" = a."id" AND u."period_end" = ${PERIOD}
          WHERE m."id" = ANY(${open}::int[]) AND a."status" = 'LIVE' AND NOT a."is_template" AND NOT a."one_off" AND ${services}
          ORDER BY a."position", a."id", m."id" LIMIT ${SERVICES}`
      : [],
    open.length
      ? db.clientPackage.findMany({where: {membershipId: {in: open}, expiresAt: {gt: new Date()}}, orderBy: {id: 'desc'}, take: open.length * 5, select: {id: true, membershipId: true, name: true, visits: true, visitsLeft: true, expiresAt: true}})
      : [],
    planNames(db, requestUrl, [...new Set(rows.map(r => r.price_key))]),
  ]);
  return rows.map(r => ({
    id: r.id,
    subscriptionId: r.subscription_id,
    name: names.get(r.price_key) ?? 'Membership',
    state: !r.open ? 'over' : r.ends ? 'ending' : r.status === 'past_due' ? 'past_due' : 'open',
    ...(r.open && !r.ends && r.status === 'trialing' ? {trial: true as const} : {}),
    renewsAt: r.renews?.toISOString() ?? null,
    endsAt: r.ends?.toISOString() ?? null,
    theirs: r.theirs,
    slots: slots.filter(s => s.membershipId === r.id).map(s => ({id: s.id, name: s.name, visits: s.visits, left: s.visitsLeft, until: s.expiresAt!.toISOString()}))[0] ?? null,
    services: gives
      .filter(g => g.membership === r.id)
      .map(g => ({id: g.id, slug: g.slug, title: g.title, only: g.only, free: g.free, visits: g.free ? g.visits : null, used: Math.max(0, g.used), left: g.free && g.visits !== null ? Math.max(0, g.visits - g.used) : null})),
  }));
}

/** What the plans are called: a package's price by the package (the one on sale, when several have it); else in the catalogue now, else as a service kept them (the catalogue can't be read, or it is no longer sold). */
async function planNames(db: PrismaClient, requestUrl: string, keys: string[]): Promise<Map<string, string>> {
  const [catalogue, packages] = await Promise.all([
    listPrices(requestUrl, {ttlSeconds: 60}).catch(() => null),
    db.package.findMany({where: {priceKey: {in: keys}}, orderBy: [{onSale: 'asc'}, {id: 'asc'}], take: 100, select: {priceKey: true, name: true}}),
  ]);
  const names = new Map([...(catalogue?.ok ? catalogue.data.prices : []).map(p => [p.key, p.name] as const), ...packages.map(p => [p.priceKey, p.name] as const)]);
  if (keys.every(k => names.has(k))) return names;
  const kept = await db.appointment.findMany({where: {OR: [{membersOnly: true}, {memberFree: true}]}, select: {memberPlans: true}, orderBy: {id: 'asc'}, take: SERVICES});
  return new Map([...kept.flatMap(a => plansOf(a.memberPlans).map(p => [p.key, p.name] as const)), ...names]);
}

/**
 * Staff give one included visit more in the billing period of now (`by` 1), or take one (-1): ONE statement on the row as it is at
 * that moment, never fewer than none left. False: nothing changed (`services` as above; not theirs, not open, or no number to correct).
 */
export async function correctVisits(db: PrismaClient, membershipId: number, who: Member, appointmentId: number, by: 1 | -1, services: Prisma.Sql): Promise<boolean> {
  const changed = await db.$executeRaw`
    INSERT INTO "membership_uses" ("membership_id", "appointment_id", "period_end", "used")
    SELECT m."id", a."id", ${PERIOD}, ${-by}::int
    FROM "appointments" a JOIN "memberships" m ON ${NAMED}
    WHERE a."id" = ${appointmentId} AND a."member_free" AND a."member_visits" IS NOT NULL AND ${services} AND m."id" = ${membershipId} AND ${ownedBy(who)} AND ${OPEN}
    ON CONFLICT ("membership_id", "appointment_id", "period_end") DO UPDATE SET "used" = "membership_uses"."used" + EXCLUDED."used", "updated_at" = now()
      WHERE "membership_uses"."used" + EXCLUDED."used" BETWEEN -99 AND (SELECT "member_visits" FROM "appointments" WHERE "id" = ${appointmentId})`;
  return changed === 1;
}
