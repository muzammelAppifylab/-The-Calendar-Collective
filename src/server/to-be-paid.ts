import {Prisma} from '../generated/prisma/client';

/** "Approved, and waiting for the client to pay" (approve-pay.ts), on its own: the emails, the cleanup and the payments ask it too. */
type Waiting = {status: string; payAskedAt?: Date | null};
export const toBePaid = (row: Waiting): boolean => row.status === 'PENDING_PAYMENT' && Boolean(row.payAskedAt);
/** The same in SQL, on the booking aliased `b`. */
export const TO_BE_PAID = Prisma.sql`(b."status" = 'PENDING_PAYMENT' AND b."pay_asked_at" IS NOT NULL)`;

/** A request that asks its client to pay once it is approved: its price is written on it, and no visit bought before or cash at the location covers it. */
export const paysAfterYes = (row: {status: string; priceKey: string | null; dueMinor: number | null; clientPackageId: number | null; membershipUseId: number | null}): boolean =>
  row.status === 'PENDING_APPROVAL' && row.priceKey !== null && row.dueMinor === null && row.clientPackageId === null && row.membershipUseId === null;

/** Until when they may pay: so many hours from now, never past the start. */
export const payDeadline = (start: Date, hours: number, now = Date.now()): Date => new Date(Math.min(now + hours * 3_600_000, start.getTime()));
