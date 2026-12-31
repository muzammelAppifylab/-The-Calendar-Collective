import type {MembershipOffer, MembershipService} from '../lib/members';
import {plansOf} from '../lib/members';
import {listTexts} from '../lib/own-texts';
import type {Prisma} from '../generated/prisma/client';
import {SiteKeyMissing} from '../platform/api';
import type {PrismaClient} from '../platform/db';
import {listPrices} from '../platform/payments';
import {LISTED} from './listed-services';

/** This price is of a package that isn't on sale, and of nothing else: no service opens or includes itself with it. */
export async function onlyStopped(db: PrismaClient, priceKey: string): Promise<boolean> {
  const packages = await db.package.findMany({where: {priceKey}, select: {onSale: true}, take: 50});
  if (!packages.length || packages.some(p => p.onSale)) return false;
  const [{used}] = (await db.$queryRaw<{used: boolean}[]>`
    SELECT EXISTS (SELECT 1 FROM "appointments" a WHERE a."member_plans" @> jsonb_build_array(jsonb_build_object('key', ${priceKey}::text)))
      OR EXISTS (SELECT 1 FROM "appointment_prices" p WHERE p."price_key" = ${priceKey}) OR EXISTS (SELECT 1 FROM "appointment_length_prices" p WHERE p."price_key" = ${priceKey}) AS "used"`) as [{used: boolean}];
  return !used;
}

/** The most services read, and named on one membership. */
const SERVICES = {read: 200, named: 20} as const;

/**
 * What `/memberships/` sells: the monthly and yearly prices of the site's built-in payments (docs/API.md "Members"), each with the
 * listed services it opens or includes. `ready`: they can be paid now. Null when the prices can't be read;
 * a site without payments (no Site Key) sells none. A price that is a package's and opens nothing by itself is sold on `/packages/` only.
 */
export async function membershipOffers(db: PrismaClient, requestUrl: string): Promise<{ready: boolean; items: MembershipOffer[]} | null> {
  const catalogue = await listPrices(requestUrl, {ttlSeconds: 60}).catch(error => (error instanceof SiteKeyMissing ? ('unset' as const) : null));
  if (catalogue === 'unset') return {ready: false, items: []};
  if (!catalogue?.ok) return null;
  const prices = catalogue.data.prices.flatMap(p => (p.interval === 'month' || p.interval === 'year' ? [{...p, interval: p.interval}] : [])).slice(0, 100);
  const [services, packages] = !prices.length
    ? [[], []]
    : await Promise.all([db.$queryRaw<{slug: string; title: string; texts: Prisma.JsonValue; plans: Prisma.JsonValue; only: boolean; free: boolean; visits: number | null}[]>`
        SELECT a."slug", a."title", a."texts", a."member_plans" AS "plans", a."members_only" AS "only", a."member_visits"::int AS "visits",
          a."member_free" AND (EXISTS (SELECT 1 FROM "appointment_prices" p WHERE p."appointment_id" = a."id") OR EXISTS (SELECT 1 FROM "appointment_length_prices" p WHERE p."appointment_id" = a."id")) AS "free"
        FROM "appointments" a WHERE (a."members_only" OR a."member_free") AND ${LISTED} ORDER BY a."position", a."id" LIMIT ${SERVICES.read}`,
      db.package.findMany({where: {priceKey: {in: prices.map(p => p.key)}}, select: {priceKey: true}, take: 100})]);
  const inPackage = new Set(packages.map(p => p.priceKey));
  const named = (key: string, which: 'only' | 'free'): MembershipService[] =>
    services.filter(s => s[which] && plansOf(s.plans).some(p => p.key === key)).slice(0, SERVICES.named).map(s => ({slug: s.slug, title: s.title, ...listTexts(s.texts), ...(which === 'free' && s.visits !== null ? {visits: s.visits} : {})}));
  return {
    ready: catalogue.data.ready,
    items: prices.map(p => {
      const includes = named(p.key, 'free');
      return {
        key: p.key,
        name: p.name,
        description: p.description,
        amountCents: p.amountCents,
        currency: p.currency,
        interval: p.interval,
        intervalCount: p.intervalCount || 1,
        trialDays: p.trialDays || 0,
        // One that is included as well is said once, as that.
        opens: named(p.key, 'only').filter(s => !includes.some(i => i.slug === s.slug)),
        includes,
      };
    }).filter(p => !inPackage.has(p.key) || p.opens.length > 0 || p.includes.length > 0),
  };
}
