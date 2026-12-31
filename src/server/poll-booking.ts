import type {Prisma} from '../generated/prisma/client';
import {BOOKING_LIMITS as L} from '../lib/booking';
import {bestTimes} from '../lib/polls';
import {audit} from '../platform/auth';
import {DontRetry, sendJob} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {baseUrl, sendNotice} from './booking-notices';
import {kickEffects} from './effects';
import {withOwnerAddress} from './owner-address';
import {bookedOf, letGo, type PollRow, pollSelect, stateOf} from './polls';
import {loadBookableAppointment} from './routes/appointments';
import {checkCalendars, insertIfFree, Refused} from './routes/bookings';
import {forStaff, outsideHours} from './staff-bookings';

/**
 * A poll becomes a meeting: staff choose a time (routes/polls.ts), or, where they asked for it (`auto_book`), the site books
 * the leading one after the last day to answer. Both go through `bookPoll`, under the poll's lock, so there is one meeting.
 */
export const NO_POLL = 'No such poll.';

/** Thrown inside a transaction: it is rolled back, and this is the answer. */
export class Stop extends Error {
  constructor(readonly code: string, message: string, readonly status: 409 | 410 | 422 = 409) {
    super(message);
  }
}

export const findPoll = (db: Pick<PrismaClient, 'meetingPoll'>, where: Prisma.MeetingPollWhereInput) => db.meetingPoll.findFirst({where, select: pollSelect});

/** The poll's times that can still be booked, best first. */
const rankOf = (p: PollRow) => bestTimes(p.times.map(t => ({id: t.id, startsAt: t.startsAt, count: p.votes.filter(v => v.times.some(x => x.timeId === t.id)).length})));

/** Voting ended, and nobody decided: staff didn't book, close or call it off, and weren't told that it is theirs to decide. */
const isDue = (p: PollRow, state: string) => p.autoBook && p.autoToldAt === null && p.bookingId === null && state === 'over';

/**
 * Books one of a poll's times by the staff booking rules. Throws `Stop` (it can't be) or `Refused` (the time isn't free).
 * `skip`: the site does it by itself, so under the lock the poll must still be due and the time still the best but these.
 */
export async function bookPoll(db: PrismaClient, found: PollRow, timeId: number, by: number, skip?: ReadonlySet<number>): Promise<{bookingId: number; again: boolean}> {
  const time = found.times.find(t => t.id === timeId);
  if (!time) throw new Stop('invalid_input', 'Choose one of the times.', 422);
  if (time.startsAt.getTime() <= Date.now()) throw new Stop('slot_unavailable', 'That time has passed. Choose another.');
  const live = await loadBookableAppointment(db, found.appointment.slug);
  if (!live) throw new Stop('not_bookable', 'The host of this poll can’t take bookings right now.');
  const a = outsideHours(forStaff(live), time.startsAt);
  const end = new Date(time.startsAt.getTime() + found.durationMin * 60_000);
  await checkCalendars(db, a, time.startsAt, end);
  return db.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "meeting_polls" WHERE "id" = ${found.id} FOR UPDATE`;
    const poll = await findPoll(tx, {id: found.id});
    if (!poll) throw new Stop('not_found', NO_POLL, 410);
    const booked = await bookedOf(tx, [poll]);
    const state = stateOf(poll, booked);
    if (skip && !(isDue(poll, state) && rankOf(poll).find(t => !skip.has(t.id))?.id === timeId)) throw new Stop('changed', 'The poll changed meanwhile.');
    // Pressed twice, or by two people at once: one meeting.
    if (state === 'booked') {
      if (booked.get(poll.bookingId!)?.startsAt.getTime() === time.startsAt.getTime()) return {bookingId: poll.bookingId!, again: true};
      throw new Stop('already_booked', 'A time was chosen already. Move that booking instead.');
    }
    const can = poll.votes.filter(v => v.times.some(t => t.timeId === timeId));
    if (!can.length) throw new Stop('nobody', 'Nobody can come at that time. Choose another, or book it yourself in Bookings.', 422);
    await letGo(tx, poll.appointmentId);
    const [first, ...rest] = can as [(typeof can)[number], ...typeof can];
    const [firstName, ...lastName] = first.name.split(' ');
    const bookingId = await insertIfFree(tx, a, {
      start: time.startsAt,
      end,
      userId: null,
      // Several people: nobody is "the client", so nobody is emailed the others' addresses or can cancel for all.
      email: rest.length ? null : first.email,
      firstName: (rest.length ? first.name : firstName!).slice(0, L.firstName),
      lastName: (rest.length ? `and ${rest.length} more` : lastName.join(' ')).slice(0, L.lastName),
      status: 'CONFIRMED',
      timezone: poll.appointment.timezone,
      locale: rest.length ? null : first.locale,
      answers: [],
      priceKey: null,
      holdExpiresAt: null,
      linkHash: null,
      location: live.locations[0]!,
      guests: rest.length ? can.slice(0, L.guests).map(v => v.email) : [],
      utm: null,
      staff: {createdById: by, note: null},
    });
    await tx.meetingPoll.update({where: {id: poll.id}, data: {bookingId}, select: {id: true}});
    // More people than a booking has places for: they are told too, and join from their own page (`roomFor`, polls.ts).
    const extra = rest.length ? can.slice(L.guests).map(v => v.id) : [];
    await tx.pollVote.updateMany({where: {pollId: poll.id, extra: true, id: {notIn: extra}}, data: {extra: false}});
    if (extra.length) await tx.pollVote.updateMany({where: {id: {in: extra}}, data: {extra: true}});
    return {bookingId, again: false};
  });
}

/** "Ana Li and 2 more", after somebody was taken off a poll's booking: named after who still comes. Any other booking stays as it is. */
export async function renamePollBooking(db: Pick<PrismaClient, 'pollVote' | 'booking'>, {id, appointmentId}: {id: number; appointmentId: number}): Promise<void> {
  const coming = {poll: {bookingId: id, appointmentId}};
  const guests = (await db.booking.findUnique({where: {id}, select: {guests: {select: {email: true}, take: L.guests}}}))?.guests ?? [];
  const votes = await db.pollVote.findMany({where: {...coming, OR: [{email: {in: guests.map(g => g.email)}}, {extra: true}]}, select: {name: true}, orderBy: {id: 'asc'}, take: 500});
  const [first, ...rest] = votes;
  if (first) await db.booking.updateMany({where: {id, email: null, userId: null}, data: {firstName: first.name.slice(0, L.firstName), lastName: rest.length ? `and ${rest.length} more` : ''}});
}

/* ------------------------------- by itself ------------------------------- */

export const POLL_LIST = 'poll-booking';
/** Polls one cleanup looks at, and how long after the last day it still does. */
const PER_RUN = 5;
const GIVE_UP_DAYS = 2;

/** Asks for the run just after the last day to answer (times are kept to the minute); a changed day is a run of its own, and the old one finds nothing to do. A refused ask loses nothing: the cleanup looks too. */
export async function planPoll(id: number, closesAt: Date): Promise<void> {
  try {
    await sendJob(baseUrl(), POLL_LIST, {id}, {at: new Date(closesAt.getTime() + 60_000), key: `poll-${id}-${closesAt.getTime()}`, label: 'Book the best time of a meeting poll'});
  } catch (error) {
    console.warn(`[polls] booking not planned: ${(error as Error).message}`.slice(0, 200));
  }
}

/** One `poll-booking` job. */
export async function runPollBooking(db: PrismaClient, data: unknown): Promise<void> {
  const id = (data as {id?: unknown} | null)?.id;
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) await bookBest(db, id);
}

/** From the cleanup: the ended polls whose job was refused or lost. */
export async function bookEndedPolls(db: PrismaClient): Promise<void> {
  // Tried for days: it says so on the poll, and staff choose.
  await db.$executeRaw`
    UPDATE "meeting_polls" SET "auto_told_at" = now() WHERE "auto_book" AND "booking_id" IS NULL AND "auto_told_at" IS NULL AND "closed_at" IS NULL
      AND "closes_at" <= now() - make_interval(days => ${GIVE_UP_DAYS}::int)`;
  const due = await db.$queryRaw<{id: number}[]>`
    SELECT "id" FROM "meeting_polls" WHERE "auto_book" AND "booking_id" IS NULL AND "auto_told_at" IS NULL AND "closed_at" IS NULL
      AND "closes_at" <= now() AND "closes_at" > now() - make_interval(days => ${GIVE_UP_DAYS}::int)
    ORDER BY "closes_at" LIMIT ${PER_RUN}`;
  for (const {id} of due) await bookBest(db, id).catch((error: Error) => console.warn(`[polls] poll ${id}: ${error.message}`.slice(0, 200)));
}

/**
 * Books the best time of a poll whose voting ended: the most people, then the earliest; one that isn't free makes way for the
 * next. Safe to repeat: nothing happens once it is booked, closed, or its maker was told that no time could be booked.
 */
export async function bookBest(db: PrismaClient, id: number): Promise<void> {
  const skip = new Set<number>();
  for (let changes = 0; ; ) {
    const poll = await findPoll(db, {id});
    if (!poll || !isDue(poll, stateOf(poll, await bookedOf(db, [poll])))) return;
    const best = rankOf(poll).find(t => !skip.has(t.id));
    if (!best) return tellMaker(db, poll);
    try {
      const {bookingId} = await bookPoll(db, poll, best.id, poll.createdById, skip);
      await audit(db, {actorUserId: null, action: 'poll_chosen', target: ['meeting_poll', id], meta: {bookingId, auto: true}});
      await kickEffects(null);
      return;
    } catch (error) {
      if (error instanceof Refused && error.reason !== 'busy') skip.add(best.id);
      // Their host can't take bookings: no other time will do either.
      else if (error instanceof Stop && error.code === 'not_bookable') return tellMaker(db, poll);
      // Staff did something in this moment, or its start came: looked at again.
      else if (error instanceof Stop && ++changes < 5) continue;
      else throw error;
    }
  }
}

/** An email to whoever made the poll, that opens it. Anything thrown is worth another try. */
async function writeMaker(db: PrismaClient, poll: PollRow, notice: {key: string; subject: string; text: string; ref: string}): Promise<void> {
  const maker = await db.user.findFirst({where: {id: poll.createdById, status: 'active'}, select: {email: true}});
  if (maker) {
    const [{email}] = (await withOwnerAddress(db, [maker])) as [{email: string}];
    try {
      await sendNotice({
        to: email,
        // A poll given more time can end again: that is news too.
        key: `${notice.key}-${poll.id}-${poll.closesAt?.getTime() ?? 'open'}`,
        subject: notice.subject,
        text: notice.text,
        // Opens this poll, also where Meeting polls is switched off meanwhile.
        path: `/dashboard/appointments?poll=${poll.id}`,
        button: 'See the poll',
        template: {ref: notice.ref, variables: {title: poll.appointment.title}},
      });
    } catch (error) {
      // Email isn't set up, or was refused: trying again won't help. Anything else: tried again.
      if (!(error instanceof DontRetry)) throw error;
    }
  }
}

/** Nothing could be booked: whoever made the poll hears it once, and it is theirs to decide. */
async function tellMaker(db: PrismaClient, poll: PollRow): Promise<void> {
  const chose = poll.votes.some(v => v.times.length);
  await writeMaker(db, poll, {
    key: 'poll-undecided',
    subject: 'No time was booked: {{title}}',
    text: `Voting ended for your meeting poll “{{title}}”, and no time was booked: ${chose ? 'none of the times people chose can be booked any more' : 'nobody chose a time'}.\n\nIt is yours to decide: open the poll to choose a time or to give people more days to answer.`,
    ref: `poll-undecided${chose ? '' : '-nobody'}`,
  });
  // Given more time in this moment: it isn't over, and books itself later.
  await db.meetingPoll.updateMany({where: {id: poll.id, autoToldAt: null, closesAt: poll.closesAt}, data: {autoToldAt: new Date()}});
}

/**
 * From the cleanup: polls that don't book themselves, whose voting ended or that are full. Whoever made one hears it once: a
 * time is theirs to choose. Not when every time has passed (nothing is left to choose), nor days later.
 */
export async function tellEndedPolls(db: PrismaClient): Promise<void> {
  const due = await db.$queryRaw<{id: number}[]>`
    SELECT p."id" FROM "meeting_polls" p
    WHERE NOT p."auto_book" AND p."booking_id" IS NULL AND p."closed_at" IS NULL AND p."ended_told_at" IS NULL
      AND EXISTS (SELECT 1 FROM "poll_times" t WHERE t."poll_id" = p."id" AND t."starts_at" > now())
      AND CASE WHEN p."closes_at" <= now() THEN p."closes_at" > now() - make_interval(days => ${GIVE_UP_DAYS}::int)
        ELSE p."max_answers" IS NOT NULL AND (SELECT count(*) FROM "poll_votes" v WHERE v."poll_id" = p."id") >= p."max_answers" END
    ORDER BY p."id" LIMIT ${PER_RUN}`;
  for (const {id} of due) await tellEnded(db, id).catch((error: Error) => console.warn(`[polls] poll ${id}: ${error.message}`.slice(0, 200)));
}

async function tellEnded(db: PrismaClient, id: number): Promise<void> {
  const poll = await findPoll(db, {id});
  if (!poll || poll.autoBook || poll.endedToldAt) return;
  const state = stateOf(poll, await bookedOf(db, [poll]));
  const full = state === 'open' && poll.maxAnswers !== null && poll.votes.length >= poll.maxAnswers;
  if (state !== 'over' && !full) return;
  const chose = poll.votes.some(v => v.times.length);
  const what = full ? 'is full: as many people answered as you asked for' : chose ? 'has ended: the last day to answer has passed' : 'has ended, and nobody chose a time';
  await writeMaker(db, poll, {
    key: full ? `poll-full-${poll.maxAnswers}` : 'poll-ended',
    subject: full ? 'Your poll is full, choose a time: {{title}}' : chose ? 'Voting ended, choose a time: {{title}}' : 'Voting ended, nobody chose a time: {{title}}',
    text: `Your meeting poll “{{title}}” ${what}.\n\n${chose ? 'Open the poll to choose the time. Everybody who answered then gets an email.' : 'Open the poll to give people more days to answer, or to close it.'}`,
    ref: `poll-${full ? 'full' : 'ended'}${chose ? '' : '-nobody'}`,
  });
  // Changed in this moment (more days, more people): it is told again when that ends.
  await db.meetingPoll.updateMany({where: {id, endedToldAt: null, closesAt: poll.closesAt, maxAnswers: poll.maxAnswers}, data: {endedToldAt: new Date()}});
}
