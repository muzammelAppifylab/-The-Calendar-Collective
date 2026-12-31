import {generateKeyPairSync} from 'node:crypto';

import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {baseUrl, runBookingCleanup} from '../../src/server/booking-notices';
import {runCalendarSync} from '../../src/server/calendar-sync';
import {kickEffects} from '../../src/server/effects';
import {calendarDeps, CALENDAR_SECRET, resetCalendarTokenForTests} from '../../src/server/google-calendar';
import {addDays} from '../../src/server/slots';
import {env} from './support/cloudflare-workers';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * A host's Google calendar against a real Postgres and a small fake of Google (docs/EVERYDAY-BOOKING-CASES.md, job 16):
 * connecting, what is in it blocks, bookings are written, moved and taken out, whose calendar it may be, and what
 * happens when Google is away.
 */

const KEY = JSON.stringify({
  client_email: 'site@my-project.iam.gserviceaccount.com',
  private_key: generateKeyPairSync('rsa', {modulusLength: 2048}).privateKey.export({type: 'pkcs8', format: 'pem'}),
});
const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour: number, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));

interface FakeEvent {
  id: string;
  summary?: string;
  description?: string;
  location?: string;
  status?: string;
  start: {dateTime: string};
  end: {dateTime: string};
}
/** The fake's calendars: what is in them and what we may do there. */
const calendars = new Map<string, {role: 'reader' | 'writer'; events: Map<string, FakeEvent>}>();
let google: 'up' | 'down' = 'up';
let reads = 0;
const asked: string[] = [];
const realFetch = calendarDeps.fetch;
const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), {status});
const refuse = (status: number, reason: string) => json({error: {errors: [{reason}]}}, status);

async function fakeGoogle(url: string, init: RequestInit): Promise<Response> {
  if (google === 'down') throw new Error('away');
  const at = new URL(url);
  if (at.hostname === 'oauth2.googleapis.com') return json({access_token: 'tok', expires_in: 3600});
  expect(at.origin).toBe('https://www.googleapis.com');
  asked.push(`${init.method} ${at.pathname}`);
  const [, id, eventId] = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(at.pathname)!;
  const cal = calendars.get(decodeURIComponent(id!));
  if (!cal) return refuse(404, 'notFound');
  if (init.method === 'GET' && eventId) {
    const one = cal.events.get(eventId);
    return one ? json({id: one.id, status: one.status ?? 'confirmed'}) : refuse(404, 'notFound');
  }
  if (init.method === 'GET') {
    reads++;
    const [from, to] = [Date.parse(at.searchParams.get('timeMin')!), Date.parse(at.searchParams.get('timeMax')!)];
    const items = [...cal.events.values()].filter(e => e.status !== 'cancelled' && Date.parse(e.end.dateTime) > from && Date.parse(e.start.dateTime) < to);
    return json({accessRole: cal.role, timeZone: 'UTC', items});
  }
  if (cal.role !== 'writer') return refuse(403, 'requiredAccessLevel');
  if (init.method === 'DELETE') {
    const one = cal.events.get(eventId!);
    if (!one) return refuse(404, 'notFound');
    if (one.status === 'cancelled') return refuse(410, 'deleted');
    // As Google does: kept, and answered as cancelled.
    one.status = 'cancelled';
    return json(null, 204);
  }
  const event = JSON.parse(String(init.body)) as FakeEvent;
  expect(event.id).toMatch(/^[a-v0-9]{5,1024}$/);
  if (init.method === 'POST' && cal.events.has(event.id)) return refuse(409, 'duplicate');
  cal.events.set(event.id, event);
  return json(event);
}
const theirs = (id: string, start: string, end: string) => calendars.get('ana@gmail.com')!.events.set(id, {id, summary: 'Dentist', start: {dateTime: start}, end: {dateTime: end}});
const listOf = (res: {json: Record<string, unknown>}) => res.json.calendars as Record<string, unknown>[];
const inside = (id: string) => [...(calendars.get(id)?.events.values() ?? [])].filter(e => e.status !== 'cancelled');
const inAna = () => inside('ana@gmail.com');

describe.skipIf(!DATABASE_URL)('Google Calendar (integration, real Postgres)', () => {
  let owner: Browser;
  let ana: Browser;
  let ben: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  afterEach(() => {
    calendarDeps.fetch = realFetch;
    delete env[CALENDAR_SECRET];
  });
  beforeEach(async () => {
    await resetDatabase();
    env[CALENDAR_SECRET] = KEY;
    resetCalendarTokenForTests();
    calendarDeps.fetch = fakeGoogle;
    google = 'up';
    reads = 0;
    asked.length = 0;
    calendars.clear();
    calendars.set('ana@gmail.com', {role: 'writer', events: new Map()});
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    ana = await signedIn(app, 'ana@gmail.com', undefined, '203.0.113.2');
    ben = await signedIn(app, 'ben@example.test', undefined, '203.0.113.3');
    const role = await db.role.upsert({where: {slug: 'cal-host'}, create: {slug: 'cal-host', name: 'Host'}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({
      where: {codename: {in: ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}},
      select: {id: true},
    });
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    for (const email of ['ana@gmail.com', 'ben@example.test']) await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
    await service(ana, {title: 'Haircut'});
  });

  const service = async (browser: Browser, over: Record<string, unknown>) => {
    const res = await browser.post('/site-api/appointments/manage', {
      durationMin: 60,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      weeklyHours: allWeek,
      questions: [],
      locations: [{kind: 'IN_PERSON', value: '1 High Street'}],
      ...over,
    });
    expect(res.status).toBe(201);
  };
  const connect = (browser: Browser, calendarId = 'ana@gmail.com', over: Record<string, unknown> = {}) => browser.request('PUT', '/site-api/calendars', {calendarId, ...over});
  /** Another calendar than the one of the address they sign in with: the owner connects it for them. */
  const connectFor = async (email: string, calendarId: string) => owner.request('PUT', '/site-api/calendars', {calendarId, hostId: await userId(email)});
  let ip = 10;
  const book = (hour: number, over: Record<string, unknown> = {}) =>
    new Browser(app, `198.51.100.${ip++}`).post('/site-api/bookings', {
      appointment: 'haircut',
      start: slot(hour),
      timezone: 'UTC',
      firstName: 'Maria',
      lastName: 'Lopez',
      email: `maria${hour}@example.test`,
      answers: {},
      ...over,
    });
  const busy = () => db.busyBlock.findMany({where: {kind: 2}, select: {startsAt: true, endsAt: true}, orderBy: {startsAt: 'asc'}});
  const calendarId = async (address = 'ana@gmail.com') => (await db.connectedCalendar.findFirstOrThrow({where: {calendarId: address}, select: {id: true}})).id;
  const due = () => db.connectedCalendar.updateMany({data: {checkedAt: new Date(0)}});

  it('connects, blocks what is in it, and says nothing about what it is', async () => {
    theirs('d1', slot(10), slot(11));
    const before = await ana.get('/site-api/calendars');
    expect(before.json).toMatchObject({state: 'ready', shareWith: 'site@my-project.iam.gserviceaccount.com', calendars: []});
    const res = await connect(ana, ' Ana@Gmail.com ');
    expect(res.status).toBe(200);
    expect(listOf(res)[0]).toMatchObject({calendarId: 'ana@gmail.com', canWrite: true, problem: null});
    expect(await busy()).toEqual([{startsAt: new Date(slot(10)), endsAt: new Date(slot(11))}]);
    expect((await book(10)).status).toBe(409);
    expect((await book(11)).status).toBe(201);
    // Time off lists only time off.
    expect((await ana.get('/site-api/time-off')).json.items).toEqual([]);
    expect(await db.auditEvent.count({where: {action: 'calendar_connected'}})).toBe(1);
  });

  it('a meeting added a minute ago still counts, for booking and for moving', async () => {
    await connect(ana);
    expect((await book(9)).status).toBe(201);
    theirs('new', slot(14), slot(15));
    expect(await busy()).toEqual([]);
    expect((await book(14)).status).toBe(409);
    const {id} = await db.booking.findFirstOrThrow({select: {id: true}});
    theirs('new2', slot(16), slot(17));
    expect((await ana.post(`/site-api/bookings/admin/${id}/move`, {start: slot(16)})).status).toBe(409);
  });

  it('writes a booking, moves it, takes it out; its own events never block', async () => {
    await connect(ana);
    expect((await book(9)).status).toBe(201);
    const [event] = inAna();
    expect(event).toMatchObject({summary: 'Haircut · Maria', location: '1 High Street', start: {dateTime: slot(9)}, end: {dateTime: slot(10)}});
    expect(JSON.stringify(event)).not.toMatch(/Lopez|maria9@/);
    const {id} = await db.booking.findFirstOrThrow({select: {id: true}});
    await due();
    await runCalendarSync(db, {});
    expect(await busy()).toEqual([]);

    expect((await ana.post(`/site-api/bookings/admin/${id}/move`, {start: slot(12)})).status).toBe(200);
    expect(inAna().map(e => e.start.dateTime)).toEqual([slot(12)]);
    expect((await ana.post(`/site-api/bookings/admin/${id}/cancel`, {reason: 'Ill'})).status).toBe(200);
    expect(inAna()).toEqual([]);
    // One confirmation, one move, one cancel: the calendar sends nobody anything.
    expect(emails.filter(e => e.to === 'maria9@example.test')).toHaveLength(3);
  });

  it('a group session is one event, and its other seats stay bookable', async () => {
    await service(ana, {title: 'Yoga', capacity: 5});
    await connect(ana);
    const one = await book(9, {appointment: 'yoga', email: 'a@example.test'});
    expect(one.status).toBe(201);
    await due();
    await runCalendarSync(db, {});
    expect((await book(9, {appointment: 'yoga', email: 'b@example.test'})).status).toBe(201);
    expect(inAna().map(e => e.summary)).toEqual(['Yoga']);
    const rows = await db.booking.findMany({select: {id: true}, orderBy: {id: 'asc'}});
    await ana.post(`/site-api/bookings/admin/${rows[0]!.id}/cancel`, {});
    expect(inAna()).toHaveLength(1);
    await ana.post(`/site-api/bookings/admin/${rows[1]!.id}/cancel`, {});
    expect(inAna()).toHaveLength(0);
  });

  it('bookings made before it was connected are written in, and nobody is emailed again', async () => {
    expect((await book(9)).status).toBe(201);
    const sent = emails.length;
    await connect(ana);
    expect(inAna()).toHaveLength(1);
    expect(emails).toHaveLength(sent);
  });

  it('only one’s own: not a colleague’s calendar, not another host’s settings', async () => {
    // Ana's other calendar, shared with the site and connected by nobody yet: a colleague who knows its address can't take it.
    calendars.set('ana.private@gmail.com', {role: 'writer', events: new Map()});
    const first = await connect(ben, 'ana.private@gmail.com');
    const address = await connect(ben, 'ana@gmail.com');
    const unknown = await connect(ben, 'nobody@gmail.com');
    for (const res of [first, address, unknown]) expect([res.status, res.json.error, res.json.fields]).toEqual([409, 'calendar_own_only', unknown.json.fields]);
    expect(await db.connectedCalendar.count()).toBe(0);
    expect((await ben.get('/site-api/calendars')).json.anyAddress).toBe(false);

    // Their own one they connect; the other one the owner connects for them. After that it can be connected again.
    expect((await connect(ana)).status).toBe(200);
    expect((await connect(ana, 'ana.private@gmail.com')).json.error).toBe('calendar_own_only');
    const helped = await connectFor('ana@gmail.com', 'ana.private@gmail.com');
    expect([helped.status, helped.json.anyAddress]).toEqual([200, true]);
    expect((await connect(ana, 'ana.private@gmail.com')).status).toBe(200);
    // Nor does the owner give one person's calendar to another.
    for (const id of ['ana@gmail.com', 'ana.private@gmail.com', 'nobody@gmail.com']) expect((await connectFor('ben@example.test', id)).json.error).toBe('calendar_not_shared');

    // An address nobody proved is theirs isn't theirs.
    calendars.set('ben@example.test', {role: 'writer', events: new Map()});
    await db.user.update({where: {email: 'ben@example.test'}, data: {emailVerifiedAt: null}});
    expect((await connect(ben, 'ben@example.test')).status).not.toBe(200);

    const anaId = await userId('ana@gmail.com');
    expect((await ben.get(`/site-api/calendars?hostId=${anaId}`)).status).toBe(404);
    expect((await connect(ben, 'ben@gmail.com', {hostId: anaId})).status).toBe(404);
    expect((await ben.request('DELETE', `/site-api/calendars/${await calendarId()}`)).status).toBe(404);
    expect((await new Browser(app).get('/site-api/calendars')).status).toBe(401);
    expect((await connect(ana, 'not an address')).status).toBe(422);
  });

  it('Google away: bookings go on with what was read last, and the event is written later', async () => {
    theirs('d1', slot(10), slot(11));
    await connect(ana);
    google = 'down';
    expect((await book(10)).status).toBe(409);
    expect((await book(12)).status).toBe(201);
    expect(emails.some(e => e.to === 'maria12@example.test')).toBe(true);
    await due();
    expect(await runCalendarSync(db, {})).toEqual({read: 0, failed: 1});
    expect(await busy()).toHaveLength(1);
    expect(listOf(await ana.get('/site-api/calendars'))[0]).toMatchObject({problem: null});
    expect(await db.bookingFxQueue.count()).toBe(1);
  });

  it('Google away: who waits for a time still hears at once that it is free, and once only', async () => {
    const day = slot(10).slice(0, 10);
    await db.appointment.updateMany({data: {waitMin: 15}});
    await db.weeklyHours.updateMany({data: {startMin: 600, endMin: 660}});
    await connect(ana);
    expect((await book(10)).status).toBe(201);
    const wait = await new Browser(app, '198.51.100.200').post('/site-api/waiting-list', {appointment: 'haircut', name: 'Wanda', email: 'wanda@example.test', timezone: 'UTC', from: day, until: day});
    expect(wait.status, JSON.stringify(wait.json)).toBe(201);
    const told = () => emails.filter(e => e.to === 'wanda@example.test' && e.subject?.startsWith('A time opened')).length;
    google = 'down';
    const {id} = await db.booking.findFirstOrThrow({select: {id: true}});
    expect((await ana.post(`/site-api/bookings/admin/${id}/cancel`, {})).status).toBe(200);
    expect(told()).toBe(1);
    // The event is still to be taken out.
    expect(await db.bookingFxQueue.count()).toBe(1);
    google = 'up';
    await db.$executeRaw`UPDATE "booking_fx_queue" SET "next_at" = now()`;
    await kickEffects(null);
    expect([inAna().length, await db.bookingFxQueue.count(), told()]).toEqual([0, 0, 1]);
  });

  it('no longer shared: the host is told, what it blocked stays, and sharing it again clears it', async () => {
    theirs('d1', slot(10), slot(11));
    await connect(ana);
    const kept = calendars.get('ana@gmail.com')!;
    calendars.delete('ana@gmail.com');
    await due();
    await runCalendarSync(db, {});
    expect(listOf(await ana.get('/site-api/calendars'))[0]).toMatchObject({problem: 'not_shared'});
    expect(await busy()).toHaveLength(1);
    expect((await book(12)).status).toBe(201);
    calendars.set('ana@gmail.com', kept);
    expect(listOf(await connect(ana))[0]).toMatchObject({problem: null});
    expect(inAna().filter(e => e.summary?.startsWith('Haircut'))).toHaveLength(1);
  });

  it('shared to look at only: it blocks, and nothing is written', async () => {
    theirs('d1', slot(10), slot(11));
    calendars.get('ana@gmail.com')!.role = 'reader';
    expect(listOf(await connect(ana))[0]).toMatchObject({canWrite: false, problem: null});
    expect((await book(10)).status).toBe(409);
    expect((await book(12)).status).toBe(201);
    expect(inAna()).toHaveLength(1);
    expect(await db.bookingFxQueue.count()).toBe(0);
  });

  it('disconnected: its times stop blocking; an erased client’s name leaves it; a deleted account takes it along', async () => {
    theirs('d1', slot(10), slot(11));
    await connect(ana);
    expect((await book(9)).status).toBe(201);
    const booking = await db.booking.findFirstOrThrow({select: {id: true}});
    await db.booking.update({where: {id: booking.id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    expect((await owner.post(`/site-api/contacts/g${booking.id}/erase`, {})).status).toBe(200);
    expect(inAna().map(e => e.id)).toEqual(['d1']);

    const res = await ana.request('DELETE', `/site-api/calendars/${await calendarId()}`);
    expect(res.json.calendars).toEqual([]);
    expect(await busy()).toEqual([]);
    expect((await book(10)).status).toBe(201);

    calendars.set('ben@example.test', {role: 'writer', events: new Map([['d2', {id: 'd2', summary: 'Dentist', start: {dateTime: slot(10)}, end: {dateTime: slot(11)}}]])});
    await connect(ben, 'ben@example.test');
    expect(await db.connectedCalendar.count()).toBe(1);
    await db.user.delete({where: {id: await userId('ben@example.test')}});
    await runBookingCleanup(db);
    expect(await db.connectedCalendar.count()).toBe(0);
    expect(await busy()).toEqual([]);
  });

  it('what changed while Google refused us is put right once it works again', async () => {
    await connect(ana);
    expect((await book(9)).status).toBe(201);
    expect((await book(11)).status).toBe(201);
    const [first, second] = await db.booking.findMany({orderBy: {id: 'asc'}, select: {id: true}});
    await db.connectedCalendar.updateMany({data: {problem: 'key'}});
    expect((await ana.post(`/site-api/bookings/admin/${first!.id}/cancel`, {})).status).toBe(200);
    expect((await ana.post(`/site-api/bookings/admin/${second!.id}/move`, {start: slot(15)})).status).toBe(200);
    expect(inAna().map(e => e.start.dateTime).sort()).toEqual([slot(9), slot(11)]);
    await due();
    await runCalendarSync(db, {});
    await kickEffects(null);
    expect(inAna().map(e => e.start.dateTime)).toEqual([slot(15)]);
  });

  it('erasing a client tells nobody anything', async () => {
    await connect(ana);
    expect((await book(9)).status).toBe(201);
    const {id} = await db.booking.findFirstOrThrow({select: {id: true}});
    await db.booking.update({where: {id}, data: {status: 'CANCELLED', cancelReason: 'host', cancelledAt: new Date(), lastNotice: null}});
    emails.length = 0;
    expect((await owner.post(`/site-api/contacts/g${id}/erase`, {})).status).toBe(200);
    expect(emails).toEqual([]);
    expect(inAna()).toEqual([]);
  });

  it('who only looks sees the calendar’s address masked', async () => {
    await connect(ana);
    const role = await db.role.create({data: {slug: 'looker', name: 'Looker'}, select: {id: true}});
    const {id} = await db.permission.findFirstOrThrow({where: {codename: 'site:setup:read'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId: id}});
    const looker = await signedIn(app, 'looker@example.test', undefined, '203.0.113.9');
    await db.userRole.create({data: {userId: await userId('looker@example.test'), roleId: role.id}});
    const res = await looker.get(`/site-api/calendars?hostId=${await userId('ana@gmail.com')}`);
    expect(listOf(res)[0]).toMatchObject({calendarId: 'a•••@gmail.com'});
    expect(listOf(await ana.get('/site-api/calendars'))[0]).toMatchObject({calendarId: 'ana@gmail.com'});
  });

  const sync = async () => {
    await due();
    await runCalendarSync(db, {});
    await kickEffects(null);
  };
  const change = (browser: Browser, id: number, body: Record<string, unknown>) => browser.request('PATCH', `/site-api/calendars/${id}`, body);

  describe('several calendars', () => {
    beforeEach(() => void calendars.set('family@group.calendar.google.com', {role: 'writer', events: new Map()}));
    const FAMILY = 'family@group.calendar.google.com';
    const put = (id: string, name: string, start: string, end: string) => calendars.get(id)!.events.set(name, {id: name, start: {dateTime: start}, end: {dateTime: end}});

    it('each blocks, one takes the bookings, and choosing another moves what is still to come', async () => {
      await connect(ana);
      put(FAMILY, 'f1', slot(10), slot(11));
      theirs('d1', slot(12), slot(13));
      const both = await connectFor('ana@gmail.com', FAMILY);
      expect((both.json.calendars as {addsBookings: boolean}[]).map(c => c.addsBookings)).toEqual([true, false]);
      expect((await book(10)).status).toBe(409);
      expect((await book(12)).status).toBe(409);
      expect((await book(14)).status).toBe(201);
      expect([inAna().length, inside(FAMILY).length]).toEqual([2, 1]);

      const moved = await change(ana, await calendarId(FAMILY), {addsBookings: true});
      expect([moved.status, (moved.json.calendars as {addsBookings: boolean}[]).map(c => c.addsBookings)]).toEqual([200, [false, true]]);
      await kickEffects(null);
      expect(inAna().map(e => e.id)).toEqual(['d1']);
      expect(inside(FAMILY).filter(e => e.summary)).toHaveLength(1);
      // Its own entry never blocks, in whichever calendar it is; and cancelling takes it out of the new one.
      await sync();
      expect(await busy()).toHaveLength(2);
      const {id} = await db.booking.findFirstOrThrow({select: {id: true}});
      await ana.post(`/site-api/bookings/admin/${id}/cancel`, {});
      expect(inside(FAMILY).map(e => e.id)).toEqual(['f1']);
    });

    it('one that doesn’t block, one that skips a service, and what each forgets when it goes', async () => {
      await service(ana, {title: 'Yoga'});
      await connect(ana);
      await connectFor('ana@gmail.com', FAMILY);
      put(FAMILY, 'f1', slot(10), slot(11));
      theirs('d1', slot(12), slot(13));
      await sync();
      const family = await calendarId(FAMILY);
      const yoga = await db.appointment.findFirstOrThrow({where: {slug: 'yoga'}, select: {id: true}});
      const res = await change(ana, family, {skips: [yoga.id], label: 'Family'});
      expect([res.status, listOf(res)[1]]).toEqual([200, expect.objectContaining({skips: [yoga.id], label: 'Family'})]);
      const offered = async (slug: string, hour: number) => {
        const day = slot(hour).slice(0, 10);
        const slots = await new Browser(app, '198.51.100.9').get(`/site-api/appointments/${slug}/slots?from=${day}&to=${day}&tz=UTC`);
        return JSON.stringify(slots.json).includes(`"start":"${slot(hour)}"`);
      };
      expect([await offered('yoga', 10), await offered('haircut', 10), await offered('yoga', 12)]).toEqual([true, false, false]);
      expect((await book(10)).status).toBe(409);
      expect((await book(10, {appointment: 'yoga'})).status).toBe(201);

      expect((await change(ana, await calendarId(), {blocks: false})).status).toBe(200);
      expect(await offered('haircut', 12)).toBe(true);
      expect((await book(12)).status).toBe(201);
      expect((await ana.request('DELETE', `/site-api/calendars/${family}`)).status).toBe(200);
      expect(await busy()).toEqual([]);
      expect(await db.calendarSkip.count()).toBe(0);
    });

    it('at most five, also for two at once; someone else’s is not there', async () => {
      for (let i = 0; i < 6; i++) calendars.set(`c${i}@gmail.com`, {role: 'writer', events: new Map()});
      for (let i = 0; i < 4; i++) expect((await connectFor('ana@gmail.com', `c${i}@gmail.com`)).status).toBe(200);
      const last = await Promise.all([connectFor('ana@gmail.com', 'c4@gmail.com'), connectFor('ana@gmail.com', 'c5@gmail.com')]);
      expect(last.map(r => r.status).sort()).toEqual([200, 409]);
      expect(await db.connectedCalendar.count({where: {addsBookings: true}})).toBe(1);
      const id = await calendarId('c0@gmail.com');
      for (const res of [await change(ben, id, {blocks: false}), await ben.request('DELETE', `/site-api/calendars/${id}`), await ben.post(`/site-api/calendars/${id}/read`, {})]) expect(res.status).toBe(404);
      await service(ben, {title: 'Not hers'});
      const other = await db.appointment.findFirstOrThrow({where: {title: 'Not hers'}, select: {id: true}});
      expect((await change(ana, id, {skips: [other.id]})).status).toBe(422);
      expect((await change(ana, id, {blocks: 'no'})).status).toBe(422);
    });

    it('two switches at once: still one calendar takes the bookings', async () => {
      await connect(ana);
      await connectFor('ana@gmail.com', FAMILY);
      calendars.set('work@gmail.com', {role: 'writer', events: new Map()});
      await connectFor('ana@gmail.com', 'work@gmail.com');
      const both = await Promise.all([change(ana, await calendarId(FAMILY), {addsBookings: true}), change(ana, await calendarId('work@gmail.com'), {addsBookings: true})]);
      expect(both.map(r => r.status)).toEqual([200, 200]);
      expect(await db.connectedCalendar.count({where: {addsBookings: true}})).toBe(1);
    });
  });

  describe('deleting the entry cancels the booking', () => {
    const gone = (e: FakeEvent) => void (calendars.get('ana@gmail.com')!.events.get(e.id)!.status = 'cancelled');
    const statuses = async () => (await db.booking.findMany({orderBy: {id: 'asc'}, select: {status: true}})).map(b => b.status);
    const setUp = async (on = true) => {
      await connect(ana);
      if (on) expect((await change(ana, await calendarId(), {cancelOnDelete: true})).status).toBe(200);
    };

    it('off unless the host turns it on', async () => {
      await setUp(false);
      await book(9);
      gone(inAna()[0]!);
      await sync();
      expect(await statuses()).toEqual(['CONFIRMED']);
    });

    it('on: cancelled as the host, the client told once, a paid one owes a refund', async () => {
      await setUp();
      await book(9);
      await book(12);
      const [first] = await db.booking.findMany({orderBy: {id: 'asc'}, select: {id: true}});
      await db.booking.update({where: {id: first!.id}, data: {checkoutId: 'chk_1'}});
      emails.length = 0;
      gone(inAna().find(e => e.start.dateTime === slot(9))!);
      await sync();
      await sync();
      expect(await statuses()).toEqual(['CANCELLED', 'CONFIRMED']);
      expect(await db.booking.findUniqueOrThrow({where: {id: first!.id}, select: {cancelReason: true, needsRefund: true}})).toEqual({cancelReason: 'host', needsRefund: true});
      expect(emails.filter(e => e.to === 'maria9@example.test')).toHaveLength(1);
      expect(await db.auditEvent.findFirst({where: {action: 'booking_cancelled'}, select: {meta: true}})).toEqual({meta: {via: 'calendar', bookings: 1}});
      expect((await book(9)).status).toBe(201);
    });

    it('a visit from a package goes back to it, and money taken at the location is owed back', async () => {
      await setUp();
      await book(9);
      await book(12);
      const [first, second] = await db.booking.findMany({orderBy: {id: 'asc'}, select: {id: true, appointmentId: true}});
      const pkg = await db.package.create({data: {name: 'Five visits', visits: 5, priceKey: 'five', validFor: 1, validUnit: 'MONTHS', createdById: 1}});
      const sale = await db.sale.create({data: {kind: 'PACKAGE', packageId: pkg.id, title: 'Five visits', priceKey: 'five', amountMinor: 5000, currency: 'gbp', status: 'PAID'}});
      const bought = await db.clientPackage.create({data: {packageId: pkg.id, saleId: sale.id, userId: 1, name: 'Five visits', appointmentIds: [first!.appointmentId], visits: 5, visitsLeft: 4, expiresAt: new Date(Date.now() + 30 * 86_400_000)}});
      await db.booking.update({where: {id: first!.id}, data: {clientPackageId: bought.id}});
      await db.booking.update({where: {id: second!.id}, data: {dueMinor: 4500, dueCurrency: 'gbp', duePaidAt: new Date(), duePaidHow: 'cash'}});
      inAna().forEach(gone);
      await sync();
      await sync();
      expect(await statuses()).toEqual(['CANCELLED', 'CANCELLED']);
      expect((await db.clientPackage.findUniqueOrThrow({where: {id: bought.id}})).visitsLeft).toBe(5);
      expect(await db.packageEntry.findMany({select: {kind: true, delta: true, bookingId: true}})).toEqual([{kind: 'BACK', delta: 1, bookingId: first!.id}]);
      expect((await db.booking.findMany({orderBy: {id: 'asc'}, select: {needsRefund: true}})).map(b => b.needsRefund)).toEqual([false, true]);
    });

    it('never when Google fails, answers only part, says "not found", or the booking was moved here', async () => {
      await setUp();
      await book(9);
      const [event] = inAna();
      google = 'down';
      await sync();
      google = 'up';
      // Not there and not known either: a calendar that lost it, not a deletion.
      calendars.get('ana@gmail.com')!.events.delete(event!.id);
      await sync();
      expect(await statuses()).toEqual(['CONFIRMED']);
      // Pages without end: the read is not of the whole calendar.
      calendars.get('ana@gmail.com')!.events.set(event!.id, {...event!, status: 'cancelled'});
      calendarDeps.fetch = async (url, init) => {
        const res = await fakeGoogle(url, init);
        return init.method === 'GET' && url.includes('timeMin') ? json({...((await res.json()) as object), nextPageToken: 'more'}) : res;
      };
      await sync();
      expect(await statuses()).toEqual(['CONFIRMED']);
      calendarDeps.fetch = fakeGoogle;
      const {id} = await db.booking.findFirstOrThrow({select: {id: true}});
      expect((await ana.post(`/site-api/bookings/admin/${id}/move`, {start: slot(15)})).status).toBe(200);
      await sync();
      expect(await statuses()).toEqual(['CONFIRMED']);
      expect(inAna().map(e => e.start.dateTime)).toEqual([slot(15)]);
    });

    it('moved to another calendar connected here: not a deletion', async () => {
      calendars.set('work@gmail.com', {role: 'writer', events: new Map()});
      await setUp();
      await connectFor('ana@gmail.com', 'work@gmail.com');
      await book(9);
      const [event] = inAna();
      calendars.get('work@gmail.com')!.events.set(event!.id, {...event!});
      gone(event!);
      await sync();
      expect(await statuses()).toEqual(['CONFIRMED']);
    });

    it('more than five at once: none is cancelled, it is turned off and the host sees why', async () => {
      await setUp();
      for (let hour = 8; hour < 14; hour++) expect((await book(hour)).status).toBe(201);
      for (const e of inAna()) gone(e);
      emails.length = 0;
      await sync();
      expect(new Set(await statuses())).toEqual(new Set(['CONFIRMED']));
      expect(emails).toEqual([]);
      expect(listOf(await ana.get('/site-api/calendars'))[0]).toMatchObject({vanished: 6, cancelOnDelete: false});
      // Turned on again: every entry is written again first, so what was deleted before cancels nothing.
      expect(listOf(await change(ana, await calendarId(), {cancelOnDelete: true}))[0]).toMatchObject({vanished: null, cancelOnDelete: true});
      await kickEffects(null);
      expect(inAna()).toHaveLength(6);
      await sync();
      expect(new Set(await statuses())).toEqual(new Set(['CONFIRMED']));
    });

    it('a group session’s one entry stands for everyone in it', async () => {
      await service(ana, {title: 'Yoga', capacity: 5});
      await setUp();
      await book(9, {appointment: 'yoga', email: 'a@example.test'});
      await book(9, {appointment: 'yoga', email: 'b@example.test'});
      gone(inAna()[0]!);
      await sync();
      expect(await statuses()).toEqual(['CANCELLED', 'CANCELLED']);
    });

    it('takes the right to cancel bookings, and the calendar that has them', async () => {
      calendars.set('work@gmail.com', {role: 'writer', events: new Map()});
      await connect(ana);
      await connectFor('ana@gmail.com', 'work@gmail.com');
      expect((await change(ana, await calendarId('work@gmail.com'), {cancelOnDelete: true})).status).toBe(409);
      const perm = await db.permission.findFirstOrThrow({where: {codename: 'site:booking:manage_own'}, select: {id: true}});
      await db.rolePermission.deleteMany({where: {permissionId: perm.id, role: {slug: 'cal-host'}}});
      expect((await change(ana, await calendarId(), {cancelOnDelete: true})).status).toBe(403);
    });
  });

  describe('a calendar link', () => {
    const LINK = 'https://p42-caldav.icloud.com/published/2/SECRETTOKEN';
    const ics = (...events: [string, string, string][]) =>
      ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap(([uid, from, to]) => ['BEGIN:VEVENT', `UID:${uid}`, `DTSTART:${stamp(from)}`, `DTEND:${stamp(to)}`, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');
    const stamp = (iso: string) => iso.replace(/[-:]/g, '').replace('.000', '');
    let answer: () => Response | Promise<Response>;
    const fetched: string[] = [];
    beforeEach(() => {
      fetched.length = 0;
      answer = () => new Response(ics(['d1', slot(10), slot(11)]));
      calendarDeps.fetch = (url, init) => {
        if (url.includes('googleapis.com')) return fakeGoogle(url, init);
        fetched.push(url);
        expect(init.redirect).toBe('manual');
        return Promise.resolve(answer());
      };
    });
    const link = (browser: Browser, over: Record<string, unknown> = {}) => browser.post('/site-api/calendars/links', {link: LINK, label: 'Family', ...over});

    it('blocks what is in it, without the site’s Google key; the link is never sent back or logged', async () => {
      delete env[CALENDAR_SECRET];
      const res = await link(ana);
      expect([res.status, res.json.calendars]).toEqual([201, [expect.objectContaining({kind: 'LINK', provider: 'icloud', label: 'Family', calendarId: null, blocks: true, addsBookings: false, unread: 0})]]);
      expect((await book(10)).status).toBe(409);
      expect((await book(12)).status).toBe(201);
      const seen = JSON.stringify([res.json, (await ana.get('/site-api/calendars')).json, (await owner.get(`/site-api/calendars?hostId=${await userId('ana@gmail.com')}`)).json, await db.auditEvent.findMany({select: {meta: true, targetId: true}})]);
      expect(seen).not.toMatch(/SECRETTOKEN|published/);
      expect((await link(ana)).status).toBe(409);
    });

    it('is read again when it is old, by the job and while somebody books; and not when it is fresh', async () => {
      await link(ana);
      expect(fetched).toHaveLength(1);
      answer = () => new Response(ics(['d2', slot(14), slot(15)]));
      expect((await book(9)).status).toBe(201);
      expect(fetched).toHaveLength(1);
      await due();
      expect((await book(14)).status).toBe(409);
      expect(fetched).toHaveLength(2);
      expect((await book(10)).status).toBe(201);
      answer = () => new Response(ics());
      await sync();
      expect(await busy()).toEqual([]);
    });

    it('its own bookings in the file don’t count twice', async () => {
      await service(ana, {title: 'Yoga', capacity: 5});
      await connect(ana);
      await book(9, {appointment: 'yoga', email: 'a@example.test'});
      const {id} = await db.booking.findFirstOrThrow({select: {id: true}});
      const site = new URL(baseUrl()).host;
      answer = () => new Response(ics([`${inAna()[0]!.id}@google.com`, slot(9), slot(10)], [`booking-${id}@${site}`, slot(9), slot(10)]));
      await link(ana);
      expect((await book(9, {appointment: 'yoga', email: 'b@example.test'})).status).toBe(201);
    });

    it('what goes wrong is said, and the times read last still count', async () => {
      await link(ana);
      const problemNow = async (next: typeof answer) => {
        answer = next;
        await sync();
        return ((await ana.get('/site-api/calendars')).json.calendars as {problem: string | null}[])[0]!.problem;
      };
      expect(await problemNow(() => Promise.reject(new Error('away')))).toBeNull();
      expect(await problemNow(() => new Response('', {status: 503}))).toBeNull();
      expect(await problemNow(() => new Response(ics(['d1', slot(10), slot(11)]).slice(0, 60)))).toBeNull();
      expect(await problemNow(() => new Response('', {status: 404}))).toBe('link_gone');
      expect(await problemNow(() => new Response('', {status: 302, headers: {location: 'https://evil.test/published/2/x'}}))).toBe('link_gone');
      expect(fetched.every(u => u.startsWith('https://p42-caldav.icloud.com/'))).toBe(true);
      expect(await problemNow(() => new Response('<html>Sign in</html>'))).toBe('link_bad');
      expect(await problemNow(() => new Response('x'.repeat(6 * 1024 * 1024)))).toBe('link_big');
      expect(await busy()).toHaveLength(1);
      expect(await problemNow(() => new Response(ics(['d1', slot(10), slot(11)])))).toBeNull();
    });

    it('a redirect to another address of the same kind is followed; a link that never worked is not kept', async () => {
      let hop = 0;
      answer = () => (hop++ ? new Response(ics()) : new Response(null, {status: 302, headers: {location: 'https://p50-caldav.icloud.com/published/2/SECRETTOKEN'}}));
      expect((await link(ana)).status).toBe(201);
      expect(fetched).toEqual([LINK, LINK.replace('p42', 'p50')]);
      answer = () => new Response('no', {status: 403});
      const res = await link(ana, {link: LINK.replace('SECRET', 'OTHER')});
      expect([res.status, res.json.error]).toEqual([409, 'calendar_link_refused']);
      expect(await db.connectedCalendar.count()).toBe(1);
      const before = fetched.length;
      for (const bad of ['https://evil.test/a.ics', 'http://p42-caldav.icloud.com/published/2/x', 'https://169.254.169.254/latest', 5]) expect((await link(ana, {link: bad})).status).toBe(422);
      expect(fetched).toHaveLength(before);
    });

    it('takes no bookings and cancels none', async () => {
      await link(ana);
      const {id} = await db.connectedCalendar.findFirstOrThrow({select: {id: true}});
      expect((await change(ana, id, {addsBookings: true})).status).toBe(409);
      expect((await change(ana, id, {cancelOnDelete: true})).status).toBe(409);
      expect((await change(ben, id, {label: 'x'})).status).toBe(404);
    });
  });

  it('without a key it costs a booking nothing', async () => {
    delete env[CALENDAR_SECRET];
    expect((await ana.get('/site-api/calendars')).json).toMatchObject({state: 'missing', shareWith: null, calendars: []});
    expect((await connect(ana)).status).toBe(409);
    expect((await book(9)).status).toBe(201);
    expect(reads).toBe(0);
  });
});
