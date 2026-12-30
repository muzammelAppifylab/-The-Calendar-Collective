import {Prisma} from '../generated/prisma/client';
import {getDb} from '../platform/db';
import {type Checkout, definePaymentHooks, type PlatformMembership, type Refund} from '../platform/payments';
import {enqueueFrom, kickEffects} from './effects';
import {CLIENT_LOCK, lockAll} from './host-locks';
import {linkUsesBack} from './link-uses';
import {recountRevived, releaseHosts} from './pool';
import {isOverlapError} from './routes/appointments';
import {failSale, refundSale, settleSale} from './sales';
import {giveSlots} from './slots-monthly';

/**
 * What this site does when money moves (docs/agent/payments.md). YOURS to change.
 *
 * Called with the platform's signed payment events (the live site) and by the thanks page's
 * confirm (`GET /site-api/checkout/:id`, everywhere, the Preview too). So a hook can run MORE THAN
 * ONCE for one payment: the defaults below upsert and say whether the row is new (`created`). Do
 * one-time work (a welcome email, a stock change) only when it is: `if (created) { … }`.
 *
 * Throw to have the event tried again later (1 min, 2 min, 10 min, 1 h). Keep each hook short:
 * slow work goes in a background job (`sendJob`, docs/agent/background-jobs.md).
 */

const userIdOf = (ref: string | null | undefined): number | null => {
  const n = Number(ref);
  return ref && Number.isSafeInteger(n) && n > 0 ? n : null;
};
const dateOf = (value: string | null | undefined): Date | null => (value ? new Date(value) : null);

function database() {
  const db = getDb();
  // No Site Database: throwing makes the platform try again once there is one.
  if (!db) throw new Error('No Site Database: the payment is kept by the platform and sent again.');
  return db;
}

/** Records a paid checkout once. `created` is true the first time. */
export async function recordOrder(checkout: Checkout, status: 'paid' | 'failed'): Promise<{created: boolean}> {
  const db = database();
  const data = {
    priceKey: checkout.price,
    mode: checkout.mode,
    email: checkout.email?.toLowerCase() ?? null,
    userId: userIdOf(checkout.customerRef),
    quantity: checkout.quantity,
    amountCents: checkout.amountCents,
    currency: checkout.currency,
    metadata: checkout.metadata ?? {},
    paidAt: dateOf(checkout.paidAt),
  };
  const found = await db.order.findUnique({where: {checkoutId: checkout.id}, select: {id: true, status: true}});
  if (found) {
    // Never move a refunded order back to paid, or a paid one to failed.
    if (found.status === 'failed' && status === 'paid') await db.order.update({where: {id: found.id}, data: {...data, status}});
    return {created: false};
  }
  try {
    await db.order.create({data: {checkoutId: checkout.id, status, ...data}});
    return {created: true};
  } catch (error) {
    // P2002: the event and the confirm arrived together; the other one wrote it.
    if ((error as {code?: unknown} | null)?.code === 'P2002') return {created: false};
    throw error;
  }
}

/** Keeps the site's copy of one membership in step, and gives its slots of this month. `created` is true the first time. */
export async function recordMembership(membership: PlatformMembership, mode: string): Promise<{created: boolean}> {
  const kept = await keepMembership(membership, mode);
  await giveSlots(database(), {subscriptionId: membership.id});
  return kept;
}

async function keepMembership(membership: PlatformMembership, mode: string): Promise<{created: boolean}> {
  const db = database();
  const data = {
    priceKey: membership.price,
    mode,
    email: membership.email?.toLowerCase() ?? null,
    userId: userIdOf(membership.customerRef),
    status: membership.status,
    currentPeriodEnd: dateOf(membership.currentPeriodEnd),
    accessEndsAt: dateOf(membership.accessEndsAt),
  };
  const found = await db.membership.findUnique({where: {subscriptionId: membership.id}, select: {id: true}});
  if (found) {
    await db.membership.update({where: {id: found.id}, data});
    return {created: false};
  }
  try {
    await db.membership.create({data: {subscriptionId: membership.id, ...data}});
    return {created: true};
  } catch (error) {
    if ((error as {code?: unknown} | null)?.code === 'P2002') {
      await db.membership.update({where: {subscriptionId: membership.id}, data});
      return {created: false};
    }
    throw error;
  }
}

/** Why a paid booking couldn't be confirmed: its time, or the person's one booking of it, went to someone else. */
export const PAID_SLOT_TAKEN = 'paid_slot_taken';

/**
 * The booking this checkout pays for: the one whose `checkout_id` is this checkout (set by OUR route).
 * When that write was lost after the checkout started, the booking our route named in the checkout's
 * metadata (the platform signs the event, and only our server writes the metadata), if it has no checkout
 * yet, is for this price and was made by this buyer (a guest's: by nobody signed in, as the checkout was). Another
 * checkout never takes over a booking's: one approved first may have had several, and `settleBookingPayment` owes the
 * money of any but its own back. One staff booked without this payment (unpaid.ts) has no price any more: its money is owed back too.
 */
async function bookingForCheckout(db: NonNullable<ReturnType<typeof getDb>>, checkout: Checkout) {
  const byCheckout = await db.booking.findUnique({where: {checkoutId: checkout.id}, select: {id: true, priceKey: true}});
  if (byCheckout) return byCheckout.priceKey === checkout.price ? byCheckout.id : null;
  const id = userIdOf(checkout.metadata?.bookingId);
  const buyer = userIdOf(checkout.customerRef);
  if (!id || (!buyer && checkout.customerRef)) return null;
  const named = await db.booking.findFirst({
    where: {id, userId: buyer, OR: [{checkoutId: null, priceKey: checkout.price}, {payAskedAt: {not: null}, priceKey: checkout.price}, {payAskedAt: {not: null}, priceKey: null}]},
    select: {id: true},
  });
  return named?.id ?? null;
}

/**
 * A paid booking fee (orders-and-stock.md "Paying takes time"): the booking becomes CONFIRMED, once.
 * A hold that ran out while the buyer paid takes its time again, under the hosts' locks, when it is
 * still free. When it isn't (another booking has it, or this person booked the appointment again), the
 * money is never ignored: the booking stays CANCELLED (`paid_slot_taken`) with `needs_refund`, and the
 * outbox tells the invitee and the hosts. ONE transaction: no half-confirmed booking whose time is still
 * offered to others. Returns true when it was confirmed now.
 */
export async function confirmPaidBooking(checkout: Checkout): Promise<boolean> {
  const db = database();
  const id = await bookingForCheckout(db, checkout);
  if (!id) return false;
  return settleBookingPayment(db, id, checkout.id);
}

/**
 * The one way a paid booking fee is settled, whoever took the money: the built-in checkout
 * (`confirmPaidBooking`, `checkoutId` = its `pcs_…`) and the owner's own provider
 * (`src/server/payments/provider-checkout.ts`, `checkoutId` = `ppc_<provider_checkouts.id>`). Confirmed
 * once; a time taken meanwhile → CANCELLED `paid_slot_taken` with `needs_refund`; a booking cancelled
 * another way → `needs_refund`. Idempotent: a second call for the same payment changes nothing.
 */
export async function settleBookingPayment(db: NonNullable<ReturnType<typeof getDb>>, id: number, checkoutId: string): Promise<boolean> {
  let outcome: 'confirmed' | 'taken' | null;
  try {
    try {
      outcome = await settlePaid(db, id, checkoutId);
    } catch (error) {
      // Letting their own other hold go didn't make this one possible: undone, so that hold stays theirs to pay.
      if (!(error instanceof StillTaken)) throw error;
      outcome = await settlePaid(db, id, checkoutId, {keepOwnHolds: true});
    }
  } catch (error) {
    // The backstop (another path took the time without our lock): settle it as taken, in a new transaction.
    if (!isOverlapError(error)) throw error;
    outcome = await settlePaid(db, id, checkoutId, {forceTaken: true, keepOwnHolds: true});
  }
  if (!outcome) {
    // Paid for a booking that was cancelled another way meanwhile (the host, the invitee, a failed
    // checkout): the money is never ignored, the admin sees "Refund owed".
    const flagged = await db.$executeRaw`
      UPDATE "bookings" SET "needs_refund" = true, "checkout_id" = COALESCE("checkout_id", ${checkoutId}), "updated_at" = now()
      WHERE "id" = ${id} AND "status" = 'CANCELLED' AND NOT "needs_refund" AND "refunded_at" IS NULL AND ("checkout_id" IS NULL OR "checkout_id" = ${checkoutId})`;
    if (flagged) console.warn(`[bookings] paid booking ${id} was already cancelled; refund owed`);
    // One approved first, paid through a checkout it had given up for another, or after staff booked it without payment: never
    // a second yes, the money is owed back.
    const twice = await db.$executeRaw`
      UPDATE "bookings" SET "needs_refund" = true, "checkout_id" = COALESCE("checkout_id", ${checkoutId}), "updated_at" = now()
      WHERE "id" = ${id} AND "pay_asked_at" IS NOT NULL AND "checkout_id" IS DISTINCT FROM ${checkoutId} AND NOT "needs_refund" AND "refunded_at" IS NULL`;
    if (twice) console.warn(`[bookings] booking ${id} was paid through another checkout (${checkoutId}); refund owed`);
    return false;
  }
  if (outcome === 'taken') console.warn(`[bookings] paid booking ${id}: its time was taken while the payment was open; refund owed`);
  await kickEffects(null);
  return outcome === 'confirmed';
}

/**
 * A payment that failed (the built-in checkout's `checkout.failed`, or the owner's provider saying so): its
 * unpaid hold is cancelled (`payment_failed`), its time freed, and a single-use link it was booked through
 * gets its use back (nothing was booked). ONE statement; a booking already confirmed or cancelled is left
 * alone, and so is one its host approved first: it may be paid another way until its time runs out (approve-pay.ts). Returns how many holds it cancelled.
 */
export async function failPaidHold(db: NonNullable<ReturnType<typeof getDb>>, checkoutId: string): Promise<number> {
  const [row] = await db.$queryRaw<{n: bigint}[]>`
    WITH c AS (
      UPDATE "bookings" SET "status" = 'CANCELLED', "cancel_reason" = 'payment_failed', "cancelled_at" = now(),
        "hold_expires_at" = NULL, "version" = "version" + 1, "updated_at" = now()
      WHERE "checkout_id" = ${checkoutId} AND "status" = 'PENDING_PAYMENT' AND "pay_asked_at" IS NULL
      RETURNING "id"
    ),
    ${releaseHosts(Prisma.sql`c`)},
    ${linkUsesBack(Prisma.sql`c`)}
    SELECT count(*) AS n FROM c`;
  return Number(row?.n ?? 0);
}

/**
 * The whole payment went back (the platform or the owner's provider says so): nothing is owed any more, and
 * cancelling the booking later owes nothing either. A second call changes nothing.
 */
export async function markBookingRefunded(db: Pick<NonNullable<ReturnType<typeof getDb>>, '$executeRaw'>, checkoutId: string): Promise<void> {
  await db.$executeRaw`
    UPDATE "bookings" SET "needs_refund" = false, "refunded_at" = now(), "updated_at" = now()
    WHERE "checkout_id" = ${checkoutId} AND "refunded_at" IS NULL`;
}

/**
 * A part of the payment went back (`minor` = all that went back so far): staff see it on the booking and on the sale.
 * It is still paid, and a refund that is owed stays owed. The bigger number stays, so a late message changes nothing.
 */
export async function recordPartRefund(db: Pick<NonNullable<ReturnType<typeof getDb>>, '$executeRaw'>, checkoutId: string, minor: number, currency: string): Promise<void> {
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > 2_147_483_647 || !/^[A-Z]{3}$/.test(currency)) return;
  await db.$executeRaw`
    WITH s AS (
      UPDATE "sales" SET "part_refund_minor" = GREATEST("part_refund_minor", ${minor}::int), "updated_at" = now()
      WHERE "checkout_id" = ${checkoutId} AND "refunded_at" IS NULL AND "currency" = ${currency}
    )
    UPDATE "bookings" SET "part_refund_minor" = GREATEST("part_refund_minor", ${minor}::int), "part_refund_currency" = ${currency}, "updated_at" = now()
    WHERE "checkout_id" = ${checkoutId} AND "refunded_at" IS NULL`;
}

/** Rolls `settlePaid` back: the time is gone even without the buyer's own other holds. */
class StillTaken extends Error {}

/** One transaction: the hosts' locks, the lapsed holds in the way freed, then ONE statement that confirms it or marks the refund. */
async function settlePaid(
  db: NonNullable<ReturnType<typeof getDb>>,
  id: number,
  checkoutId: string,
  {forceTaken = false, keepOwnHolds = false}: {forceTaken?: boolean; keepOwnHolds?: boolean} = {}
): Promise<'confirmed' | 'taken' | null> {
  return db.$transaction(async tx => {
    // Where a client may have so many upcoming bookings: their lock first, as the booking route takes it (`lockClient`).
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(${CLIENT_LOCK}::int, hashtext(b."appointment_id"::text || ':' || COALESCE(b."email", (SELECT u."email" FROM "users" u WHERE u."id" = b."user_id"), b."user_id"::text, '')))
      FROM "bookings" b JOIN "appointments" ap ON ap."id" = b."appointment_id" WHERE b."id" = ${id} AND ap."max_upcoming" IS NOT NULL`;
    const hosts = await tx.bookingHost.findMany({where: {bookingId: id}, select: {hostId: true}});
    const keys = [...new Set(hosts.map(h => h.hostId))];
    if (keys.length) {
      await tx.$executeRaw(lockAll(keys));
      // Other people's holds that ran out, where they'd be in the way (the exclusion constraint can't read the clock).
      await tx.$executeRaw`
        UPDATE "booking_hosts" h SET "active" = false
        FROM "booking_hosts" m
        WHERE m."booking_id" = ${id} AND h."host_id" = m."host_id" AND h."booking_id" <> ${id}
          AND h."active" AND h."hold_until" <= now()
          AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(m."blocked_from", m."blocked_to")`;
    }
    // Its single-use link's row, locked after the hosts (the booking route's order): two late payments
    // through one link never both take its last use.
    await tx.$queryRaw`
      SELECT l."id" FROM "one_off_links" l JOIN "bookings" b ON b."one_off_link_id" = l."id"
      WHERE b."id" = ${id} FOR UPDATE OF l`;
    // And its coupon's, for the same reason.
    await tx.$queryRaw`
      SELECT k."id" FROM "coupons" k JOIN "bookings" b ON b."coupon_id" = k."id"
      WHERE b."id" = ${id} FOR UPDATE OF k`;
    // The same person's bookings of this appointment whose meeting has ended are released (as the booking
    // route does), so only an UPCOMING one of theirs counts below (and the partial unique indexes agree).
    await tx.$executeRaw`
      UPDATE "bookings" x SET "released_at" = now()
      FROM "bookings" me
      WHERE me."id" = ${id} AND x."appointment_id" = me."appointment_id" AND x."id" <> me."id"
        AND ((me."email" IS NOT NULL AND x."email" = me."email") OR (me."user_id" IS NOT NULL AND x."user_id" = me."user_id"))
        AND x."status" IN ('CONFIRMED', 'PENDING_PAYMENT') AND x."released_at" IS NULL AND x."ends_at" <= now()`;
    // They left this checkout, booked again, and this payment came through after all: it is what they paid for, so the
    // other hold, unpaid, is let go (never "taken" by themselves). Where a client may book several times, only one at
    // this same time. Should that one be paid too, it is confirmed when its time is free, else a refund is owed.
    const [own] = keepOwnHolds
      ? []
      : await tx.$queryRaw<{n: number}[]>`
          WITH mine AS (
            UPDATE "bookings" x SET "status" = 'CANCELLED', "cancel_reason" = 'payment_timeout', "cancelled_at" = now(),
              "hold_expires_at" = NULL, "version" = x."version" + 1, "updated_at" = now()
            FROM "bookings" me JOIN "appointments" ap ON ap."id" = me."appointment_id"
            WHERE me."id" = ${id} AND (me."status" = 'PENDING_PAYMENT' OR (me."status" = 'CANCELLED' AND me."cancel_reason" = 'payment_timeout'))
              AND x."id" <> me."id" AND x."appointment_id" = me."appointment_id" AND x."status" = 'PENDING_PAYMENT'
              AND (x."user_id" = me."user_id" OR (me."user_id" IS NULL AND x."user_id" IS NULL AND x."email" = me."email"))
              AND (NOT ap."allow_repeat" OR x."starts_at" = me."starts_at")
            RETURNING x."id", x."version", x."pay_asked_at"
          ),
          ${releaseHosts(Prisma.sql`mine`)},
          ${linkUsesBack(Prisma.sql`mine`)},
          -- One its host had approved: its client and hosts are told.
          fx AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM mine WHERE "pay_asked_at" IS NOT NULL)`)})
          SELECT count(*)::int AS n FROM mine`;
    const live = Prisma.sql`h."active" AND (h."hold_until" IS NULL OR h."hold_until" > now()) AND h."booking_id" <> ${id}`;
    const [row] = await tx.$queryRaw<{id: number | null; taken: boolean | null}[]>`
      WITH me AS (
        SELECT "id", "appointment_id", "email", "user_id", "status", "one_off_link_id", "coupon_id", "starts_at", "ends_at" FROM "bookings"
        WHERE "id" = ${id} AND ("checkout_id" IS NULL OR "checkout_id" = ${checkoutId})
          AND ("status" = 'PENDING_PAYMENT' OR ("status" = 'CANCELLED' AND "cancel_reason" = 'payment_timeout'))
        FOR UPDATE
      ),
      mine AS (SELECT "host_id", "blocked_from", "blocked_to", "seat_key" FROM "booking_hosts" WHERE "booking_id" = ${id}),
      g AS (
        SELECT ${forceTaken}
          -- It is over, or it was let go and has started since: nothing left to confirm.
          OR EXISTS (SELECT 1 FROM me WHERE me."ends_at" <= now() OR (me."status" = 'CANCELLED' AND me."starts_at" <= now()))
          -- Another meeting overlaps it on one of its hosts (what the exclusion constraint would refuse).
          OR EXISTS (
            SELECT 1 FROM mine m JOIN "booking_hosts" h ON h."host_id" = m."host_id"
            WHERE ${live} AND h."seat_key" <> m."seat_key"
              AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(m."blocked_from", m."blocked_to"))
          -- Its group seat filled up meanwhile.
          OR EXISTS (
            SELECT 1 FROM mine m JOIN me ON true JOIN "appointments" ap ON ap."id" = me."appointment_id"
            WHERE (SELECT count(*) FROM "booking_hosts" h WHERE ${live} AND h."host_id" = m."host_id" AND h."seat_key" = m."seat_key") >= ap."capacity")
          -- A single-use link this hold gave its use back to was filled by someone else meanwhile.
          OR EXISTS (
            SELECT 1 FROM me JOIN "one_off_links" l ON l."id" = me."one_off_link_id"
            WHERE me."status" = 'CANCELLED' AND l."uses" >= l."max_uses")
          -- So was its coupon's last use.
          OR EXISTS (
            SELECT 1 FROM me JOIN "coupons" k ON k."id" = me."coupon_id"
            WHERE me."status" = 'CANCELLED' AND k."uses" >= k."max_uses")
          -- The same person has another upcoming booking of this appointment (the one-upcoming-booking indexes),
          -- unless it may be booked more than once.
          OR EXISTS (
            SELECT 1 FROM "bookings" x JOIN me ON x."appointment_id" = me."appointment_id" AND x."id" <> me."id"
              JOIN "appointments" ap ON ap."id" = me."appointment_id" AND NOT ap."allow_repeat"
            WHERE x."status" IN ('CONFIRMED', 'PENDING_PAYMENT') AND x."released_at" IS NULL
              AND ((me."email" IS NOT NULL AND x."email" = me."email") OR (me."user_id" IS NOT NULL AND x."user_id" = me."user_id")))
          -- Its hold ran out, and they booked as many others meanwhile as one client may have.
          OR EXISTS (
            SELECT 1 FROM me JOIN "appointments" ap ON ap."id" = me."appointment_id" AND ap."max_upcoming" IS NOT NULL
            WHERE me."status" = 'CANCELLED' AND (
              SELECT count(*) FROM "bookings" x
              WHERE x."appointment_id" = me."appointment_id" AND x."id" <> me."id" AND x."ends_at" > now()
                AND (x."user_id" = me."user_id" OR x."email" = me."email" OR x."user_id" IN (SELECT u."id" FROM "users" u WHERE u."email" = me."email")
                  OR x."email" = (SELECT u."email" FROM "users" u WHERE u."id" = me."user_id"))
                AND (x."status" = 'CONFIRMED' OR (x."status" IN ('PENDING_PAYMENT', 'PENDING_APPROVAL') AND x."hold_expires_at" > now()))
            ) >= ap."max_upcoming")
          AS taken
      ),
      b AS (
        UPDATE "bookings" bk SET
          "checkout_id" = ${checkoutId},
          "status" = CASE WHEN g.taken THEN 'CANCELLED' ELSE 'CONFIRMED' END,
          "hold_expires_at" = NULL,
          "cancelled_at" = CASE WHEN g.taken THEN COALESCE(bk."cancelled_at", now()) END,
          "cancel_reason" = CASE WHEN g.taken THEN ${PAID_SLOT_TAKEN} END,
          "needs_refund" = bk."needs_refund" OR g.taken,
          "released_at" = CASE WHEN (SELECT "allow_repeat" FROM "appointments" WHERE "id" = bk."appointment_id") THEN COALESCE(bk."released_at", now()) ELSE bk."released_at" END,
          -- Approved first and paid now: it counts as booked from here.
          "approved_at" = CASE WHEN NOT g.taken AND bk."pay_asked_at" IS NOT NULL THEN now() ELSE bk."approved_at" END,
          -- A refund owed is a change the outbox must act on (its notices); a confirm keeps the hold's version, unless
          -- the client was already written to about it.
          "version" = bk."version" + CASE WHEN g.taken OR bk."pay_asked_at" IS NOT NULL THEN 1 ELSE 0 END,
          "updated_at" = now()
        FROM me, g WHERE bk."id" = me."id"
        RETURNING bk."id", bk."version"
      ),
      hb AS (
        UPDATE "booking_hosts" SET "active" = NOT g.taken, "hold_until" = NULL
        FROM g WHERE "booking_id" IN (SELECT "id" FROM b)
        RETURNING "booking_id"
      ),
      -- A hold that had run out gave its single-use link the use back: confirmed now, it takes it again.
      lr AS (
        UPDATE "one_off_links" l SET "uses" = l."uses" + 1
        FROM me, g WHERE NOT g.taken AND me."status" = 'CANCELLED' AND l."id" = me."one_off_link_id" AND l."uses" < l."max_uses"
          AND EXISTS (SELECT 1 FROM b)
        RETURNING l."id"
      ),
      -- And its coupon's.
      cr AS (
        UPDATE "coupons" k SET "uses" = k."uses" + 1
        FROM me, g WHERE NOT g.taken AND me."status" = 'CANCELLED' AND k."id" = me."coupon_id" AND (k."max_uses" IS NULL OR k."uses" < k."max_uses")
          AND EXISTS (SELECT 1 FROM b)
        RETURNING k."id"
      ),
      -- Its effects (meeting, confirmation, reminder; or the refund notices) go through the outbox, with it.
      fx AS (${enqueueFrom(Prisma.sql`b`)})
      SELECT (SELECT "id" FROM b) AS id, (SELECT taken FROM g) AS taken`;
    if (row?.taken && own?.n) throw new StillTaken();
    if (!row?.id) return null;
    // A round-robin booking cancelled when its hold ran out gave its count back: it counts again.
    if (!row.taken) await recountRevived(tx, id);
    return row.taken ? 'taken' : 'confirmed';
  });
}

export const paymentHooks = definePaymentHooks({
  async onCheckoutPaid(checkout) {
    const {created} = await recordOrder(checkout, 'paid');
    if (created) {
      // One-time work for a new order goes here (or send a background job from here).
    }
    // Idempotent on its own (a conditional update): runs for the event AND the thanks page's confirm.
    await confirmPaidBooking(checkout);
    if (checkout.metadata?.bookingId) return;
    // A package or a ticket (sales.ts); anything else the site sells has no such row.
    const saleId = userIdOf(checkout.metadata?.saleId);
    await settleSale(database(), {checkoutId: checkout.id, saleId, amountMinor: checkout.amountCents, currency: checkout.currency, email: checkout.email});
  },

  async onCheckoutFailed(checkout) {
    await recordOrder(checkout, 'failed');
    // The seat is free again (ONE statement: the booking, its interval, its single-use link's use).
    await failPaidHold(database(), checkout.id);
    await failSale(database(), checkout.id);
  },

  async onMembershipChanged(membership, event) {
    await recordMembership(membership, event.mode);
  },

  async onRefund(refund: Refund) {
    const db = database();
    await db.order.updateMany({
      where: {checkoutId: refund.checkoutId},
      data: {status: refund.full ? 'refunded' : 'partially_refunded'},
    });
    if (!refund.full) {
      // `amountCents` is this refund only; the platform also sends the total so far, which its type doesn't name.
      const total = (refund as Refund & {refundedTotalCents?: number | null}).refundedTotalCents;
      return recordPartRefund(db, refund.checkoutId, total ?? refund.amountCents, refund.currency.toUpperCase());
    }
    await markBookingRefunded(db, refund.checkoutId);
    await refundSale(db, {checkoutId: refund.checkoutId});
  },
});
