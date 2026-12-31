import type {Lang} from '../lib/i18n/languages';
import type {Say} from '../lib/i18n/translate';
import {titleIn} from '../lib/own-texts';
import {isPriced} from '../lib/prices';
import {type BookedSet, type Every, isEvery, type RepeatAnswer, SERIES_LIMITS, seriesDates} from '../lib/series';
import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import {english} from './client-language';
import {lockAll} from './host-locks';
import {calendarKeysOf, hostKeyOf, isPooled, type LiveAppointment, loadIntervals, offersAllowed, poolMembers, slotRulesOf, slotsOf, withoutKept} from './routes/appointments';
import {backstop, insertIfFree, LOCK_WAIT, lockClient, type NewBooking, Refused} from './routes/bookings';
import {dateIn, explainStart, freeHostsAt, rankHosts, timeIn, zonedToUtc} from './slots';

/**
 * Bookings made together, in one go: one service repeated (`SERIES`). All of them or none: ONE transaction takes every
 * lock it needs once, in the usual order (the client's, then the hosts' ascending), and then each booking goes in with the
 * same statement as any other (`insertIfFree`), so it sees the ones before it: limits, clashes and "how many upcoming" hold
 * for each. `bookings.series_id` ties them together, `series_position` is their order.
 */

const MINUTE = 60_000;

/** Booked at once, by one person, for nothing: only such a service can be booked several times over in one go. */
export const isPlain = (a: LiveAppointment): boolean => !isPriced(a) && a.capacity === 1 && a.approval === 'OFF' && !offersAllowed(a) && !a.oneOff;

/** The most visits a client may book at once; 0 = it can't be repeated. */
export function repeatMax(a: LiveAppointment): number {
  const shared = isPooled(a) && a.assignment !== 'ROUND_ROBIN';
  const max = isPlain(a) && !shared ? Math.min(a.seriesMax, a.maxUpcoming ?? SERIES_LIMITS.max) : 0;
  return max >= SERIES_LIMITS.min ? max : 0;
}

/** `{every, starts}` of a booking: null = it isn't repeated, undefined = not something this page sends. */
export function parseRepeat(raw: unknown): {every: Every; starts: Date[]} | null | undefined {
  if (raw === undefined || raw === null) return null;
  const v = raw as {every?: unknown; starts?: unknown};
  const starts = parseStarts(v.starts);
  return isEvery(v.every) && starts ? {every: v.every, starts} : undefined;
}

/** 2 to 24 different times, the first one first. */
export function parseStarts(raw: unknown): Date[] | undefined {
  if (!Array.isArray(raw) || raw.length < SERIES_LIMITS.min || raw.length > SERIES_LIMITS.max) return undefined;
  const starts = raw.map(s => (typeof s === 'string' && s.length <= 40 ? new Date(s) : new Date(NaN)));
  if (starts.some(s => Number.isNaN(s.getTime()))) return undefined;
  starts.sort((x, y) => x.getTime() - y.getTime());
  return new Set(starts.map(s => s.getTime())).size === starts.length ? starts : undefined;
}

/** The times of a repeat: the service's own clock time each time, so summer time moves none of them. */
export function repeatStarts(timeZone: string, start: Date, every: Every, count: number): Date[] {
  const [hours, minutes] = timeIn(start, timeZone).split(':').map(Number) as [number, number];
  return seriesDates(dateIn(start, timeZone), every, count).map((date, i) => (i ? zonedToUtc(date, hours * 60 + minutes, timeZone) : start));
}

/**
 * Whether each of these times could be booked now, all with the same host. Hosts take turns: the one who has the most of
 * them free, so that leaving the taken ones out always works. `starts[0]` is the time the client has just chosen, which
 * their own page may be keeping for them.
 */
export async function checkRepeat(db: PrismaClient, a: LiveAppointment, starts: readonly Date[], durationMin: number, now: Date): Promise<RepeatAnswer> {
  const times = starts.map(s => s.getTime());
  const range = {start: new Date(Math.min(...times)), end: new Date(Math.max(...times) + durationMin * MINUTE)};
  const loaded = withoutKept(await loadIntervals(db, a, range, 0, true), a, k => k.appointmentId === a.id && k.startMs === times[0]);
  for (const [host, list] of loaded.intervals) loaded.intervals.set(host, list.filter(iv => !(iv.held && iv.appointmentId === a.id && iv.startMs === times[0])));
  const freeWith = (one: LiveAppointment) => starts.map(start => slotsOf(one, loaded, {start, end: new Date(start.getTime() + 1)}, now, durationMin).some(s => s.start.getTime() === start.getTime()));
  const hosts = isPooled(a) ? a.pool.map(p => freeWith({...a, pool: [p]})) : [freeWith(a)];
  const count = (free: boolean[]) => free.filter(Boolean).length;
  const best = hosts.reduce((x, y) => (Number(y[0]) - Number(x[0]) || count(y) - count(x)) > 0 ? y : x, starts.map(() => false));
  const rules = slotRulesOf(a, durationMin);
  /** Nobody could book it, taken or not. */
  const closed = (start: Date) => explainStart(rules, [], start, now).some(b => b.kind !== 'start_times' || rules.startTimes !== 'FIT');
  return {
    visits: starts.map((start, i) => ({
      start: start.toISOString(),
      end: new Date(start.getTime() + durationMin * MINUTE).toISOString(),
      state: best[i] ? 'free' : closed(start) ? 'closed' : 'taken',
    })),
    sameHost: !hosts.some(free => free.some((yes, i) => yes && !best[i])),
  };
}

/* ------------------------------ booking them ------------------------------ */

export interface SetVisit {
  a: LiveAppointment;
  start: Date;
  end: Date;
}

export interface BookingSet {
  kind: 'SERIES' | 'CHAIN';
  every: Every | null;
  /** In order of time; the first is the time the client chose. */
  visits: SetVisit[];
}

/** What a booking asks for besides its one time: several visits; null = nothing. The times themselves are checked with the others. */
export function planSet(a: LiveAppointment, input: {start: Date; repeat: {every: Every; starts: Date[]} | null; offers: Date[]; guests: string[]}, durationMin: number, t: Say = english): BookingSet | null | {fields: Record<string, string>} {
  const {repeat} = input;
  if (!repeat) return null;
  const max = repeatMax(a);
  if (!max) return {fields: {repeat: t('err.noRepeat')}};
  if (repeat.starts.length > max) return {fields: {repeat: t('err.maxVisits', {count: max})}};
  if (repeat.starts[0]!.getTime() !== input.start.getTime() || input.offers.length) return {fields: {repeat: t('err.datesAgain')}};
  if (input.guests.length) return {fields: {guests: t('err.repeatGuests')}};
  return {kind: 'SERIES', every: repeat.every, visits: repeat.starts.map(start => ({a, start, end: new Date(start.getTime() + durationMin * MINUTE)}))};
}

/** What the page shows once it is booked, in its language. */
export const setView = (set: BookingSet, lang: Lang): BookedSet => ({
  kind: set.kind,
  every: set.every,
  visits: set.visits.map(v => ({title: titleIn(v.a, lang), start: v.start.toISOString(), end: v.end.toISOString()})),
});

/** Why nothing of the set was booked, for the client. */
export function setProblem(set: BookingSet, refused: Refused, timeZone: string, t: Say = english): string {
  if (refused.reason === 'nobody') return t('err.setNobody');
  if (!refused.at) return t('err.setTaken');
  if (set.kind === 'CHAIN') return t('err.setChain', {title: titleIn(set.visits.find(v => v.a.title === refused.at!.title)?.a ?? refused.at, t.lang)});
  const when = new Intl.DateTimeFormat(t.tag, {weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone}).format(refused.at.start);
  return refused.reason === 'limit' ? t('err.setLimit', {when}) : t('err.setWhen', {when});
}

/** Hosts of a taking-turns service tried for a whole series (each may mean as many statements as it has visits). */
const HOST_TRIES = 5;

/** Every host's lock at once, ascending (`lockAll`), waited for as long as one booking would. */
export const lockHosts = (tx: Prisma.TransactionClient, keys: readonly number[]) =>
  backstop(
    () => tx.$executeRaw`
      WITH t AS (SELECT set_config('lock_timeout', ${`${LOCK_WAIT.ms}ms`}, true) AS v),
      l AS (SELECT x.* FROM t CROSS JOIN LATERAL (${lockAll(keys)} WHERE t.v IS NOT NULL) x)
      SELECT count(*) FROM l`
  );

/**
 * Books the whole set inside the caller's transaction; the bookings' ids, in order. Any refusal is thrown, with the time it
 * is about (`Refused.at`): the caller's transaction ends, and nothing of the set is left.
 */
export async function bookSet(tx: Prisma.TransactionClient, set: BookingSet, draft: NewBooking): Promise<number[]> {
  const who = {userId: draft.userId, email: draft.email};
  const services = [...new Map(set.visits.map(v => [v.a.id, v.a])).values()].sort((x, y) => x.id - y.id);
  for (const a of services) await lockClient(tx, a, who);
  const [series] = await tx.$queryRaw<{id: number}[]>`
    INSERT INTO "booking_series" ("kind", "every", "size") VALUES (${set.kind}, ${set.every}, ${set.visits.length}) RETURNING "id"`;

  const insertAll = async (visits: readonly SetVisit[]) => {
    const ids: number[] = [];
    for (const [position, {a, start, end}] of visits.entries()) {
      const first = position === 0;
      try {
        ids.push(
          await insertIfFree(tx, a, {
            ...draft,
            start,
            end,
            // The questions are the first service's. The time kept while the form was filled in goes with the first booking.
            answers: first || set.kind === 'SERIES' ? draft.answers : [],
            holdHash: first ? draft.holdHash : null,
            // One use of a single-use link books the whole set.
            linkHash: first ? draft.linkHash : null,
            series: {id: series!.id, position, again: !first && set.kind === 'SERIES'},
          })
        );
      } catch (error) {
        if (error instanceof Refused) error.at = {start, title: a.title};
        throw error;
      }
    }
    return ids;
  };

  const a = set.visits[0]!.a;
  if (!isPooled(a)) {
    const keys = [...new Set(set.visits.flatMap(v => calendarKeysOf(v.a)))];
    if (!keys.length) throw new Refused('slot');
    await lockHosts(tx, keys);
    return insertAll(set.visits);
  }

  // Hosts take turns: one who is free every time, by the usual order. Read again under the locks: they may have been booked meanwhile.
  const order = () => freeEveryTime(tx, a, set.visits);
  const tries = (await order()).slice(0, HOST_TRIES);
  if (!tries.length) throw new Refused('nobody');
  await lockHosts(tx, tries);
  const free = new Set(await order());
  let last: unknown = new Refused('nobody');
  for (const key of tries.filter(k => free.has(k))) {
    await tx.$executeRaw`SAVEPOINT one_host`;
    try {
      // Their own turn count goes up with each visit: "far ahead" is no reason to stop half way.
      const only: LiveAppointment = {...a, rrMode: 'AVAILABILITY', pool: a.pool.filter(p => p.userId === key)};
      return await insertAll(set.visits.map(v => ({...v, a: only})));
    } catch (error) {
      if (!(error instanceof Refused) || (error.reason !== 'slot' && error.reason !== 'limit')) throw error;
      last = error;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT one_host`;
    }
  }
  throw last;
}

/** The hosts of a round robin who are free at every one of these times, in the order they would be given one. */
async function freeEveryTime(tx: Prisma.TransactionClient, a: LiveAppointment, visits: readonly SetVisit[]): Promise<number[]> {
  const now = new Date();
  const loaded = await loadIntervals(tx as PrismaClient, a, {start: visits[0]!.start, end: visits.at(-1)!.end});
  const rules = slotRulesOf(a, Math.round((visits[0]!.end.getTime() - visits[0]!.start.getTime()) / MINUTE));
  const free = new Set(
    poolMembers(a, loaded)
      .filter(m => visits.every(v => freeHostsAt(rules, [m], loaded.intervals, v.start, now).length))
      .map(m => m.key)
  );
  return rankHosts(loaded.standings.filter(s => free.has(s.userId)), Math.random, a.rrMode === 'SHARE' ? loaded.standings : null).map(s => s.userId);
}
