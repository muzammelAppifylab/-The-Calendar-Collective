import {Prisma} from '../generated/prisma/client';

/**
 * The one rule for "paused now": it is paused, and its day to resume (`paused_until`, the start of that day in the service's
 * zone) has not come. Nothing runs when the day comes: every read and every statement asks this instead of `paused` alone.
 */
export type Pause = {paused: boolean; pausedUntil?: Date | string | null};

export const isPaused = (a: Pause, now = Date.now()): boolean => a.paused && (!a.pausedUntil || new Date(a.pausedUntil).getTime() > now);

/** SQL: the same, for a row of `appointments` (`a`: its name in the query). */
export const pausedSql = (a: Prisma.Sql = Prisma.sql`"appointments"`): Prisma.Sql => Prisma.sql`(${a}."paused" AND (${a}."paused_until" IS NULL OR ${a}."paused_until" > now()))`;

/** Prisma: the same, and its opposite. */
export const pausedNow = (): Prisma.AppointmentWhereInput => ({paused: true, OR: [{pausedUntil: null}, {pausedUntil: {gt: new Date()}}]});
export const notPaused = (): Prisma.AppointmentWhereInput => ({NOT: pausedNow()});

/** What an edit writes. Pausing starts without a day, unless one is sent; resuming takes the day away. `was`: the row now; null = a new one. Pure. */
export function pauseColumns(was: Pause | null, sent: {paused?: boolean; until?: Date | null}): {paused?: boolean; pausedUntil?: Date | null} {
  if (sent.paused === undefined && sent.until === undefined) return {};
  const before = was !== null && isPaused(was);
  const paused = sent.paused ?? before;
  if (!paused) return {paused, pausedUntil: null};
  return sent.until === undefined && before ? {paused} : {paused, pausedUntil: sent.until ?? null};
}
