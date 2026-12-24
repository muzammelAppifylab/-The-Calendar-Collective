import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import {enqueueFrom} from './effects';
import {linkUsesBack} from './link-uses';
import {visitsBack} from './packages';
import {refundOwed} from './booking-money';
import {releaseHosts} from './pool';

/**
 * What staff do to one booking or to many at once (`routes/bookings.ts`, `routes/booking-tools.ts`): cancel, decline, "didn't
 * come". Each is ONE statement over the ids given, so a booking obeys the same rule alone and in a list. `scope`: the
 * bookings this person may act on (`staffScopeSql`, on the alias `b`); one outside it is simply not in the answer.
 */
export interface ActionRow {
  id: number;
  status: string;
  cancel_reason: string | null;
  /** This statement did it. */
  changed: boolean;
}

/** The bookings to change, locked in the order of their ids: two lists at once never wait for each other. */
const targets = (ids: readonly number[], rule: Prisma.Sql, scope: Prisma.Sql) => Prisma.sql`
  t AS (SELECT b."id" FROM "bookings" b WHERE b."id" = ANY(${[...ids]}::int[]) AND ${rule} AND ${scope} ORDER BY b."id" FOR UPDATE OF b)`;

const answer = (ids: readonly number[], done: Prisma.Sql, scope: Prisma.Sql) => Prisma.sql`
  SELECT b."id", b."status", b."cancel_reason", b."id" IN (SELECT "id" FROM ${done}) AS changed
  FROM "bookings" b WHERE b."id" = ANY(${[...ids]}::int[]) AND ${scope}`;

/**
 * At any time (staff have no cutoff). Only a confirmed booking: an unpaid one may have an open checkout, and cancelling it
 * here could leave a later payment taking money for a cancelled booking. Its hold ends by itself and frees the seat.
 */
export const cancelBookings = (db: PrismaClient, ids: readonly number[], reason: string | null, scope: Prisma.Sql): Promise<ActionRow[]> =>
  db.$queryRaw<ActionRow[]>`
    WITH ${targets(ids, Prisma.sql`b."status" = 'CONFIRMED'`, scope)},
    c AS (
      UPDATE "bookings" b SET "status" = 'CANCELLED', "cancel_reason" = 'host', "cancel_note" = ${reason}, "cancelled_at" = now(), "hold_expires_at" = NULL,
        "move_asked_at" = NULL, "needs_refund" = b."needs_refund" OR ${refundOwed}, "version" = b."version" + 1, "updated_at" = now()
      FROM t WHERE b."id" = t."id" AND b."status" = 'CONFIRMED'
      RETURNING b."id", b."version"
    ),
    ${releaseHosts(Prisma.sql`c`)},
    ${visitsBack(Prisma.sql`c`)},
    fx AS (${enqueueFrom(Prisma.sql`c`)})
    ${answer(ids, Prisma.sql`c`, scope)}`;

/** Why a booking could not be cancelled by staff, in words. */
export const cancelRefusal = (status: string): string =>
  status === 'PENDING_PAYMENT'
    ? 'This booking is waiting for payment. It frees its seat by itself when the payment hold ends.'
    : status === 'PENDING_APPROVAL'
      ? 'This is a request. Decline it instead.'
      : 'Only a confirmed booking can be cancelled.';

/** The host says no to a request: its time is free again, and a single-use link gets its use back. */
export const declineBookings = (db: PrismaClient, ids: readonly number[], reason: string | null, scope: Prisma.Sql): Promise<ActionRow[]> =>
  db.$queryRaw<ActionRow[]>`
    WITH ${targets(ids, Prisma.sql`b."status" = 'PENDING_APPROVAL'`, scope)},
    c AS (
      UPDATE "bookings" b SET "status" = 'CANCELLED', "cancel_reason" = 'declined', "cancel_note" = ${reason}, "cancelled_at" = now(),
        "hold_expires_at" = NULL, "version" = b."version" + 1, "updated_at" = now()
      FROM t WHERE b."id" = t."id" AND b."status" = 'PENDING_APPROVAL'
      RETURNING b."id", b."version"
    ),
    ${releaseHosts(Prisma.sql`c`)},
    ${linkUsesBack(Prisma.sql`c`)},
    fx AS (${enqueueFrom(Prisma.sql`c`)})
    ${answer(ids, Prisma.sql`c`, scope)}`;

export const declineRefusal = 'This request isn’t waiting for an answer any more.';

/** The client didn't come: a confirmed booking that has started. */
export const markNoShow = (db: PrismaClient, ids: readonly number[], scope: Prisma.Sql): Promise<ActionRow[]> =>
  db.$queryRaw<ActionRow[]>`
    WITH ${targets(ids, Prisma.sql`b."status" = 'CONFIRMED' AND b."starts_at" < now()`, scope)},
    n AS (
      UPDATE "bookings" b SET "status" = 'NO_SHOW', "no_show_at" = now(), "move_asked_at" = NULL, "updated_at" = now()
      FROM t WHERE b."id" = t."id" AND b."status" = 'CONFIRMED' AND b."starts_at" < now()
      RETURNING b."id", b."version"
    ),
    fx AS (${enqueueFrom(Prisma.sql`n`)})
    ${answer(ids, Prisma.sql`n`, scope)}`;

export const noShowRefusal = 'Only a confirmed booking that has started can be marked as a no-show.';
