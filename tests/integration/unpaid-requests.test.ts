import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';
import {failPlatform, payPlatform, payStripe, resetMoney, useStripe} from './support/money';

/** Approved and not paid yet: what staff can do about it, the client's reminder, and the way back from the payment. */
const HOUR = 3_600_000;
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
const GUEST = 'maria@acme.test';
const RIGHT = 'maria.lopez@acme.test';
const mailTo = (to: string) => emails.filter(e => e.to === to).map(e => e.subject ?? '');
const lastTo = (to: string) => [...emails].reverse().find(e => e.to === to)!;
const tokenOf = (to: string) => [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;

describe.skipIf(!DATABASE_URL)('approved requests that wait for payment (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let ip = 0;
  const visitor = () => new Browser(app, `198.51.100.${(ip = (ip % 250) + 1)}`);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    const role = await db.role.create({data: {slug: 'host', name: 'host'}, select: {id: true}});
    for (const codename of ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']) {
      const perm = await db.permission.findUniqueOrThrow({where: {codename}, select: {id: true}});
      await db.rolePermission.create({data: {roleId: role.id, permissionId: perm.id}});
    }
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    expect((await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, guestPayEnabled: true})).status).toBe(200);
    emails.length = 0;
  });

  /** A guest's request, approved: it waits for payment. */
  const approved = async (over: Record<string, unknown> = {}, start = slot()) => {
    const made = await owner.post('/site-api/appointments/manage', service(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const asked = await visitor().post('/site-api/bookings', {appointment: 'haircut', start, timezone: 'UTC', answers: {}, firstName: 'Maria', lastName: 'Lopez', email: GUEST});
    expect(asked.status, JSON.stringify(asked.json)).toBe(201);
    expect(asked.json.booking).toMatchObject({status: 'PENDING_APPROVAL', paysAfter: true});
    const {id} = await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}});
    expect((await owner.post(`/site-api/bookings/admin/${id}/approve`, {})).status).toBe(200);
    return id;
  };
  const act = (id: number, what: string, body: Record<string, unknown> = {}, by = owner) => by.post(`/site-api/bookings/admin/${id}/${what}`, body);
  const pay = async (by = visitor(), to = GUEST) => {
    const r = await by.post(`/site-api/bookings/by-token/${tokenOf(to)}/pay`, {});
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.checkout as {id: string};
  };
  const row = (id: number) => db.booking.findUniqueOrThrow({where: {id}, select: {status: true, cancelReason: true, needsRefund: true, priceKey: true, checkoutId: true, holdExpiresAt: true, approvedAt: true, payRemindedAt: true, email: true}});
  const kept = async (id: number) => (await db.bookingHost.findFirstOrThrow({where: {bookingId: id}, select: {active: true, holdUntil: true}}));
  const sweep = async () => {
    await runBookingCleanup(db);
    await runEffectsJob(db, {});
  };
  /** Asked `ago` hours ago, with `left` hours still to pay. */
  const clock = async (id: number, ago: number, left: number) => {
    const until = new Date(Date.now() + left * HOUR);
    await db.booking.update({where: {id}, data: {payAskedAt: new Date(Date.now() - ago * HOUR), holdExpiresAt: until}});
    await db.bookingHost.updateMany({where: {bookingId: id}, data: {holdUntil: until}});
  };

  it('says from the start that payment follows a yes, and the pay email what it costs', async () => {
    await approved();
    const [sent, ask] = emails.filter(e => e.to === GUEST);
    expect(sent!.text).toContain('If they say yes, you get a link to pay.');
    expect(ask).toMatchObject({subject: 'Approved: pay to confirm Haircut'});
    expect(ask!.text).toContain('To pay: £50.00');
  });

  it('sends the pay link again: the same link, once a minute; only while it can be paid', async () => {
    const id = await approved();
    const token = tokenOf(GUEST);
    for (let i = 0; i < 2; i++) expect((await act(id, 'resend')).status).toBe(200);
    expect(mailTo(GUEST).filter(s => s.startsWith('Approved'))).toHaveLength(2);
    expect(tokenOf(GUEST)).toBe(token);
    expect((await act(id, 'message', {message: 'Shall I keep it?'})).status).toBe(200);
    await clock(id, 24, -0.1);
    expect((await act(id, 'resend')).status).toBe(409);
  });

  it('a corrected address is asked to pay with a new link, the old one stops, and paying keeps the new one', async () => {
    const id = await approved();
    const wrong = tokenOf(GUEST);
    expect((await owner.request('PUT', `/site-api/bookings/admin/${id}/email`, {email: RIGHT})).status).toBe(200);
    expect(await row(id)).toMatchObject({status: 'PENDING_PAYMENT', email: RIGHT});
    expect(mailTo(RIGHT)).toEqual(['Approved: pay to confirm Haircut']);
    const token = tokenOf(RIGHT);
    expect(token).not.toBe(wrong);
    expect((await visitor().get(`/site-api/bookings/by-token/${wrong}`)).status).toBe(404);
    expect((await act(id, 'resend')).status).toBe(200);
    expect(tokenOf(RIGHT)).toBe(token);
    await payPlatform((await pay(visitor(), RIGHT)).id, {tell: 1});
    expect(await row(id)).toMatchObject({status: 'CONFIRMED', needsRefund: false});
    expect(lastTo(RIGHT).subject).toBe('Confirmed: Haircut');
    expect(tokenOf(RIGHT)).toBe(token);
    expect(mailTo(GUEST)).toHaveLength(2);
  });

  it('confirms without payment, once; cancelling it later owes nothing', async () => {
    const id = await approved();
    const first = await act(id, 'confirm-unpaid');
    expect([first.status, first.json]).toEqual([200, {ok: true, changed: true}]);
    expect((await act(id, 'confirm-unpaid')).json).toEqual({ok: true, changed: false});
    expect(await row(id)).toMatchObject({status: 'CONFIRMED', priceKey: null, checkoutId: null, holdExpiresAt: null});
    expect((await row(id)).approvedAt).not.toBeNull();
    expect(await kept(id)).toEqual({active: true, holdUntil: null});
    expect(mailTo(GUEST).filter(s => s.startsWith('Confirmed'))).toHaveLength(1);
    await sweep();
    expect((await row(id)).status).toBe('CONFIRMED');
    expect((await act(id, 'cancel')).status).toBe(200);
    expect(await row(id)).toMatchObject({status: 'CANCELLED', needsRefund: false});
    expect((await act(id, 'confirm-unpaid')).status).toBe(409);
  });

  it('paid outside the site: the amount and how are on the booking and in the email, and cancelling it owes it back', async () => {
    const id = await approved();
    expect((await act(id, 'confirm-unpaid', {paid: 'cheque'})).status).toBe(422);
    expect((await act(id, 'confirm-unpaid', {paid: 'cash'}, host)).status).toBe(404);
    expect((await act(id, 'confirm-unpaid', {paid: 'cash'})).json).toEqual({ok: true, changed: true});
    expect((await owner.get(`/site-api/bookings/admin/${id}`)).json.booking).toMatchObject({status: 'CONFIRMED', priceKey: null, due: {amountMinor: 5000, currency: 'GBP', paidAt: expect.any(String), how: 'cash'}});
    const sent = lastTo(GUEST);
    expect(sent.subject).toBe('Confirmed: Haircut');
    expect(sent.text).toContain('Paid: £50.00');
    expect(sent.text).not.toContain('To pay');
    expect((await act(id, 'cancel')).status).toBe(200);
    expect((await row(id)).needsRefund).toBe(true);
  });

  it('a payment that comes in after it was confirmed without one is owed back: built in, and at Stripe', async () => {
    const id = await approved();
    const {id: checkout} = await pay();
    await act(id, 'confirm-unpaid');
    await payPlatform(checkout, {tell: 2});
    expect(await row(id)).toMatchObject({status: 'CONFIRMED', needsRefund: true, checkoutId: checkout});
    expect((await act(id, 'refunded')).status).toBe(200);
    await payPlatform(checkout, {tell: 1});
    expect((await row(id)).needsRefund).toBe(false);
  });

  it('confirmed without payment, its open checkout is not to be paid; paid all the same, only its client reads that it wasn’t needed', async () => {
    const id = await approved();
    const by = visitor();
    const {id: checkout} = await pay(by);
    expect((await by.get(`/site-api/checkout/${checkout}`)).json).not.toHaveProperty('settled');
    await act(id, 'confirm-unpaid');
    expect((await by.get(`/site-api/checkout/${checkout}`)).json).toMatchObject({settled: true, checkout: {status: 'open', embedded: null}, booking: {status: 'CONFIRMED'}});
    const stranger = (await visitor().get(`/site-api/checkout/${checkout}`)).json;
    expect(stranger).toMatchObject({settled: true, booking: null});
    expect(JSON.stringify(stranger)).not.toMatch(/Haircut|Maria/);
    await payPlatform(checkout, {tell: 0});
    expect((await by.get(`/site-api/checkout/${checkout}`)).json).toMatchObject({checkout: {status: 'paid'}, booking: {status: 'CONFIRMED', needsRefund: true}});
    expect((await visitor().get(`/site-api/checkout/${checkout}`)).json).toMatchObject({booking: null});
  });

  it('the same at the owner’s own Stripe', async () => {
    await useStripe();
    const id = await approved();
    const {id: checkout} = await pay();
    await act(id, 'confirm-unpaid');
    await payStripe(checkout, {tell: 2});
    expect(await row(id)).toMatchObject({status: 'CONFIRMED', needsRefund: true, checkoutId: checkout});
  });

  it('paid and confirmed by staff at the same moment: booked once, and the money is either for it or owed back', async () => {
    const id = await approved();
    const {id: checkout} = await pay();
    const [, yes] = await Promise.all([payPlatform(checkout, {tell: 3}), act(id, 'confirm-unpaid')]);
    expect(yes.status, JSON.stringify(yes.json)).toBe(200);
    const after = await row(id);
    expect(after).toMatchObject({status: 'CONFIRMED', checkoutId: checkout});
    // Staff first: the money is owed back. The payment first: it paid for the booking.
    expect(after.needsRefund).toBe(yes.json.changed);
    expect(after.priceKey).toBe(yes.json.changed ? null : 'long-50');
    await runEffectsJob(db, {});
    expect(mailTo(GUEST).filter(s => s.startsWith('Confirmed'))).toHaveLength(1);
  });

  it('gives more time from now, never past the start, never less, and tells the client', async () => {
    const id = await approved({payWithinHours: 2});
    const less = await act(id, 'more-time', {hours: 2});
    expect([less.status, less.json.error]).toEqual([422, 'invalid_input']);
    expect((await act(id, 'more-time', {hours: 5})).status).toBe(422);
    const longer = await act(id, 'more-time', {hours: 48});
    expect(longer.status, JSON.stringify(longer.json)).toBe(200);
    const until = new Date(longer.json.payUntil as string);
    expect(Math.abs(until.getTime() - Date.now() - 48 * HOUR)).toBeLessThan(60_000);
    expect((await row(id)).holdExpiresAt).toEqual(until);
    expect((await kept(id)).holdUntil).toEqual(until);
    expect(mailTo(GUEST).filter(s => s.startsWith('Approved'))).toHaveLength(2);
    const soon = new Date(Date.now() + 30 * HOUR);
    await db.booking.update({where: {id}, data: {startsAt: soon, endsAt: new Date(soon.getTime() + HOUR), holdExpiresAt: new Date(Date.now() + HOUR)}});
    expect((await act(id, 'more-time', {hours: 72})).json.payUntil).toBe(soon.toISOString());
    await clock(id, 40, -0.1);
    expect((await act(id, 'more-time', {hours: 24})).status).toBe(409);
    expect((await act(id, 'confirm-unpaid')).status).toBe(409);
  });

  it('somebody else’s booking is a 404, and one never approved can’t be confirmed this way', async () => {
    const id = await approved();
    for (const [what, body] of [['confirm-unpaid', {}], ['more-time', {hours: 72}], ['resend', {}]] as const) expect((await act(id, what, body, host)).status, what).toBe(404);
    expect((await visitor().post(`/site-api/bookings/admin/${id}/confirm-unpaid`, {})).status).toBe(401);
    await db.booking.update({where: {id}, data: {payAskedAt: null}});
    expect((await act(id, 'confirm-unpaid')).status).toBe(409);
    expect((await act(id, 'resend')).status).toBe(409);
    expect((await row(id)).status).toBe('PENDING_PAYMENT');
  });

  it('reminds the client once before the deadline, in their language, and again only after they are asked again', async () => {
    const id = await approved();
    await sweep();
    expect(mailTo(GUEST).some(s => s.startsWith('Still to pay'))).toBe(false);
    await clock(id, 13, 11);
    await Promise.all([runBookingCleanup(db), runBookingCleanup(db)]);
    await sweep();
    expect(mailTo(GUEST).filter(s => s === 'Still to pay: Haircut')).toHaveLength(1);
    expect(lastTo(GUEST).text).toContain('To pay: £50.00');
    expect(tokenOf(GUEST)).toBeTruthy();
    expect((await act(id, 'more-time', {hours: 72})).status).toBe(200);
    await sweep();
    expect(mailTo(GUEST).filter(s => s === 'Still to pay: Haircut')).toHaveLength(1);
    expect((await owner.request('PUT', '/site-api/booking-settings', {clientLanguage: 'en', clientLanguages: ['de']})).status).toBe(200);
    await db.booking.update({where: {id}, data: {locale: 'de'}});
    await clock(id, 50, 22);
    await sweep();
    expect(lastTo(GUEST).subject).toBe('Noch zu bezahlen: Haircut');
  });

  it('two hours to pay: reminded after one; under an hour, not at all', async () => {
    const id = await approved({payWithinHours: 2});
    await clock(id, 0.9, 1.1);
    await sweep();
    expect((await row(id)).payRemindedAt).toBeNull();
    await clock(id, 1.1, 0.89);
    await sweep();
    expect((await row(id)).payRemindedAt).not.toBeNull();
    await db.booking.update({where: {id}, data: {payRemindedAt: null}});
    await clock(id, 0.6, 0.2);
    await sweep();
    expect((await row(id)).payRemindedAt).toBeNull();
  });

  it('back from the payment: to the request in the browser that pressed Pay, and nothing for anybody else', async () => {
    const id = await approved();
    const by = visitor();
    const token = tokenOf(GUEST);
    // The provider is told the way back, never the request's own link.
    const told: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (input, init) => (told.push(String(init?.body ?? '')), real(input, init));
    const {id: checkout} = await pay(by).finally(() => (globalThis.fetch = real));
    expect(told.join()).toContain(`/site-api/bookings/pay-back/${id}`);
    expect(told.join()).not.toContain(token);
    const back = await by.get(`/site-api/bookings/pay-back/${id}`);
    expect([back.status, back.headers.get('location')]).toEqual([303, `/book/manage/${token}/`]);
    for (const [who, which] of [[visitor(), id], [by, id + 1]] as const) expect((await who.get(`/site-api/bookings/pay-back/${which}`)).headers.get('location')).toBe('/book/manage/');
    // The checkout and the page after a failed payment lead there too, while the time is kept.
    const seen = await by.get(`/site-api/checkout/${checkout}`);
    expect(seen.json.booking, JSON.stringify(seen.json)).toMatchObject({backPath: `/site-api/bookings/pay-back/${id}`});
    await failPlatform(checkout);
    expect((await by.get(`/site-api/checkout/${checkout}`)).json).toMatchObject({checkout: {status: 'failed'}, booking: {status: 'PENDING_PAYMENT', backPath: `/site-api/bookings/pay-back/${id}`}});
    await clock(id, 24, -0.1);
    expect((await by.get(`/site-api/checkout/${checkout}`)).json.booking).toMatchObject({backPath: null});
  });
});
