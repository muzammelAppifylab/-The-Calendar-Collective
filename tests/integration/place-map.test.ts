import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {mapFrameUrl, mapsLink, parsePin, pinText} from '../../src/lib/map-pin';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** The pin of an in-person place: what is read from a pasted link, and who gets it. */

describe('parsePin', () => {
  const eye = {lat: 51.50335, lng: -0.12764};

  it.each([
    ['51.50335, -0.12764'],
    ['51.50335 -0.12764'],
    ['https://www.google.com/maps/@51.50335,-0.12764,17z'],
    ['https://www.google.co.uk/maps/place/Here/@51.4,-0.2,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x1!8m2!3d51.50335!4d-0.12764!16s'],
    ['https://maps.google.com/?q=51.50335,-0.12764'],
    ['https://www.google.com/maps/search/?api=1&query=51.50335%2C-0.12764'],
    ['https://www.google.com/maps/search/51.50335,+-0.12764'],
    ['google.com/maps/place/51.50335,-0.12764'],
    ['https://www.openstreetmap.org/?mlat=51.50335&mlon=-0.12764#map=17/51.4/-0.2'],
    ['https://www.openstreetmap.org/#map=17/51.50335/-0.12764'],
    ['https://www.openstreetmap.org/node/1#map=17/51.50335/-0.12764&layers=N'],
  ])('reads %s', text => expect(parsePin(text)).toEqual({pin: eye}));

  it.each([
    ['https://maps.app.goo.gl/AbCdEf123', 'short'],
    ['https://goo.gl/maps/AbC', 'short'],
    ['https://osm.org/go/euu4oZ', 'short'],
    ['https://www.google.com/maps?cid=123', 'none'],
    ['https://www.google.com/maps/dir/A/B/@51.5,-0.1,12z', 'none'],
    ['https://www.google.com/maps/search/cafe/@51.5,-0.1,12z', 'none'],
    ['https://www.openstreetmap.org/node/1', 'none'],
    ['91.5, 10', 'range'],
    ['10.5, 181', 'range'],
    ['51,5', 'unknown'],
    ['', 'unknown'],
    ['1 High Street', 'unknown'],
    ['https://google.com.evil.example/maps/@51.5,-0.1,17z', 'unknown'],
    ['javascript:alert(1)', 'unknown'],
    [`51.5, ${'1'.repeat(3000)}`, 'unknown'],
  ])('refuses %s', (text, problem) => expect(parsePin(text)).toEqual({problem}));

  it('writes a pin so that it reads back, tiny numbers too, and makes its links', () => {
    for (const pin of [eye, {lat: 0.000001, lng: -0.000001}, {lat: 0, lng: 180}, {lat: -90, lng: 10}]) expect(parsePin(pinText(pin))).toEqual({pin});
    expect(new URL(mapFrameUrl(eye)).origin).toBe('https://www.openstreetmap.org');
    expect(new URL(mapFrameUrl(eye)).searchParams.get('marker')).toBe('51.503350,-0.127640');
    expect(new URL(mapsLink('1 High St & Co', eye)).searchParams.get('query')).toBe('51.50335,-0.12764');
    expect(new URL(mapsLink('1 High St & Co')).searchParams.get('query')).toBe('1 High St & Co');
  });
});

const PIN = {lat: 51.50335, lng: -0.12764};
const PLACE = {kind: 'IN_PERSON', value: '1 Example Street, London'};
const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour: number) => `${addDays(today(), 2)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
type Loose = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe.skipIf(!DATABASE_URL)('map pins (integration, real Postgres)', () => {
  let owner: Browser;
  let visits = 0;
  const visitor = () => new Browser(app, `198.51.100.${(visits = (visits % 250) + 1)}`);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    await owner.get('/site-api/me');
  });

  const service = (over: Loose = {}) => ({
    title: 'Intro call',
    durationMin: 60,
    timezone: 'UTC',
    minNoticeMin: 0,
    status: 'LIVE',
    locations: [{...PLACE, pin: PIN}],
    weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
    ...over,
  });
  const make = async (over: Loose = {}) => {
    const made = await owner.post('/site-api/appointments/manage', service(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json as Loose).appointment as Loose;
  };
  const patch = (id: number, body: Loose, by = owner) => by.request('PATCH', `/site-api/appointments/manage/${id}`, body);
  const read = async (id: number) => ((await owner.get(`/site-api/appointments/manage/${id}`)).json as Loose).appointment.locations;
  const shown = async () => ((await visitor().get('/site-api/appointments/intro-call')).json as Loose).appointment.locations;
  const book = async (hour: number, over: Loose = {}) => {
    const res = await visitor().post('/site-api/bookings', {appointment: 'intro-call', start: slot(hour), timezone: 'UTC', firstName: 'Maria', lastName: 'Lopez', email: `maria${hour}@example.test`, answers: {}, ...over});
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return (res.json as Loose).booking.location;
  };
  const manage = async (hour: number) => {
    const token = [...emails].reverse().find(e => e.to === `maria${hour}@example.test` && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;
    return ((await visitor().get(`/site-api/bookings/by-token/${token}`)).json as Loose).booking.location;
  };

  it('is kept, shown with the address, given with the booking, moved and taken off', async () => {
    const {id} = await make();
    expect(await read(id)).toEqual([{...PLACE, pin: PIN}]);
    expect(await shown()).toEqual([{position: 0, ...PLACE, pin: PIN}]);
    expect(await book(10)).toEqual({...PLACE, pin: PIN});
    expect(await manage(10)).toEqual({...PLACE, pin: PIN});

    // Only the pin changes, from a pasted link: saved, and the page's cache is cleared.
    expect((await patch(id, {locations: [{...PLACE, pin: 'https://www.google.com/maps/@40.5,-3.25,17z'}]})).status).toBe(200);
    expect((await shown())[0].pin).toEqual({lat: 40.5, lng: -3.25});
    expect((await manage(10)).pin).toEqual({lat: 40.5, lng: -3.25});

    // Another address: a booking still at the old one has no pin of the new.
    expect((await patch(id, {locations: [{...PLACE, value: '2 New Street', pin: PIN}]})).status).toBe(200);
    expect(await manage(10)).toEqual(PLACE);

    expect((await patch(id, {locations: [{...PLACE, value: '2 New Street'}]})).status).toBe(200);
    expect(await shown()).toEqual([{position: 0, kind: 'IN_PERSON', value: '2 New Street'}]);
  });

  it('the second of several places has its own', async () => {
    await make({locations: [{kind: 'PLATFORM_MEETING'}, {...PLACE, pin: PIN}]});
    expect(await book(10, {location: 1})).toEqual({...PLACE, pin: PIN});
    expect(await manage(10)).toEqual({...PLACE, pin: PIN});
  });

  it('a hidden address: no pin before the booking is confirmed', async () => {
    const {id} = await make({hideAddress: true});
    const page = JSON.stringify((await visitor().get('/site-api/appointments/intro-call')).json);
    expect(page).not.toContain('51.50335');
    expect(page).not.toContain('"pin"');
    expect(await book(10)).toEqual({...PLACE, pin: PIN});

    expect((await patch(id, {approval: 'ALWAYS'})).status).toBe(200);
    expect(await book(12)).toEqual({kind: 'IN_PERSON', value: null, later: true});
    expect(await manage(12)).toEqual({kind: 'IN_PERSON', value: null, later: true});
  });

  it('none by default; refuses what it can’t read; other kinds never keep one', async () => {
    const {id} = await make({locations: [PLACE, {kind: 'PHONE_HOST', value: '+442079460000', pin: PIN}]});
    expect(await read(id)).toEqual([PLACE, {kind: 'PHONE_HOST', value: '+442079460000'}]);
    for (const pin of ['https://maps.app.goo.gl/AbC', 'nowhere', {lat: 91, lng: 0}, {lat: '1', lng: 2}, 5, [1.5, 2.5]]) {
      const res = await patch(id, {locations: [{...PLACE, pin}]});
      expect([pin, res.status, Object.keys((res.json as Loose).fields)]).toEqual([pin, 422, ['locations']]);
    }
    const row = (lat: number | null, lng: number | null, kind = 'IN_PERSON') => db.appointmentLocation.create({data: {appointmentId: id, position: 4, kind, value: 'x', pinLat: lat, pinLng: lng}});
    await expect(row(1, null)).rejects.toThrow();
    await expect(row(1, 181)).rejects.toThrow();
    await expect(row(1, 1, 'LINK')).rejects.toThrow();
  });

  it('nobody else sets it', async () => {
    const {id} = await make();
    const host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    const role = await db.role.create({data: {slug: 'host', name: 'host'}, select: {id: true}});
    const perm = await db.permission.findUniqueOrThrow({where: {codename: 'site:appointment:manage_own'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId: perm.id}});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    expect((await patch(id, {locations: [PLACE]}, host)).status).toBe(404);
    expect((await patch(id, {locations: [PLACE]}, visitor())).status).toBeGreaterThanOrEqual(401);
    expect(await read(id)).toEqual([{...PLACE, pin: PIN}]);
  });
});
