import {type BookingAnswer, LINK_TOKEN_RE} from '../lib/booking';
import type {Nobody} from '../lib/host-tags';
import {ROUTING_LIMITS as L} from '../lib/routing';
import {sha256Hex} from '../platform/auth/encoding';
import type {PrismaClient} from '../platform/db';
import type {RoutedAsk} from './match';

/**
 * What somebody who answered a routing form carries to the booking form: one row (`routing_entries`), opened by the random
 * token only their browser has, for the one service they were sent to, a few hours. (Apart from `routing.ts`, which reads
 * services: the services' own routes read this.)
 */

type Raw = Pick<PrismaClient, '$queryRaw' | '$executeRaw'>;

export interface Started {
  id: bigint;
  answers: BookingAnswer[];
  /** What the rule asks of the hosts. */
  ask: RoutedAsk;
}

/** Whose answers a browser carries to service `appointmentId`; null = none: no token, another service's, or too old. */
export async function startedBy(db: Raw, token: string | null | undefined, appointmentId: number): Promise<Started | null> {
  if (!token || !LINK_TOKEN_RE.test(token)) return null;
  const [row] = await db.$queryRaw<{id: bigint; answers: BookingAnswer[]; tag_ids: number[]; nobody: Nobody; nobody_text: string}[]>`
    SELECT "id", "answers", "tag_ids", "nobody", "nobody_text" FROM "routing_entries"
    WHERE "token_hash" = ${await sha256Hex(token)} AND "appointment_id" = ${appointmentId} AND "created_at" > now() - make_interval(hours => ${L.carryHours})`;
  return row ? {id: row.id, answers: Array.isArray(row.answers) ? row.answers : [], ask: {tags: row.tag_ids, nobody: row.nobody, text: row.nobody_text}} : null;
}

/** They booked: the history says so. One whose payment failed may book again with the same answers. */
export async function markBooked(tx: Raw, id: bigint, bookingId: number): Promise<void> {
  await tx.$executeRaw`
    UPDATE "routing_entries" e SET "booking_id" = ${bookingId}
    WHERE e."id" = ${id} AND (e."booking_id" IS NULL OR EXISTS (SELECT 1 FROM "bookings" b WHERE b."id" = e."booking_id" AND b."status" = 'CANCELLED'))`;
}

/** What people answered goes 90 days after, 5,000 a run (index `routing_entries_created_at_idx`). */
export async function purgeRoutingEntries(db: Raw): Promise<void> {
  await db.$executeRaw`
    DELETE FROM "routing_entries" WHERE "id" IN (
      SELECT "id" FROM "routing_entries" WHERE "created_at" < now() - make_interval(days => ${L.historyDays}) ORDER BY "created_at" LIMIT 5000)`;
}
