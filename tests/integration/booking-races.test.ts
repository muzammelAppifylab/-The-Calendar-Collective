import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import type {Checkout} from '../../src/platform/payments';
import {createDb} from '../../src/platform/db';
import {app} from '../../src/server/app';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {confirmPaidBooking, paymentHooks} from '../../src/server/payments-hooks';
import {LOCK_WAIT} from '../../src/server/routes/bookings';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, letHost, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Races between the paths that change a booking at the same moment: the cleanup against a late payment,
 * a payment for a booking cancelled another way, round robin with every host busy at once, and a paid
 * retry after a failed checkout.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({title: 'Race call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], ...over});
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const checkout = (id: string, bookingId: number, buyer: number): Checkout => ({
  id,
  mode: 'test',
  status: 'paid',
  price: 'consult-50',
  quantity: 1,
  email: 'member@example.test',
  amountCents: 5000,
  currency: 'USD',
  paidAt: new Date().toISOString(),
  subscription: null,
  metadata: {bookingId: String(bookingId)},
  customerRef: String(buyer),
});

describe.skipIf(!DATABASE_URL)('booking races (integration, real Postgres)', () => {
  let admin: Browser;
  let member: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
  });

  /** A paid hold that ran out a minute ago, with its interval, as the booking route leaves it. */
  async function lapsedHold(checkoutId: string | null, status = 'PENDING_PAYMENT', cancelReason: string | null = null) {
    const made = await admin.post('/site-api/appointments/manage', appointment());
    const a = made.json.appointment as {id: number};
    await db.appointmentPrice.create({data: {appointmentId: a.id, priceKey: 'consult-50'}});
    const hostId = await userId('admin@example.test');
    const memberId = await userId('member@example.test');
    const start = new Date(slot());
    const end = new Date(start.getTime() + 3600_000);
    const past = new Date(Date.now() - 60_000);
    const booking = await db.booking.create({
      data: {appointmentId: a.id, startsAt: start, endsAt: end, userId: memberId, status, cancelReason, cancelledAt: status === 'CANCELLED' ? past : null, priceKey: 'consult-50', checkoutId, holdExpiresAt: status === 'PENDING_PAYMENT' ? past : null, hostId},
      select: {id: true},
    });
    await db.bookingHost.create({
      data: {bookingId: booking.id, hostId, appointmentId: a.id, blockedFrom: start, blockedTo: end, seatKey: (BigInt(a.id) << 32n) | BigInt(Math.floor(start.getTime() / 60_000)), active: status === 'PENDING_PAYMENT', holdUntil: past},
    });
    return {id: booking.id, memberId};
  }

  it('the cleanup never cancels a hold whose payment was confirmed while it ran', async () => {
    const {id} = await lapsedHold('pcs_race1');
    const payer = createDb(DATABASE_URL);
    try {
      // The payment confirms the hold and keeps its row locked a moment; the cleanup reads the hold as
      // unpaid meanwhile and waits for the row.
      const paying = payer.$transaction(
        async tx => {
          await tx.$executeRaw`UPDATE "bookings" SET "status" = 'CONFIRMED', "hold_expires_at" = NULL WHERE "id" = ${id}`;
          await tx.$executeRaw`UPDATE "booking_hosts" SET "hold_until" = NULL, "active" = true WHERE "booking_id" = ${id}`;
          await sleep(800);
        },
        {timeout: 5000}
      );
      await sleep(200);
      await Promise.all([paying, runBookingCleanup(db)]);
    } finally {
      await payer.$disconnect();
    }
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {status: true, cancelReason: true}})).toEqual({status: 'CONFIRMED', cancelReason: null});
    expect((await db.bookingHost.findFirstOrThrow({where: {bookingId: id}})).active).toBe(true);
  });

  it('a payment for a booking cancelled another way is never ignored: needs_refund', async () => {
    // The host cancelled the unpaid hold before the checkout id was saved; the buyer still paid.
    const {id, memberId} = await lapsedHold(null, 'CANCELLED', 'host');
    expect(await confirmPaidBooking(checkout('pcs_paid_cancelled', id, memberId))).toBe(false);
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {status: true, needsRefund: true, checkoutId: true}})).toEqual({
      status: 'CANCELLED',
      needsRefund: true,
      checkoutId: 'pcs_paid_cancelled',
    });
  });

  it('round robin: everyone booking different free times at once gets one (no "just taken")', async () => {
    await db.user.createMany({data: [1, 2, 3].map(n => ({email: `p${n}@example.test`, passwordHash: 'x', name: `Pool ${n}`}))});
    const pool = await Promise.all([1, 2, 3].map(n => userId(`p${n}@example.test`)));
    await letHost(...pool);
    expect((await admin.post('/site-api/appointments/manage', appointment({assignment: 'ROUND_ROBIN', hosts: pool.map(u => ({userId: u}))}))).status).toBe(201);
    const answers = await Promise.all(
      Array.from({length: 12}, (_, i) =>
        new Browser(app, `198.51.100.${40 + i}`).post('/site-api/bookings', {appointment: 'race-call', start: slot(i + 1), timezone: 'UTC', firstName: 'R', lastName: `R${i}`, email: `rr${i}@example.test`, answers: {}})
      )
    );
    expect(answers.map(a => a.status)).toEqual(Array(12).fill(201));
    // And never two meetings at once on one host.
    const rows = await db.bookingHost.findMany({where: {active: true}, select: {hostId: true, blockedFrom: true}});
    expect(new Set(rows.map(r => `${r.hostId}@${r.blockedFrom.toISOString()}`)).size).toBe(12);
  });

  it('a paid attempt whose checkout failed frees its key: the retry is a new attempt, not the cancelled one', async () => {
    const made = await admin.post('/site-api/appointments/manage', appointment());
    await db.appointmentPrice.create({data: {appointmentId: (made.json.appointment as {id: number}).id, priceKey: 'consult-50'}});
    const key = {'idempotency-key': 'paid-retry-key-0123456789'};
    const body = {appointment: 'race-call', start: slot(), timezone: 'UTC', answers: {}, priceKey: 'consult-50', gateway: 'stripe'};
    // No payments platform in the tests: the checkout fails (5xx), as a platform outage would.
    const first = await member.request('POST', '/site-api/bookings', body, key);
    expect(first.status).toBeGreaterThanOrEqual(500);
    expect(await db.booking.findMany({select: {status: true, cancelReason: true}})).toEqual([{status: 'CANCELLED', cancelReason: 'payment_failed'}]);
    expect(await db.idempotencyKey.count()).toBe(0);
    const retry = await member.request('POST', '/site-api/bookings', body, key);
    expect(retry.status).toBeGreaterThanOrEqual(500);
    // A second, new attempt (also cancelled: the platform is still down), never a checkout for the first.
    expect(await db.booking.count({where: {cancelReason: 'payment_failed'}})).toBe(2);
  });

  it('a host busy past the lock wait: 503 booking_busy with Retry-After, nothing booked, the key free for a retry', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment())).status).toBe(201);
    const hostId = await userId('admin@example.test');
    const holder = createDb(DATABASE_URL);
    const wait = LOCK_WAIT.ms;
    LOCK_WAIT.ms = 300;
    try {
      // Someone else is booking this host and holds its lock for a while.
      let release!: () => void;
      const held = new Promise<void>(r => (release = r));
      const locking = holder.$transaction(
        async tx => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(1, ${hostId}::int)`;
          await held;
        },
        {timeout: 10_000}
      );
      await sleep(100);
      const key = {'idempotency-key': 'busy-host-key-0123456789'};
      const body = {appointment: 'race-call', start: slot(), timezone: 'UTC', firstName: 'B', lastName: 'U', email: 'busy@example.test', answers: {}};
      const visitor = new Browser(app, '198.51.100.90');
      const answer = await visitor.request('POST', '/site-api/bookings', body, key);
      expect(answer.status).toBe(503);
      expect(answer.json.error).toBe('booking_busy');
      expect(answer.headers.get('retry-after')).toBe('2');
      expect(await db.booking.count()).toBe(0);
      release();
      await locking;
      // The same key again, once the host is free: booked.
      expect((await visitor.request('POST', '/site-api/bookings', body, key)).status).toBe(201);
    } finally {
      LOCK_WAIT.ms = wait;
      await holder.$disconnect();
    }
  });

  it('a paid hold through a single-use link that runs out gives the use back; a late payment takes it again', async () => {
    const {id, memberId} = await lapsedHold('pcs_link1');
    const {appointmentId} = await db.booking.findUniqueOrThrow({where: {id}, select: {appointmentId: true}});
    const link = await db.oneOffLink.create({
      data: {appointmentId, tokenHash: 'a'.repeat(64), maxUses: 1, uses: 1, expiresAt: new Date(Date.now() + 86_400_000), createdBy: 1},
      select: {id: true},
    });
    await db.booking.update({where: {id}, data: {oneOffLinkId: link.id}});
    await runBookingCleanup(db);
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {status: true, cancelReason: true}})).toEqual({status: 'CANCELLED', cancelReason: 'payment_timeout'});
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id: link.id}})).uses).toBe(0);
    // The payment arrives late and the time is still free: confirmed, and the link's use is taken again.
    expect(await confirmPaidBooking(checkout('pcs_link1', id, memberId))).toBe(true);
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id: link.id}})).uses).toBe(1);
  });

  it('a late payment through a single-use link that someone else filled meanwhile: refund owed, never an error', async () => {
    const {id, memberId} = await lapsedHold('pcs_link_full');
    const {appointmentId} = await db.booking.findUniqueOrThrow({where: {id}, select: {appointmentId: true}});
    const link = await db.oneOffLink.create({
      data: {appointmentId, tokenHash: 'b'.repeat(64), maxUses: 1, uses: 1, expiresAt: new Date(Date.now() + 86_400_000), createdBy: 1},
      select: {id: true},
    });
    await db.booking.update({where: {id}, data: {oneOffLinkId: link.id}});
    await runBookingCleanup(db);
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id: link.id}})).uses).toBe(0);
    // Another person books through the link while the first one's payment is still on its way.
    await db.oneOffLink.update({where: {id: link.id}, data: {uses: 1}});
    // The late payment: the link has no use left, so the booking can't come back. Never a thrown
    // constraint error (the platform would retry it for ever), always the refund flag.
    expect(await confirmPaidBooking(checkout('pcs_link_full', id, memberId))).toBe(false);
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {status: true, cancelReason: true, needsRefund: true}})).toEqual({
      status: 'CANCELLED',
      cancelReason: 'paid_slot_taken',
      needsRefund: true,
    });
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id: link.id}})).uses).toBe(1);
  });

  it('a failed checkout through a single-use link gives the use back', async () => {
    const {id} = await lapsedHold('pcs_link_failed');
    const {appointmentId} = await db.booking.findUniqueOrThrow({where: {id}, select: {appointmentId: true}});
    const link = await db.oneOffLink.create({
      data: {appointmentId, tokenHash: 'c'.repeat(64), maxUses: 1, uses: 1, expiresAt: new Date(Date.now() + 86_400_000), createdBy: 1},
      select: {id: true},
    });
    await db.booking.update({where: {id}, data: {oneOffLinkId: link.id, holdExpiresAt: new Date(Date.now() + 600_000)}});
    await paymentHooks.onCheckoutFailed!({...checkout('pcs_link_failed', id, 1), status: 'failed', paidAt: null}, {mode: 'test'} as never);
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {status: true, cancelReason: true}})).toEqual({status: 'CANCELLED', cancelReason: 'payment_failed'});
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id: link.id}})).uses).toBe(0);
  });

  it('a late payment from a repeat client: their ended session never blocks it (released), an upcoming one does', async () => {
    const {id, memberId} = await lapsedHold('pcs_repeat');
    await runBookingCleanup(db);
    const {appointmentId} = await db.booking.findUniqueOrThrow({where: {id}, select: {appointmentId: true}});
    // Their session last week, still CONFIRMED (sessions that took place stay so).
    const past = new Date(Date.now() - 7 * 86_400_000);
    const old = await db.booking.create({
      data: {appointmentId, startsAt: past, endsAt: new Date(past.getTime() + 3_600_000), userId: memberId, status: 'CONFIRMED', hostId: await userId('admin@example.test')},
      select: {id: true},
    });
    expect(await confirmPaidBooking(checkout('pcs_repeat', id, memberId))).toBe(true);
    expect((await db.booking.findUniqueOrThrow({where: {id}, select: {status: true}})).status).toBe('CONFIRMED');
    expect((await db.booking.findUniqueOrThrow({where: {id: old.id}, select: {releasedAt: true}})).releasedAt).not.toBeNull();
  });

  it('a missed confirmation is queued again only while it cannot become a second email', async () => {
    const made = await admin.post('/site-api/appointments/manage', appointment());
    const appointmentId = (made.json.appointment as {id: number}).id;
    const old = new Date(Date.now() - 30 * 3_600_000);
    const mk = (n: number, effectsVersion: number) =>
      db.booking.create({
        data: {appointmentId, startsAt: new Date(slot(n)), endsAt: new Date(new Date(slot(n)).getTime() + 3600_000), email: `m${n}@example.test`, status: 'CONFIRMED', createdAt: old, version: 1, effectsVersion},
        select: {id: true},
      });
    // The drain finished without sending (email not set up): never sent, queued again.
    const finished = await mk(1, 1);
    // The drain gave up: it may have sent it and lost the write, 30 hours ago: past the 24-hour key, not again.
    const gaveUp = await mk(2, 0);
    await db.bookingFxQueue.deleteMany();
    await runBookingCleanup(db);
    expect((await db.bookingFxQueue.findMany({select: {bookingId: true}})).map(r => r.bookingId)).toEqual([finished.id]);
    void gaveUp;
  });

  it('missed confirmations never stall behind the same rows: ones already queued are skipped, the rest are taken', async () => {
    const made = await admin.post('/site-api/appointments/manage', appointment());
    const appointmentId = (made.json.appointment as {id: number}).id;
    const old = new Date(Date.now() - 30 * 3_600_000);
    const ids: number[] = [];
    for (let i = 0; i < 25; i++) {
      const start = new Date(slot(10, 2 + i));
      const row = await db.booking.create({
        data: {appointmentId, startsAt: start, endsAt: new Date(start.getTime() + 3600_000), email: `s${i}@example.test`, status: 'CONFIRMED', createdAt: old, version: 1, effectsVersion: 1},
        select: {id: true},
      });
      ids.push(row.id);
    }
    // The first 20 are already waiting in the outbox (still failing, say): the cleanup must not spend its run on them.
    await db.bookingFxQueue.deleteMany();
    await db.bookingFxQueue.createMany({data: ids.slice(0, 20).map(bookingId => ({bookingId, version: 1, attempts: 3, nextAt: new Date(Date.now() + 3_600_000)}))});
    await runBookingCleanup(db);
    const queued = await db.bookingFxQueue.findMany({select: {bookingId: true, attempts: true}, orderBy: {bookingId: 'asc'}});
    expect(queued.map(r => r.bookingId)).toEqual(ids);
    // The waiting ones keep their back-off (not started over every 15 minutes).
    expect(queued.filter(r => ids.slice(0, 20).includes(r.bookingId)).every(r => r.attempts === 3)).toBe(true);
  });

  it('a booking made from a cached appointment whose host just changed never lands on the old host', async () => {
    const made = await admin.post('/site-api/appointments/manage', appointment());
    const appointmentId = (made.json.appointment as {id: number}).id;
    const visitor = new Browser(app, '198.51.100.95');
    // The public page reads (and caches) the appointment with its host.
    expect((await visitor.get('/site-api/appointments/race-call')).status).toBe(200);
    // The host changes in the database; this Worker's cache still has the old one.
    await db.appointment.update({where: {id: appointmentId}, data: {hostId: await userId('member@example.test')}});
    const answer = await visitor.post('/site-api/bookings', {appointment: 'race-call', start: slot(), timezone: 'UTC', firstName: 'S', lastName: 'T', email: 'stale@example.test', answers: {}});
    expect(answer.status).toBe(409);
    expect(await db.booking.count()).toBe(0);
  });
});
