import {Prisma} from '../generated/prisma/client';
import {CODE_LENGTH, CODE_LETTERS, EVENT_LIMITS as L, type LostReason, seatsLeft, signUpState, type SignUpStatus} from '../lib/events';
import type {PrismaClient} from '../platform/db';
import {signedRef} from './signed-ref';

/**
 * Seats and tickets of an event (routes/events.ts, routes/event-admin.ts; FEATURE-LIST K16).
 *
 * A seat is a row of `event_signups`: HELD while somebody pays, for `L.holdMin` minutes, then CONFIRMED. Everything that takes or
 * frees one LOCKS THE EVENT'S ROW first, then counts, then writes: so of any number of people at once, over all its kinds of
 * ticket, no more get one than there are seats. Whoever locks takes the rows in this order: the event, the sign-up, the sale.
 *
 * `tell` on a sign-up is the email it is owed, written with the change itself and sent by src/server/event-notices.ts.
 */
type Tx = Prisma.TransactionClient;

export const ticketMessage = (id: number) => `event-ticket:${id}`;
/** Somebody's own page; null without the site's secret (a bare local run). */
export async function ticketPath(id: number): Promise<string | null> {
  const ref = await signedRef(id, ticketMessage(id));
  return ref && `/ticket/${ref}/`;
}

/** Thrown inside a transaction: it is rolled back, and this is the answer. */
export class EventStop extends Error {
  constructor(readonly code: string, message: string, readonly status: 404 | 409 | 410 | 422 = 409, readonly fields: Record<string, string> | null = null, readonly extra: Record<string, unknown> | null = null) {
    super(message);
  }
}

/** Letters and digits nobody can guess, each as likely as the other. */
export function newCode(): string {
  let code = '';
  const most = 256 - (256 % CODE_LETTERS.length);
  while (code.length < CODE_LENGTH) for (const byte of crypto.getRandomValues(new Uint8Array(16))) if (byte < most && code.length < CODE_LENGTH) code += CODE_LETTERS[byte % CODE_LETTERS.length];
  return code;
}

type EventLock = {id: number; status: string; starts_at: Date; ends_at: Date; opens_at: Date | null; closes_at: Date | null; seats: number | null};

/** The event, locked: everybody after this one waits. */
export async function lockEvent(tx: Tx, id: number): Promise<EventLock | null> {
  const [event] = await tx.$queryRaw<EventLock[]>`
    SELECT "id", "status", "starts_at", "ends_at", "opens_at", "closes_at", "seats" FROM "events" WHERE "id" = ${id} FOR UPDATE`;
  return event ?? null;
}

/** A seat that is somebody's now: theirs, or kept while they pay. */
export const TAKEN = Prisma.sql`("status" = 'CONFIRMED' OR ("status" = 'HELD' AND "hold_expires_at" > now()))`;

/** A sign-up that keeps its kind of ticket as it is: it takes a seat, there is a payment for it, or an email about it is still due. */
export const BINDS = Prisma.sql`(${TAKEN} OR "tell" IS NOT NULL OR EXISTS (SELECT 1 FROM "sales" p WHERE p."event_signup_id" = "event_signups"."id"))`;

/** Seats taken of each kind. Exact only behind `lockEvent`. `but`: one sign-up left out. */
export async function takenSeats(db: Pick<PrismaClient, '$queryRaw'>, eventId: number, but = 0): Promise<{all: number; of: (kindId: number) => number}> {
  const rows = await db.$queryRaw<{kind_id: number; n: number}[]>`
    SELECT "kind_id", sum("quantity")::int AS n FROM "event_signups" WHERE "event_id" = ${eventId} AND "id" <> ${but} AND ${TAKEN} GROUP BY "kind_id"`;
  const map = new Map(rows.map(r => [r.kind_id, r.n]));
  return {all: rows.reduce((sum, r) => sum + r.n, 0), of: id => map.get(id) ?? 0};
}

const CLOSED: Record<Exclude<ReturnType<typeof signUpState>, 'open'>, string> = {
  soon: 'Sign-up isn’t open yet.',
  closed: 'Sign-up is closed.',
  over: 'This event is over.',
  cancelled: 'This event was cancelled.',
};

export interface NewSignUp {
  eventId: number;
  kindId: number;
  quantity: number;
  name: string;
  /** Null: the site owner's account, while no address is saved for them (owner-address.ts). */
  email: string | null;
  userId: number | null;
}

/** Takes the seats, or throws an `EventStop`. Free: theirs at once. Paid: kept until `heldUntil`. */
export async function takeSeats(tx: Tx, input: NewSignUp): Promise<{id: number; paid: boolean; heldUntil: string | null}> {
  const event = await lockEvent(tx, input.eventId);
  if (!event || event.status === 'DRAFT') throw new EventStop('not_found', 'No such event.', 404);
  const state = signUpState({status: event.status, startsAt: event.starts_at, endsAt: event.ends_at, opensAt: event.opens_at, closesAt: event.closes_at});
  if (state !== 'open') throw new EventStop(`sign_up_${state}`, CLOSED[state], state === 'soon' ? 409 : 410);
  const kind = await tx.eventTicketKind.findFirst({where: {id: input.kindId, eventId: event.id}});
  if (!kind) throw new EventStop('invalid_input', 'These tickets changed. Reload the page and choose again.', 422, {kindId: 'Choose a ticket.'});
  const own = await tx.$queryRaw<{status: string; n: number}[]>`
    SELECT "status", sum("quantity")::int AS n FROM "event_signups" WHERE "event_id" = ${event.id} AND "kind_id" = ${kind.id} AND ("email" = ${input.email} OR "user_id" = ${input.userId}::int) AND ${TAKEN} GROUP BY "status"`;
  const mine = own.reduce((sum, r) => sum + r.n, 0);
  if (mine + input.quantity > kind.maxPerPerson) {
    const whose = input.userId ? 'You have' : 'This address has';
    if (input.quantity > kind.maxPerPerson) throw new EventStop('invalid_input', `At most ${kind.maxPerPerson} for one person.`, 422, {quantity: `Choose at most ${kind.maxPerPerson}.`});
    if (own.some(r => r.status === 'HELD')) throw new EventStop('already_started', `${whose} tickets waiting to be paid. If they aren’t paid, they are let go within ${L.holdMin} minutes, and you can try again.`);
    throw new EventStop('already_signed_up', kind.maxPerPerson === 1 ? `${whose} a ticket already. If you can’t find it, contact us.` : `${whose} ${mine} already, and one person can have ${kind.maxPerPerson}.`);
  }
  const taken = await takenSeats(tx, event.id);
  const left = seatsLeft({seats: event.seats, taken: taken.all}, {seats: kind.seats, taken: taken.of(kind.id)});
  if (left !== null && left < input.quantity) {
    throw new EventStop(left ? 'few_left' : 'sold_out', left ? `Only ${left} left. Choose fewer.` : 'Somebody was faster: there are no seats left for this ticket.');
  }
  const paid = kind.priceKey !== null;
  const heldUntil = paid ? new Date(Date.now() + L.holdMin * 60_000) : null;
  const row = await tx.eventSignup.create({
    data: {
      eventId: event.id, kindId: kind.id, userId: input.userId, name: input.name, email: input.email, quantity: input.quantity, code: newCode(),
      status: paid ? 'HELD' : 'CONFIRMED', holdExpiresAt: heldUntil, ...(paid ? {} : {tell: 'confirmed', tellAt: new Date()}),
    },
    select: {id: true},
  });
  return {id: row.id, paid, heldUntil: heldUntil?.toISOString() ?? null};
}

export type SignUpLock = {id: number; event_id: number; kind_id: number; quantity: number; status: SignUpStatus; hold_expires_at: Date | null; cancel_reason: LostReason | null; erased_at: Date | null; email: string | null};

/** The event's row, then the sign-up's. */
export async function lockSignUp(tx: Tx, id: number): Promise<{event: EventLock; signUp: SignUpLock} | null> {
  const found = await tx.eventSignup.findUnique({where: {id}, select: {eventId: true}});
  const event = found && (await lockEvent(tx, found.eventId));
  if (!event) return null;
  const [signUp] = await tx.$queryRaw<SignUpLock[]>`
    SELECT "id", "event_id", "kind_id", "quantity", "status", "hold_expires_at", "cancel_reason", "erased_at", "email" FROM "event_signups" WHERE "id" = ${id} FOR UPDATE`;
  return signUp ? {event, signUp} : null;
}

/**
 * A payment for these seats came through (sales.ts, behind `lockSignUp`). True: they can't have them, and the money is owed back:
 * the hold ran out and somebody else has the seats, the event is off or over, staff called it off, or they were paid already.
 */
export async function paySeats(tx: Tx, {event, signUp}: NonNullable<Awaited<ReturnType<typeof lockSignUp>>>): Promise<boolean> {
  if (signUp.status === 'CONFIRMED') return true;
  const called = signUp.status === 'CANCELLED' && (signUp.cancel_reason === 'staff' || signUp.cancel_reason === 'event');
  let fits = false;
  if (!called && !signUp.erased_at && event.status === 'LIVE' && event.ends_at > new Date()) {
    const [kind, taken] = [await tx.eventTicketKind.findUnique({where: {id: signUp.kind_id}, select: {seats: true}}), await takenSeats(tx, event.id, signUp.id)];
    const left = seatsLeft({seats: event.seats, taken: taken.all}, {seats: kind?.seats ?? null, taken: taken.of(signUp.kind_id)});
    fits = left === null || left >= signUp.quantity;
  }
  const now = new Date();
  await tx.eventSignup.update({
    where: {id: signUp.id},
    data: fits
      ? {status: 'CONFIRMED', holdExpiresAt: null, cancelReason: null, cancelledAt: null, tell: 'confirmed', tellAt: now}
      : {status: 'CANCELLED', holdExpiresAt: null, cancelReason: called ? signUp.cancel_reason : 'full', cancelledAt: now, ...(signUp.erased_at ? {} : {tell: 'refund', tellAt: now})},
    select: {id: true},
  });
  return !fits;
}

/** Their seats are free again. What they paid is owed back. `tell`: they hear of it (only somebody whose ticket it was). */
export async function dropSignUp(tx: Tx, signUp: SignUpLock, reason: 'staff' | 'left' | 'refunded'): Promise<{owed: number}> {
  const now = new Date();
  const heard = reason !== 'left' && signUp.status === 'CONFIRMED' && !signUp.erased_at;
  await tx.eventSignup.update({
    where: {id: signUp.id},
    data: {status: 'CANCELLED', holdExpiresAt: null, cancelReason: reason, cancelledAt: now, tell: heard ? 'cancelled' : null, tellAt: heard ? now : null},
    select: {id: true},
  });
  const {count} = await tx.sale.updateMany({where: {eventSignupId: signUp.id, status: 'PAID', needsRefund: false}, data: {needsRefund: true}});
  return {owed: count};
}

/** Holds nobody paid in time: written down as let go. Their seats were free from the minute they ran out. */
export async function expireHolds(db: Pick<PrismaClient, '$executeRaw'>): Promise<number> {
  return db.$executeRaw`
    UPDATE "event_signups" SET "status" = 'CANCELLED', "cancel_reason" = 'expired', "cancelled_at" = now(), "hold_expires_at" = NULL, "updated_at" = now()
    WHERE "id" IN (SELECT "id" FROM "event_signups" WHERE "status" = 'HELD' AND "hold_expires_at" <= now() ORDER BY "hold_expires_at" LIMIT 500 FOR UPDATE SKIP LOCKED)`;
}
