import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import type {PackageOffer} from '../lib/sales';
import {SiteKeyMissing} from '../platform/api';
import {type Member, OPEN, ownedBy} from './member-booking';
import {builtInPrices, type PriceRead, sellingCatalogue} from './payments/settings';

/**
 * Slots each month (docs/API.md "Packages"). A package with a monthly or yearly price is a subscription (`memberships`, kept in
 * step by the payments' own word). Each month of it is one `client_packages` row with all its slots, which end when the next
 * month starts: nothing carries over. The month follows the day it renews; a yearly one has twelve.
 *
 * No new month while a payment is late, or before the renewal is paid. A cancelled one goes on until its paid time ends.
 */

/** The note on a slot given back when no month was open: the next one adds it. Staff read it. */
export const NEXT_MONTH = 'Added to the next month';

const NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

/**
 * Gives the month of now to those who haven't had it: of one subscription, of one person, or (the job, every 15 minutes) of
 * everybody, 1,000 a run. ONE statement; the unique month (`client_packages_membership_id_package_id_expires_at_key`) keeps two at once from giving
 * it twice, and one that is still open keeps a renewal paid early from adding a second. Slots the host's cancelling owes them
 * from a month that was over (packages.ts `visitsBack`, `NEXT_MONTH`) come on top.
 */
export async function giveSlots(db: Pick<PrismaClient, '$executeRaw'>, to?: {subscriptionId: string} | {who: Member}): Promise<void> {
  const only = !to ? Prisma.sql`true` : 'who' in to ? ownedBy(to.who) : Prisma.sql`m."subscription_id" = ${to.subscriptionId}`;
  await db.$executeRaw`
    WITH due AS (
      SELECT p."id" AS "package_id", m."id" AS "membership_id", u."id" AS "user_id", p."name", p."visits", p."visits" + owed."n" AS "gives", LEAST(e."month_end", m."access_ends_at") AS "ends"
      FROM "memberships" m
      JOIN "packages" p ON p."price_key" = m."price_key"
      JOIN LATERAL (
        SELECT x."id" FROM "users" x WHERE x."id" = m."user_id" OR (x."email" = m."email" AND x."email_verified_at" IS NOT NULL) ORDER BY x."id" = m."user_id" DESC NULLS LAST LIMIT 1
      ) u ON true
      -- After a month that is just over, never one that ends within days: the day it renews can move a little.
      CROSS JOIN LATERAL (
        SELECT GREATEST(${NOW}, max(c."expires_at" AT TIME ZONE 'UTC') + interval '15 days') AS "after"
        FROM "client_packages" c WHERE c."membership_id" = m."id" AND c."package_id" = p."id"
      ) l
      CROSS JOIN LATERAL (
        SELECT CASE WHEN m."current_period_end" IS NULL THEN date_trunc('month', ${NOW}) + interval '1 month' ELSE slot_month_end(m."current_period_end", l."after") END AS "month_end"
      ) e
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS "n" FROM "package_entries" x WHERE x."kind" = 'BACK' AND x."note" = ${NEXT_MONTH}
          AND x."client_package_id" = (SELECT c."id" FROM "client_packages" c WHERE c."membership_id" = m."id" AND c."package_id" = p."id" ORDER BY c."expires_at" DESC LIMIT 1)
      ) owed
      WHERE ${only} AND ${OPEN} AND (m."status" IN ('active', 'trialing') OR m."access_ends_at" > ${NOW})
        AND LEAST(e."month_end", m."access_ends_at") > ${NOW} AND e."month_end" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM "client_packages" c WHERE c."membership_id" = m."id" AND c."package_id" = p."id" AND c."expires_at" > now())
        -- One that isn't sold any more goes on, also for who was paying as it stopped; one that was never sold gives none.
        AND (p."on_sale" OR EXISTS (SELECT 1 FROM "client_packages" c WHERE c."package_id" = p."id" AND c."membership_id" IS NOT NULL))
      ORDER BY m."id" LIMIT 1000
    ),
    cp AS (
      INSERT INTO "client_packages" ("package_id", "membership_id", "user_id", "name", "appointment_ids", "visits", "visits_left", "expires_at")
      SELECT d."package_id", d."membership_id", d."user_id", d."name", ARRAY(SELECT s."appointment_id" FROM "package_services" s WHERE s."package_id" = d."package_id" ORDER BY 1), d."visits", d."gives",
        d."ends" AT TIME ZONE 'UTC'
      FROM due d
      ON CONFLICT ("membership_id", "package_id", "expires_at") DO NOTHING
      RETURNING "id", "visits_left"
    )
    INSERT INTO "package_entries" ("client_package_id", "kind", "delta") SELECT "id", 'MONTHLY', "visits_left" FROM cp`;
}

export interface PackagePrice {
  key: string;
  name: string;
  amountCents: number;
  currency: string;
  /** What it renews by; null = paid once. */
  renews: PackageOffer['renews'];
  trialDays: number;
}

/**
 * What a package can cost: the one-off prices of whoever takes the payments, and the monthly and yearly ones of the site's
 * built-in payments (the owner's own Stripe, PayPal or Ezypay takes one-off payments only). `subscriptions`: they can be paid now.
 */
export async function packagePrices(db: Pick<PrismaClient, 'providerSettings' | 'providerPrice'>, requestUrl: string, wanted: PriceRead = {}): Promise<{ok: true; prices: PackagePrice[]; subscriptions: boolean} | {ok: false; message: string; unset?: true}> {
  const catalogue = await builtInPrices(requestUrl, wanted).catch(error => (error instanceof SiteKeyMissing ? null : Promise.reject(error)));
  // From the list just read, so the platform is asked once.
  const once = await sellingCatalogue(db, requestUrl);
  const renewing = !catalogue?.ok
    ? []
    : catalogue.data.prices.flatMap((p): PackagePrice[] => (p.interval === 'month' || p.interval === 'year' ? [{key: p.key, name: p.name, amountCents: p.amountCents, currency: p.currency, renews: {every: p.interval, count: p.intervalCount || 1}, trialDays: p.trialDays || 0}] : [])).slice(0, 100);
  if (!once.ok) return once;
  // The owner's own prices may be read while the built-in ones can't be for a moment: a package that needs one isn't "gone".
  if (catalogue && !catalogue.ok) return {ok: false, message: catalogue.message};
  return {ok: true, prices: [...once.prices.map(p => ({key: p.key, name: p.name, amountCents: p.amountCents, currency: p.currency, renews: null, trialDays: 0})), ...renewing], subscriptions: Boolean(catalogue?.ok && catalogue.data.ready)};
}
