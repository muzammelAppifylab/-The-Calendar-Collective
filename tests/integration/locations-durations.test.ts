import {readFileSync} from 'node:fs';

import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {setCacheModeForTests} from '../../src/platform/cache';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, meetingCalls, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Several locations and several durations against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step
 * 2.4): the appointment's list and caps, the invitee's choice and number, the chosen kind driving the
 * meeting step, the chosen duration driving the slots and the held interval, and appointments from before
 * the step (no location rows; bookings with no location of their own).
 */

/** Bodies are read loosely here: each test compares their shape with `expect`. */
// oxlint-disable-next-line no-explicit-any
type Body = any;
type Answer = {status: number; headers: Headers; json: Body};
/** A visitor (or a signed-in browser) whose answers' bodies are read loosely. */
type Loose = {
  get(path: string): Promise<Answer>;
  post(path: string, body?: unknown): Promise<Answer>;
  request(method: string, path: string, body?: unknown): Promise<Answer>;
};
const loose = (browser: Browser) => browser as unknown as Loose;
const browser = (ip?: string) => loose(new Browser(app, ip));

const today = () => new Date().toISOString().slice(0, 10);
const day = () => addDays(today(), 2);
const slot = (hour = 10, minute = 0) => `${day()}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 30,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek,
  questions: [],
  ...over,
});
const guest = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
  start: slot(),
  timezone: 'Europe/London',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.test',
  answers: {},
  ...over,
});
const PLACES = [
  {kind: 'PLATFORM_MEETING'},
  {kind: 'PHONE_INVITEE'},
  {kind: 'IN_PERSON', value: '1 Example Street, London'},
  {kind: 'LINK', value: 'https://meet.example.test/room'},
  {kind: 'PHONE_HOST', value: '+44 20 7946 0001'},
];

const creates = () => meetingCalls.filter(c => c.method === 'POST' && c.path === '');
const bookingRow = (email = 'maria@example.test') =>
  db.booking.findFirstOrThrow({
    where: {email},
    select: {id: true, startsAt: true, endsAt: true, locationKind: true, locationValue: true, hosts: {select: {blockedFrom: true, blockedTo: true}}},
  });
const startsOf = (json: {days: {slots: {start: string}[]}[]}) => json.days.flatMap(d => d.slots).map(s => s.start);
const manageToken = (to: string) => {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  if (!mail) throw new Error(`no confirmation email to ${to}`);
  return mail.path!.split('/')[3]!;
};

describe.skipIf(!DATABASE_URL)('locations and durations (integration, real Postgres)', () => {
  let admin: Loose;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = loose(await signedIn(app, 'admin@example.test', undefined, '203.0.113.2'));
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
  });

  it('the appointment keeps up to 5 locations in order and up to 4 durations, default first; the caps and checks refuse the rest', async () => {
    const created = await admin.post('/site-api/appointments/manage', appointment({locations: PLACES, durationOptions: [30, 60, 15]}));
    expect(created.status).toBe(201);
    const id = created.json.appointment.id as number;
    const read = (await admin.get(`/site-api/appointments/manage/${id}`)).json.appointment;
    expect(read.durationMin).toBe(30);
    expect(read.durationOptions).toEqual([30, 60, 15]);
    expect(read.locations).toEqual([
      {kind: 'PLATFORM_MEETING', value: null},
      {kind: 'PHONE_INVITEE', value: null},
      {kind: 'IN_PERSON', value: '1 Example Street, London'},
      {kind: 'LINK', value: 'https://meet.example.test/room'},
      {kind: 'PHONE_HOST', value: '+442079460001'},
    ]);
    // The public read names the kinds; only an address is shown before booking (no link, no host number).
    const pub = await browser().get('/site-api/appointments/intro-call');
    expect(pub.json.appointment.durationOptions).toEqual([30, 60, 15]);
    expect((pub.json.appointment.locations as {kind: string; value: string | null}[]).map(l => [l.kind, l.value])).toEqual([
      ['PLATFORM_MEETING', null],
      ['PHONE_INVITEE', null],
      ['IN_PERSON', '1 Example Street, London'],
      ['LINK', null],
      ['PHONE_HOST', null],
    ]);
    expect(JSON.stringify(pub.json)).not.toContain('meet.example.test');
    expect(JSON.stringify(pub.json)).not.toContain('7946');

    // Reordered and cut by an edit; one more duration.
    const edited = await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {locations: [PLACES[2], PLACES[0]], durationOptions: [45, 30]});
    expect(edited.status).toBe(200);
    const after = (await admin.get(`/site-api/appointments/manage/${id}`)).json.appointment;
    expect(after.locations.map((l: {kind: string}) => l.kind)).toEqual(['IN_PERSON', 'PLATFORM_MEETING']);
    expect(after).toMatchObject({durationMin: 45, durationOptions: [45, 30]});
    expect(await db.appointmentLocation.count({where: {appointmentId: id}})).toBe(2);

    const refused = async (over: Record<string, unknown>, field: string) => {
      const res = await admin.post('/site-api/appointments/manage', appointment({title: 'Refused', ...over}));
      expect(res.status).toBe(422);
      expect(Object.keys(res.json.fields as object)).toEqual([field]);
    };
    await refused({locations: [...PLACES, {kind: 'IN_PERSON', value: 'Another street'}]}, 'locations');
    await refused({locations: []}, 'locations');
    await refused({durationOptions: [30, 45, 60, 90, 120]}, 'durationOptions');
    await refused({capacity: 3, durationOptions: [30, 60]}, 'durationOptions');
    await refused({locations: [{kind: 'PHONE_HOST', value: '12'}]}, 'locations');
    await refused({locations: [{kind: 'LINK', value: 'http://meet.example.test/room'}]}, 'locations');
    await refused({locations: [{kind: 'IN_PERSON'}]}, 'locations');
    await refused({locations: [{kind: 'ZOOM'}]}, 'locations');
    await refused({locations: [PLACES[0], PLACES[0]]}, 'locations');
    expect(await db.appointment.count()).toBe(1);
  });

  it("the invitee's number is needed and checked for \"the host calls you\", stored in E.164, masked to the invitee, whole for staff", async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({locations: PLACES.slice(0, 3)}))).status).toBe(201);
    const visitor = browser('198.51.100.1');
    // Several places: the invitee must choose one; a place not offered is refused.
    const none = await visitor.post('/site-api/bookings', guest());
    expect(none.status).toBe(422);
    expect(Object.keys(none.json.fields as object)).toEqual(['location']);
    expect((await visitor.post('/site-api/bookings', guest({location: 3}))).json.fields).toHaveProperty('location');
    expect((await visitor.post('/site-api/bookings', guest({location: 'LINK'}))).json.fields).toHaveProperty('location');
    expect((await visitor.post('/site-api/bookings', guest({location: 'somewhere'}))).json.fields).toHaveProperty('location');
    for (const [i, phone] of [undefined, '', '12345', '+0 20 7946 0000', 'call me', '+44 20 7946 0000 0000 0000 0000'].entries()) {
      const res = await browser(`198.51.100.${20 + i}`).post('/site-api/bookings', guest({location: 1, email: `try${i}@example.test`, ...(phone === undefined ? {} : {phone})}));
      expect(res.status).toBe(422);
      expect(Object.keys(res.json.fields as object)).toEqual(['phone']);
    }
    expect(await db.booking.count()).toBe(0);

    // (The tries above count against this address and email: clear them to book.)
    await db.bookingAttempt.deleteMany({});
    const booked = await visitor.post('/site-api/bookings', guest({location: 'PHONE_INVITEE', phone: '0044 (20) 7946-0000'}));
    expect(booked.status).toBe(201);
    expect(booked.json.booking.location).toEqual({kind: 'PHONE_INVITEE', value: '•••• 0000'});
    expect(await bookingRow()).toMatchObject({locationKind: 'PHONE_INVITEE', locationValue: '+442079460000'});
    // No platform meeting for a phone call.
    expect(creates()).toHaveLength(0);

    // The invitee's own page and email show the number masked; staff see it whole.
    const token = manageToken('maria@example.test');
    const page = await visitor.get(`/site-api/bookings/by-token/${token}`);
    expect(page.json.booking.location).toEqual({kind: 'PHONE_INVITEE', value: '•••• 0000'});
    expect(JSON.stringify(page.json)).not.toContain('+442079460000');
    const toInvitee = emails.filter(e => e.to === 'maria@example.test').map(e => `${e.text ?? ''}${e.html ?? ''}`).join('\n');
    expect(toInvitee).not.toContain('7946');
    const [row] = (await admin.get('/site-api/bookings/admin?when=all')).json.items as {location: unknown}[];
    expect(row!.location).toEqual({kind: 'PHONE_INVITEE', value: '+442079460000'});
  });

  it('the chosen kind drives the meeting step: a platform meeting is made only for PLATFORM_MEETING', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({locations: [PLACES[3], PLACES[2], PLACES[0]], durationOptions: [30, 60]}))).status).toBe(201);
    const link = await browser('198.51.100.1').post('/site-api/bookings', guest({location: 0}));
    expect(link.status).toBe(201);
    expect(link.json.booking.location).toEqual({kind: 'LINK', value: 'https://meet.example.test/room'});
    const inPerson = await browser('198.51.100.2').post('/site-api/bookings', guest({location: 'IN_PERSON', start: slot(12), email: 'sam@example.test'}));
    expect(inPerson.status).toBe(201);
    expect(inPerson.json.booking.location).toEqual({kind: 'IN_PERSON', value: '1 Example Street, London'});
    expect(creates()).toHaveLength(0);
    expect(await db.bookingSync.count({where: {target: 'platform_meeting'}})).toBe(0);

    const platform = await browser('198.51.100.3').post('/site-api/bookings', guest({location: 2, start: slot(14), duration: 60, email: 'kim@example.test'}));
    expect(platform.status).toBe(201);
    expect(platform.json.booking.location).toEqual({kind: 'PLATFORM_MEETING', value: null});
    expect(creates()).toHaveLength(1);
    // The meeting is as long as the chosen duration.
    expect(creates()[0]!.body).toMatchObject({durationMinutes: 60, kind: 'meeting'});
    // The calendar file names the chosen place.
    const ics = String((await browser().get(`/site-api/bookings/by-token/${manageToken('sam@example.test')}/invite.ics`)).json.text);
    expect(ics).toContain('LOCATION:1 Example Street\\, London\r\n');
  });

  it('the chosen duration sets the slot length and the booked interval; reschedule keeps the duration and the place', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({locations: [PLACES[2], PLACES[0]], durationOptions: [30, 60]}))).status).toBe(201);
    const slots = (duration?: number | string) =>
      browser().get(`/site-api/appointments/intro-call/slots?from=${day()}&to=${day()}&tz=UTC${duration === undefined ? '' : `&duration=${duration}`}`);
    const short = startsOf((await slots()).json as never);
    const long = startsOf((await slots(60)).json as never);
    expect(short).toContain(slot(10, 30));
    expect(long).toContain(slot(10));
    expect(long).not.toContain(slot(10, 30));
    expect(short.length).toBe(48);
    expect(long.length).toBe(24);
    for (const bad of [45, 'x', 2]) expect((await slots(bad)).status).toBe(422);

    // A duration not offered is refused; so is a malformed one.
    for (const [i, duration] of [45, '60', 2].entries()) {
      const res = await browser(`198.51.100.${20 + i}`).post('/site-api/bookings', guest({location: 0, duration}));
      expect(res.status).toBe(422);
      expect(Object.keys(res.json.fields as object)).toEqual(['duration']);
    }

    const visitor = browser('198.51.100.1');
    const booked = await visitor.post('/site-api/bookings', guest({location: 0, duration: 60}));
    expect(booked.status).toBe(201);
    expect(booked.json.booking.appointment).toMatchObject({durationMin: 60});
    const row = await bookingRow();
    expect(row.endsAt.toISOString()).toBe(slot(11));
    expect(row.hosts).toHaveLength(1);
    expect(row.hosts[0]!.blockedTo.getTime() - row.hosts[0]!.blockedFrom.getTime()).toBe(60 * 60_000);
    // The whole hour is taken: neither 10:00 nor 10:30 is offered for 30 minutes, 11:00 is.
    const now = startsOf((await slots()).json as never);
    expect(now).not.toContain(slot(10));
    expect(now).not.toContain(slot(10, 30));
    expect(now).toContain(slot(11));

    const token = manageToken('maria@example.test');
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    const moved = await bookingRow();
    expect(moved.startsAt.toISOString()).toBe(slot(14));
    expect(moved.endsAt.toISOString()).toBe(slot(15));
    expect(moved).toMatchObject({locationKind: 'IN_PERSON', locationValue: '1 Example Street, London'});
    expect((await visitor.get(`/site-api/bookings/by-token/${token}`)).json.booking).toMatchObject({
      appointment: {durationMin: 60},
      location: {kind: 'IN_PERSON', value: '1 Example Street, London'},
    });
  });

  it('appointments from before the step: no location rows still book with their old place; the backfill writes the same place; a booking with no place of its own meets on the platform', async () => {
    const legacy = async (title: string, over: Record<string, unknown>) => {
      const res = await admin.post('/site-api/appointments/manage', appointment({title, ...over}));
      expect(res.status).toBe(201);
      return res.json.appointment.id as number;
    };
    // The old fields are still accepted.
    const online = await legacy('Intro call', {locationKind: 'ONLINE'});
    const linked = await legacy('Link call', {locationKind: 'ONLINE', meetingUrl: 'https://meet.example.test/old'});
    const visit = await legacy('Office visit', {locationKind: 'IN_PERSON', locationText: '2 Old Road'});
    // As left by the migration before its backfill: the old columns, no location rows.
    await db.appointment.update({where: {id: online}, data: {locationKind: 'ONLINE', meetingUrl: null, locationText: null}});
    await db.appointment.update({where: {id: linked}, data: {locationKind: 'ONLINE', meetingUrl: 'https://meet.example.test/old', locationText: null}});
    await db.appointment.update({where: {id: visit}, data: {locationKind: 'IN_PERSON', meetingUrl: null, locationText: '2 Old Road'}});
    await db.appointmentLocation.deleteMany({});
    setCacheModeForTests('memory');

    const pub = await browser().get('/site-api/appointments/link-call');
    expect(pub.json.appointment.locations).toEqual([{position: 0, kind: 'LINK', value: null}]);
    const booked = await browser('198.51.100.1').post('/site-api/bookings', guest());
    expect(booked.status).toBe(201);
    expect(booked.json.booking.location).toEqual({kind: 'PLATFORM_MEETING', value: null});
    expect(creates()).toHaveLength(1);
    const visited = await browser('198.51.100.2').post('/site-api/bookings', guest({appointment: 'office-visit', start: slot(12), email: 'sam@example.test'}));
    expect(visited.json.booking.location).toEqual({kind: 'IN_PERSON', value: '2 Old Road'});

    // The migration's backfill, as written in it.
    const sql = readFileSync('prisma/migrations/20261218100000_appointment_locations_and_durations/migration.sql', 'utf8');
    const backfill = sql.slice(sql.indexOf('INSERT INTO "appointment_locations"'), sql.indexOf('COMMIT;'));
    expect(backfill).toContain('FROM "appointments" a;');
    await db.$executeRawUnsafe(backfill);
    const rows = await db.appointmentLocation.findMany({orderBy: {appointmentId: 'asc'}, select: {appointmentId: true, position: true, kind: true, value: true}});
    expect(rows).toEqual([
      {appointmentId: online, position: 0, kind: 'PLATFORM_MEETING', value: null},
      {appointmentId: linked, position: 0, kind: 'LINK', value: 'https://meet.example.test/old'},
      {appointmentId: visit, position: 0, kind: 'IN_PERSON', value: '2 Old Road'},
    ]);

    // A booking from before the step (no place of its own) takes the appointment's first place: moved, it
    // gets a platform meeting for its new version.
    const {id} = await bookingRow();
    await db.booking.update({where: {id}, data: {locationKind: null, locationValue: null}});
    setCacheModeForTests('memory');
    const token = manageToken('maria@example.test');
    const visitor = browser('198.51.100.1');
    expect((await visitor.get(`/site-api/bookings/by-token/${token}`)).json.booking.location).toEqual({kind: 'PLATFORM_MEETING', value: null});
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    expect(creates().map(c => c.body?.externalRef)).toEqual([`booking-${id}-v1`, `booking-${id}-v2`]);
    expect(await bookingRow()).toMatchObject({locationKind: null, locationValue: null});
  });
});
