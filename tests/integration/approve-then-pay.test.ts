import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {failPlatform, money, payPlatform, payStripe, resetMoney, useStripe} from './support/money';

/** "Approve first, then the client pays" (docs/API.md), against a real Postgres, paid at the built-in payments and at Stripe (both faked). */
const slot = (hour = 10, days = 6) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const service = (over: Record<string, unknown> = {}) => ({
  title: 'Haircut',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
  priceKeys: ['long-50'],
  maxUpcoming: 9,
  approveThenPay: true,
  ...over,
});
const mailTo = (to: string) => emails.filter(e => e.to === to).map(e => e.subject);
const GUEST = 'maria@acme.test';

describe.skipIf(!DATABASE_URL)('approve first, then the client pays (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let host: Browser;
  let ip = 0;
  const visitor = () => new Browser(app, `198.51.100.${(ip = (ip % 250) + 1)}`);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    const role = await db.role.create({data: {slug: 'host', name: 'host'}, select: {id: true}});
    for (const codename of ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']) {
      const perm = await db.permission.findUniqueOrThrow({where: {codename}, select: {id: true}});
      await db.rolePermission.create({data: {roleId: role.id, permissionId: perm.id}});
    }
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    emails.length = 0;
  });

  const make = async (over: Record<string, unknown> = {}, by = owner) => {
    const made = await by.post('/site-api/appointments/manage', service(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const guestsMayPay = async () => expect((await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, guestPayEnabled: true})).status).toBe(200);
  const book = (over: Record<string, unknown> = {}, by = member) => by.post('/site-api/bookings', {appointment: 'haircut', start: slot(), timezone: 'UTC', answers: {}, ...over});
  const ask = async (over: Record<string, unknown> = {}, by = member) => {
    const made = await book(over, by);
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(made.json).toMatchObject({booking: {status: 'PENDING_APPROVAL'}, checkout: null, redirectUrl: null});
    return (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
  };
  const asGuest = (over: Record<string, unknown> = {}) => ask({firstName: 'Maria', lastName: 'Lopez', email: GUEST, ...over}, visitor());
  const approve = async (id: number, body: Record<string, unknown> = {}) => {
    const yes = await owner.post(`/site-api/bookings/admin/${id}/approve`, body);
    expect(yes.status, JSON.stringify(yes.json)).toBe(200);
    return yes.json as {payUntil: string | null};
  };
  const tokenOf = (to: string) => [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;
  const pay = (to: string, by: Browser, body: Record<string, unknown> = {}) => by.post(`/site-api/bookings/by-token/${tokenOf(to)}/pay`, body);
  const checkoutOf = (r: {json: Record<string, unknown>}) => r.json.checkout as {id: string; ref?: number; redirectUrl: string | null; embedded: unknown};
  const row = (id: number) => db.booking.findUniqueOrThrow({where: {id}, select: {status: true, cancelReason: true, needsRefund: true, priceKey: true, payAskedAt: true, holdExpiresAt: true, approvedAt: true, checkoutId: true, couponId: true}});
  const free = async (hour = '10:00') => {
    const day = slot().slice(0, 10);
    const res = await visitor().get(`/site-api/appointments/haircut/slots?from=${day}&to=${day}&tz=UTC`);
    return (res.json.days as {slots: {time: string}[]}[]).some(d => d.slots.some(s => s.time === hour));
  };
  /** The hourly job, and the queue it leaves work in. */
  const sweep = async () => {
    await runBookingCleanup(db);
    await runEffectsJob(db, {});
  };
  const late = async (id: number) => {
    const past = new Date(Date.now() - 60_000);
    await db.booking.update({where: {id}, data: {holdExpiresAt: past}});
    await db.bookingHost.updateMany({where: {bookingId: id}, data: {holdUntil: past}});
    await sweep();
  };

  it('off, a paid service is as before, whatever its old `approval` says', async () => {
    const id = await make({approveThenPay: false, approval: 'ALWAYS'});
    expect((await member.get('/site-api/appointments/haircut')).json.appointment).toMatchObject({approval: 'OFF'});
    const made = await book();
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(made.json).toMatchObject({booking: {status: 'PENDING_PAYMENT'}});
    expect(checkoutOf(made).id).toMatch(/^pcs_/);
    expect(await db.appointment.findUniqueOrThrow({where: {id}, select: {approveThenPay: true, payWithinHours: true}})).toEqual({approveThenPay: false, payWithinHours: 24});
    // An unpaid booking of the usual kind is not one to pay here, and nobody is told when it runs out.
    const b = await db.booking.findFirstOrThrow({select: {id: true, payAskedAt: true}});
    expect(b.payAskedAt).toBeNull();
    await late(b.id);
    expect(await row(b.id)).toMatchObject({status: 'CANCELLED', cancelReason: 'payment_timeout'});
    expect(mailTo('member@example.test')).toEqual([]);
  });

  it('ask, approve, pay: nothing is charged before the yes, and only the payment books it', async () => {
    await guestsMayPay();
    await make({payWithinHours: 48});
    expect((await member.get('/site-api/appointments/haircut')).json.appointment).toMatchObject({approval: 'ALWAYS'});
    const id = await asGuest();
    expect(money.started).toBe(0);
    expect(mailTo(GUEST)).toEqual(['Request sent: Haircut']);
    expect(await free()).toBe(false);
    // Not approved yet: nothing to pay.
    const early = await pay(GUEST, visitor());
    expect(early.status, JSON.stringify([early.json, tokenOf(GUEST)])).toBe(409);
    expect((await owner.get(`/site-api/bookings/admin/${id}`)).json.booking).toMatchObject({asksToPay: true, payUntil: null});

    const token = tokenOf(GUEST);
    const {payUntil} = await approve(id);
    expect(Math.abs(new Date(payUntil!).getTime() - Date.now() - 48 * 3_600_000)).toBeLessThan(60_000);
    expect(await row(id)).toMatchObject({status: 'PENDING_PAYMENT', priceKey: 'long-50', checkoutId: null});
    expect(mailTo(GUEST)).toEqual(['Request sent: Haircut', 'Approved: pay to confirm Haircut']);
    expect(tokenOf(GUEST)).toBe(token);
    expect(await free()).toBe(false);
    expect(money.started).toBe(0);
    expect((await visitor().get(`/site-api/bookings/by-token/${token}`)).json.booking).toMatchObject({status: 'PENDING_PAYMENT', payUntil, payAmount: '£50.00', canCancel: true, canMove: false});
    // Kept through a cleanup while there is time.
    await runBookingCleanup(db);
    expect((await row(id)).status).toBe('PENDING_PAYMENT');

    // Two clicks at once, and one later: one checkout to pay.
    const clicks = await Promise.all([pay(GUEST, visitor()), pay(GUEST, visitor())]);
    const good = clicks.filter(r => r.status === 201);
    expect(good.length, JSON.stringify(clicks.map(r => r.json))).toBeGreaterThan(0);
    const again = await pay(GUEST, visitor());
    expect(again.status, JSON.stringify(again.json)).toBe(201);
    const one = checkoutOf(again).id;
    expect(new Set(good.map(r => checkoutOf(r).id))).toEqual(new Set([one]));
    expect(checkoutOf(again).redirectUrl).toBe(`/checkout/?id=${one}`);
    expect(money.checkouts.get(one)).toMatchObject({price: 'long-50', amountCents: 5000});
    expect(money.checkouts.size).toBe(1);

    await payPlatform(one, {tell: 2});
    expect(await row(id)).toMatchObject({status: 'CONFIRMED', needsRefund: false});
    expect((await row(id)).approvedAt).not.toBeNull();
    expect(mailTo(GUEST)).toEqual(['Request sent: Haircut', 'Approved: pay to confirm Haircut', 'Confirmed: Haircut']);
    // Paid: nothing more to pay, and approving again changes nothing.
    const done = await pay(GUEST, visitor());
    expect([done.status, done.json]).toEqual([200, {paid: true}]);
    await approve(id);
    expect(await row(id)).toMatchObject({status: 'CONFIRMED'});
    expect(money.checkouts.size).toBe(1);
    expect(mailTo(GUEST)).toHaveLength(3);
  });

  it('two people approving at once ask to pay once, by the same deadline; never past the start', async () => {
    await make({payWithinHours: 72, durationMin: 60});
    const id = await ask({start: slot(10, 1)});
    // The one who lost the race gets the same answer, or is told it was just changed.
    const both = await Promise.all([1, 2].map(() => owner.post(`/site-api/bookings/admin/${id}/approve`, {})));
    expect(both.some(r => r.status === 200)).toBe(true);
    for (const r of both) if (r.status !== 200) expect([r.status, r.json.error]).toEqual([409, 'booking_changed']);
    expect((await approve(id)).payUntil).toBe(slot(10, 1));
    expect(mailTo('member@example.test').filter(s => s.startsWith('Approved'))).toHaveLength(1);
    expect((await row(id)).status).toBe('PENDING_PAYMENT');
  });

  it('an account’s booking is paid by that account, and My bookings shows where', async () => {
    await make();
    const id = await ask();
    await approve(id);
    const refused = await pay('member@example.test', visitor());
    expect([refused.status, refused.json.error]).toEqual([401, 'sign_in_required']);
    expect((await pay('member@example.test', host)).status).toBe(401);
    expect(money.started).toBe(0);
    const [mine] = (await member.get('/site-api/bookings/mine?when=upcoming')).json.items as {payUntil?: string; payPath?: string}[];
    expect(mine).toMatchObject({payPath: `/book/manage/${tokenOf('member@example.test')}/`});
    expect(mine!.payUntil).toBeTruthy();
    const mineTo = await pay('member@example.test', member);
    expect(mineTo.status, JSON.stringify(mineTo.json)).toBe(201);
    await payPlatform(checkoutOf(mineTo).id, {tell: 1});
    expect((await row(id)).status).toBe('CONFIRMED');
  });

  it('at the owner’s own Stripe: the same checkout again, and a second payment books nothing twice', async () => {
    await useStripe(owner);
    await make();
    const id = await ask();
    await approve(id);
    const first = await pay('member@example.test', member);
    expect(first.status, JSON.stringify(first.json)).toBe(201);
    const second = await pay('member@example.test', member);
    expect(checkoutOf(second).ref).toBe(checkoutOf(first).ref);
    expect(await db.providerCheckout.count({where: {bookingId: id}})).toBe(1);
    await payStripe(checkoutOf(first).id);
    expect(await row(id)).toMatchObject({status: 'CONFIRMED', needsRefund: false, checkoutId: checkoutOf(first).id});
    const done = await pay('member@example.test', member);
    expect(done.json).toEqual({paid: true});
    expect(await db.providerCheckout.count({where: {bookingId: id}})).toBe(1);
  });

  it('a payment that failed leaves the time kept, and the next try is a new checkout', async () => {
    await make();
    const id = await ask();
    await approve(id);
    const first = checkoutOf(await pay('member@example.test', member)).id;
    await failPlatform(first);
    expect(await row(id)).toMatchObject({status: 'PENDING_PAYMENT'});
    expect(await free()).toBe(false);
    const next = await pay('member@example.test', member);
    expect(next.status, JSON.stringify(next.json)).toBe(201);
    expect(checkoutOf(next).id).not.toBe(first);
    await payPlatform(checkoutOf(next).id, {tell: 1});
    expect((await row(id)).status).toBe('CONFIRMED');
  });

  it('the host’s number is told only once it is booked: not in a rule’s email, nor in the calendar file of one never paid for', async () => {
    const number = '+442079460001';
    const appointmentId = await make({locations: [{kind: 'PHONE_HOST', value: number}]});
    expect((await owner.post('/site-api/automations', {appointmentId, trigger: 'requested', offsetMin: 0, recipient: 'guest', subject: 'Got it', body: 'Asked. {{location}}'})).status).toBe(201);
    const id = await ask();
    await sweep();
    const mine = () => emails.filter(e => e.to === 'member@example.test').map(e => e.text ?? '').join('\n');
    expect(mine()).toContain('Phone: you call the host. You get the number once it is booked.');
    await approve(id);
    const file = `/site-api/bookings/by-token/${tokenOf('member@example.test')}/invite.ics`;
    expect((await member.get(file)).status).toBe(404);
    await late(id);
    expect(await row(id)).toMatchObject({cancelReason: 'payment_timeout'});
    expect((await member.get(file)).status).toBe(404);
    expect(mine()).not.toContain(number);
  });

  it('nor in a rule’s email about a declined request', async () => {
    const number = '+442079460001';
    const appointmentId = await make({locations: [{kind: 'PHONE_HOST', value: number}]});
    expect((await owner.post('/site-api/automations', {appointmentId, trigger: 'declined', offsetMin: 0, recipient: 'guest', subject: 'Sorry', body: 'Not this time. {{location}}'})).status).toBe(201);
    const id = await ask();
    expect((await owner.post(`/site-api/bookings/admin/${id}/decline`, {})).status).toBe(200);
    await sweep();
    const mail = emails.find(e => e.to === 'member@example.test' && e.subject === 'Sorry')!;
    expect(mail.text).toContain('Phone: you call the host.');
    expect(mail.text).not.toContain(number);
  });

  it('not paid in time: the time is free, the client is told once, and it can’t be paid any more', async () => {
    await make({}, host);
    const id = await ask();
    await approve(id);
    await late(id);
    await sweep();
    expect(await row(id)).toMatchObject({status: 'CANCELLED', cancelReason: 'payment_timeout', needsRefund: false});
    expect(await free()).toBe(true);
    expect(mailTo('member@example.test')).toEqual(['Request sent: Haircut', 'Approved: pay to confirm Haircut', 'Not booked: Haircut']);
    expect(emails.filter(e => e.subject.startsWith('Not paid in time'))).toHaveLength(1);
    expect((await pay('member@example.test', member)).status).toBe(409);
    expect((await owner.post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(409);
  });

  it('a late payment: booked when the time is still free, money owed back when it is taken', async () => {
    await make();
    const id = await ask();
    await approve(id);
    const open = checkoutOf(await pay('member@example.test', member)).id;
    await late(id);
    await payPlatform(open, {tell: 2});
    expect(await row(id)).toMatchObject({status: 'CONFIRMED', cancelReason: null, needsRefund: false});

    const other = await ask({start: slot(14)});
    await approve(other);
    const slow = checkoutOf(await pay('member@example.test', member)).id;
    await late(other);
    const taken = await ask({start: slot(14)}, host);
    await approve(taken, {free: true});
    await payPlatform(slow, {tell: 2});
    expect(await row(other)).toMatchObject({status: 'CANCELLED', cancelReason: 'paid_slot_taken', needsRefund: true});
    expect((await row(taken)).status).toBe('CONFIRMED');
  });

  it('paid once it had begun and was let go: money owed back, and the email doesn’t say somebody took the time', async () => {
    await make();
    const id = await ask();
    await approve(id);
    const open = checkoutOf(await pay('member@example.test', member)).id;
    await late(id);
    await db.booking.update({where: {id}, data: {startsAt: new Date(Date.now() - 10 * 60_000), endsAt: new Date(Date.now() + 10 * 60_000)}});
    emails.length = 0;
    await payPlatform(open, {tell: 2});
    expect(await row(id)).toMatchObject({status: 'CANCELLED', cancelReason: 'paid_slot_taken', needsRefund: true});
    await runEffectsJob(db, {});
    const told = emails.find(e => e.to === 'member@example.test' && e.subject === 'Not booked: Haircut');
    expect(told?.text).toContain('after it was due to start');
    expect(told?.text).not.toContain('someone else');
  });

  it('a price no longer on sale: it can’t be approved to be paid, only without payment', async () => {
    await make();
    const id = await ask();
    await db.booking.update({where: {id}, data: {priceKey: 'gone-price'}});
    const no = await owner.post(`/site-api/bookings/admin/${id}/approve`, {});
    expect([no.status, no.json.error]).toEqual([409, 'price_unavailable']);
    expect((await row(id)).status).toBe('PENDING_APPROVAL');
    await approve(id, {free: true});
    expect((await row(id)).status).toBe('CONFIRMED');
  });

  it('let go by booking again before the cleanup: they are still told it wasn’t paid in time', async () => {
    await make({}, host);
    const id = await ask();
    await approve(id);
    const past = new Date(Date.now() - 60_000);
    await db.booking.update({where: {id}, data: {holdExpiresAt: past}});
    await db.bookingHost.updateMany({where: {bookingId: id}, data: {holdUntil: past}});
    await ask();
    expect(await row(id)).toMatchObject({status: 'CANCELLED', cancelReason: 'payment_timeout'});
    await runEffectsJob(db, {});
    expect(emails.filter(e => e.subject.startsWith('Not paid in time'))).toHaveLength(1);
  });

  it('declined, taken back, or cancelled by staff: the time is free, and money that still arrives is owed back', async () => {
    await make();
    const no = await ask();
    expect((await owner.post(`/site-api/bookings/admin/${no}/decline`)).status).toBe(200);
    expect(await row(no)).toMatchObject({status: 'CANCELLED', cancelReason: 'declined', needsRefund: false});
    expect(await free()).toBe(true);
    expect((await pay('member@example.test', member)).status).toBe(409);

    const back = await ask();
    await approve(back);
    const open = checkoutOf(await pay('member@example.test', member)).id;
    const taken = await member.post(`/site-api/bookings/by-token/${tokenOf('member@example.test')}/cancel`);
    expect(taken.status, JSON.stringify(taken.json)).toBe(200);
    expect(await row(back)).toMatchObject({status: 'CANCELLED', cancelReason: 'withdrawn', needsRefund: false});
    expect(await free()).toBe(true);
    // Its own page says how it ended, and that money is owed back once some has arrived.
    const ownPage = `/site-api/bookings/by-token/${tokenOf('member@example.test')}`;
    const ended = (await visitor().get(ownPage)).json.booking as Record<string, unknown>;
    expect(ended).toMatchObject({status: 'CANCELLED', ended: 'withdrawn', canCancel: false});
    expect(ended).not.toHaveProperty('refund');
    await payPlatform(open, {tell: 2});
    expect(await row(back)).toMatchObject({status: 'CANCELLED', cancelReason: 'withdrawn', needsRefund: true});
    expect((await visitor().get(ownPage)).json.booking).toMatchObject({ended: 'withdrawn', refund: 'owed'});

    const off = await ask();
    await approve(off);
    const stop = await owner.post(`/site-api/bookings/admin/${off}/cancel`, {reason: 'I am ill.'});
    expect(stop.status, JSON.stringify(stop.json)).toBe(200);
    expect(await row(off)).toMatchObject({status: 'CANCELLED', cancelReason: 'declined', needsRefund: false});
    expect(await free()).toBe(true);
    expect(mailTo('member@example.test')).not.toContain('Confirmed: Haircut');
  });

  it('a coupon’s price is the one asked for; its use comes back when it isn’t paid, and when it is approved for free', async () => {
    const service = await make();
    const made = await owner.post('/site-api/coupons', {code: 'summer', appointmentId: service, minutes: 60, priceKey: 'short-20'});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const uses = async () => (await db.coupon.findFirstOrThrow({select: {uses: true}})).uses;
    const id = await ask({coupon: 'summer'});
    expect([(await row(id)).priceKey, await uses()]).toEqual(['short-20', 1]);
    await approve(id);
    expect(money.checkouts.get(checkoutOf(await pay('member@example.test', member)).id)).toMatchObject({price: 'short-20', amountCents: 2000});
    await late(id);
    expect(await uses()).toBe(0);

    const gift = await ask({coupon: 'summer'});
    expect(await uses()).toBe(1);
    const {payUntil} = await approve(gift, {free: true});
    expect(payUntil).toBeNull();
    expect(await row(gift)).toMatchObject({status: 'CONFIRMED', priceKey: null, payAskedAt: null, couponId: null});
    expect(await uses()).toBe(0);
    expect(mailTo('member@example.test').at(-1)).toBe('Confirmed: Haircut');
    // Free once is free for good: a second yes doesn't ask for money.
    expect((await approve(gift)).payUntil).toBeNull();
    expect((await row(gift)).status).toBe('CONFIRMED');
  });

  it('who may: another host’s request is 404, a guest only where guests may pay, and the hours are the ones offered', async () => {
    const service = await make();
    const id = await ask();
    expect((await host.post(`/site-api/bookings/admin/${id}/approve`, {free: true})).status).toBe(404);
    expect((await member.post(`/site-api/bookings/admin/${id}/approve`)).status).toBe(403);
    expect((await row(id)).status).toBe('PENDING_APPROVAL');
    expect((await owner.post(`/site-api/bookings/admin/${id}/approve`, {free: 'yes'})).status).toBe(422);
    const guest = await book({start: slot(12), firstName: 'Maria', lastName: 'Lopez', email: GUEST}, visitor());
    expect(guest.status).toBe(401);
    expect((await visitor().post(`/site-api/bookings/by-token/${'x'.repeat(43)}/pay`, {})).status).toBe(404);
    const wrong = await owner.request('PATCH', `/site-api/appointments/manage/${service}`, {payWithinHours: 5});
    expect([wrong.status, Object.keys((wrong.json.fields ?? {}) as object)]).toEqual([422, ['payWithinHours']]);
  });
});
