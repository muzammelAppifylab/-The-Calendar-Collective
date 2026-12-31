import {emailRefusal} from '../lib/booking-page';
import {COMBOS_MAX, type ComboService} from '../lib/combos';
import type {Say} from '../lib/i18n/translate';
import {sameMembers} from '../lib/members';
import {textsOf} from '../lib/own-texts';
import type {PrismaClient} from '../platform/db';
import {type BookingSet, isPlain, type SetVisit} from './booking-sets';
import {english} from './client-language';
import {hostKeyOf, isPooled, type LiveAppointment, loadBookableAppointment, type LoadedIntervals, loadIntervals, loadLiveAppointment, slotRulesOf, slotsOf} from './routes/appointments';
import {addDays, bookingSpan, type ComputedSlot, dateIn, type Interval, limitHits, type OpenWindow, periodTally, type SlotRules, windowsOn} from './slots';

/**
 * Several services back to back ("Can be combined with", `appointment_combos`): the client ticks more services, and a time
 * is offered when the whole chain fits, each service by its own hours, calendars and limits. One booking per service, made
 * and moved in one go (`booking-sets.ts`, `chain-moves.ts`). Buffers count before the first and after the last, not between.
 */

const MINUTE = 60_000;

/** Can be one of a chain: one-to-one with one host, free, booked at once. */
export const combinable = (a: LiveAppointment): boolean => isPlain(a) && !isPooled(a) && !a.hostGone && a.hostId !== null;

/** The services a client may add to `a` now, in the owner's order. One that asks for a sign-in only where `a` asks for it too. `fresh`: for a booking (`loadBookableAppointment`). */
export async function extrasOf(db: PrismaClient, a: LiveAppointment, fresh = false): Promise<LiveAppointment[]> {
  const ids = (a.combos ?? []).slice(0, COMBOS_MAX);
  if (!ids.length || !combinable(a)) return [];
  const rows = await db.appointment.findMany({where: {id: {in: ids}, status: 'LIVE'}, select: {slug: true}, take: COMBOS_MAX});
  const found = await Promise.all(rows.map(r => (fresh ? loadBookableAppointment(db, r.slug) : loadLiveAppointment(db, r.slug))));
  return ids.flatMap(id => found.filter((x): x is LiveAppointment => x?.id === id && !x.paused && combinable(x) && hostKeyOf(x) === hostKeyOf(a) && (a.requireAccount || !x.requireAccount) && sameMembers(x.members, a.members)));
}

export const comboViews = (extras: readonly LiveAppointment[]): ComboService[] => extras.map(x => ({slug: x.slug, title: x.title, durationMin: x.durationMin, ...textsOf(x.texts, ['title'])}));

/** Those the client ticked, in the owner's order. */
export async function chosenExtras(db: PrismaClient, a: LiveAppointment, slugs: readonly string[], fresh = false, t: Say = english): Promise<LiveAppointment[] | {error: string}> {
  if (!slugs.length) return [];
  const extras = (await extrasOf(db, a, fresh)).filter(x => slugs.includes(x.slug));
  return extras.length === slugs.length ? extras : {error: t('err.extrasGone')};
}

/** What a booking of several services can't have with it, said on the field it is about. */
export function chainProblems(extras: readonly LiveAppointment[], input: {repeat: unknown; guests: readonly string[]}, email: string | null, t: Say = english): Record<string, string> {
  if (input.repeat) return {repeat: t('err.chainRepeat')};
  if (input.guests.length) return {guests: t('err.chainGuests')};
  const refused = extras.map(x => emailRefusal(x.emailRule, x.emailDomains, email, t)).find(Boolean);
  return refused ? {email: refused} : {};
}

/* ------------------------------- the chain ------------------------------- */

/** One service of a chain, `offsetMin` after its start. */
export interface Link {
  a: LiveAppointment;
  durationMin: number;
  offsetMin: number;
}

/** No buffers between two that follow each other at once. Pure. */
export function joined(links: readonly Link[]): Link[] {
  const touch = (x: Link | undefined, y: Link | undefined) => Boolean(x && y && x.offsetMin + x.durationMin === y.offsetMin);
  return links.map((link, i) => ({
    ...link,
    a: {...link.a, bufferBeforeMin: touch(links[i - 1], link) ? 0 : link.a.bufferBeforeMin, bufferAfterMin: touch(link, links[i + 1]) ? 0 : link.a.bufferAfterMin},
  }));
}

/** `a` for `durationMin`, then the added services one after the other, each for its usual length. Pure. */
export function linksOf(a: LiveAppointment, durationMin: number, extras: readonly LiveAppointment[]): Link[] {
  let at = 0;
  return joined(
    [{a, durationMin}, ...extras.map(x => ({a: x, durationMin: x.durationMin}))].map(link => {
      const offsetMin = at;
      at += link.durationMin;
      return {...link, offsetMin};
    })
  );
}

/** From the start of the first to the end of the last, in minutes. */
export const chainMin = (links: readonly Link[]): number => Math.max(...links.map(l => l.offsetMin + l.durationMin));

/** The first service as if it blocked the whole chain: what its free times, and a time kept for the client, are read with. Pure. */
export function wholeOf(links: readonly Link[]): LiveAppointment {
  const first = links[0]!;
  return {...first.a, bufferAfterMin: chainMin(links) - first.durationMin + links.at(-1)!.a.bufferAfterMin};
}

/** Each service's own booking of the chain that starts at `start`. Pure. */
export const visitsAt = (links: readonly Link[], start: Date): SetVisit[] =>
  links.map(l => {
    const from = start.getTime() + l.offsetMin * MINUTE;
    return {a: l.a, start: new Date(from), end: new Date(from + l.durationMin * MINUTE)};
  });

export const chainSet = (links: readonly Link[], start: Date): BookingSet => ({kind: 'CHAIN', every: null, visits: visitsAt(links, start)});

/** A meeting that is being moved with the chain: its present time is in nobody's way. */
export interface Seat {
  appointmentId: number;
  startMs: number;
}

/**
 * The starts in `range` where every service of the chain fits. One read of the calendar per service (their calendars,
 * limits and time off may differ), side by side; then in memory, as `computeSlots`. A slot's `end` is the chain's.
 */
export async function chainSlots(db: PrismaClient, links: readonly Link[], range: {start: Date; end: Date}, now: Date, o: {moving?: readonly Seat[]; withHolds?: boolean} = {}): Promise<ComputedSlot[]> {
  const {moving = [], withHolds = false} = o;
  const first = links[0]!;
  const long = chainMin(links) * MINUTE;
  const wide = {start: range.start, end: new Date(range.end.getTime() + long)};
  const {opens, closes} = bookingSpan(slotRulesOf(first.a), now);
  if (range.end.getTime() <= opens || range.start.getTime() >= closes) return [];
  const loaded = await Promise.all(links.map(l => loadIntervals(db, l.a, wide, 0, withHolds)));
  if (moving.length) for (const one of loaded) leaveOut(one, moving);
  const starts = slotsOf(wholeOf(links), loaded[0]!, range, now, first.durationMin);
  const fits = links.slice(1).map((link, i) => fitsWith(links, i + 1, loaded[i + 1]!, wide, now));
  return starts.filter(s => fits.every(fit => fit(s.start.getTime()))).map(s => ({start: s.start, end: new Date(s.start.getTime() + long), remaining: 1}));
}

/** The bookings being moved, out of what was read. */
function leaveOut(loaded: LoadedIntervals, moving: readonly Seat[]): void {
  const is = (iv: Interval) => !iv.busy && moving.some(m => m.appointmentId === iv.appointmentId && m.startMs === iv.startMs);
  for (const [host, list] of loaded.intervals) {
    const gone = list.filter(is);
    if (!gone.length) continue;
    loaded.intervals.set(host, list.filter(iv => !is(iv)));
    for (const iv of gone) {
      const year = loaded.years.get(host)?.[new Date(iv.startMs).getUTCFullYear()];
      if (year) year.all = Math.max(0, year.all - 1);
    }
  }
}

/** Whether service `at` of the chain fits its place in one that starts at a given time, on its own rules and calendar. */
function fitsWith(links: readonly Link[], at: number, loaded: LoadedIntervals, wide: {start: Date; end: Date}, now: Date): (chainStart: number) => boolean {
  const link = links[at]!;
  const key = hostKeyOf(link.a);
  const rules: SlotRules = {...slotRulesOf(link.a, link.durationMin), years: loaded.years.get(key)};
  const intervals = loaded.intervals.get(key) ?? [];
  const {opens, closes} = bookingSpan(rules, now);
  const windows: OpenWindow[] = [];
  const until = addDays(dateIn(wide.end, rules.timezone), 1);
  for (let date = addDays(dateIn(wide.start, rules.timezone), -1), guard = 0; date <= until && guard < 100; date = addDays(date, 1), guard++) windows.push(...windowsOn(rules, date));
  const before = rules.bufferBeforeMin * MINUTE;
  const after = rules.bufferAfterMin * MINUTE;
  const over = limitsWith(links.slice(0, at).filter(l => hostKeyOf(l.a) === key), rules, intervals);
  return chainStart => {
    const from = chainStart + link.offsetMin * MINUTE;
    const to = from + link.durationMin * MINUTE;
    return (
      from >= opens &&
      from < closes &&
      windows.some(([a, b]) => from >= a && to <= b) &&
      !intervals.some(iv => iv.from < to + after && iv.to > from - before) &&
      !over(chainStart, from)
    );
  };
}

/** Whether a limit is passed, the chain's earlier services counted. Worked out once a day: which day it is is all that matters. */
function limitsWith(prior: readonly Link[], rules: SlotRules, intervals: readonly Interval[]): (chainStart: number, from: number) => boolean {
  const booked = periodTally(rules, intervals);
  if (!booked) return () => false;
  const known = new Map<string, boolean>();
  return (chainStart, from) => {
    const mine = prior.map((l): Interval => {
      const startMs = chainStart + l.offsetMin * MINUTE;
      return {appointmentId: l.a.id, startMs, from: startMs, to: startMs + l.durationMin * MINUTE, minutes: l.durationMin};
    });
    const days = [from, ...mine.map(iv => iv.startMs)].map(ms => dateIn(ms, rules.timezone));
    const key = days.join();
    let over = known.get(key);
    if (over === undefined) {
      const added = periodTally(rules, mine)!;
      const get = (k: string) => {
        const [x, y] = [booked.get(k), added.get(k)];
        return x && y ? {meetings: x.meetings + y.meetings, minutes: x.minutes + y.minutes} : (x ?? y);
      };
      over = limitHits(rules, {get}, days[0]!).length > 0;
      known.set(key, over);
    }
    return over;
  };
}

/** Whether the chain could start at exactly this time now. */
export const chainFits = async (db: PrismaClient, links: readonly Link[], start: Date, now: Date, moving: readonly Seat[] = []): Promise<boolean> =>
  (await chainSlots(db, links, {start, end: new Date(start.getTime() + 1)}, now, {moving})).some(s => s.start.getTime() === start.getTime());
