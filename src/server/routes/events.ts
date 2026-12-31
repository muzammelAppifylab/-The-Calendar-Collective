import {type Context, Hono} from 'hono';
import {validator} from 'hono/validator';

import {buildIcs} from '../../domain/ics';
import {EVENT_LIMITS as L, type TicketPage} from '../../lib/events';
import {normalizeEmail} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {background} from '../../platform/auth/kit';
import type {PrismaClient} from '../../platform/db';
import {problem, withDb, withViewer} from '../../platform/guards';
import {IdempotencyConflict, idempotencyKeyOf, idempotent} from '../../platform/idempotency';
import {meetingLink} from '../../platform/meetings';
import {isBlocked} from '../blocked';
import {siteLink} from '../booking-notices';
import {answerIn, answerWith, bookingLanguage, localeOf} from '../client-language';
import {refuseDemo} from '../demo-guard';
import {emailsGoOut} from '../email-status';
import {canLeave, eventPage, loadTicket, publicEvents, type Ticket, ticketPage} from '../event-store';
import {kickTicketEmails, sendTicketsTo} from '../event-notices';
import {dropSignUp, EventStop, lockSignUp, takeSeats, ticketMessage, ticketPath} from '../events';
import {ownerAddress} from '../owner-address';
import {checkoutParam, confirmOpenSales, confirmSale, openSale, takeSale, wayToPay} from '../sale-checkout';
import {refHolds, refId} from '../signed-ref';
import {loadBookingSettings} from './booking-settings';
import {idOf, invalid, overLimit, tooMany} from './bookings';
import {gatewayBody} from './pay-links';

/**
 * Events, for who comes (docs/API.md; seats: src/server/events.ts; staff: routes/event-admin.ts).
 *
 *   GET  /site-api/events                             the public ones that aren't over
 *   GET  /site-api/events/by-slug/:slug               one: its programme, tickets, whether sign-up is open
 *   POST /site-api/events/by-slug/:slug/sign-up       {kindId, quantity, name?, email?} + Idempotency-Key → 201 {path, pay, heldUntil}
 *
 * With the link of somebody's own ticket (`/ticket/<ref>/`):
 *   GET  /site-api/events/by-link/:ref?checkout=      the ticket, and what became of the payment this browser came back from
 *   GET  /site-api/events/by-link/:ref/status?checkout=
 *   POST /site-api/events/by-link/:ref/checkout       {gateway?}: pays for seats that are kept
 *   POST /site-api/events/by-link/:ref/join           {seat?}: a fresh link into the site's own room, once it is open
 *   POST /site-api/events/by-link/:ref/leave          gives them back: unpaid seats, or a free ticket before the start
 *   GET  /site-api/events/by-link/:ref/event.ics
 */
const noEvent = (c: Context) => c.json(problem('not_found', answerIn(c)('err.event.none')), 404);
const noTicket = (c: Context) => c.json(problem('not_found', answerIn(c)('err.event.ticket')), 404);

const signUpBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const kindId = typeof v.kindId === 'number' ? idOf(v.kindId) : null;
  if (!kindId) return c.json(invalid({kindId: answerIn(c)('err.event.choose')}), 422);
  const {quantity} = v;
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > L.perPerson) return c.json(invalid({quantity: answerIn(c)('err.event.many')}), 422);
  return {kindId, quantity, name: typeof v.name === 'string' ? v.name.trim().replace(/\s+/g, ' ') : '', email: normalizeEmail(v.email)};
});
const seatBody = validator('json', value => {
  const seat = (value as {seat?: unknown} | null)?.seat;
  return {seat: typeof seat === 'number' && Number.isInteger(seat) && seat >= 1 && seat <= L.perPerson ? seat : 1};
});

export const eventStopped = (c: Context, e: EventStop) => c.json({...problem(e.code, e.message), ...(e.fields ? {fields: e.fields} : {}), ...(e.extra ?? {})}, e.status);

/** The ticket a link is for, or null: the link is checked before the database is asked anything. */
async function ticketOf(db: PrismaClient, ref: string): Promise<Ticket | null> {
  const id = refId(ref);
  return id && (await refHolds(ref, ticketMessage(id))) ? loadTicket(db, id) : null;
}

/** The viewer's own payment of this ticket; `ask`: asked about where the money is. */
async function paymentOf(c: Context, db: PrismaClient, signUpId: number, checkoutId: string | null, ask: boolean): Promise<TicketPage['payment']> {
  if (!checkoutId || !(await db.sale.findFirst({where: {checkoutId, eventSignupId: signUpId}, select: {id: true}}))) return null;
  if (ask) await confirmSale(c, db, checkoutId);
  const sale = await db.sale.findFirst({where: {checkoutId, eventSignupId: signUpId}, select: {status: true, amountMinor: true, currency: true}});
  return sale && {status: sale.status.toLowerCase() as 'open', amount: {amountMinor: sale.amountMinor, currency: sale.currency}};
}

export const eventRoutes = new Hono()
  .get('/', withDb, async c => c.json({events: await publicEvents(c.var.db)}))

  .get('/by-slug/:slug', withDb, async c => {
    const db = c.var.db;
    const slug = c.req.param('slug');
    const [settings, emails] = await Promise.all([loadBookingSettings(db), emailsGoOut(db)]);
    const guests = {free: settings.guestBookingEnabled, paid: settings.guestBookingEnabled && settings.guestPayEnabled};
    const event = /^[a-z0-9-]{1,100}$/.test(slug) ? await eventPage(db, slug, c.req.url, guests, emails) : null;
    c.header('Cache-Control', 'no-store');
    return event ? c.json({event}) : noEvent(c);
  })

  .post('/by-slug/:slug/sign-up', signUpBody, withViewer, refuseDemo, withDb, async c => {
    const db = c.var.db;
    const {viewer} = c.var;
    c.header('Cache-Control', 'private, no-store');
    const input = c.req.valid('json');
    const t = answerIn(c);
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each sign-up.'), 400);
    if (viewer.state === 'returning') return c.json(problem('token_expired', 'Your session needs refreshing.'), 401);
    const signedIn = viewer.state === 'user' && viewer.id !== null;
    // The site owner's account has no address: theirs is the one in Booking settings, and without one they get no email.
    const email = signedIn ? normalizeEmail(viewer.email || (await ownerAddress(db))) : input.email;
    const [over, event, settings, emails] = await Promise.all([
      // As a booking: an account's own, a visitor's by where they are, and by the address they typed (it gets an email).
      signedIn ? overLimit(c, db, {kind: 'book', account: viewer.id!}) : overLimit(c, db, {kind: 'book'}, ...(email ? [{kind: 'guestEmail' as const, key: email}] : [])),
      db.event.findFirst({where: {slug: c.req.param('slug'), status: {not: 'DRAFT'}}, select: {id: true, kinds: {select: {id: true, priceKey: true}}}}),
      loadBookingSettings(db),
      signedIn ? false : emailsGoOut(db),
    ]);
    if (over) return tooMany(c);
    if (!event) return noEvent(c);
    const kind = event.kinds.find(k => k.id === input.kindId);
    if (!kind) return c.json(invalid({kindId: t('err.event.changed')}), 422);
    // The same rule as for a booking: without an account only where the owner allows it.
    if (!signedIn && !(settings.guestBookingEnabled && (kind.priceKey === null || settings.guestPayEnabled))) {
      return c.json(problem('sign_in_required', t('err.event.signIn')), 401);
    }
    const name = signedIn && !input.name ? (viewer.name || 'Guest').slice(0, L.name) : input.name;
    const fields: Record<string, string> = {};
    if (!name || name.length > L.name) fields.name = t('form.name');
    if (!signedIn && !email) fields.email = t('form.anyEmail');
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    if (await isBlocked(db, email)) return c.json(problem('not_allowed', t('err.event.blocked')), 403);
    // Nothing is kept for somebody who couldn't pay for it (which way they pay is chosen on the next step).
    if (kind.priceKey) {
      const way = await wayToPay(c, db, kind.priceKey, 'any', input.quantity);
      if (way instanceof Response) return way;
    }
    // As for a booking (`check` in routes/bookings.ts): the page doesn't say whether a typed address had a ticket; its own mailbox does.
    const check = !signedIn && kind.priceKey === null && emails;
    const attempt = {scope: `event:${event.id}:${signedIn ? viewer.id : (await sha256Hex(email!)).slice(0, 40)}`, key, request: {kindId: kind.id, quantity: input.quantity, name}};
    try {
      const {value, replayed} = await idempotent(
        db,
        attempt,
        tx => takeSeats(tx, {eventId: event.id, kindId: kind.id, quantity: input.quantity, name, email, userId: signedIn ? viewer.id! : null, locale: localeOf(c, settings)}, t)
      ).catch((error: unknown) => {
        if (!check || !(error instanceof EventStop) || error.code !== 'already_signed_up') throw error;
        if (error.instead) throw error.instead;
        return idempotent(db, attempt, async () => ({id: 0, paid: false, heldUntil: null}));
      });
      if (!value.paid && !replayed) background(c, value.id ? kickTicketEmails(value.id) : sendTicketsTo(db, event.id, kind.id, email!));
      if (check) return c.json({path: null, pay: false, heldUntil: null, check: true}, 201);
      return c.json({path: await ticketPath(value.id), pay: value.paid, heldUntil: value.heldUntil}, 201);
    } catch (error) {
      if (error instanceof EventStop) return eventStopped(c, error);
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', t('err.sale.reload')), 409);
      throw error;
    }
  })

  /* ------------------------------- a ticket's own link ------------------------------- */

  .get('/by-link/:ref', withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const ref = c.req.param('ref');
    const first = await ticketOf(db, ref);
    if (!first) return noTicket(c);
    const payment = await paymentOf(c, db, first.id, checkoutParam(c.req.query('checkout')), true);
    // Read again after a payment was recorded just now.
    const ticket = payment ? ((await loadTicket(db, first.id)) ?? first) : first;
    return c.json(await ticketPage(db, ticket, c.req.url, payment));
  })

  .get('/by-link/:ref/status', withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const ticket = await ticketOf(db, c.req.param('ref'));
    const payment = ticket && (await paymentOf(c, db, ticket.id, checkoutParam(c.req.query('checkout')), false));
    return payment ? c.json({status: payment.status}) : noTicket(c);
  })

  .post('/by-link/:ref/checkout', gatewayBody, withViewer, refuseDemo, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const ref = c.req.param('ref');
    const ticket = await ticketOf(db, ref);
    if (!ticket) return noTicket(c);
    const t = answerIn(c);
    const target = {eventSignupId: ticket.id, userId: ticket.userId};
    const paid = () => c.json(problem('already_paid', t('err.event.paid')), 409);
    // Paid in another window a moment ago, and not told yet.
    if (ticket.status === 'CONFIRMED' || (ticket.kind.priceKey && (await confirmOpenSales(c, db, target)))) return paid();
    if (!ticket.kind.priceKey) return c.json(problem('not_allowed', t('err.event.free')), 409);
    const way = await wayToPay(c, db, ticket.kind.priceKey, c.req.valid('json').gateway, ticket.quantity);
    if (way instanceof Response) return way;
    try {
      // On the locked sign-up: two clicks, or two windows, get the same checkout.
      const saleId = await db.$transaction(async tx => {
        const locked = await lockSignUp(tx, ticket.id);
        if (locked?.signUp.status === 'CONFIRMED') throw new EventStop('already_paid', t('err.event.paid'));
        if (locked?.event.status !== 'LIVE' || locked.signUp.status !== 'HELD' || locked.signUp.hold_expires_at! <= new Date()) throw new EventStop('let_go', t('err.event.letGo'), 410);
        return takeSale(tx, target, way, {title: ticket.event.title, email: ticket.email});
      });
      const {viewer} = c.var;
      const buyer = viewer.id && viewer.id === ticket.userId ? {id: viewer.id, name: viewer.name, email: viewer.email} : null;
      return await openSale(c, db, saleId, way, {returnPath: `/ticket/${ref}/`, buyer, email: ticket.email});
    } catch (error) {
      if (error instanceof EventStop) return eventStopped(c, error);
      throw error;
    }
  })

  .post('/by-link/:ref/join', seatBody, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const ticket = await ticketOf(db, c.req.param('ref'));
    if (!ticket) return noTicket(c);
    const t = answerIn(c);
    const e = ticket.event;
    if (ticket.status !== 'CONFIRMED' || e.status !== 'LIVE' || e.placeKind !== 'ROOM') return c.json(problem('not_allowed', t('err.event.noRoom')), 403);
    const early = () => c.json(problem('not_open', t('err.event.early')), 409);
    if (e.endsAt <= new Date()) return c.json(problem('meeting_over', t('err.event.over')), 410);
    if (!e.meetingId) return early();
    // Each ticket is one person in the room: the same one, however often they come back.
    const seat = Math.min(c.req.valid('json').seat, ticket.quantity);
    const link = await meetingLink(c.req.url, e.meetingId, {id: `ticket-${ticket.id}-${seat}`, name: seat > 1 ? `${ticket.name} (${seat})` : ticket.name}, 'attendee').catch(() => null);
    if (link?.ok) return c.json({url: link.data.url});
    if (link?.code === 'E_MEETING_NOT_LIVE') return early();
    // Ended by the host, or its minutes ran out, while the event still goes on: they can open another one.
    if (link?.code === 'E_MEETING_OVER') return c.json(problem('room_closed', (await answerWith(c, () => loadBookingSettings(db)))('err.event.roomClosed')), 409);
    // Visitors never hear about packages or minutes.
    return c.json(problem('meetings_unavailable', t('err.event.roomDown')), 503);
  })

  .post('/by-link/:ref/leave', withViewer, refuseDemo, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const ticket = await ticketOf(db, c.req.param('ref'));
    if (!ticket) return noTicket(c);
    const done = await db.$transaction(async tx => {
      const locked = await lockSignUp(tx, ticket.id);
      if (!locked) return false;
      const {signUp, event} = locked;
      // Pressed twice: the same answer.
      if (signUp.status === 'CANCELLED') return true;
      if (!canLeave({...ticket, status: signUp.status, holdExpiresAt: signUp.hold_expires_at, event: {...ticket.event, status: event.status, startsAt: event.starts_at}})) return false;
      await dropSignUp(tx, signUp, 'left');
      return true;
    });
    return done ? c.json({ok: true}) : c.json(problem('not_allowed', answerIn(c)('err.event.cantLeave')), 409);
  })

  .get('/by-link/:ref/event.ics', withDb, async c => {
    const ticket = await ticketOf(c.var.db, c.req.param('ref'));
    if (!ticket || (ticket.status !== 'CONFIRMED' && !['event', 'staff', 'refunded'].includes(ticket.cancelReason ?? ''))) return noTicket(c);
    const e = ticket.event;
    const {t} = bookingLanguage(ticket.locale, await loadBookingSettings(c.var.db));
    const page = siteLink(`/ticket/${c.req.param('ref')}/`);
    const file = buildIcs({
      uid: `event-${e.id}-${ticket.id}@${new URL(page).host.toLowerCase()}`,
      title: e.title,
      description: t('mail.ticket.file', {link: page}),
      startAt: e.startsAt,
      endAt: e.endsAt,
      timezone: e.timezone,
      location: e.placeKind === 'ADDRESS' ? e.placeValue : null,
      url: page,
      method: ticket.status === 'CONFIRMED' ? 'PUBLISH' : 'CANCEL',
      sequence: e.version + (ticket.status === 'CONFIRMED' ? 0 : 1),
      now: new Date(),
    });
    return c.body(file, 200, {'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="event.ics"', 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex'});
  });
