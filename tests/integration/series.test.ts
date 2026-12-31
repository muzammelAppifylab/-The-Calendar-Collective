import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, letHost, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** One service booked several times in one go (K1): all or nothing, one email, one place to see them. */

const day = (days: number) => addDays(new Date().toISOString().slice(0, 10), days);
const at = (days: number, hour = 10) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const weekly = (count: number, hour = 10, first = 3) => Array.from({length: count}, (_, i) => at(first + i * 7, hour));
let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
const HOURS = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));

describe.skipIf(!DATABASE_URL)('a booking that repeats (integration, real Postgres)', () => {
  let admin: Browser;
  let host: number;
  let pool: number[];

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    await owner.get('/site-api/me');
    host = await userId('admin@example.test');
    expect((await owner.request('PUT', `/site-api/admin/users/${host}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await db.user.createMany({data: ['Ana', 'Ben'].map(name => ({email: `${name.toLowerCase()}@example.test`, passwordHash: 'x', name}))});
    pool = await Promise.all(['ana', 'ben'].map(n => userId(`${n}@example.test`)));
    await letHost(...pool);
  });

  const service = async (over: Record<string, unknown> = {}) => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Lesson', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, bookingWindowDays: 60, status: 'LIVE', weeklyHours: HOURS, questions: [], seriesMax: 8, ...over});
    expect(made.json).toMatchObject({appointment: {}});
    return (made.json.appointment as {id: number}).id;
  };
  const book = (starts: string[], over: Record<string, unknown> = {}, who = visitor()) =>
    who.post('/site-api/bookings', {appointment: 'lesson', start: starts[0], timezone: 'Europe/London', firstName: 'Maria', lastName: 'Lopez', email: `g${ip}@example.test`, answers: {}, ...(starts.length > 1 ? {repeat: {every: 'WEEK', starts}} : {}), ...over});
  const rowsOf = (email: string) => db.booking.findMany({where: {email}, orderBy: {startsAt: 'asc'}, include: {hosts: true}});
  const mails = (to: string) => emails.filter(e => e.to === to);
  const tokenOf = (to: string) => mails(to).find(e => e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;
  /** Nothing of a refused set is left: no booking, no time taken, no count, no row of its own. */
  const nothing = async () => {
    expect(await db.booking.count()).toBe(0);
    expect(await db.bookingHost.count()).toBe(0);
    expect(await db.bookingSeries.count()).toBe(0);
    expect(Number((await db.$queryRaw<{n: bigint}[]>`SELECT count(*) AS n FROM "booking_fx_queue"`)[0]!.n)).toBe(0);
  };

  it('is off until the owner turns it on, and only for a free one-to-one service booked at once', async () => {
    const id = await service({seriesMax: undefined});
    const max = async () => ((await visitor().get('/site-api/appointments/lesson')).json.appointment as {repeatMax: number}).repeatMax;
    expect(await max()).toBe(0);
    expect((await book(weekly(2))).status).toBe(422);
    expect((await visitor().get(`/site-api/repeat/lesson?start=${at(3)}&every=WEEK&count=3`)).status).toBe(404);
    const edit = (body: Record<string, unknown>) => admin.request('PATCH', `/site-api/appointments/manage/${id}`, body);
    for (const seriesMax of [1, 25, 'x']) expect((await edit({seriesMax})).status).toBe(422);
    expect((await edit({seriesMax: 24})).status).toBe(200);
    expect(await max()).toBe(24);
    expect((await edit({maxUpcoming: 4})).status).toBe(200);
    expect(await max()).toBe(4);
    expect((await edit({approval: 'ALWAYS'})).status).toBe(200);
    expect(await max()).toBe(0);
    expect((await edit({approval: 'OFF', offerTimes: 3})).status).toBe(200);
    expect(await max()).toBe(0);
    expect((await edit({offerTimes: 0, capacity: 5})).status).toBe(200);
    expect(await max()).toBe(0);
    await nothing();
  });

  it('shows each date as it is, then books them all with one email and one page', async () => {
    await service();
    await db.busyBlock.create({data: {hostId: host, startsAt: new Date(at(10)), endsAt: new Date(at(10, 11))}});
    const seen = await visitor().get(`/site-api/repeat/lesson?start=${at(3)}&every=WEEK&count=4`);
    expect(seen.json).toMatchObject({sameHost: true, visits: [{start: at(3), state: 'free'}, {start: at(10), state: 'taken'}, {start: at(17), state: 'free'}, {start: at(24), state: 'free'}]});
    const far = await visitor().get(`/site-api/repeat/lesson?start=${at(50)}&every=WEEK&count=3`);
    expect((far.json.visits as {state: string}[]).map(v => v.state)).toEqual(['free', 'free', 'closed']);

    const starts = [at(3), at(10, 14), at(24)];
    const made = await book(starts, {email: 'maria@example.test'});
    expect(made.status).toBe(201);
    expect((made.json.booking as {set: object}).set).toMatchObject({kind: 'SERIES', every: 'WEEK', visits: starts.map(start => ({title: 'Lesson', start}))});
    const rows = await rowsOf('maria@example.test');
    expect(rows.map(r => [r.startsAt.toISOString(), r.status, r.seriesPosition, r.hosts.length])).toEqual(starts.map((s, i) => [s, 'CONFIRMED', i, 1]));
    expect(new Set(rows.map(r => r.seriesId)).size).toBe(1);

    const client = mails('maria@example.test');
    expect(client.map(e => e.subject)).toEqual(['Confirmed: Lesson']);
    expect(client[0]!.text).toContain('Your 3 bookings for Lesson are confirmed.');
    expect(client[0]!.text).toMatch(/1\. .*\nJoin: .*\n2\. .*\nJoin: .*\n3\. /);
    expect(mails('admin@example.test').filter(e => e.subject?.startsWith('New booking'))).toHaveLength(1);

    const token = tokenOf('maria@example.test');
    const all = await visitor().get(`/site-api/visits/${token}`);
    const visits = all.json.visits as {current: boolean; path: string; canCancel: boolean}[];
    expect(visits.map(v => [v.current, v.canCancel])).toEqual([[true, true], [false, true], [false, true]]);
    // Each visit has a page of its own, and from there the others are seen too.
    const second = visits[1]!.path.split('/')[3]!;
    expect((await visitor().get(`/site-api/bookings/by-token/${second}`)).json.booking).toMatchObject({startsAt: at(10, 14), inSet: true});
    expect(((await visitor().get(`/site-api/visits/${second}`)).json.visits as unknown[]).length).toBe(3);
    const file = String((await visitor().get(`/site-api/visits/${token}/invite.ics`)).json.text);
    expect(file.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect((await visitor().get(`/site-api/visits/${'x'.repeat(43)}`)).status).toBe(404);
  });

  it('all or nothing: one date gone, and nothing is left behind', async () => {
    const id = await service();
    // Taken after the page was read; the last one, so the others were in already.
    await db.busyBlock.create({data: {hostId: host, startsAt: new Date(at(17)), endsAt: new Date(at(17, 11))}});
    const gone = await book(weekly(3), {}, visitor());
    expect([gone.status, gone.json.error, gone.json.at]).toEqual([409, 'set_unavailable', at(17)]);
    await nothing();
    await db.busyBlock.deleteMany();
    // The service's own limit counts the visits before it.
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {maxPerMonth: 1, bookingWindowDays: 90})).status).toBe(200);
    const limited = await book([at(3), addDays(day(3), 1) + 'T10:00:00.000Z', at(5)]);
    expect([limited.status, limited.json.error]).toEqual([409, 'set_unavailable']);
    await nothing();
    // More than the owner allows, a time outside the hours asked for, guests: said before anything is tried.
    expect((await book(weekly(9))).status).toBe(422);
    expect((await book(weekly(3), {guests: ['a@example.test']})).status).toBe(422);
    expect((await book([at(3), at(80), at(100)])).status).toBe(409);
    await nothing();
  });

  it('the same press twice is one set; “one upcoming per person” and “at most N” hold', async () => {
    const id = await service();
    const who = visitor();
    const body = {appointment: 'lesson', start: at(3), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: {}, repeat: {every: 'WEEK', starts: weekly(3)}};
    const key = {'idempotency-key': 'one-press-of-the-button'};
    const twice = await Promise.all([who.request('POST', '/site-api/bookings', body, key), who.request('POST', '/site-api/bookings', body, key)]);
    expect(twice.map(r => r.status).every(s => s === 201 || s === 409)).toBe(true);
    expect((await who.request('POST', '/site-api/bookings', body, key)).status).toBe(201);
    expect(await db.booking.count()).toBe(3);
    // The first visit over: the later ones still count as their upcoming booking.
    const [first] = await rowsOf('maria@example.test');
    await db.booking.update({where: {id: first!.id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    const again = async (starts: string[]) => {
      await db.bookingAttempt.deleteMany();
      return book(starts, {email: 'maria@example.test'});
    };
    expect((await again([at(4, 15)])).json.error).toBe('already_booked');
    expect((await again(weekly(2, 16))).json.error).toBe('already_booked');
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {maxUpcoming: 4})).status).toBe(200);
    expect((await again(weekly(3, 16))).json.error).toBe('too_many_bookings');
    expect((await again(weekly(2, 16))).status).toBe(201);
    expect(await db.booking.count()).toBe(5);
  });

  it('two clients at once: never the same time, never half a set', async () => {
    await service();
    // Overlapping sets in different orders, and single bookings between them.
    const sets = [weekly(4), weekly(4, 10, 10), weekly(3, 10, 17), [at(24)], weekly(4), [at(10)]];
    const results = await Promise.all(Array.from({length: 24}, (_, i) => book(sets[i % sets.length]!, {email: `race${i}@example.test`})));
    expect(results.filter(r => r.status !== 201 && r.status !== 409).map(r => r.json)).toEqual([]);
    expect(results.filter(r => r.status === 201).length).toBeGreaterThan(0);
    const rows = await db.booking.findMany({select: {startsAt: true, seriesId: true}});
    expect(new Set(rows.map(r => r.startsAt.getTime())).size).toBe(rows.length);
    for (const s of await db.bookingSeries.findMany()) expect(rows.filter(r => r.seriesId === s.id)).toHaveLength(s.size);
    expect(await db.bookingHost.count({where: {active: true}})).toBe(rows.length);
  });

  it('hosts who take turns: the same one every time, counted for each visit', async () => {
    const id = await service({assignment: 'ROUND_ROBIN', rrMode: 'EQUAL', hosts: pool.map((userId, i) => ({userId, priority: 5 - i}))});
    const [ana, ben] = pool as [number, number];
    // Ana comes first but is busy on the third date.
    await db.busyBlock.create({data: {hostId: ana, startsAt: new Date(at(17)), endsAt: new Date(at(17, 11))}});
    const made = await book(weekly(5), {email: 'maria@example.test'});
    expect(made.status).toBe(201);
    expect((made.json.booking as {host: string}).host).toBe('Ben');
    expect((await rowsOf('maria@example.test')).map(r => r.hostId)).toEqual(Array(5).fill(ben));
    expect((await db.appointmentHost.findMany({where: {appointmentId: id}, orderBy: {userId: 'asc'}, select: {rrCount: true}})).map(h => h.rrCount)).toEqual([0, 5]);
    // Now nobody has all of them, though each date has somebody.
    await db.busyBlock.create({data: {hostId: ben, startsAt: new Date(at(24, 12)), endsAt: new Date(at(24, 13))}});
    const seen = await visitor().get(`/site-api/repeat/lesson?starts=${[at(17, 12), at(24, 12)].join(',')}`);
    expect(seen.json).toMatchObject({sameHost: true});
    await db.busyBlock.create({data: {hostId: ana, startsAt: new Date(at(17, 12)), endsAt: new Date(at(17, 13))}});
    const split = await visitor().get(`/site-api/repeat/lesson?starts=${[at(17, 12), at(24, 12)].join(',')}`);
    expect(split.json).toMatchObject({sameHost: false, visits: [{state: 'free'}, {state: 'taken'}]});
    const none = await book([at(17, 12), at(24, 12)]);
    expect([none.status, none.json.error]).toEqual([409, 'set_unavailable']);
    expect(await db.booking.count()).toBe(5);
    expect(await db.bookingSeries.count()).toBe(1);
  });

  it('one is moved or cancelled alone; all that are left go at once, with one email', async () => {
    const id = await service();
    expect((await book(weekly(5), {email: 'maria@example.test'})).status).toBe(201);
    const token = tokenOf('maria@example.test');
    const visits = (await visitor().get(`/site-api/visits/${token}`)).json.visits as {path: string}[];
    const link = (i: number) => visits[i]!.path.split('/')[3];
    expect((await visitor().post(`/site-api/bookings/by-token/${link(1)}/reschedule`, {start: at(11, 9)})).status).toBe(200);
    expect((await visitor().post(`/site-api/bookings/by-token/${link(2)}/cancel`)).status).toBe(200);
    expect(mails('maria@example.test').map(e => e.subject)).toEqual(['Confirmed: Lesson', 'Rescheduled: Lesson', 'Cancelled: Lesson']);
    expect((await rowsOf('maria@example.test')).map(r => r.status)).toEqual(['CONFIRMED', 'CONFIRMED', 'CANCELLED', 'CONFIRMED', 'CONFIRMED']);
    // The first can no longer be cancelled online: the others are.
    const [first] = await rowsOf('maria@example.test');
    await db.booking.update({where: {id: first!.id}, data: {startsAt: new Date(Date.now() + 3_600_000), endsAt: new Date(Date.now() + 7_200_000)}});
    emails.length = 0;
    const rest = await visitor().post(`/site-api/visits/${token}/cancel`, {reason: 'Moving away'});
    expect(rest.json).toMatchObject({ok: true, cancelled: 3, left: 1});
    expect(mails('maria@example.test').map(e => e.subject)).toEqual(['Cancelled: Lesson']);
    expect(mails('maria@example.test')[0]!.text).toMatch(/1\. .*\n2\. .*\n3\. /);
    expect(mails('admin@example.test').filter(e => e.subject?.startsWith('Cancelled'))).toHaveLength(1);
    expect(await db.bookingHost.count({where: {active: true}})).toBe(1);
    expect((await visitor().post(`/site-api/visits/${token}/cancel`)).status).toBe(409);

    // Staff, from any of them; somebody who may not gets nothing.
    expect((await book(weekly(3, 14), {email: 'sam@example.test'})).status).toBe(201);
    const [one] = await rowsOf('sam@example.test');
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.9');
    expect((await member.get(`/site-api/visits/admin/${one!.id}`)).status).toBe(403);
    expect((await member.post(`/site-api/visits/admin/${one!.id}/cancel`)).status).toBe(403);
    expect((await admin.get(`/site-api/visits/admin/${one!.id}`)).json).toMatchObject({kind: 'SERIES', every: 'WEEK', left: 3});
    expect((await admin.get('/site-api/visits/admin/999999')).status).toBe(404);
    expect((await admin.post('/site-api/visits/admin/999999/cancel')).status).toBe(404);
    expect((await admin.post(`/site-api/visits/admin/${one!.id}/cancel`, {reason: 'The studio is closed'})).json).toMatchObject({cancelled: 3});
    expect(mails('sam@example.test').filter(e => e.subject === 'Cancelled: Lesson')).toHaveLength(1);
    expect(mails('sam@example.test').at(-1)!.text).toContain('The studio is closed');
    expect(await db.auditEvent.count({where: {action: 'booking_set_cancelled'}})).toBe(1);
    const list = await admin.get('/site-api/bookings/admin?status=CONFIRMED');
    expect((list.json.items as {set: object | null; appointment: {id: number}}[]).map(b => [b.appointment.id, b.set])).toEqual([[id, {id: expect.any(Number), position: 1}]]);
  });

  it('a host who turned an email off gets none for a set either, unless a refund is owed; the news link is in the one email', async () => {
    await service();
    const quiet = (body: Record<string, boolean>) => admin.request('PUT', '/site-api/notice-choices', body);
    expect((await quiet({booked: false, cancelled: false})).status).toBe(200);
    expect((await admin.request('PUT', '/site-api/booking-settings', {newsEnabled: true})).status).toBe(200);
    emails.length = 0;
    expect((await book(weekly(3), {email: 'set@example.test', news: true})).status).toBe(201);
    const [confirmed, ...more] = mails('set@example.test');
    expect(more).toHaveLength(0);
    const ref = /\/news\/([\w.-]+)\//.exec(confirmed!.text ?? '')![1]!;
    expect((await visitor().post(`/site-api/news/${ref}`, {})).status).toBe(200);
    expect((await db.emailConsent.findMany({select: {email: true}})).map(r => r.email)).toEqual(['set@example.test']);
    expect((await visitor().post(`/site-api/visits/${tokenOf('set@example.test')}/cancel`, {})).status).toBe(200);
    expect(mails('admin@example.test')).toHaveLength(0);
    expect(mails('set@example.test')).toHaveLength(2);
    // Money to give back: they hear of it all the same.
    expect((await book(weekly(2, 12), {email: 'paid@example.test'})).status).toBe(201);
    await db.booking.updateMany({where: {email: 'paid@example.test'}, data: {needsRefund: true}});
    expect((await visitor().post(`/site-api/visits/${tokenOf('paid@example.test')}/cancel`, {})).status).toBe(200);
    expect(mails('admin@example.test').map(e => e.subject)).toEqual(['Cancelled: Lesson']);
    expect(mails('admin@example.test')[0]!.text).toContain('A refund is owed.');
    expect(mails('paid@example.test').at(-1)!.text).toContain('Your payment will be refunded.');
  });

  it('a corrected address gets the whole set again, the old link shows nothing', async () => {
    await service();
    expect((await book(weekly(3), {email: 'wrong@example.test'})).status).toBe(201);
    const old = tokenOf('wrong@example.test');
    const [, second] = await rowsOf('wrong@example.test');
    expect((await admin.request('PUT', `/site-api/bookings/admin/${second!.id}/email`, {email: 'right@example.test'})).status).toBe(200);
    expect((await rowsOf('right@example.test')).length).toBe(3);
    expect(mails('right@example.test').map(e => e.subject)).toEqual(['Confirmed: Lesson']);
    expect((await visitor().get(`/site-api/visits/${old}`)).status).toBe(404);
    expect(((await visitor().get(`/site-api/visits/${tokenOf('right@example.test')}`)).json.visits as unknown[]).length).toBe(3);
  });
});
