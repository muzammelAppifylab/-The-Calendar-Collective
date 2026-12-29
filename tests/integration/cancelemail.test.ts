import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {enqueueEffects, runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** "Email the client" when staff cancel: what was chosen is kept with the booking, for its emails, automations and retries. */

const at = (days: number, hour = 10) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const HOURS = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);

describe.skipIf(!DATABASE_URL)('cancelling with or without telling the client (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let sara: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    sara = await signedIn(app, 'sara@example.test', undefined, '203.0.113.3');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    // Sara may cancel her own bookings only.
    const role = await db.role.create({data: {slug: 'own-host', name: 'Own host'}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id}))});
    await db.userRole.create({data: {userId: await userId('sara@example.test'), roleId: role.id}});
  });

  const service = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Lesson', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, bookingWindowDays: 60, status: 'LIVE', weeklyHours: HOURS, questions: [], ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const book = async (name: string, over: Record<string, unknown> = {}) => {
    const res = await visitor().post('/site-api/bookings', {appointment: 'lesson', start: at(2), timezone: 'UTC', firstName: name, lastName: 'Lopez', email: `${name}@example.test`, answers: {}, ...over});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (await db.booking.findFirstOrThrow({where: {email: `${name}@example.test`}, orderBy: {startsAt: 'asc'}, select: {id: true}})).id;
  };
  const rule = async (over: Record<string, unknown>) => {
    const made = await admin.post('/site-api/automations', {appointmentId: null, trigger: 'cancelled', offsetMin: 0, recipient: 'guest', subject: 'Sorry', body: 'Bye.', ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
  };
  const cancel = (id: number, body: Record<string, unknown> = {}, who = admin) => who.post(`/site-api/bookings/admin/${id}/cancel`, body);
  const subjects = (name: string) => emails.filter(e => e.to === `${name}@example.test`).map(e => e.subject);
  const kept = async (id: number) => (await db.booking.findUniqueOrThrow({where: {id}, select: {cancelTellClient: true}})).cancelTellClient;
  /** Every email still waiting goes now. */
  const later = async () => {
    await db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "status" = 'pending'`;
    await runEffectsJob(db, {});
  };

  it('left out: the service’s own setting, as before', async () => {
    const id = await service();
    await rule({});
    const one = await book('ann');
    emails.length = 0;
    expect((await cancel(one, {reason: 'Ill'})).status).toBe(200);
    expect(subjects('ann').sort()).toEqual(['Cancelled: Lesson', 'Sorry']);
    expect(await kept(one)).toBeNull();
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {notifyCancelled: false})).status).toBe(200);
    const two = await book('ben');
    expect((await admin.get(`/site-api/bookings/admin/${two}`)).json.booking).toMatchObject({appointment: {notifyCancelled: false}});
    emails.length = 0;
    expect((await cancel(two)).status).toBe(200);
    expect(subjects('ben')).toEqual(['Sorry']);
  });

  it('unticked: nothing to the client, now, later or on a retry; the host hears of it and a refund stays owed', async () => {
    await service();
    await rule({});
    await rule({offsetMin: 60, subject: 'An hour later'});
    await rule({trigger: 'refund_owed', subject: 'Your refund'});
    await rule({recipient: 'host', subject: 'For the host'});
    const id = await book('ann');
    // Paid at the location.
    await db.booking.update({where: {id}, data: {dueMinor: 2000, dueCurrency: 'GBP', duePaidAt: new Date(), duePaidHow: 'cash'}});
    emails.length = 0;
    expect((await cancel(id, {emailClient: false, reason: 'Told by phone'})).status).toBe(200);
    await later();
    // The outbox runs once more, as after a lost answer.
    await db.booking.update({where: {id}, data: {lastNotice: null, effectsVersion: 1}});
    await enqueueEffects(db, [id]);
    await later();
    expect(subjects('ann')).toEqual([]);
    expect(subjects('admin')).toEqual(expect.arrayContaining(['Cancelled: Lesson', 'For the host']));
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {status: true, needsRefund: true, cancelTellClient: true}})).toEqual({status: 'CANCELLED', needsRefund: true, cancelTellClient: false});
    expect(await db.bookingNotice.count({where: {bookingId: id, status: 'pending'}})).toBe(0);
    expect((await db.auditEvent.findFirstOrThrow({where: {action: 'booking_cancelled'}, select: {meta: true}})).meta).toEqual({emailClient: false});
    // Cancelled already: asking again changes nothing.
    expect((await cancel(id, {emailClient: true})).status).toBe(200);
    await later();
    expect(subjects('ann')).toEqual([]);
  });

  it('ticked: the email goes though the service sends none', async () => {
    await service({notifyCancelled: false});
    const id = await book('ann');
    emails.length = 0;
    expect((await cancel(id, {emailClient: true})).status).toBe(200);
    expect(subjects('ann')).toEqual(['Cancelled: Lesson']);
  });

  it('anything but true or false is refused, and somebody else’s booking is a 404', async () => {
    await service();
    const id = await book('ann');
    for (const path of [`bookings/admin/${id}/cancel`, `bookings/admin/${id}/cancel-session`, `visits/admin/${id}/cancel`]) {
      const res = await admin.post(`/site-api/${path}`, {emailClient: 'no'});
      expect([res.status, Object.keys(res.json.fields as object)]).toEqual([422, ['emailClient']]);
      expect((await sara.post(`/site-api/${path}`, {emailClient: false})).status).toBe(404);
    }
    expect((await admin.post('/site-api/bookings/admin/bulk', {ids: [id], action: 'cancel', emailClient: 1})).json.fields).toHaveProperty('emailClient');
    expect((await sara.post('/site-api/bookings/admin/bulk', {ids: [id], action: 'cancel', emailClient: false})).json).toMatchObject({done: 0});
    expect(await db.booking.findUniqueOrThrow({where: {id}, select: {status: true, cancelTellClient: true}})).toEqual({status: 'CONFIRMED', cancelTellClient: null});
  });

  it('a client who cancels is told as always, whatever they send', async () => {
    await service();
    const id = await book('ann');
    const token = emails.find(e => e.to === 'ann@example.test' && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;
    emails.length = 0;
    expect((await visitor().post(`/site-api/bookings/by-token/${token}/cancel`, {emailClient: false})).status).toBe(200);
    expect(subjects('ann')).toEqual(['Cancelled: Lesson']);
    expect(await kept(id)).toBeNull();
  });

  it('a whole session: silent for everyone on it, a request still waiting too', async () => {
    await service({capacity: 3});
    const id = await book('ann');
    const two = await book('ben');
    await db.booking.update({where: {id: two}, data: {status: 'PENDING_APPROVAL', holdExpiresAt: new Date(at(2))}});
    emails.length = 0;
    expect((await admin.post(`/site-api/bookings/admin/${id}/cancel-session`, {emailClient: false})).json).toMatchObject({cancelled: 2});
    await later();
    expect([...subjects('ann'), ...subjects('ben')]).toEqual([]);
    expect(subjects('admin')).toContain('Cancelled: Lesson');
    expect([await kept(id), await kept(two)]).toEqual([false, false]);
  });

  it('a series: no email about any of them, and the host gets one', async () => {
    await service({seriesMax: 8});
    const starts = [at(3), at(10), at(17)];
    const id = await book('ann', {start: starts[0], repeat: {every: 'WEEK', starts}});
    emails.length = 0;
    expect((await admin.post(`/site-api/visits/admin/${id}/cancel`, {emailClient: false})).json).toMatchObject({cancelled: 3});
    await later();
    expect(subjects('ann')).toEqual([]);
    expect(subjects('admin')).toEqual(['Cancelled: Lesson']);
  });

  it('several at once: each service’s own setting, or silence for all', async () => {
    await service();
    await service({title: 'Quiet', notifyCancelled: false});
    const bulk = (ids: number[], over: Record<string, unknown> = {}) => admin.post('/site-api/bookings/admin/bulk', {ids, action: 'cancel', ...over});
    const first = [await book('ann'), await book('ben', {appointment: 'quiet', start: at(2, 14)})];
    emails.length = 0;
    expect((await bulk(first)).json).toMatchObject({done: 2});
    expect([subjects('ann'), subjects('ben')]).toEqual([['Cancelled: Lesson'], []]);
    const second = [await book('cat'), await book('dan', {appointment: 'quiet', start: at(2, 14)})];
    emails.length = 0;
    expect((await bulk(second, {emailClient: false})).json).toMatchObject({done: 2});
    await later();
    expect([...subjects('cat'), ...subjects('dan')]).toEqual([]);
  });
});
