import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {enqueueEffects, runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ORIGIN, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** "Email the client": services booked together, requests, bookings not paid yet, the public API and assistants. */

const at = (days: number, time = '10:00') => `${addDays(new Date().toISOString().slice(0, 10), days)}T${time}:00.000Z`;
const HOURS = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
type Json = Record<string, any>;

describe.skipIf(!DATABASE_URL)('whether the client is told, everywhere staff cancel (integration, real Postgres)', () => {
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
    const role = await db.role.create({data: {slug: 'own-host', name: 'Own host'}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id}))});
    await db.userRole.create({data: {userId: await userId('sara@example.test'), roleId: role.id}});
  });

  const service = async (title: string, over: Json = {}) => {
    const made = await admin.post('/site-api/appointments/manage', {title, durationMin: 30, timezone: 'UTC', minNoticeMin: 0, bookingWindowDays: 60, status: 'LIVE', weeklyHours: HOURS, questions: [], ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const book = async (name: string, appointment: string, over: Json = {}) => {
    const res = await visitor().post('/site-api/bookings', {appointment, start: at(3), timezone: 'UTC', firstName: name, lastName: 'Lopez', email: `${name}@example.test`, answers: {}, ...over});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (await db.booking.findMany({where: {email: `${name}@example.test`}, orderBy: {startsAt: 'asc'}, select: {id: true}})).map(b => b.id);
  };
  const told = (name: string) => emails.filter(e => e.to === `${name}@example.test`);
  const later = async () => {
    await db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "status" = 'pending'`;
    await runEffectsJob(db, {});
  };
  const one = async (id: number) => (await admin.get(`/site-api/bookings/admin/${id}`)).json.booking as Json;
  const metaOf = async (action: string) => (await db.auditEvent.findFirstOrThrow({where: {action}, orderBy: {id: 'desc'}, select: {meta: true}})).meta;

  it.each([
    [false, true],
    [true, false],
    [false, false],
  ])('booked together, the first service telling: %s, the second: %s: what the box shows is what happens', async (first, second) => {
    const colour = await service('Colour', {notifyCancelled: second});
    const cut = await service('Cut', {notifyCancelled: first});
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${cut}`, {combos: [colour]})).status).toBe(200);
    const ids = await book('ann', 'cut', {extras: ['colour']});
    expect(ids).toHaveLength(2);
    for (const id of ids) expect((await admin.get(`/site-api/visits/admin/${id}`)).json).toMatchObject({left: 2, notifies: first || second});
    expect((await sara.get(`/site-api/visits/admin/${ids[0]}`)).status).toBe(404);
    emails.length = 0;
    expect((await admin.post(`/site-api/visits/admin/${ids[1]}/cancel`, {})).json).toMatchObject({cancelled: 2});
    await later();
    expect(told('ann').map(e => e.subject)).toEqual(first || second ? ['Cancelled: 2 bookings'] : []);
  });

  it('booked together and a choice made: it beats every setting', async () => {
    const colour = await service('Colour', {notifyCancelled: false});
    const cut = await service('Cut');
    await admin.request('PATCH', `/site-api/appointments/manage/${cut}`, {combos: [colour]});
    const [id] = await book('ann', 'cut', {extras: ['colour']});
    emails.length = 0;
    expect((await admin.post(`/site-api/visits/admin/${id}/cancel`, {emailClient: false})).json).toMatchObject({cancelled: 2});
    await later();
    expect(told('ann')).toEqual([]);
    expect(told('admin')).toHaveLength(1);
  });

  it('a request declined: told as always, or not at all, and it is seen afterwards', async () => {
    await service('Lesson', {approval: 'ALWAYS', notifyCancelled: false});
    const [one_] = await book('ann', 'lesson');
    const [two] = await book('ben', 'lesson', {start: at(3, '12:00')});
    const [three] = await book('cat', 'lesson', {start: at(3, '14:00')});
    emails.length = 0;
    expect((await admin.post(`/site-api/bookings/admin/${one_}/decline`, {emailClient: 'no'})).json.fields).toHaveProperty('emailClient');
    expect((await sara.post(`/site-api/bookings/admin/${one_}/decline`, {emailClient: false})).status).toBe(404);
    expect((await admin.post(`/site-api/bookings/admin/${one_}/decline`, {reason: 'Away'})).status).toBe(200);
    expect(told('ann')).toHaveLength(1);
    expect(await metaOf('booking_declined')).toBeNull();
    expect(await one(one_!)).toMatchObject({status: 'CANCELLED', cancelReason: 'declined', keptQuiet: false});

    expect((await admin.post(`/site-api/bookings/admin/${two}/decline`, {emailClient: false})).status).toBe(200);
    expect(await metaOf('booking_declined')).toEqual({emailClient: false});
    expect((await admin.post('/site-api/bookings/admin/bulk', {ids: [three], action: 'decline', emailClient: false})).json).toMatchObject({done: 1});
    expect(await metaOf('bookings_decline')).toMatchObject({emailClient: false});
    // The outbox once more, as after a lost answer.
    await db.booking.updateMany({where: {id: {in: [two!, three!]}}, data: {lastNotice: null, effectsVersion: 0}});
    await enqueueEffects(db, [two!, three!]);
    await later();
    expect([...told('ben'), ...told('cat')]).toEqual([]);
    expect([(await one(two!)).keptQuiet, (await one(three!)).keptQuiet]).toEqual([true, true]);
  });

  it('approved and not paid yet: marked in the list, and called off quietly, alone or with others', async () => {
    await service('Lesson', {notifyCancelled: false});
    const ids = [...(await book('ann', 'lesson')), ...(await book('ben', 'lesson', {start: at(3, '12:00')})), ...(await book('cat', 'lesson', {start: at(3, '14:00')}))];
    await db.booking.updateMany({where: {id: {in: ids}}, data: {status: 'PENDING_PAYMENT', payAskedAt: new Date(), confirmationSentAt: null, holdExpiresAt: new Date(at(2))}});
    const rows = (await admin.get('/site-api/bookings/admin?status=PENDING_PAYMENT&tz=UTC')).json.items as Json[];
    expect(rows.map(r => r.toPay)).toEqual([true, true, true]);
    emails.length = 0;
    expect((await admin.post('/site-api/bookings/admin/bulk', {ids: [ids[0], ids[1]], action: 'cancel', emailClient: false})).json).toMatchObject({done: 2});
    // Left alone: told, whatever the service says of its cancellations.
    expect((await admin.post(`/site-api/bookings/admin/${ids[2]}/cancel`, {})).status).toBe(200);
    await later();
    expect(['ann', 'ben', 'cat'].map(name => told(name).length)).toEqual([0, 0, 1]);
    expect(await one(ids[0]!)).toMatchObject({status: 'CANCELLED', toPay: false, keptQuiet: true});
  });

  it('a program and an assistant may cancel quietly, and say truly who is told', async () => {
    await service('Lesson');
    const [ann] = await book('ann', 'lesson');
    const [ben] = await book('ben', 'lesson', {start: at(3, '12:00')});
    const secret = (await owner.post('/site-api/api-keys', {name: 'Zapier', reach: 'book'})).json.secret as string;
    const call = async (path: string, body: Json) => {
      const machine = new Browser(app, '198.51.100.251');
      machine.jar.set('__Host-site_csrf', 'x');
      return machine.request('POST', path, body, {origin: ORIGIN, authorization: `Bearer ${secret}`});
    };
    const tool = async (args: Json) => ((await call('/site-api/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'cancel_booking', arguments: args}})).json.result as Json).structuredContent as Json;
    emails.length = 0;
    const wrong = await call(`/site-api/v1/bookings/${ann}/cancel`, {emailClient: 'no'});
    expect([wrong.status, Object.keys(wrong.json.fields as object)]).toEqual([422, ['emailClient']]);
    expect((await call(`/site-api/v1/bookings/${ann}/cancel`, {emailClient: false})).status).toBe(200);
    expect((await tool({bookingId: ben})).would).toContain('if the service sends cancellation emails');
    expect((await tool({bookingId: ben, emailClient: false})).would).toContain('They are not told.');
    expect((await one(ben!)).status).toBe('CONFIRMED');
    expect((await tool({bookingId: ben, emailClient: false, confirm: true})).booking.status).toBe('CANCELLED');
    await later();
    expect([...told('ann'), ...told('ben')]).toEqual([]);
  });
});
