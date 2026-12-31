import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, letHost, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** Several services back to back (K6): offered when the whole chain fits, booked and moved in one go. */

const day = (days: number) => addDays(new Date().toISOString().slice(0, 10), days);
const at = (days: number, time = '10:00') => `${day(days)}T${time}:00.000Z`;
let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
const hours = (start: string, end: string) => Array.from({length: 7}, (_, weekday) => ({weekday, start, end}));

describe.skipIf(!DATABASE_URL)('services back to back (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let host: number;
  let cut: number;
  let colour: number;
  let wash: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    await owner.get('/site-api/me');
    host = await userId('admin@example.test');
    expect((await owner.request('PUT', `/site-api/admin/users/${host}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    colour = await service('Colour', {durationMin: 45, bufferAfterMin: 15, weeklyHours: hours('09:00', '15:00')});
    wash = await service('Wash', {durationMin: 15, bufferBeforeMin: 30, bufferAfterMin: 10});
    cut = await service('Cut', {durationMin: 30, bufferBeforeMin: 5, bufferAfterMin: 5});
  });

  const service = async (title: string, over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', {title, durationMin: 60, timezone: 'UTC', minNoticeMin: 0, bookingWindowDays: 60, status: 'LIVE', weeklyHours: hours('08:00', '18:00'), questions: [], ...over});
    expect(made.json).toMatchObject({appointment: {}});
    return (made.json.appointment as {id: number}).id;
  };
  const edit = (id: number, body: Record<string, unknown>) => admin.request('PATCH', `/site-api/appointments/manage/${id}`, body);
  const combine = async () => expect((await edit(cut, {combos: [colour, wash]})).status).toBe(200);
  const book = (start: string, extras: string[], over: Record<string, unknown> = {}, who = visitor()) =>
    who.post('/site-api/bookings', {appointment: 'cut', start, timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: `g${ip}@example.test`, answers: {}, ...(extras.length ? {extras} : {}), ...over});
  const times = async (path: string, days = 3, who: Browser = visitor()) => {
    const res = await who.get(`${path}${path.includes('?') ? '&' : '?'}from=${day(days)}&to=${day(days)}&tz=UTC`);
    expect(res.json.error).toBeUndefined();
    return (res.json.days as {slots: {time: string}[]}[]).flatMap(d => d.slots.map(s => s.time));
  };
  const rowsOf = (email: string) => db.booking.findMany({where: {email}, orderBy: {startsAt: 'asc'}, include: {hosts: true}});
  const mails = (to: string) => emails.filter(e => e.to === to);
  const clock = (d: Date) => d.toISOString().slice(11, 16);
  const nothing = async () => {
    expect([await db.booking.count(), await db.bookingHost.count(), await db.bookingSeries.count()]).toEqual([0, 0, 0]);
    expect(Number((await db.$queryRaw<{n: bigint}[]>`SELECT count(*) AS n FROM "booking_fx_queue"`)[0]!.n)).toBe(0);
  };

  it('is off until the owner picks services, and only free one-to-one ones of the same host', async () => {
    const seen = async () => ((await visitor().get('/site-api/appointments/cut')).json.appointment as {combos: unknown[]}).combos;
    expect(await seen()).toEqual([]);
    expect((await book(at(3), ['wash'])).status).toBe(422);
    expect((await visitor().get(`/site-api/appointments/cut/slots?from=${day(3)}&to=${day(3)}&tz=UTC&with=wash`)).status).toBe(422);
    await nothing();

    const other = await userId((await db.user.create({data: {email: 'ana@example.test', passwordHash: 'x', name: 'Ana'}})).email);
    await letHost(other);
    const hers = await service('Hers', {hostId: other});
    const group = await service('Class', {capacity: 5});
    const paid = await service('Paid by length', {durationMin: 60, durationOptions: [30, 60]});
    await db.appointmentLengthPrice.create({data: {appointmentId: paid, durationMin: 30, priceKey: 'short-20'}});
    for (const combos of [[hers], [group], [paid], [cut], [999999], 'x', [1, 2, 3, 4, 5, 6]]) expect([combos, (await edit(cut, {combos})).status]).toEqual([combos, 422]);
    const choices = await admin.get('/site-api/combos');
    expect((choices.json.services as {id: number}[]).map(s => s.id).sort((x, y) => x - y)).toEqual([colour, wash, cut]);
    await combine();
    expect(((await admin.get(`/site-api/appointments/manage/${cut}`)).json.appointment as {combos: number[]}).combos).toEqual([colour, wash]);
    expect(await seen()).toEqual([{slug: 'colour', title: 'Colour', durationMin: 45}, {slug: 'wash', title: 'Wash', durationMin: 15}]);
    // One that asks for a sign-in: only beside a service that asks for it too.
    expect((await edit(wash, {requireAccount: true})).status).toBe(200);
    expect((await seen()).map(x => (x as {slug: string}).slug)).toEqual(['colour']);
    expect((await book(at(3), ['wash'])).status).toBe(422);
    expect((await edit(cut, {requireAccount: true})).status).toBe(200);
    expect((await seen()).map(x => (x as {slug: string}).slug)).toEqual(['colour', 'wash']);
    for (const id of [cut, wash]) expect((await edit(id, {requireAccount: false})).status).toBe(200);
    // One that changed since is simply not there any more.
    expect((await edit(wash, {status: 'DRAFT'})).status).toBe(200);
    expect((await edit(colour, {approval: 'ALWAYS'})).status).toBe(200);
    expect(await seen()).toEqual([]);

    // Somebody else's services are nobody's business.
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.9');
    expect((await member.get('/site-api/combos')).status).toBe(403);
    expect((await visitor().get('/site-api/combos')).status).toBe(401);
    expect((await admin.get('/site-api/combos?hostId=999999')).status).toBe(404);
  });

  it('offers the starts where the whole chain fits: hours, calendars, buffers and limits of each', async () => {
    await combine();
    expect((await times('/site-api/appointments/cut/slots')).at(-1)).toBe('17:30');
    // Cut 30, Colour 45 (only until 15:00), Wash 15.
    const free = await times('/site-api/appointments/cut/slots?with=colour,wash');
    expect([free[0], free.at(-1)]).toEqual(['08:30', '13:30']);
    // The last one's own room after it is kept (10 min), none between them.
    await db.busyBlock.create({data: {hostId: host, startsAt: new Date(at(3, '11:40')), endsAt: new Date(at(3, '12:00'))}});
    expect((await times('/site-api/appointments/cut/slots?with=colour,wash')).filter(t => t >= '10' && t < '13')).toEqual(['10:00', '12:30']);
    // Two meetings a day at most: the chain of three never fits, a chain of two does.
    expect((await admin.request('PUT', '/site-api/appointments/host-limits', {maxPerDay: 2})).status).toBe(200);
    expect(await times('/site-api/appointments/cut/slots?with=colour,wash')).toEqual([]);
    expect((await times('/site-api/appointments/cut/slots?with=wash')).length).toBeGreaterThan(0);
    expect((await book(at(3, '09:00'), ['colour', 'wash'])).status).toBe(409);
    await nothing();
  });

  it('books one after the other with one email; one is cancelled alone, a new time moves them all', async () => {
    await combine();
    const made = await book(at(3), ['wash', 'colour'], {email: 'maria@example.test'});
    expect(made.status).toBe(201);
    expect((made.json.booking as {set: object}).set).toMatchObject({kind: 'CHAIN', visits: [{title: 'Cut', start: at(3)}, {title: 'Colour', start: at(3, '10:30')}, {title: 'Wash', start: at(3, '11:15')}]});
    const rows = await rowsOf('maria@example.test');
    expect(rows.map(r => [r.appointmentId, clock(r.startsAt), clock(r.endsAt), clock(r.hosts[0]!.blockedFrom), clock(r.hosts[0]!.blockedTo)])).toEqual([
      [cut, '10:00', '10:30', '09:55', '10:30'],
      [colour, '10:30', '11:15', '10:30', '11:15'],
      [wash, '11:15', '11:30', '11:15', '11:40'],
    ]);
    const client = mails('maria@example.test');
    expect(client.map(e => e.subject)).toEqual(['Confirmed: your 3 bookings']);
    expect(client[0]!.text).toMatch(/1\. Cut, .*[\s\S]*2\. Colour, .*[\s\S]*3\. Wash, /);
    expect(mails('admin@example.test').filter(e => e.subject?.startsWith('New booking'))).toHaveLength(1);

    const token = client[0]!.path!.split('/')[3]!;
    const all = (await visitor().get(`/site-api/visits/${token}`)).json as {kind: string; visits: {title: string; path: string}[]};
    expect([all.kind, all.visits.map(v => v.title)]).toEqual(['CHAIN', ['Cut', 'Colour', 'Wash']]);
    const second = all.visits[1]!.path.split('/')[3]!;

    // Seen from the second: its own times, where the whole chain fits (their present ones are in nobody's way).
    const open = await times(`/site-api/bookings/by-token/${second}/slots`);
    expect(open).not.toContain('10:30');
    expect([open[0], open.at(-1), open.includes('11:00')]).toEqual(['09:00', '14:00', true]);
    // Taken where only the third would be: refused, and nothing moved.
    await db.busyBlock.create({data: {hostId: host, startsAt: new Date(at(4, '11:20')), endsAt: new Date(at(4, '11:25'))}});
    expect((await visitor().post(`/site-api/bookings/by-token/${second}/reschedule`, {start: at(4, '10:30')})).status).toBe(409);
    expect((await rowsOf('maria@example.test')).map(r => r.startsAt.toISOString())).toEqual([at(3), at(3, '10:30'), at(3, '11:15')]);
    expect(await db.bookingHost.count({where: {active: true}})).toBe(3);
    emails.length = 0;
    // Half an hour later: over their own old time.
    expect((await visitor().post(`/site-api/bookings/by-token/${second}/reschedule`, {start: at(3, '11:00')})).status).toBe(200);
    expect((await rowsOf('maria@example.test')).map(r => [clock(r.startsAt), clock(r.hosts[0]!.blockedTo), r.hosts[0]!.active])).toEqual([['10:30', '11:00', true], ['11:00', '11:45', true], ['11:45', '12:10', true]]);
    expect(mails('maria@example.test').map(e => e.subject)).toEqual(['Rescheduled: 3 bookings']);

    // The one between them goes alone; its time is free again, the others stay.
    expect((await visitor().post(`/site-api/bookings/by-token/${second}/cancel`)).status).toBe(200);
    expect((await rowsOf('maria@example.test')).map(r => r.status)).toEqual(['CONFIRMED', 'CANCELLED', 'CONFIRMED']);
    expect(await db.bookingHost.count({where: {active: true}})).toBe(2);

    // Staff move what is left together too, and see it said.
    const [first] = rows;
    expect((await admin.post(`/site-api/bookings/admin/${first!.id}/move`, {start: at(5, '09:00')})).status).toBe(200);
    expect((await rowsOf('maria@example.test')).map(r => r.startsAt.toISOString())).toEqual([at(3, '11:00'), at(5, '09:00'), at(5, '10:15')]);
    expect(((await db.auditEvent.findFirst({where: {action: 'booking_moved'}}))!.meta as {together: string[]}).together).toHaveLength(2);
    const outside = await admin.post(`/site-api/bookings/admin/${first!.id}/move`, {start: at(5, '20:00'), outside: true});
    expect([outside.status, outside.json.error]).toEqual([200, undefined]);
    expect((await admin.post('/site-api/bookings/admin/999999/move', {start: at(5, '09:00')})).status).toBe(404);
  });

  it('two clients at once: never the same time, never half a chain; a new time is all or nothing too', async () => {
    await combine();
    // Chains and single bookings that run into one another.
    const wants: [string, string[]][] = [[at(3), ['colour', 'wash']], [at(3, '10:30'), ['colour']], [at(3, '11:00'), []], [at(3, '09:00'), ['colour', 'wash']], [at(3), ['wash']], [at(3, '11:30'), ['wash']]];
    const results = await Promise.all(Array.from({length: 24}, (_, i) => book(wants[i % wants.length]![0], wants[i % wants.length]![1], {email: `race${i}@example.test`})));
    expect(results.filter(r => r.status !== 201 && r.status !== 409).map(r => r.json)).toEqual([]);
    const rows = await db.booking.findMany({orderBy: {startsAt: 'asc'}});
    expect(rows.length).toBeGreaterThan(0);
    for (const [i, r] of rows.entries()) if (i) expect(r.startsAt.getTime()).toBeGreaterThanOrEqual(rows[i - 1]!.endsAt.getTime());
    for (const s of await db.bookingSeries.findMany()) expect(rows.filter(r => r.seriesId === s.id)).toHaveLength(s.size);

    // Two chains moved to the same morning at once: one gets it, the other is as it was.
    await db.$executeRaw`TRUNCATE "bookings", "booking_hosts", "booking_series", "booking_attempts" CASCADE`;
    const [one, two] = ['one@example.test', 'two@example.test'] as const;
    expect((await book(at(6), ['colour', 'wash'], {email: one})).status).toBe(201);
    expect((await book(at(7), ['colour', 'wash'], {email: two})).status).toBe(201);
    const ids = await Promise.all([one, two].map(async e => (await rowsOf(e))[0]!.id));
    const moved = await Promise.all(ids.map((id, i) => admin.post(`/site-api/bookings/admin/${id}/move`, {start: at(8, i ? '10:30' : '10:00')})));
    expect(moved.map(r => r.status).sort()).toEqual([200, 409]);
    const days = await Promise.all([one, two].map(async e => new Set((await rowsOf(e)).map(r => r.startsAt.toISOString().slice(0, 10)))));
    expect(days.map(d => d.size)).toEqual([1, 1]);
    expect(days.filter(d => d.has(day(8)))).toHaveLength(1);
    expect(await db.bookingHost.count({where: {active: true}})).toBe(6);
  });

  it('each service keeps its own rules, and a kept time covers them all', async () => {
    await combine();
    expect((await edit(cut, {holdMin: 5, allowGuests: true, seriesMax: 4})).status).toBe(200);
    const one = visitor();
    const kept = await one.post('/site-api/bookings/hold', {appointment: 'cut', start: at(3), extras: ['colour', 'wash']});
    expect(kept.json).toMatchObject({hold: expect.any(String)});
    // Nobody else gets the end of it meanwhile; the one who keeps it does.
    expect((await book(at(3, '11:00'), [])).status).toBe(409);
    expect((await times('/site-api/appointments/cut/slots')).includes('11:00')).toBe(false);
    expect((await book(at(3), ['colour', 'wash'], {email: 'maria@example.test', hold: kept.json.hold}, one)).status).toBe(201);
    expect(await db.slotHold.count()).toBe(0);

    // She has a Wash coming: nothing of the next chain is booked.
    const again = await book(at(5), ['wash'], {email: 'maria@example.test'});
    expect(again.json.error).toBe('already_booked');
    expect((await edit(cut, {allowRepeat: true})).status).toBe(200);
    const next = await book(at(5), ['wash'], {email: 'maria@example.test'});
    expect([next.json.error, next.json.message]).toEqual(['already_booked', expect.stringContaining('“Wash”')]);
    expect(await db.booking.count()).toBe(3);

    // Who may book, guests, a repeat: said on the form.
    expect((await edit(colour, {emailRule: 'ALLOW', emailDomains: ['work.example']})).status).toBe(200);
    expect((await book(at(5), ['colour'])).json).toMatchObject({fields: {email: expect.any(String)}});
    expect((await book(at(5), ['wash'], {guests: ['a@example.test']})).json).toMatchObject({fields: {guests: expect.any(String)}});
    expect((await book(at(5), ['wash'], {repeat: {every: 'WEEK', starts: [at(5), at(12)]}})).json).toMatchObject({fields: {repeat: expect.any(String)}});
    expect(await db.booking.count()).toBe(3);

    // Handed to a colleague: only that one, at the same time.
    const ana = (await db.user.create({data: {email: 'ana@example.test', passwordHash: 'x', name: 'Ana'}})).id;
    await letHost(ana);
    await service('Hers', {hostId: ana});
    const [, second] = await rowsOf('maria@example.test');
    expect((await admin.post(`/site-api/bookings/admin/${second!.id}/move`, {hostId: ana})).status).toBe(200);
    expect((await rowsOf('maria@example.test')).map(r => r.hostId)).toEqual([host, ana, host]);
    // And from there they still move together, each with its own host.
    expect((await admin.post(`/site-api/bookings/admin/${second!.id}/move`, {start: at(6, '10:30')})).status).toBe(200);
    expect((await rowsOf('maria@example.test')).map(r => [r.startsAt.toISOString(), r.hostId])).toEqual([[at(6), host], [at(6, '10:30'), ana], [at(6, '11:15'), host]]);

    // Somebody who manages only their own can't move a colleague's along, nor touch bookings that aren't theirs.
    const own = await signedIn(app, 'own@example.test', undefined, '203.0.113.7');
    const ownId = await userId('own@example.test');
    const perms = await db.permission.findMany({where: {codename: {in: ['site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    const role = await db.role.create({data: {slug: 'host', name: 'Host', permissions: {create: perms.map(p => ({permissionId: p.id}))}}});
    await db.userRole.create({data: {userId: ownId, roleId: role.id}});
    await service('Theirs', {hostId: ownId});
    const [mine] = await rowsOf('maria@example.test');
    for (const path of ['move', 'cancel']) expect((await own.post(`/site-api/${path === 'move' ? 'bookings' : 'visits'}/admin/${mine!.id}/${path}`, {start: at(7)})).status).toBe(404);
    expect((await own.get(`/site-api/visits/admin/${mine!.id}`)).status).toBe(404);
    await db.booking.update({where: {id: mine!.id}, data: {hostId: ownId}});
    await db.bookingHost.updateMany({where: {bookingId: mine!.id}, data: {hostId: ownId}});
    const along = await own.post(`/site-api/bookings/admin/${mine!.id}/move`, {start: at(7)});
    expect([along.status, along.json.error]).toEqual([409, 'not_allowed']);
  });
});
