import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import {kickTicketEmails} from './event-notices';
import {dropSignUp, lockSignUp, paySeats} from './events';

/**
 * Money for something else than a booking: a payment link (`pay_links`), a package of visits (`packages`) or tickets of an
 * event (`event_signups`). One `sales`
 * row per payment, made by OUR server with the catalogue's price before the buyer pays (src/server/sale-checkout.ts), and
 * settled here whoever took the money: the built-in checkout (`checkout_id` = `pcs_…`) or the owner's own provider
 * (`ppc_<provider_checkouts.id>`).
 *
 * Every one of these can be told twice, late, or in the wrong order: each works on the locked row and changes it once.
 */

export interface Paid {
  checkoutId: string;
  /** The sale our route named when it started the checkout, for when the write of `checkout_id` was lost. */
  saleId?: number | null;
  /** What the payment charged. */
  amountMinor: number;
  currency: string;
  email?: string | null;
}

type SaleRow = {
  id: number;
  kind: string;
  pay_link_id: number | null;
  package_id: number | null;
  event_signup_id: number | null;
  user_id: number | null;
  title: string;
  price_key: string;
  gateway: string | null;
  status: string;
  checkout_id: string | null;
  erased_at: Date | null;
};

/**
 * This payment came through. A link for one payment that somebody else paid meanwhile, or a second payment of the same
 * sale, is kept and marked "Refund owed": money is never ignored. A payment after the link ran out or was stopped counts.
 */
export async function settleSale(db: PrismaClient, paid: Paid): Promise<void> {
  const named = paid.saleId ?? null;
  const found = await db.sale.findFirst({
    where: {OR: [{checkoutId: paid.checkoutId}, ...(named ? [{id: named}] : [])]},
    // The one with this checkout first, when a lost write left two.
    orderBy: {checkoutId: {sort: 'asc', nulls: 'last'}},
    select: {id: true, payLinkId: true, eventSignupId: true},
  });
  if (!found) return;
  await db.$transaction(async tx => {
    // Tickets: the event's row and the sign-up's first (events.ts).
    const seats = found.eventSignupId ? await lockSignUp(tx, found.eventSignupId) : null;
    // The link's row first, then the sale's: everybody takes them in this order.
    const link = found.payLinkId ? (await tx.$queryRaw<{reusable: boolean}[]>`SELECT "reusable" FROM "pay_links" WHERE "id" = ${found.payLinkId} FOR UPDATE`)[0] : undefined;
    const [sale] = await tx.$queryRaw<SaleRow[]>`SELECT * FROM "sales" WHERE "id" = ${found.id} FOR UPDATE`;
    if (!sale) return;
    const settled = sale.status === 'PAID' || sale.status === 'REFUNDED';
    if (settled && sale.checkout_id === paid.checkoutId) return;
    const values = {amountMinor: paid.amountMinor, currency: paid.currency, status: 'PAID', paidAt: new Date()};
    if (settled) {
      await tx.sale.createMany({
        data: [{...values, kind: sale.kind, payLinkId: sale.pay_link_id, packageId: sale.package_id, eventSignupId: sale.event_signup_id, userId: sale.user_id, email: sale.erased_at ? null : (paid.email ?? null), title: sale.title, priceKey: sale.price_key, gateway: sale.gateway, checkoutId: paid.checkoutId, needsRefund: true}],
        skipDuplicates: true,
      });
      return;
    }
    const twice =
      link && !link.reusable
        ? (await tx.sale.count({where: {payLinkId: sale.pay_link_id, status: {in: ['PAID', 'REFUNDED']}, id: {not: sale.id}}})) > 0
        : false;
    // A package belongs to an account: one erased while it was being paid has nobody to give the visits to.
    const nobody = sale.kind === 'PACKAGE' && sale.user_id === null;
    const noSeats = seats ? await paySeats(tx, seats) : false;
    await tx.$executeRaw`
      UPDATE "sales" SET "status" = 'PAID', "paid_at" = now(), "checkout_id" = ${paid.checkoutId}, "amount_minor" = ${paid.amountMinor}, "currency" = ${paid.currency},
        "email" = CASE WHEN "erased_at" IS NULL THEN COALESCE("email", ${paid.email?.toLowerCase() ?? null}) END, "needs_refund" = ${twice || nobody || noSeats}, "updated_at" = now()
      WHERE "id" = ${sale.id}`;
    if (sale.kind === 'PACKAGE' && !nobody) {
      await tx.$executeRaw`
        WITH cp AS (
          INSERT INTO "client_packages" ("package_id", "sale_id", "user_id", "name", "appointment_ids", "visits", "visits_left", "expires_at")
          SELECT p."id", ${sale.id}, ${sale.user_id}::int, p."name", ARRAY(SELECT s."appointment_id" FROM "package_services" s WHERE s."package_id" = p."id" ORDER BY 1), p."visits", p."visits",
            now() + CASE p."valid_unit" WHEN 'MONTHS' THEN make_interval(months => p."valid_for") ELSE make_interval(days => p."valid_for") END
          FROM "packages" p WHERE p."id" = ${sale.package_id}
          ON CONFLICT ("sale_id") DO NOTHING
          RETURNING "id", "visits"
        )
        INSERT INTO "package_entries" ("client_package_id", "kind", "delta") SELECT "id", 'BOUGHT', "visits" FROM cp`;
    }
  });
  if (found.eventSignupId) await kickTicketEmails(found.eventSignupId);
}

/** This payment failed, or its checkout ran out. Paid after all, later: `settleSale` still takes it. */
export async function failSale(db: Pick<PrismaClient, 'sale'>, checkoutId: string): Promise<void> {
  await db.sale.updateMany({where: {checkoutId, status: 'OPEN'}, data: {status: 'FAILED'}});
}

/**
 * All of it went back (the provider said so, or staff marked it: `byId`). What is left of its package stops, and a ticket
 * nothing else pays for is cancelled, its seats free again (a ticket of an event that is over stays as it was). False: there is
 * no such payment, or it was marked before.
 */
export async function refundSale(db: PrismaClient, which: {checkoutId: string} | {id: number}, byId: number | null = null): Promise<boolean> {
  const found = await db.sale.findFirst({where: which, select: {eventSignupId: true}});
  if (!found) return false;
  const signUpId = found.eventSignupId;
  if (!signUpId) return markRefunded(db, which, byId);
  const {marked, dropped} = await db.$transaction(async tx => {
    // The event's row, the sign-up's, then the sale's: as whoever settles a payment.
    const seats = await lockSignUp(tx, signUpId);
    if (!(await markRefunded(tx, which, byId))) return {marked: false, dropped: false};
    // Whose ticket it was asked to be forgotten; the address stayed only for this refund (erase.ts).
    if (seats?.signUp.erased_at) await tx.sale.updateMany({where: {eventSignupId: signUpId, status: 'REFUNDED'}, data: {email: null, userId: null, erasedAt: seats.signUp.erased_at}});
    if (!seats || seats.signUp.status === 'CANCELLED' || seats.event.ends_at <= new Date()) return {marked: true, dropped: false};
    // Paid twice and one went back: the other one still pays for the ticket.
    if (await tx.sale.findFirst({where: {eventSignupId: signUpId, status: 'PAID', needsRefund: false}, select: {id: true}})) return {marked: true, dropped: false};
    await dropSignUp(tx, seats.signUp, 'refunded');
    return {marked: true, dropped: true};
  });
  if (dropped) await kickTicketEmails(signUpId);
  return marked;
}

async function markRefunded(db: Pick<PrismaClient, '$queryRaw'>, which: {checkoutId: string} | {id: number}, byId: number | null): Promise<boolean> {
  const where = 'id' in which ? Prisma.sql`"id" = ${which.id} AND "status" = 'PAID'` : Prisma.sql`"checkout_id" = ${which.checkoutId}`;
  const [row] = await db.$queryRaw<{id: number}[]>`
    WITH s AS (
      UPDATE "sales" SET "status" = 'REFUNDED', "refunded_at" = now(), "needs_refund" = false, "updated_at" = now()
      WHERE ${where} AND "refunded_at" IS NULL
      RETURNING "id"
    ),
    -- Locked before it is read: a visit taken in this moment is in the number that goes.
    old AS (SELECT cp."id", cp."visits_left" FROM "client_packages" cp WHERE cp."sale_id" IN (SELECT "id" FROM s) FOR UPDATE),
    cp AS (
      UPDATE "client_packages" p SET "visits_left" = 0, "refunded_at" = now(), "updated_at" = now()
      FROM old WHERE p."id" = old."id"
      RETURNING p."id"
    ),
    e AS (
      INSERT INTO "package_entries" ("client_package_id", "kind", "delta", "by_id")
      SELECT old."id", 'REFUNDED', -old."visits_left", ${byId}::int FROM old JOIN cp ON cp."id" = old."id"
    )
    SELECT "id" FROM s`;
  return Boolean(row);
}
