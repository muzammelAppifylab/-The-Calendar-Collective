import {COMBOS_MAX} from '../lib/combos';
import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import {lockHosts} from './booking-sets';
import {chainMin, chainSlots, joined, type Link, visitsAt} from './chains';
import {english} from './client-language';
import {hostKeyOf, isPooled, type LiveAppointment, loadBookableAppointment} from './routes/appointments';
import {minutesOf, moveIfFree, Refused, viewSelect, type ViewRow} from './routes/bookings';
import type {ComputedSlot} from './slots';
import type {Who} from './reach';
import {keptAmong, type KeptFor} from './waitlist';

/**
 * Services booked back to back move together: a new time for one is a new time for all that are still to come, the same
 * minutes apart. All or none, in one transaction. (Handing one to another host moves nothing, so it stays that one's own.)
 */

const MINUTE = 60_000;

type Target = {a: LiveAppointment; covering: boolean} | null;

export interface Chain {
  parts: ViewRow[];
  links: Link[];
  covering: boolean[];
  /** The place in it of the booking somebody is changing. */
  at: number;
}

/**
 * The chain booking `id` moves with; null = it moves alone; `gone` = one of its services can't take it now. `target`: the
 * service as this mover may use it (`withOwnHosts` for the client, `moveTarget` for staff).
 */
export async function chainOf(db: PrismaClient, id: number, target: (live: LiveAppointment, part: ViewRow) => Promise<Target>, forStaff = false): Promise<Chain | 'gone' | null> {
  const [set] = await db.$queryRaw<{id: number}[]>`SELECT s."id" FROM "bookings" b JOIN "booking_series" s ON s."id" = b."series_id" WHERE b."id" = ${id} AND s."kind" = 'CHAIN'`;
  if (!set) return null;
  const parts = await db.booking.findMany({
    where: {seriesId: set.id, status: 'CONFIRMED', startsAt: {gt: new Date()}},
    select: viewSelect,
    orderBy: [{startsAt: 'asc'}, {id: 'asc'}],
    take: COMBOS_MAX + 1,
  });
  const at = parts.findIndex(p => p.id === id);
  if (at < 0 || parts.length < 2) return null;
  const first = parts[0]!.startsAt.getTime();
  const targets = await Promise.all(
    parts.map(async p => {
      const live = await loadBookableAppointment(db, p.appointment.slug, {forStaff});
      const found = live?.id === p.appointmentId ? await target(live, p) : null;
      return found && !isPooled(found.a) && found.a.capacity === 1 ? found : null;
    })
  );
  const links: Link[] = [];
  for (const [i, found] of targets.entries()) {
    if (!found) return 'gone';
    links.push({a: found.a, durationMin: minutesOf(parts[i]!), offsetMin: Math.round((parts[i]!.startsAt.getTime() - first) / MINUTE)});
  }
  return {parts, links: joined(links), covering: targets.map(t => t!.covering), at};
}

export const CHAIN_GONE = english('err.chainGone');

/** When the chain starts, for its booking `at` to start at `start`. */
export const chainStart = (chain: Chain, start: Date): Date => new Date(start.getTime() - chain.links[chain.at]!.offsetMin * MINUTE);

/** The first minute and the last of the chain that starts at `start`. */
export const chainSpan = (chain: Chain, start: Date) => ({start, end: new Date(start.getTime() + chainMin(chain.links) * MINUTE)});

export const seatsOf = (chain: Chain) => chain.parts.map(p => ({appointmentId: p.appointmentId, startMs: p.startsAt.getTime()}));

/** The free times of the whole chain, said as times of the booking somebody is moving. */
export async function chainMoveSlots(db: PrismaClient, chain: Chain, range: {start: Date; end: Date}, now: Date, withHolds: boolean): Promise<ComputedSlot[]> {
  const {offsetMin, durationMin} = chain.links[chain.at]!;
  const shifted = {start: new Date(range.start.getTime() - offsetMin * MINUTE), end: new Date(range.end.getTime() - offsetMin * MINUTE)};
  const slots = await chainSlots(db, chain.links, shifted, now, {moving: seatsOf(chain), withHolds});
  return slots.map(s => {
    const start = new Date(s.start.getTime() + offsetMin * MINUTE);
    return {start, end: new Date(start.getTime() + durationMin * MINUTE), remaining: 1};
  });
}

/** Which of `starts` (times of the booking somebody is moving) would take a time kept for somebody on a waiting list, whichever of the services needs it. */
export async function keptByChain(db: PrismaClient, chain: Chain, starts: readonly Date[], who: Who, now: Date): Promise<Map<number, KeptFor>> {
  const from = chain.links[chain.at]!.offsetMin;
  const each = await Promise.all(
    chain.links.map(async (l, i) => {
      const shift = (l.offsetMin - from) * MINUTE;
      const kept = await keptAmong(db, l.a, starts.map(s => new Date(s.getTime() + shift)), l.durationMin, who, now, {except: chain.parts[i]!.id});
      return [...kept].map(([at, k]) => [at - shift, k] as const);
    })
  );
  const out = new Map<number, KeptFor>();
  for (const [at, k] of each.flat()) {
    const was = out.get(at);
    out.set(at, was ? {...was, ids: [...new Set([...was.ids, ...k.ids])], places: [...new Set([...was.places, ...k.places])]} : k);
  }
  return out;
}

/**
 * Moves them all, the chain starting at `start`, or throws (`Refused`) with nothing changed. Every host's lock first, then the bookings' rows; their
 * present times are let go before the new ones are checked, so none is in another's way. `staff`: no cutoff, as a move of one.
 */
export async function moveChain(db: PrismaClient, chain: Chain, start: Date, timezone: string | null, staff: (index: number) => boolean): Promise<void> {
  const ids = chain.parts.map(p => p.id);
  await db.$transaction(async tx => {
    await lockHosts(tx, [...new Set(chain.links.map(l => hostKeyOf(l.a)))]);
    const rows = await tx.$queryRaw<{id: number; version: number}[]>`SELECT "id", "version" FROM "bookings" WHERE "id" = ANY(${ids}::int[]) ORDER BY "id" FOR UPDATE`;
    if (chain.parts.some(p => rows.find(r => r.id === p.id)?.version !== p.version)) throw new Refused('changed');
    await tx.$executeRaw(Prisma.sql`UPDATE "booking_hosts" SET "active" = false WHERE "booking_id" = ANY(${ids}::int[])`);
    for (const [i, visit] of visitsAt(chain.links, start).entries()) {
      await moveIfFree(tx, visit.a, chain.parts[i]!, visit.start, visit.end, timezone, staff(i) ? {covering: chain.covering[i]!} : null);
    }
  });
}
