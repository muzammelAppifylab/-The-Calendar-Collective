import {Prisma} from '../generated/prisma/client';
import {COUPON_RE} from '../lib/coupons';
import type {PrismaClient} from '../platform/db';

/**
 * Coupons (docs/API.md "Coupons"): a code opens a cheaper price of a service that nothing shows without it. The server
 * alone turns a code into a price key; what the browser says a booking costs is never read. A use is taken in the statement
 * that books, and goes back when an unpaid booking lapses (`linkUsesBack`, src/server/link-uses.ts).
 */

export interface OpenCoupon {
  id: number;
  priceKey: string;
  /** Every use is taken right now. */
  full: boolean;
}

/**
 * The coupon a client's code means for this service at this length, or why there is none. `full` is no refusal here: the
 * last use may be held by the client's own unpaid booking, which the booking route lets go first.
 */
export async function openCoupon(db: PrismaClient, appointmentId: number, minutes: number, code: string): Promise<OpenCoupon | {problem: 'err.coupon.none' | 'err.coupon.ended'}> {
  const row = COUPON_RE.test(code)
    ? await db.coupon.findFirst({where: {appointmentId, code, durationMin: minutes, closedAt: null}, select: {id: true, priceKey: true, uses: true, maxUses: true, expiresAt: true}})
    : null;
  if (!row) return {problem: 'err.coupon.none'};
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return {problem: 'err.coupon.ended'};
  return {id: row.id, priceKey: row.priceKey, full: row.maxUses !== null && row.uses >= row.maxUses};
}

/**
 * CTE `cp` for the statement that books: one use of the coupon, only while `free` holds (its seat is free). The row lock
 * queues racers on the same coupon; the loser re-reads `uses` and gets nothing. The booking needs it (`gate`).
 */
export const takeCoupon = (id: number, appointmentId: number, priceKey: string | null, free: Prisma.Sql) => ({
  cte: Prisma.sql`cp AS (
        UPDATE "coupons" SET "uses" = "uses" + 1
        WHERE "id" = ${id} AND "appointment_id" = ${appointmentId} AND "price_key" = ${priceKey} AND "closed_at" IS NULL
          AND ("expires_at" IS NULL OR "expires_at" > now()) AND ("max_uses" IS NULL OR "uses" < "max_uses") AND ${free}
        RETURNING "id"
      ),`,
  gate: Prisma.sql`AND EXISTS (SELECT 1 FROM cp)`,
});
