import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, storedFiles, userId} from './support/harness';

/** What a link brings and what a booking page shows, against a real Postgres. */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  meetingUrl: 'https://meet.example.test/room',
  weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
  ...over,
});
const booking = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
  start: slot(),
  timezone: 'UTC',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@acme.test',
  answers: {},
  ...over,
});
const tokenOf = (to: string) => [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;

describe.skipIf(!DATABASE_URL)('links and booking page (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let host: Browser;
  let visits = 0;
  /** A new visitor each time: its own address, so no test meets another's rate limit. */
  const visitor = () => new Browser(app, `198.51.100.${(visits = (visits % 250) + 1)}`);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    const role = await db.role.create({data: {slug: 'host', name: 'host'}, select: {id: true}});
    const perm = await db.permission.findUniqueOrThrow({where: {codename: 'site:appointment:manage_own'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId: perm.id}});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
  });

  const make = async (over: Record<string, unknown> = {}, by = owner) => {
    const made = await by.post('/site-api/appointments/manage', appointment(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as {id: number; slug: string; banner: unknown; questions: {id: number; showIf: unknown}[]};
  };
  const patch = (id: number, body: Record<string, unknown>, by = owner) => by.request('PATCH', `/site-api/appointments/manage/${id}`, body);

  it('dates: no time outside them is shown or booked; taking them off brings the days ahead back', async () => {
    const [from, until] = [addDays(today(), 5), addDays(today(), 6)];
    const a = await make({bookingFrom: from, bookingUntil: until, lockTimezone: true, policyText: 'Tell us a day before.'});
    const view = await visitor().get('/site-api/appointments/intro-call');
    expect(view.json.appointment).toMatchObject({bookingFrom: from, bookingUntil: until, lockTimezone: true, policyText: 'Tell us a day before.', bannerUrl: null});
    const slots = async () => ((await visitor().get(`/site-api/appointments/intro-call/slots?from=${addDays(today(), 2)}&to=${addDays(today(), 9)}&tz=UTC`)).json.days as {date: string; slots: unknown[]}[]).filter(d => d.slots.length).map(d => d.date);
    expect(await slots()).toEqual([from, until]);
    expect((await visitor().post('/site-api/bookings', booking())).status).toBe(409);
    expect((await visitor().post('/site-api/bookings', booking({start: slot(10, 5)}))).status).toBe(201);
    expect((await patch(a.id, {bookingFrom: null, bookingUntil: null})).status).toBe(200);
    expect(await slots()).toHaveLength(8);
  });

  it('email domains: the server refuses, on the address; the list is never public', async () => {
    await make({emailRule: 'ALLOW', emailDomains: ['acme.test']});
    expect(JSON.stringify((await visitor().get('/site-api/appointments/intro-call')).json)).not.toContain('acme.test');
    const refused = await visitor().post('/site-api/bookings', booking({email: 'maria@other.test'}));
    expect([refused.status, refused.json.fields]).toEqual([422, {email: 'Only email addresses at acme.test can book this.'}]);
    // Signed in: their account's own address counts, not one they send.
    expect((await member.post('/site-api/bookings', booking())).status).toBe(422);
    expect((await visitor().post('/site-api/bookings', booking())).status).toBe(201);
  });

  it('a hidden address: never public, given once booked', async () => {
    const address = '1 Example Street, London';
    await make({hideAddress: true, meetingUrl: undefined, locations: [{kind: 'IN_PERSON', value: address}]});
    const page = await visitor().get('/site-api/appointments/intro-call');
    expect(JSON.stringify(page.json)).not.toContain('Example Street');
    expect((page.json.appointment as {locations: unknown[]}).locations).toEqual([{position: 0, kind: 'IN_PERSON', value: null, later: true}]);
    const booked = await visitor().post('/site-api/bookings', booking());
    expect(booked.status, JSON.stringify(booked.json)).toBe(201);
    expect(JSON.stringify(booked.json)).toContain(address);
  });

  it('campaign tags, calendar words and the thank-you page', async () => {
    await make({confirmationRedirectUrl: 'https://shop.test/thanks?x=1', redirectDetails: true, calendarTitle: '{service} for {client}', calendarText: 'Bring your passport.', policyText: 'No refunds.'});
    const booked = await visitor().post('/site-api/bookings', booking({utm: {source: 'google', campaign: 'spring', bad: 'x'}}));
    expect(booked.status, JSON.stringify(booked.json)).toBe(201);
    const sent = new URL(/https:\/\/shop\.test[^"]*/.exec(JSON.stringify(booked.json))![0]);
    expect(Object.fromEntries(sent.searchParams)).toMatchObject({x: '1', service: 'Intro call', first_name: 'Maria', email: 'maria@acme.test', utm_source: 'google', utm_campaign: 'spring'});
    const row = await db.booking.findFirstOrThrow({select: {id: true, utm: true}});
    expect(row.utm).toEqual({source: 'google', campaign: 'spring'});
    expect((await owner.get(`/site-api/bookings/admin/${row.id}`)).json.booking).toMatchObject({utm: {source: 'google', campaign: 'spring'}});

    const token = tokenOf('maria@acme.test');
    const mine = await visitor().get(`/site-api/bookings/by-token/${token}`);
    expect(mine.json.booking).toMatchObject({policyText: 'No refunds.', calendar: {title: 'Intro call for Maria', text: 'Bring your passport.'}});
    // Where they came from is for the staff only.
    expect(JSON.stringify(mine.json)).not.toContain('spring');
    const ics = String((await visitor().get(`/site-api/bookings/by-token/${token}/invite.ics`)).json.text);
    expect(ics).toContain('SUMMARY:Intro call for Maria');
    expect(ics).toContain('Bring your passport.');
  });

  it('follow-on questions keep their rule through an edit, and only shown ones are needed', async () => {
    const questions = [
      {label: 'New here?', kind: 'radio', required: true, options: ['Yes', 'No']},
      {label: 'Who sent you?', kind: 'text', required: true, showIf: {position: 0, answer: 'Yes'}},
    ];
    const a = await make({questions});
    const [first, second] = a.questions;
    expect(second!.showIf).toEqual({position: 0, answer: 'Yes'});
    const missing = await visitor().post('/site-api/bookings', booking({answers: {[first!.id]: 'Yes'}}));
    expect(Object.keys(missing.json.fields as object)).toEqual([`answers.${second!.id}`]);
    expect((await visitor().post('/site-api/bookings', booking({answers: {[first!.id]: 'No', [second!.id]: 'left over'}}))).status).toBe(201);
    expect((await db.booking.findFirstOrThrow({select: {answers: true}})).answers).toHaveLength(1);
    const edited = await patch(a.id, {questions: [{...questions[0], id: first!.id}, {...questions[1], id: second!.id, showIf: null}]});
    expect((edited.json.appointment as typeof a).questions.map(q => [q.id, q.showIf])).toEqual([[first!.id, null], [second!.id, null]]);
  });

  it('look and own words: checked, public, only for who may change the settings', async () => {
    const put = (by: Browser, body: unknown) => by.request('PUT', '/site-api/booking-settings', body as Record<string, unknown>);
    expect((await put(visitor(), {bookingTheme: 'DARK'})).status).toBe(401);
    expect((await put(member, {bookingTheme: 'DARK'})).status).toBe(403);
    expect(Object.keys((await put(owner, {bookingTheme: 'PINK', wordHost: '<b>'})).json.fields as object).sort()).toEqual(['bookingTheme', 'wordHost']);
    expect((await put(owner, {bookingTheme: 'DARK', wordHost: ' Coach ', wordEvent: 'Session'})).status).toBe(200);
    expect((await visitor().get('/site-api/booking-settings')).json.settings).toMatchObject({bookingTheme: 'DARK', wordHost: 'Coach', wordGuest: null, wordEvent: 'Session'});
    expect((await put(owner, {wordHost: ''})).json.settings).toMatchObject({wordHost: null, wordEvent: 'Session'});
    // One of the six ready colours, or the site's own.
    for (const wrong of [0, 7, 1.5, 'red']) expect((await put(owner, {bookingAccent: wrong})).json.fields, String(wrong)).toHaveProperty('bookingAccent');
    expect((await put(owner, {bookingAccent: 3})).json.settings).toMatchObject({bookingAccent: 3, bookingTheme: 'DARK'});
    expect((await visitor().get('/site-api/booking-settings')).json.settings).toMatchObject({bookingAccent: 3});
    expect((await put(owner, {bookingAccent: null})).json.settings).toMatchObject({bookingAccent: null});
  });

  describe('banner', () => {
    const picture = {name: 'front.png', contentType: 'image/png', size: 4};
    const start = async (by: Browser, over: Record<string, unknown> = {}) => by.post('/site-api/banners', {...picture, ...over});
    const upload = async (by: Browser) => {
      const {fileId} = (await start(by)).json as {fileId: string};
      storedFiles.get(fileId)!.bytes = new Uint8Array(4);
      const done = await by.post(`/site-api/banners/${fileId}/complete`, {});
      expect(done.status, JSON.stringify(done.json)).toBe(200);
      return (done.json as {banner: {fileId: string; url: string}}).banner;
    };
    const gone = async (fileId: string) => expect.poll(() => storedFiles.has(fileId)).toBe(false);

    it('signed out 401, a member 403, a host may; the wrong type or size is refused', async () => {
      expect((await start(visitor())).status).toBe(401);
      expect((await start(member)).status).toBe(403);
      expect((await start(host)).status).toBe(201);
      expect((await start(owner, {contentType: 'image/svg+xml'})).status).toBe(422);
      expect((await start(owner, {size: 6 * 1024 * 1024})).status).toBe(422);
    });

    it('somebody else’s upload is a 404 to finish and can’t be put on a service; nor an unfinished one', async () => {
      const {fileId} = (await start(owner)).json as {fileId: string};
      expect((await host.post(`/site-api/banners/${fileId}/complete`, {})).status).toBe(404);
      expect((await owner.post('/site-api/appointments/manage', appointment({bannerFileId: fileId}))).status).toBe(422);
      const mine = await upload(owner);
      expect((await host.post('/site-api/appointments/manage', appointment({bannerFileId: mine.fileId}))).status).toBe(422);
    });

    it('shows on the page; replaced, removed or its service deleted, the file goes too', async () => {
      const [one, two] = [await upload(owner), await upload(owner)];
      const a = await make({bannerFileId: one.fileId});
      expect(a.banner).toEqual(one);
      expect((await visitor().get('/site-api/appointments/intro-call')).json.appointment).toMatchObject({bannerUrl: one.url});
      // One picture, one service.
      expect((await owner.post('/site-api/appointments/manage', appointment({title: 'Other', bannerFileId: one.fileId}))).status).toBe(422);
      // A save that says nothing about it keeps it.
      expect((await patch(a.id, {title: 'Intro'})).json.appointment).toMatchObject({banner: one});
      expect((await patch(a.id, {bannerFileId: two.fileId})).json.appointment).toMatchObject({banner: two});
      await gone(one.fileId);
      expect((await patch(a.id, {bannerFileId: null})).json.appointment).toMatchObject({banner: null});
      await gone(two.fileId);
      const three = await upload(owner);
      const b = await make({title: 'Second', bannerFileId: three.fileId});
      expect((await owner.delete(`/site-api/appointments/manage/${b.id}`)).status).toBe(200);
      await gone(three.fileId);
      await expect.poll(() => db.bannerFile.count()).toBe(0);
    });
  });
});
