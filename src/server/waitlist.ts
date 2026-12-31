import {Prisma} from '../generated/prisma/client';
import {dateTag} from '../lib/i18n/dates';
import {LANG_PARAM, SOURCE} from '../lib/i18n/languages';
import {type ListState, WAIT_LIMITS as L, type WaitingPage, type WaitingRow, type WaitingService} from '../lib/instant';
import {DontRetry} from '../platform/background';
import {sha256Hex} from '../platform/auth/encoding';
import type {PrismaClient} from '../platform/db';
import {formatWhen, sendNotice, signedToken, whenTag} from './booking-notices';
import {maskEmail} from './booking-queries';
import {bookingLanguage} from './client-language';
import {memberEnds} from './member-booking';
import {addKept, calendarKeysOf, isPooled, type KeptSeat, loadBookableAppointment, loadIntervals, type LiveAppointment, rotatingOf, slotsOf, waitOf, withoutKept} from './routes/appointments';
import {isPaused, notPaused, pausedSql} from './paused';
import {serviceSql, type Who} from './reach';
import {loadBookingSettings} from './routes/booking-settings';
import {keepSeat} from './routes/bookings';
import {signedRef} from './signed-ref';
import {addDays, dateIn, hasLimit, zonedToUtc} from './slots';
import {textsOf, titleIn} from '../lib/own-texts';

const MINUTE = 60_000;

/**
 * The waiting list of a service that is full (routes/waitlist.ts; `appointments.wait_min`, 0 = none).
 *
 * When a time opens, the person who has waited longest (and was offered the fewest times) gets it kept for them (`slot_holds`,
 * as a time kept while a form is filled in) and one email. Not taken in time, the next one gets it. A time is kept under the
 * hosts' locks, so nobody is ever offered a seat somebody else has. They asked for exactly this email, so it isn't marketing;
 * the link in it leaves the list.
 */
export const waitMessage = (id: number) => `waiting:${id}`;
/** The kept time's own token: made again from the entry and which offer it is, never stored in clear. */
const heldToken = (id: number, offers: number) => signedToken(`wait-hold:${id}:${offers}`);

const dayText = (d: Date) => d.toISOString().slice(0, 10);

export async function waitPath(id: number): Promise<string | null> {
  const ref = await signedRef(id, waitMessage(id));
  return ref && `/waiting/${ref}/`;
}

const rangeOf = (a: LiveAppointment, from: string, until: string, now: Date) => ({start: new Date(Math.max(now.getTime(), zonedToUtc(from, 0, a.timezone).getTime())), end: zonedToUtc(addDays(until, 1), 0, a.timezone)});

/** Somebody's free times from `from` to `until` (days in the service's zone), a time kept for anybody left out. One read. */
export async function openTimes(db: PrismaClient, a: LiveAppointment, from: string, until: string, now = new Date()) {
  const range = rangeOf(a, from, until, now);
  return range.end <= range.start ? [] : slotsOf(a, await loadIntervals(db, a, range, 0, true), range, now);
}

/** Puts somebody on the list, or changes their days. False: the list is full. */
export async function joinList(db: Pick<PrismaClient, '$queryRaw'>, e: {appointmentId: number; name: string; email: string; timezone: string; from: string; until: string; locale?: string | null}): Promise<number | null> {
  const [row] = await db.$queryRaw<{id: number}[]>`
    INSERT INTO "waitlist_entries" AS w ("appointment_id", "name", "email", "timezone", "from_date", "until_date", "locale")
    SELECT ${e.appointmentId}, ${e.name}, ${e.email}, ${e.timezone}, ${e.from}::date, ${e.until}::date, ${e.locale ?? null}
    WHERE (SELECT count(*) FROM "waitlist_entries" x WHERE x."appointment_id" = ${e.appointmentId} AND x."email" <> ${e.email}) < ${L.people}
    ON CONFLICT ("appointment_id", "email") DO UPDATE SET "name" = EXCLUDED."name", "timezone" = EXCLUDED."timezone", "from_date" = EXCLUDED."from_date", "until_date" = EXCLUDED."until_date", "locale" = EXCLUDED."locale"
    RETURNING "id"`;
  return row?.id ?? null;
}

/** "You are on the list", with their page: how somebody without an account sees or leaves it. The same days again: one email. */
export async function tellJoined(db: PrismaClient, id: number): Promise<void> {
  const e = await db.waitlistEntry.findUnique({where: {id}, include: {appointment: {select: {title: true, texts: true, replyTo: true}}}});
  const path = e && (await waitPath(id));
  if (!e || !path) return;
  const [from, until] = [dayText(e.fromDate), dayText(e.untilDate)];
  const settings = await loadBookingSettings(db);
  const language = bookingLanguage(e.locale, settings);
  const {t} = language;
  const say = (d: Date) => d.toLocaleDateString(dateTag(t), {weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC'});
  await sendNotice({
    to: e.email,
    contact: {...settings, replyTo: e.appointment.replyTo},
    language,
    subject: t('mail.wait.subject', {title: '{{title}}'}),
    text: [t('mail.dear', {name: '{{name}}'}), from === until ? t('mail.waitDay', {title: '{{title}}', day: '{{from}}'}) : t('mail.wait', {title: '{{title}}', from: '{{from}}', until: '{{until}}'}), t('mail.wait.page')].join('\n\n'),
    path,
    button: t('mail.open.wait'),
    // Asked again on the page in another language: that email goes too.
    key: `waiting-joined-${id}-${from}-${until}${language.lang === SOURCE ? '' : `-${language.lang}`}`,
    template: {ref: from === until ? 'waiting-joined-day' : 'waiting-joined', variables: {name: e.name, title: titleIn(e.appointment, language.lang), from: say(e.fromDate), ...(from === until ? {} : {until: say(e.untilDate)})}},
  });
}

/** Off the list; a time kept for them is anybody's again. */
export async function leaveList(db: PrismaClient, where: Prisma.WaitlistEntryWhereInput): Promise<number[]> {
  const rows = await db.waitlistEntry.findMany({where, select: {id: true, appointmentId: true}, take: 100});
  if (!rows.length) return [];
  // The entries first: a time offered in the same moment is waited for, and its hold goes with it.
  const gone = await db.$queryRaw<{id: number; offers: number}[]>`DELETE FROM "waitlist_entries" WHERE "id" = ANY(${rows.map(r => r.id)}::int[]) RETURNING "id", "offers"`;
  const held = await Promise.all(gone.filter(r => r.offers).map(async r => (await heldToken(r.id, r.offers)).hash));
  if (held.length) await db.slotHold.deleteMany({where: {tokenHash: {in: held}}});
  return [...new Set(rows.map(r => r.appointmentId))];
}

/** Who staff give a time to: somebody on a list `where` reaches. Null: nobody like that, or no longer. */
export const waitingPerson = (db: PrismaClient, where: Prisma.WaitlistEntryWhereInput) =>
  db.waitlistEntry.findFirst({where, select: {id: true, name: true, email: true, timezone: true, locale: true}});

/**
 * Off the list with the booking staff make for them, in its transaction: `book` runs only for whoever takes the entry, and
 * when it is refused they keep their place and their kept time. Null: they are no longer on the list.
 */
export async function bookOffList<T>(tx: Prisma.TransactionClient, id: number, book: () => Promise<T>): Promise<T | null> {
  const [taken] = await tx.$queryRaw<{offers: number}[]>`DELETE FROM "waitlist_entries" WHERE "id" = ${id} RETURNING "offers"`;
  if (!taken) return null;
  const made = await book();
  // After the booking took the hosts' locks: the same order as every other statement on kept times.
  if (taken.offers) await tx.slotHold.deleteMany({where: {tokenHash: (await heldToken(id, taken.offers)).hash}});
  return made;
}

/* ------------------------------- times kept, for staff ------------------------------- */

/** Offers whose time is kept on the calendars `h`: each entry with its hold's own service and minute. */
const KEPT_BY = Prisma.sql`JOIN "waitlist_entries" w ON w."appointment_id" = h."appointment_id" AND w."offer_until" > now()
      AND floor(EXTRACT(EPOCH FROM w."offer_start") / 60)::bigint = (h."seat_key" & 4294967295)`;

export interface KeptFor {
  ids: number[];
  /** Null: somebody waiting for a service this staff member doesn't look after. */
  name: string | null;
  until: Date;
  /** Of `ids`, those whose time isn't the one booked, but whose place under a meeting limit it takes. */
  places: number[];
}

/** A time that was kept for somebody, and is staff's now. */
export interface TakenTime {
  id: number;
  start: Date;
  until: Date;
}

/**
 * Which of `starts` (free to staff, who may book over a kept time) would take a time kept by email for somebody on a waiting
 * list, of this service or another on the same calendars. A group with a seat to spare, or another free host, takes nobody's.
 * `own`: the entry staff book, whose own kept time is theirs. `except`: a booking being moved.
 */
export async function keptAmong(db: PrismaClient, a: LiveAppointment, starts: readonly Date[], durationMin: number, who: Who, now: Date, o: {own?: number | null; except?: number} = {}): Promise<Map<number, KeptFor>> {
  const out = new Map<number, KeptFor>();
  if (!starts.length) return out;
  const limited = [a, ...(isPooled(a) ? a.pool : [])].some(x => hasLimit(x.hostLimits) || x.groups.length > 0) || hasLimit(a.limits);
  const at = starts.map(s => s.getTime());
  const [before, after] = [a.bufferBeforeMin * MINUTE, (durationMin + a.bufferAfterMin) * MINUTE];
  const range = {start: new Date(Math.min(...at)), end: new Date(Math.max(...at) + durationMin * MINUTE)};
  // With a meeting limit, one kept at another time counts as well.
  const near = limited ? Prisma.empty : Prisma.sql`AND h."blocked_from" < ${new Date(range.end.getTime() + a.bufferAfterMin * MINUTE)}::timestamptz AND h."blocked_to" > ${new Date(range.start.getTime() - before)}::timestamptz`;
  const rows = await db.$queryRaw<KeptRow[]>`
    SELECT DISTINCT w."id", w."appointment_id" AS service, w."name", w."offers", w."offer_start" AS start, w."offer_until" AS until, h."blocked_from" AS lo, h."blocked_to" AS hi, COALESCE(${serviceSql(who, 's')}, false) AS mine
    FROM "slot_holds" h ${KEPT_BY}
    JOIN "appointments" s ON s."id" = w."appointment_id"
    WHERE h."host_id" = ANY(${calendarKeysOf(a)}::int[]) AND h."expires_at" > now() ${near}
    ORDER BY w."offers" DESC, w."id" DESC LIMIT 500`;
  for (const t of at) {
    const over = rows.filter(r => new Date(r.lo).getTime() < t + after && new Date(r.hi).getTime() > t - before);
    if (!over.length || over.some(r => r.id === o.own && new Date(r.start).getTime() === t)) continue;
    const others = over.filter(r => r.id !== o.own);
    if (others.length) out.set(t, {ids: [...new Set(others.map(r => r.id))], name: others[0]!.mine ? others[0]!.name : null, until: new Date(others[0]!.until), places: []});
  }
  if (!out.size && !(limited && rows.length)) return out;
  const loaded = await loadIntervals(db, a, range, o.except ?? 0, true);
  // Free with every kept time counted: nobody loses theirs.
  const free = new Set(slotsOf(a, loaded, range, now, durationMin).map(s => new Date(s.start).getTime()));
  for (const t of free) out.delete(t);
  if (limited && loaded.kept.length) placesAmong(a, loaded, rows, at.filter(t => !free.has(t)), durationMin, now, o.own ?? null, out);
  return out;
}

interface KeptRow {
  id: number;
  service: number;
  name: string;
  start: Date;
  until: Date;
  lo: Date;
  hi: Date;
  mine: boolean;
}

/**
 * Adds to `out` who would lose their place under a meeting limit: of the times kept in that day, week, month or year, those
 * offered last that no longer fit beside a meeting at each of `starts`. In memory. Hosts who take turns are looked at one by one.
 */
function placesAmong(a: LiveAppointment, all: Awaited<ReturnType<typeof loadIntervals>>, rows: readonly KeptRow[], starts: readonly number[], durationMin: number, now: Date, own: number | null, out: Map<number, KeptFor>): void {
  const seatOf = (service: number, startMs: number) => `${service}:${startMs}`;
  const seat = (k: KeptSeat) => seatOf(k.appointmentId, k.startMs);
  const people = new Map<string, KeptRow[]>();
  // `rows` has who was offered last first: turned round, the first in line keep theirs first.
  for (const r of [...rows].reverse()) {
    const key = seatOf(r.service, new Date(r.start).getTime());
    if (!people.get(key)?.some(p => p.id === r.id)) people.set(key, [...(people.get(key) ?? []), r]);
  }
  // Staff may book over a time kept while a form is filled in.
  const parts = new Set(all.kept.flatMap(k => k.parts));
  const loaded = {...all, intervals: new Map([...all.intervals].map(([host, list]) => [host, list.filter(iv => !iv.held || parts.has(iv))]))};
  const turns = rotatingOf(a);
  const hosts = turns.length && isPooled(a) ? turns.map(t => ({...a, pool: a.pool.filter(p => p === t || !turns.includes(p))})) : [a];
  /** Without a clash of its own, a time's answer is its day's. */
  const known = new Map<string, string[]>();
  for (const t of starts) {
    const was = out.get(t);
    // The session itself, their own time, and those whose time this is.
    const aside = new Set([seatOf(a.id, t), ...[...people].filter(([, who]) => who.every(p => p.id === own || was?.ids.includes(p.id))).map(([key]) => key)]);
    const day = was ? null : dateIn(t, a.timezone);
    let lost = day === null ? undefined : known.get(day);
    if (!lost) {
      const range = {start: new Date(t), end: new Date(t + 1)};
      lost = hosts.flatMap(one => {
        const fits = (keep: ReadonlySet<string>) => slotsOf(one, withoutKept(loaded, a, k => !keep.has(seat(k))), range, now, durationMin).length > 0;
        const others = [...people.keys()].filter(key => !aside.has(key));
        if (fits(new Set(others)) || !fits(new Set())) return [];
        const keep = new Set<string>();
        return others.filter(key => {
          if (fits(new Set([...keep, key]))) keep.add(key);
          else return true;
          return false;
        });
      });
      if (day !== null) known.set(day, lost);
    }
    const losers = [...new Set(lost)].flatMap(key => people.get(key)!).filter(p => p.id !== own);
    if (!losers.length) continue;
    const places = [...new Set(losers.map(p => p.id))];
    const last = losers.at(-1)!;
    out.set(t, was ? {...was, ids: [...new Set([...was.ids, ...places])], places} : {ids: places, name: last.mine ? last.name : null, until: new Date(last.until), places});
  }
}

/**
 * Staff took a time kept for somebody (they were asked first): the offer is over and doesn't count as one of their three, so
 * their page says they are on the list, and the next time that opens is theirs. Of several people kept seats in the same group
 * session one gives way. Those who lose only their place under a limit (`places`): on the calendars of this booking. After the booking took the hosts' locks. Answers whose email about it is no longer true (`tellTaken`).
 */
export async function releaseKept(db: Pick<PrismaClient, '$queryRaw' | 'slotHold' | 'waitlistEntry'>, bookingId: number, {ids, places}: Pick<KeptFor, 'ids' | 'places'>): Promise<TakenTime[]> {
  const rows = await db.$queryRaw<{id: number; offers: number; told: boolean; start: Date; until: Date; shared: boolean}[]>`
    SELECT DISTINCT w."id", w."offers", w."told", w."offer_start" AS start, w."offer_until" AS until, h."seat_key" = b."seat_key" AS shared
    FROM "booking_hosts" b
    JOIN "slot_holds" h ON h."host_id" = b."host_id"
    ${KEPT_BY}
    WHERE b."booking_id" = ${bookingId} AND w."id" = ANY(${[...ids]}::int[])
      AND ((h."blocked_from" < b."blocked_to" AND h."blocked_to" > b."blocked_from") OR w."id" = ANY(${[...places]}::int[]))
    ORDER BY w."offers" DESC, w."id" DESC`;
  const first = rows.find(r => r.shared);
  const taken: TakenTime[] = [];
  for (const r of rows.filter(r => !r.shared || r === first)) {
    await db.slotHold.deleteMany({where: {tokenHash: (await heldToken(r.id, r.offers)).hash}});
    await db.waitlistEntry.updateMany({where: {id: r.id, offers: r.offers}, data: {offers: Math.max(0, r.offers - 1), offerStart: null, offerUntil: null, told: true}});
    if (r.told) taken.push({id: r.id, start: new Date(r.start), until: new Date(r.until)});
  }
  return taken;
}

/** "That time is taken, you are still on the list": to who was emailed that it is kept for them. After the booking is made. */
export async function tellTaken(db: PrismaClient, taken: readonly TakenTime[]): Promise<void> {
  if (!taken.length) return;
  const [rows, contact] = await Promise.all([
    db.waitlistEntry.findMany({where: {id: {in: taken.map(t => t.id)}}, include: {appointment: {select: {title: true, texts: true, replyTo: true}}}, take: 100}),
    loadBookingSettings(db),
  ]);
  for (const e of rows) {
    const {start, until} = taken.find(x => x.id === e.id)!;
    const path = await waitPath(e.id);
    if (!path) continue;
    const language = bookingLanguage(e.locale, contact);
    const {t} = language;
    await sendNotice({
      to: e.email,
      contact: {...contact, replyTo: e.appointment.replyTo},
      language,
      subject: t('mail.taken.subject', {title: '{{title}}'}),
      text: [t('mail.dear', {name: '{{name}}'}), t('mail.taken', {title: '{{title}}', when: '{{when}}'}), t('mail.taken.page')].join('\n\n'),
      path,
      button: t('mail.open.wait'),
      key: `waiting-taken-${e.id}-${start.getTime()}-${until.getTime()}`,
      template: {ref: 'waiting-taken', variables: {name: e.name, title: titleIn(e.appointment, language.lang), when: formatWhen(start, e.timezone, whenTag(language))}},
    }).catch((error: Error) => console.warn(`[waiting list] entry ${e.id}: ${error.message}`));
  }
}

/** Is a list used now? Not one that was switched off, whose service is a draft or paused, or where nobody knows yet whose time to keep (`waitOf`). */
export async function listState(db: PrismaClient, s: {slug: string; status: string; paused: boolean; pausedUntil: Date | null; waitMin: number}): Promise<ListState> {
  if (s.status !== 'LIVE') return 'draft';
  if (!s.waitMin) return 'off';
  if (isPaused(s)) return 'paused';
  const a = await loadBookableAppointment(db, s.slug);
  return !a || waitOf(a) ? 'on' : 'unused';
}

export async function waitingPage(db: PrismaClient, id: number): Promise<WaitingPage | null> {
  const e = await db.waitlistEntry.findUnique({where: {id}, include: {appointment: {select: {title: true, texts: true, slug: true, durationMin: true, paused: true, pausedUntil: true, status: true, waitMin: true}}}});
  if (!e) return null;
  const state = await listState(db, e.appointment);
  // Paused or a draft since: the time kept can't be booked.
  const open = state !== 'paused' && state !== 'draft' && e.offerStart && e.offerUntil && e.offerUntil > new Date();
  return {
    title: e.appointment.title,
    ...textsOf(e.appointment.texts, ['title']),
    from: dayText(e.fromDate),
    until: dayText(e.untilDate),
    timezone: e.timezone,
    offer: open
      ? {start: e.offerStart!.toISOString(), until: e.offerUntil!.toISOString(), path: `/book/${e.appointment.slug}/?time=${encodeURIComponent(e.offerStart!.toISOString())}&duration=${e.appointment.durationMin}${e.locale ? `&${LANG_PARAM}=${e.locale}` : ''}#held=${(await heldToken(e.id, e.offers)).token}.${e.offerUntil!.getTime()}`}
      : null,
    // No more times are offered from it (a pause ends: they stay on the list).
    ...(state === 'on' || state === 'paused' ? {} : {closed: true as const, ...(state === 'draft' ? {} : {book: `/book/${e.appointment.slug}/${e.locale ? `?${LANG_PARAM}=${e.locale}` : ''}`})}),
    ...(e.locale ? {language: e.locale} : {}),
  };
}

/** Who waits for a service, in the order they are asked; nobody whose days have passed, as `waitingServices` counts them. */
export async function waitingRows(db: PrismaClient, appointmentId: number, fullEmails: boolean): Promise<WaitingRow[]> {
  const rows = await db.waitlistEntry.findMany({where: {appointmentId, untilDate: {gte: new Date(`${dayText(new Date())}T00:00:00Z`)}}, orderBy: [{offers: 'asc'}, {id: 'asc'}], take: L.people});
  return rows.map(e => ({
    id: e.id,
    name: e.name,
    email: fullEmails ? e.email : maskEmail(e.email),
    from: dayText(e.fromDate),
    until: dayText(e.untilDate),
    timezone: e.timezone,
    since: e.createdAt.toISOString(),
    offerStart: e.offerUntil && e.offerUntil > new Date() ? (e.offerStart?.toISOString() ?? null) : null,
    offerUntil: e.offerUntil && e.offerUntil > new Date() ? e.offerUntil.toISOString() : null,
  }));
}

/** The services `who` looks after that somebody waits for, the longest list first: ONE read (a list holds 200 people at most). */
export const waitingServices = (db: PrismaClient, who: Who) =>
  db.$queryRaw<WaitingService[]>`
    SELECT a."id", a."title", count(*)::int AS people FROM "waitlist_entries" w JOIN "appointments" a ON a."id" = w."appointment_id"
    WHERE w."until_date" >= current_date AND ${serviceSql(who, 'a')}
    GROUP BY a."id" ORDER BY people DESC, a."id" LIMIT 200`;

/* ------------------------------- offering ------------------------------- */

/** People asked in one run for one service. */
const PER_RUN = 10;
/** A membership with no end. */
const FOREVER = new Date(8.64e15);

/**
 * Offers the free times of one service to who waits for them: one time each, in order, and no more than its meeting limits have
 * places for. The calendars are read once, and each time kept is added to them; the statement that keeps it decides. Safe to
 * run twice at once: an entry is claimed in the same transaction, so a kept time counts for everybody from its first moment.
 */
export async function offerTimes(db: PrismaClient, appointmentId: number): Promise<number> {
  const service = await db.appointment.findFirst({where: {id: appointmentId, status: 'LIVE', ...notPaused(), waitMin: {gt: 0}, waitlist: {some: {}}}, select: {slug: true}});
  const a = service && (await loadBookableAppointment(db, service.slug));
  if (!a || !waitOf(a)) return 0;
  const now = new Date();
  const today = dateIn(now, a.timezone);
  // A service for members: more are read, as whoever is no member any more is left out (their time would only be refused).
  const only = Boolean(a.members?.only);
  const entries = await db.waitlistEntry.findMany({
    where: {appointmentId, offers: {lt: L.offers}, untilDate: {gte: new Date(`${today}T00:00:00Z`)}, OR: [{offerUntil: null}, {offerUntil: {lte: now}}]},
    orderBy: [{offers: 'asc'}, {id: 'asc'}],
    take: only ? PER_RUN * 5 : PER_RUN,
  });
  const out = only && entries.length ? await memberEnds(db, appointmentId, entries.map(e => e.email)) : new Map<string, Date | null>();
  const waiting = entries.filter(e => out.get(e.email) !== null).slice(0, PER_RUN);
  if (!waiting.length) return 0;
  const from = waiting.map(e => dayText(e.fromDate)).sort()[0]!;
  const until = waiting.map(e => dayText(e.untilDate)).sort().at(-1)!;
  const range = rangeOf(a, from < today ? today : from, until, now);
  if (range.end <= range.start) return 0;
  const loaded = await loadIntervals(db, a, range, 0, true);
  /** Refused by the statement: taken since the calendars were read. */
  const gone = new Set<number>();
  const open = () => slotsOf(a, loaded, range, now).map(s => new Date(s.start));
  let free = open();
  let offered = 0;
  for (const e of waiting) {
    const fits = free.filter(s => !gone.has(s.getTime()) && dateIn(s, a.timezone) >= dayText(e.fromDate) && dateIn(s, a.timezone) <= dayText(e.untilDate) && s < (out.get(e.email) ?? FOREVER));
    for (const start of fits.slice(0, 5)) {
      const {hash} = await heldToken(e.id, e.offers + 1);
      const keep = new Date(Math.min(now.getTime() + a.waitMin * 60_000, start.getTime()));
      const end = new Date(start.getTime() + a.durationMin * 60_000);
      let theirs = true;
      const on = await keepSeat(db, a, {start, end, hash, until: keep}, async tx => {
        theirs = (await tx.waitlistEntry.updateMany({where: {id: e.id, offers: e.offers}, data: {offers: e.offers + 1, offerStart: start, offerUntil: keep, told: false}})).count > 0;
        return theirs;
      }).catch(() => null);
      // Offered a time by another run, or off the list.
      if (!theirs) break;
      if (!on) {
        gone.add(start.getTime());
        continue;
      }
      offered += 1;
      const startMs = start.getTime();
      for (const hostId of on) {
        const booked = loaded.intervals.get(hostId)?.some(iv => !iv.held && !iv.busy && iv.appointmentId === a.id && iv.startMs === startMs);
        addKept(loaded, a, {hostId, appointmentId: a.id, startMs, from: startMs - a.bufferBeforeMin * MINUTE, to: end.getTime() + a.bufferAfterMin * MINUTE, minutes: a.durationMin, counts: !booked});
      }
      free = open();
      break;
    }
  }
  if (offered) await tellOffers(db, appointmentId);
  return offered;
}

/** The email about a time kept for somebody, claimed before it is sent. */
async function tellOffers(db: PrismaClient, appointmentId?: number): Promise<void> {
  const rows = await db.waitlistEntry.findMany({
    where: {told: false, offerUntil: {gt: new Date()}, appointment: notPaused(), ...(appointmentId ? {appointmentId} : {})},
    include: {appointment: {select: {title: true, texts: true, replyTo: true}}},
    orderBy: {id: 'asc'},
    take: 50,
  });
  if (!rows.length) return;
  const contact = await loadBookingSettings(db);
  for (const e of rows) {
    if (!(await db.waitlistEntry.updateMany({where: {id: e.id, told: false, offers: e.offers}, data: {told: true}})).count) continue;
    const path = await waitPath(e.id);
    if (!path) continue;
    const language = bookingLanguage(e.locale, contact);
    const {t} = language;
    try {
      await sendNotice({
        to: e.email,
        contact: {...contact, replyTo: e.appointment.replyTo},
        language,
        subject: t('mail.offer.subject', {title: '{{title}}'}),
        text: [t('mail.dear', {name: '{{name}}'}), t('mail.offer', {title: '{{title}}', when: '{{when}}'}), t('mail.offer.keep', {until: '{{until}}'}), ...(e.offers >= L.offers ? [t('mail.offer.last')] : [])].join('\n\n'),
        path,
        button: t('waiting.bookThis'),
        // A time staff took back doesn't count (`releaseKept`): the next offer has the same number, and is its own email.
        key: `waiting-${e.id}-${e.offers}-${e.offerUntil!.getTime()}`,
        template: {ref: e.offers >= L.offers ? 'waiting-offer-last' : 'waiting-offer', variables: {name: e.name, title: titleIn(e.appointment, language.lang), when: formatWhen(e.offerStart!, e.timezone, whenTag(language)), until: formatWhen(e.offerUntil!, e.timezone, whenTag(language))}},
      });
    } catch (error) {
      console.warn(`[waiting list] entry ${e.id}: ${(error as Error).message}`);
      if (!(error instanceof DontRetry)) await db.waitlistEntry.updateMany({where: {id: e.id, offers: e.offers}, data: {told: false}});
    }
  }
}

/** After a booking changed (effects.ts): whoever booked is off the list, and a time that opened goes to the next one. */
export async function waitlistStep(db: PrismaClient, b: {id: number; appointmentId: number; status: string; email: string | null; userId: number | null}): Promise<void> {
  if (b.status === 'CONFIRMED' || b.status === 'PENDING_APPROVAL') {
    const account = b.userId ? await db.user.findUnique({where: {id: b.userId}, select: {email: true}}) : null;
    const emails = [b.email, account?.email].filter((e): e is string => Boolean(e)).map(e => e.toLowerCase());
    if (emails.length) await leaveList(db, {appointmentId: b.appointmentId, email: {in: emails}});
  }
  await offerTimes(db, b.appointmentId);
}

/** Every 15 minutes: offers that ran out go to the next person, new hours are found, and old entries are deleted. */
export async function waitlistCleanup(db: PrismaClient): Promise<void> {
  await db.$executeRaw`DELETE FROM "waitlist_entries" WHERE "until_date" < (now() - interval '1 day')::date OR ("offers" >= ${L.offers} AND "offer_until" < now())`;
  await tellOffers(db);
  const services = await db.$queryRaw<{id: number}[]>`
    SELECT w."appointment_id" AS id FROM "waitlist_entries" w JOIN "appointments" a ON a."id" = w."appointment_id"
    WHERE a."wait_min" > 0 AND a."status" = 'LIVE' AND NOT ${pausedSql(Prisma.sql`a`)} AND (w."offer_until" IS NULL OR w."offer_until" <= now())
    GROUP BY 1 ORDER BY random() LIMIT 50`;
  for (const {id} of services) await offerTimes(db, id).catch((error: Error) => console.warn(`[waiting list] service ${id}: ${error.message}`));
}
