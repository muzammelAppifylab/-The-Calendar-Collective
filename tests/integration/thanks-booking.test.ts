import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import '../../src/server/background';
import {type PaidBooking, paidWhen, paidWhere, paymentState} from '../../src/lib/paid-booking';
import type {Prisma} from '../../src/generated/prisma/client';
import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, resetDatabase, signedIn, userId} from './support/harness';

/**
 * The booking behind a payment, for the thanks pages (`GET /site-api/checkout/:id`,
 * `GET /site-api/provider-checkout/:id`): its own signed-in buyer sees it; anyone else holding the payment's
 * address sees the payment's status only, exactly as for a payment that was for no booking.
 */

describe('what the thanks pages say', () => {
  const at = (status: PaidBooking['status'], cancelReason: string | null = null) => ({status, cancelReason});

  it('"booked" needs a paid payment AND a confirmed booking', () => {
    expect(paymentState({status: 'paid'}, at('CONFIRMED'))).toBe('booked');
    expect(paymentState({status: 'paid'}, at('PENDING_PAYMENT'))).toBe('waiting');
    expect(paymentState({status: 'open'}, at('PENDING_PAYMENT'))).toBe('waiting');
    expect(paymentState({status: 'paid'}, at('CANCELLED', 'paid_slot_taken'))).toBe('slot_taken');
    expect(paymentState({status: 'paid'}, at('CANCELLED', 'invitee'))).toBe('cancelled');
    expect(paymentState({status: 'refunded'}, at('CONFIRMED'))).toBe('refunded');
    expect(paymentState({status: 'expired'}, null)).toBe('failed');
    expect(paymentState({status: 'paid'}, null)).toBe('paid');
    expect(paymentState(null, null)).toBe('missing');
  });

  it("shows the time in the booking's own time zone, and where in words", () => {
    const when = paidWhen({startsAt: '2026-12-24T23:30:00.000Z', endsAt: '2026-12-25T00:15:00.000Z', timezone: 'Asia/Dhaka'});
    expect(when).toEqual({date: 'Friday 25 December 2026', time: '5:30 AM – 6:15 AM', zone: 'Asia/Dhaka'});
    expect(paidWhere({kind: 'IN_PERSON', value: '1 High Street'})).toBe('1 High Street');
    expect(paidWhere({kind: 'PHONE_INVITEE', value: '•••• 0000'})).toBe('Phone call: the host calls you on •••• 0000');
    expect(paidWhere({kind: 'PLATFORM_MEETING', value: null})).toMatch(/^Online/);
  });
});

describe.skipIf(!DATABASE_URL)('the booking behind a payment (integration, real Postgres)', () => {
  const CHECKOUT = 'pcs_thanksbooking1';
  const start = new Date(Math.ceil(Date.now() / 3600_000) * 3600_000 + 3 * 86_400_000);
  let buyer: Browser;
  let other: Browser;
  let buyerId: number;
  let appointmentId: number;
  /** What the payments platform says about CHECKOUT. */
  let platform: {status: string; price: string; subscription: unknown};

  const book = (over: Partial<Prisma.BookingUncheckedCreateInput> = {}) =>
    db.booking.create({
      data: {
        appointmentId,
        startsAt: start,
        endsAt: new Date(start.getTime() + 45 * 60_000),
        userId: buyerId,
        status: 'PENDING_PAYMENT',
        timezone: 'Asia/Dhaka',
        priceKey: 'consult-50',
        checkoutId: CHECKOUT,
        holdExpiresAt: new Date(Date.now() + 1800_000),
        locationKind: 'LINK',
        locationValue: 'https://meet.example.test/room',
        ...over,
      },
      select: {id: true},
    });
  const thanks = (who: Browser) => who.get(`/site-api/checkout/${CHECKOUT}`);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(async () => {
    await resetDatabase();
    buyer = await signedIn(app, 'buyer@example.test', undefined, '203.0.113.1');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.2');
    buyerId = await userId('buyer@example.test');
    appointmentId = (
      await db.appointment.create({
        data: {slug: 'consultation', title: 'Consultation', tag: 6, durationMin: 45, status: 'LIVE', hostId: await userId('other@example.test'), createdBy: buyerId},
        select: {id: true},
      })
    ).id;
    platform = {status: 'paid', price: 'consult-50', subscription: null};
    // The harness fakes the platform's emails and meetings; this adds the one payments read.
    const inner = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes(CHECKOUT)) return inner(input, init);
      return Response.json({
        data: {id: CHECKOUT, mode: 'test', quantity: 1, email: 'buyer@example.test', amountCents: 5000, currency: 'USD', paidAt: null, metadata: {}, customerRef: String(buyerId), ...platform},
      });
    });
  });

  it('the buyer sees the booking the payment confirmed; everyone else only that it was paid', async () => {
    const {id} = await book();
    const mine = await thanks(buyer);
    expect(mine.status).toBe(200);
    expect(mine.headers.get('cache-control')).toBe('private, no-store');
    expect(mine.json.checkout).toMatchObject({id: CHECKOUT, status: 'paid'});
    expect(mine.json.booking).toMatchObject({
      status: 'CONFIRMED',
      startsAt: start.toISOString(),
      timezone: 'Asia/Dhaka',
      appointment: {title: 'Consultation', slug: 'consultation', tag: 6, bookAgain: true, changes: true},
      location: {kind: 'LINK', value: 'https://meet.example.test/room'},
    });
    const google = new URL((mine.json.booking as PaidBooking).googleUrl!);
    expect(google.origin).toBe('https://calendar.google.com');
    expect(google.searchParams.get('ctz')).toBe('Asia/Dhaka');
    expect((await db.booking.findUniqueOrThrow({where: {id}, select: {status: true}})).status).toBe('CONFIRMED');

    for (const someone of [other, new Browser(app, '192.0.2.70')]) {
      const theirs = await thanks(someone);
      expect(theirs.status).toBe(200);
      expect(theirs.json).toEqual({checkout: mine.json.checkout, booking: null, item: null});
      expect(JSON.stringify(theirs.json)).not.toMatch(/Consultation|meet\.example/);
    }
  });

  it('still waiting: the held time, with no joining link and no calendar link', async () => {
    platform.status = 'open';
    await book();
    expect((await thanks(buyer)).json.booking).toMatchObject({status: 'PENDING_PAYMENT', location: {kind: 'LINK', value: null}, googleUrl: null});
  });

  it('left without paying: their own list leads back to the checkout, only while the time is kept', async () => {
    const {id} = await book();
    const mine = async (who = buyer) => (await who.get('/site-api/bookings/mine?when=upcoming')).json.items as {id: number; payPath: string | null}[];
    expect(await mine()).toMatchObject([{id, payPath: `/checkout/?id=${CHECKOUT}`}]);
    expect(await mine(other)).toEqual([]);
    // Ran out, paid, or paid with the owner's own account (no page of ours to go back to): nothing to press.
    for (const data of [{holdExpiresAt: new Date(Date.now() - 1000)}, {holdExpiresAt: new Date(Date.now() + 1800_000), checkoutId: null}, {status: 'CONFIRMED' as const, checkoutId: CHECKOUT, holdExpiresAt: null}]) {
      await db.booking.update({where: {id}, data});
      expect(await mine()).toMatchObject([{id, payPath: null}]);
    }
  });

  it('paid after the time was taken: says so, with the refund owed', async () => {
    await book({status: 'CANCELLED', cancelReason: 'paid_slot_taken', needsRefund: true, cancelledAt: new Date(), holdExpiresAt: null});
    const res = await thanks(buyer);
    expect(res.json.booking).toMatchObject({status: 'CANCELLED', cancelReason: 'paid_slot_taken', needsRefund: true, googleUrl: null});
    expect(paymentState(res.json.checkout as {status: string}, res.json.booking as PaidBooking)).toBe('slot_taken');
  });

  it('a payment that was for no booking (a membership) answers as before, with a null booking', async () => {
    platform.price = 'club-monthly';
    const res = await thanks(buyer);
    expect(res.json).toMatchObject({checkout: {id: CHECKOUT, status: 'paid'}, booking: null, item: null});
  });

  it("the owner's own provider: the buyer gets the same booking, another account a 404, a guest a 401", async () => {
    const {id} = await book({status: 'CONFIRMED', holdExpiresAt: null, checkoutId: null});
    const price = await db.providerPrice.create({data: {key: 'consult-50', name: 'Consultation', provider: 'stripe', mode: 'test', providerPriceId: 'price_test1', amountMinor: 5000, currency: 'USD'}, select: {id: true}});
    const row = await db.providerCheckout.create({
      data: {bookingId: id, userId: buyerId, priceId: price.id, provider: 'stripe', mode: 'test', status: 'paid', paidAt: new Date()},
      select: {id: true},
    });
    const path = `/site-api/provider-checkout/${row.id}`;
    expect((await buyer.get(path)).json).toMatchObject({
      checkout: {status: 'paid', amountCents: 5000},
      booking: {status: 'CONFIRMED', timezone: 'Asia/Dhaka', appointment: {title: 'Consultation'}, googleUrl: expect.stringContaining('calendar.google.com')},
    });
    expect((await other.get(path)).status).toBe(404);
    expect((await new Browser(app, '192.0.2.71').get(path)).status).toBe(401);
  });
});
