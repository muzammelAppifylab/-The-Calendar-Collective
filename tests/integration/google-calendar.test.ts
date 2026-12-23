import {generateKeyPairSync} from 'node:crypto';

import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runBookingCleanup} from '../../src/server/booking-notices';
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
const realFetch = calendarDeps.fetch;
const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), {status});
const refuse = (status: number, reason: string) => json({error: {errors: [{reason}]}}, status);

async function fakeGoogle(url: string, init: RequestInit): Promise<Response> {
  if (google === 'down') throw new Error('away');
  const at = new URL(url);
  if (at.hostname === 'oauth2.googleapis.com') return json({access_token: 'tok', expires_in: 3600});
  expect(at.origin).toBe('https://www.googleapis.com');
  const [, id, eventId] = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(at.pathname)!;
  const cal = calendars.get(decodeURIComponent(id!));
  if (!cal) return refuse(404, 'notFound');
  if (init.method === 'GET') {
    reads++;
    const [from, to] = [Date.parse(at.searchParams.get('timeMin')!), Date.parse(at.searchParams.get('timeMax')!)];
    const items = [...cal.events.values()].filter(e => Date.parse(e.end.dateTime) > from && Date.parse(e.start.dateTime) < to);
    return json({accessRole: cal.role, timeZone: 'UTC', items});
  }
  if (cal.role !== 'writer') return refuse(403, 'requiredAccessLevel');
  if (init.method === 'DELETE') return cal.events.delete(eventId!) ? json(null, 204) : refuse(410, 'deleted');
  const event = JSON.parse(String(init.body)) as FakeEvent;
  expect(event.id).toMatch(/^[a-v0-9]{5,1024}$/);
  if (init.method === 'POST' && cal.events.has(event.id)) return refuse(409, 'duplicate');
  cal.events.set(event.id, event);
  return json(event);
}
const theirs = (id: string, start: string, end: string) => calendars.get('ana@gmail.com')!.events.set(id, {id, summary: 'Dentist', start: {dateTime: start}, end: {dateTime: end}});
const inAna = () => [...calendars.get('ana@gmail.com')!.events.values()];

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
    calendars.clear();
    calendars.set('ana@gmail.com', {role: 'writer', events: new Map()});
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    ana = await signedIn(app, 'ana@example.test', undefined, '203.0.113.2');
    ben = await signedIn(app, 'ben@example.test', undefined, '203.0.113.3');
    const role = await db.role.upsert({where: {slug: 'cal-host'}, create: {slug: 'cal-host', name: 'Host'}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({
      where: {codename: {in: ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}},
      select: {id: true},
    });
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    for (const email of ['ana@example.test', 'ben@example.test']) await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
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
  const due = () => db.hostCalendar.updateMany({data: {checkedAt: new Date(0)}});

  it('connects, blocks what is in it, and says nothing about what it is', async () => {
    theirs('d1', slot(10), slot(11));
    const before = await ana.get('/site-api/calendars');
    expect(before.json).toMatchObject({state: 'ready', shareWith: 'site@my-project.iam.gserviceaccount.com', calendar: null});
    const res = await connect(ana, ' Ana@Gmail.com ');
    expect(res.status).toBe(200);
    expect(res.json.calendar).toMatchObject({calendarId: 'ana@gmail.com', canWrite: true, problem: null});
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
    await connect(ana);
    const taken = await connect(ben);
    calendars.set('ana@example.test', {role: 'writer', events: new Map()});
    const address = await connect(ben, 'ana@example.test');
    const unknown = await connect(ben, 'nobody@gmail.com');
    for (const res of [taken, address, unknown]) expect([res.status, res.json.error, res.json.message]).toEqual([409, 'calendar_not_shared', unknown.json.message]);
    const anaId = await userId('ana@example.test');
    expect((await ben.get(`/site-api/calendars?hostId=${anaId}`)).status).toBe(404);
    expect((await connect(ben, 'ben@gmail.com', {hostId: anaId})).status).toBe(404);
    expect((await ben.request('DELETE', `/site-api/calendars?hostId=${anaId}`)).status).toBe(404);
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
    expect((await ana.get('/site-api/calendars')).json.calendar).toMatchObject({problem: null});
    expect(await db.bookingFxQueue.count()).toBe(1);
  });

  it('no longer shared: the host is told, what it blocked stays, and sharing it again clears it', async () => {
    theirs('d1', slot(10), slot(11));
    await connect(ana);
    const kept = calendars.get('ana@gmail.com')!;
    calendars.delete('ana@gmail.com');
    await due();
    await runCalendarSync(db, {});
    expect((await ana.get('/site-api/calendars')).json.calendar).toMatchObject({problem: 'not_shared'});
    expect(await busy()).toHaveLength(1);
    expect((await book(12)).status).toBe(201);
    calendars.set('ana@gmail.com', kept);
    expect((await connect(ana)).json.calendar).toMatchObject({problem: null});
    expect(inAna().filter(e => e.summary?.startsWith('Haircut'))).toHaveLength(1);
  });

  it('shared to look at only: it blocks, and nothing is written', async () => {
    theirs('d1', slot(10), slot(11));
    calendars.get('ana@gmail.com')!.role = 'reader';
    expect((await connect(ana)).json.calendar).toMatchObject({canWrite: false, problem: null});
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

    const res = await ana.request('DELETE', '/site-api/calendars');
    expect(res.json.calendar).toBeNull();
    expect(await busy()).toEqual([]);
    expect((await book(10)).status).toBe(201);

    await connect(ben, 'ana@gmail.com');
    expect(await db.hostCalendar.count()).toBe(1);
    await db.user.delete({where: {id: await userId('ben@example.test')}});
    await runBookingCleanup(db);
    expect(await db.hostCalendar.count()).toBe(0);
    expect(await busy()).toEqual([]);
  });

  it('what changed while Google refused us is put right once it works again', async () => {
    await connect(ana);
    expect((await book(9)).status).toBe(201);
    expect((await book(11)).status).toBe(201);
    const [first, second] = await db.booking.findMany({orderBy: {id: 'asc'}, select: {id: true}});
    await db.hostCalendar.updateMany({data: {problem: 'key'}});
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
    const res = await looker.get(`/site-api/calendars?hostId=${await userId('ana@example.test')}`);
    expect(res.json.calendar).toMatchObject({calendarId: 'a•••@gmail.com'});
    expect((await ana.get('/site-api/calendars')).json.calendar).toMatchObject({calendarId: 'ana@gmail.com'});
  });

  it('without a key it costs a booking nothing', async () => {
    delete env[CALENDAR_SECRET];
    expect((await ana.get('/site-api/calendars')).json).toMatchObject({state: 'missing', shareWith: null, calendar: null});
    expect((await connect(ana)).status).toBe(409);
    expect((await book(9)).status).toBe(201);
    expect(reads).toBe(0);
  });
});
