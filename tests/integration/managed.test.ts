import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {PART_IDS, PART_KEYS} from '../../src/lib/managed';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** Managed services (src/server/managed.ts), against a real Postgres: copies, locks, a change that reaches them all, and letting go. */

const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '08:00', end: '18:00'}));
/** As the form sends it: everything. */
const body = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  tag: 2,
  durationMin: 30,
  durationOptions: [30, 60],
  capacity: 1,
  locations: [{kind: 'IN_PERSON', value: '1 Main Street', pin: {lat: 51.5, lng: -0.1}}],
  hideAddress: true,
  recordMeeting: false,
  recordingFor: 'STAFF',
  roomPeople: null,
  timezone: 'Europe/London',
  weeklyHours: allWeek,
  dateOverrides: [],
  slotStepMin: 15,
  bufferBeforeMin: 5,
  bufferAfterMin: 5,
  bookingWindowDays: 30,
  bookingFrom: null,
  bookingUntil: null,
  minNoticeMin: 60,
  startTimes: 'STEP',
  lockTimezone: false,
  maxPerDay: 4,
  maxPerWeek: null,
  maxPerMonth: null,
  allowGuests: true,
  allowRepeat: true,
  maxUpcoming: 3,
  emailRule: 'BLOCK',
  emailDomains: ['spam.example'],
  requireAccount: false,
  approval: 'OFF',
  approvalNoticeMin: 1440,
  approveThenPay: true,
  payWithinHours: 48,
  offerTimes: 0,
  holdMin: 5,
  waitMin: 30,
  connectNow: true,
  seriesMax: 3,
  replyTo: 'front@example.test',
  payWhere: 'ONLINE',
  lengthPrices: [],
  allowCancel: true,
  allowMove: true,
  movePastDays: 3,
  cancelCutoffMin: 120,
  policyText: 'Be on time.',
  description: 'A first talk.',
  calendarTitle: '{service} with {host}',
  calendarText: '',
  confirmationRedirectUrl: 'https://example.com/thanks',
  redirectDetails: false,
  notifyCancelled: true,
  notifyNoShow: false,
  bookingLayout: 'WEEK',
  visibility: 'PUBLIC',
  questions: [
    {label: 'Company', kind: 'text', required: true},
    {label: 'Size', kind: 'select', required: false, options: ['Small', 'Large']},
  ],
  priceKeys: [],
  ...over,
});
const OWN = ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
const key = () => ({'idempotency-key': `managed-${crypto.randomUUID()}`});

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('managed services (integration, real Postgres)', () => {
  let admin: Browser;
  let lena: Browser;
  let sara: Browser;
  let id: Record<'lena' | 'sara' | 'bob', number>;
  let sales: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    const people: Browser[] = [];
    for (const [i, name] of ['admin', 'lena', 'sara', 'bob'].entries()) people.push(await signedIn(app, `${name}@example.test`, undefined, `203.0.113.${i + 2}`));
    [admin, lena, sara] = people as [Browser, Browser, Browser];
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    for (const name of ['lena', 'sara', 'bob']) await giveRole(`${name}@example.test`, 'host', OWN);
    id = {lena: await userId('lena@example.test'), sara: await userId('sara@example.test'), bob: await userId('bob@example.test')};
    const made = await admin.post('/site-api/groups', {name: 'Sales', members: [{userId: id.lena, isAdmin: true}, {userId: id.sara, isAdmin: false}]});
    sales = (made.json.group as {id: number}).id;
  }, 60_000);

  const template = async (over: Record<string, unknown> = {}, who = admin) => {
    const made = await who.post('/site-api/appointments/manage', body({isTemplate: true, reminderMin: 60, ...over}));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const share = (t: number, over: Record<string, unknown> = {}, who = admin) =>
    who.request('PUT', `/site-api/templates/${t}`, {locks: ['title', 'length', 'questions'], groupId: null, forGroup: false, hostIds: [id.sara, id.bob], startLive: true, ...over});
  const shared = async (t: number, over: Record<string, unknown> = {}, who = admin) => {
    const res = await share(t, over, who);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return (res.json.template as {copies: {id: number; slug: string; status: string; host: {id: number}}[]}).copies;
  };
  const edit = (who: Browser, a: number, change: Record<string, unknown>) => who.request('PATCH', `/site-api/appointments/manage/${a}`, change);
  const full = (a: number) =>
    db.appointment.findUniqueOrThrow({where: {id: a}, include: {questions: {orderBy: {position: 'asc'}}, locations: {orderBy: {position: 'asc'}}, weeklyHours: true, automations: true, lengthPrices: true}});

  it('a template is never bookable and never on the list of services; copies are whole, live and each host’s own', async () => {
    const t = await template();
    // (Prices come from the platform, which a test has none of: written as they are kept.)
    await db.appointment.update({where: {id: t}, data: {payWhere: 'LOCATION', lengthPrices: {create: {durationMin: 60, priceKey: 'long-50'}}}, select: {id: true}});
    expect(await full(t)).toMatchObject({isTemplate: true, status: 'DRAFT', hostId: null});
    expect((await admin.get('/site-api/appointments/manage')).json.items).toEqual([]);
    expect((await new Browser(app).get('/site-api/appointments/intro-call')).status).toBe(404);
    const copies = await shared(t);
    expect(copies.map(c => [c.host.id, c.status, c.slug])).toEqual([[id.sara, 'LIVE', 'intro-call-sara'], [id.bob, 'LIVE', 'intro-call-bob']]);
    const [from, copy] = [await full(t), await full(copies[0]!.id)];
    // Every part arrived: the same service, but for whose it is.
    const same = ({id: _i, slug: _s, hostId: _h, status: _st, isTemplate: _t, templateId: _ti, createdAt: _c, updatedAt: _u, scheduleId: _sc, automations, questions, locations, weeklyHours, lengthPrices, ...rest}: typeof from) => ({
      ...rest,
      lengthPrices: lengthPrices.map(p => [p.durationMin, p.priceKey]),
      automations: automations.map(r => [r.trigger, r.offsetMin, r.recipient, r.subject, r.body]),
      questions: questions.map(q => [q.label, q.kind, q.required, q.choices, q.position]),
      locations: locations.map(l => [l.kind, l.value, Number(l.pinLat), Number(l.pinLng)]),
      weeklyHours: weeklyHours.map(h => [h.weekday, h.startMin, h.endMin]).sort(),
    });
    expect(same(copy)).toEqual(same(from));
    expect(same(copy)).toMatchObject({payWhere: 'LOCATION', lengthPrices: [[60, 'long-50']], waitMin: 30, connectNow: true, seriesMax: 3, replyTo: 'front@example.test'});
    // Services to add are each host's own choice.
    expect((await edit(admin, t, {combos: [copies[0]!.id]})).json.fields).toHaveProperty('combos');
    expect(copy.automations).toHaveLength(1);
    // The public page of a copy works like any other.
    expect((await new Browser(app).get('/site-api/appointments/intro-call-sara')).status).toBe(200);
    expect(((await sara.get('/site-api/appointments/manage')).json.items as {id: number}[]).map(a => a.id)).toEqual([copies[0]!.id]);
  });

  it('a change to a locked part reaches every copy at once, keeping their questions’ ids; the rest stays the host’s', async () => {
    const t = await template();
    const copies = await shared(t);
    const mine = copies[0]!.id;
    expect((await edit(sara, mine, {bufferAfterMin: 20, description: 'My own words'})).status).toBe(200);
    const before = (await full(mine)).questions.map(q => q.id);
    const changed = await edit(admin, t, {
      title: 'First talk',
      durationMin: 45,
      durationOptions: [45],
      description: 'New words',
      questions: [{label: 'Topic', kind: 'text', required: false}, {label: 'Company', kind: 'text', required: false}],
    });
    expect(changed.status, JSON.stringify(changed.json)).toBe(200);
    for (const c of copies) {
      const row = await full(c.id);
      expect(row).toMatchObject({title: 'First talk', durationMin: 45, durationOptions: [], slug: c.slug});
      expect(row.questions.map(q => [q.label, q.required])).toEqual([['Topic', false], ['Company', false]]);
    }
    const after = await full(mine);
    expect(after.questions[1]!.id).toBe(before[0]);
    expect(after).toMatchObject({bufferAfterMin: 20, description: 'My own words'});
    // The page was cached as it was: it is read again.
    expect(((await new Browser(app).get(`/site-api/appointments/${copies[0]!.slug}`)).json.appointment as {title: string}).title).toBe('First talk');
  });

  it('the server keeps every locked part from the host, part by part, and lets the rest through', async () => {
    const t = await template();
    const [copy] = await shared(t, {hostIds: [id.sara]});
    const whole = body();
    for (const part of PART_IDS) {
      await shared(t, {hostIds: [id.sara], locks: [part]});
      const {json} = await sara.get(`/site-api/appointments/manage/${copy!.id}`);
      expect(json.appointment).toMatchObject({managed: {template: 'Intro call', locks: [part]}, isTemplate: false});
      for (const field of PART_KEYS[part].filter(k => k in whole)) {
        // (The rule and its list of domains are only read together.)
        const res = await edit(sara, copy!.id, {[field]: whole[field as keyof typeof whole], ...(field.startsWith('email') ? {emailRule: whole.emailRule, emailDomains: whole.emailDomains} : {})});
        expect(res.status, `${part}.${field} ${JSON.stringify(res.json)}`).toBe(422);
        expect(Object.values(res.json.fields as object).join()).toContain('Your admin set this');
      }
      const rest = Object.fromEntries(Object.entries(whole).filter(([k]) => !PART_KEYS[part].includes(k)));
      const res = await edit(sara, copy!.id, rest);
      expect(res.status, `without ${part}: ${JSON.stringify(res.json)}`).toBe(200);
    }
    // Everyone goes through the template, the owner too; and a copy stays its host's, one a booking.
    await shared(t, {hostIds: [id.sara], locks: ['title']});
    expect((await edit(admin, copy!.id, {title: 'Mine'})).status).toBe(422);
    for (const change of [{hostId: id.bob}, {groupId: sales}, {assignment: 'ROUND_ROBIN', hosts: [{userId: id.sara}]}]) expect((await edit(admin, copy!.id, change)).status, JSON.stringify(change)).toBe(422);
    expect((await admin.delete(`/site-api/appointments/manage/${copy!.id}`)).status).toBe(409);
    expect((await edit(sara, copy!.id, {status: 'DRAFT'})).status).toBe(200);
  });

  it('a template takes no host, no pool, no schedule and never goes live, and is deleted in Templates', async () => {
    const t = await template();
    for (const change of [{status: 'LIVE'}, {hostId: id.sara}, {assignment: 'ROUND_ROBIN', hosts: [{userId: id.sara}]}, {groupId: sales}]) {
      expect((await edit(admin, t, change)).status, JSON.stringify(change)).toBe(422);
    }
    expect((await admin.delete(`/site-api/appointments/manage/${t}`)).status).toBe(409);
    expect((await admin.request('PUT', `/site-api/templates/${t}`, {locks: ['everything'], hostIds: 'x', forGroup: true})).json.fields).toMatchObject({locks: expect.any(String), hostIds: expect.any(String), groupId: expect.any(String)});
    expect((await share(t, {hostIds: [999_999]})).json.fields).toHaveProperty('hostIds');
  });

  it('a locked part is written over what the host had; hours that aren’t locked are the host’s own schedule', async () => {
    const schedule = (await sara.post('/site-api/schedules', {name: 'Mine', timezone: 'Europe/Paris', weeklyHours: [{weekday: 1, start: '10:00', end: '12:00'}]})).json.schedule as {id: number};
    await db.availabilitySchedule.update({where: {id: schedule.id}, data: {isDefault: true}});
    const t = await template();
    const [copy] = await shared(t, {hostIds: [id.sara]});
    expect((await full(copy!.id)).scheduleId).toBe(schedule.id);
    await edit(sara, copy!.id, {policyText: 'Mine'});
    await shared(t, {hostIds: [id.sara], locks: ['hours', 'changes']});
    expect(await full(copy!.id)).toMatchObject({scheduleId: null, timezone: 'Europe/London', policyText: 'Be on time.'});
    // No longer locked: it stays as it is, and the host may change it.
    await shared(t, {hostIds: [id.sara], locks: []});
    expect((await edit(sara, copy!.id, {policyText: 'Mine again'})).status).toBe(200);
    await edit(admin, t, {policyText: 'Theirs'});
    expect((await full(copy!.id)).policyText).toBe('Mine again');
  });

  it('letting go: the host’s copy becomes their own draft and its bookings stay; so for a deleted template', async () => {
    const t = await template({minNoticeMin: 0});
    const [saras, bobs] = await shared(t);
    const start = `${addDays(new Date().toISOString().slice(0, 10), 3)}T12:00:00.000Z`;
    const booked = await admin.request('POST', '/site-api/bookings/admin', {appointmentId: saras!.id, start, timezone: 'UTC', firstName: 'Maria', lastName: '', email: 'maria@example.test'}, key());
    expect(booked.status, JSON.stringify(booked.json)).toBe(201);
    expect(await shared(t, {hostIds: [id.bob]})).toHaveLength(1);
    expect(await full(saras!.id)).toMatchObject({status: 'DRAFT', templateId: null, hostId: id.sara});
    expect((await db.booking.findUniqueOrThrow({where: {id: booked.json.id as number}})).status).toBe('CONFIRMED');
    expect((await new Browser(app).get(`/site-api/appointments/${saras!.slug}`)).status).toBe(404);
    expect((await edit(sara, saras!.id, {title: 'My own now'})).status).toBe(200);
    // Given one again: a new copy, at a free address.
    const again = await shared(t);
    expect(again.find(c => c.host.id === id.sara)!.slug).toMatch(/^intro-call-sara-/);
    expect((await admin.delete(`/site-api/templates/${t}`)).status).toBe(200);
    expect((await admin.delete(`/site-api/templates/${t}`)).status).toBe(404);
    expect(await full(bobs!.id)).toMatchObject({status: 'DRAFT', templateId: null});
    expect(await db.appointment.count({where: {isTemplate: true}})).toBe(0);
  });

  it('everybody in a team: joining gives a copy, leaving lets go, and a deleted team keeps the copies', async () => {
    const t = await template({groupId: sales});
    expect((await shared(t, {groupId: sales, forGroup: true, hostIds: []})).map(c => c.host.id)).toEqual([id.lena, id.sara]);
    const members = (who: number[]) => admin.request('PUT', `/site-api/groups/${sales}`, {name: 'Sales', members: who.map(userIdOf => ({userId: userIdOf, isAdmin: userIdOf === id.lena}))});
    expect((await members([id.lena, id.bob])).status).toBe(200);
    const rows = await db.appointment.findMany({where: {isTemplate: false}, select: {hostId: true, status: true, templateId: true, groupId: true}, orderBy: {hostId: 'asc'}});
    expect(rows).toEqual([
      {hostId: id.lena, status: 'LIVE', templateId: t, groupId: sales},
      {hostId: id.sara, status: 'DRAFT', templateId: null, groupId: null},
      {hostId: id.bob, status: 'LIVE', templateId: t, groupId: sales},
    ]);
    expect((await admin.delete(`/site-api/groups/${sales}`)).status).toBe(200);
    expect(await db.appointment.count({where: {templateId: t, status: 'LIVE'}})).toBe(2);
    expect(await db.managedTemplate.findUniqueOrThrow({where: {appointmentId: t}})).toMatchObject({forGroup: false});
  });

  it('a team’s admin: their team’s templates, for their team’s people, and no other', async () => {
    const theirs = await template();
    expect((await lena.get('/site-api/templates')).json.items).toEqual([]);
    for (const [method, path] of [['GET', `/templates/${theirs}`], ['DELETE', `/templates/${theirs}`], ['GET', `/appointments/manage/${theirs}`]] as const) expect((await lena.request(method, `/site-api${path}`)).status, `${method} ${path}`).toBe(404);
    expect((await share(theirs, {}, lena)).status).toBe(404);
    expect((await edit(lena, theirs, {title: 'X'})).status).toBe(404);
    // Without a team, or in somebody else's, she makes none.
    expect((await lena.post('/site-api/appointments/manage', body({isTemplate: true}))).status).toBe(403);
    expect((await sara.post('/site-api/appointments/manage', body({isTemplate: true, groupId: sales}))).status).toBe(403);
    const t = await template({groupId: sales}, lena);
    expect((await share(t, {groupId: sales, hostIds: [id.bob]}, lena)).status).toBe(422);
    expect((await share(t, {groupId: null, hostIds: [id.bob]}, lena)).status).toBe(403);
    expect(await shared(t, {groupId: sales, hostIds: [id.sara]}, lena)).toHaveLength(1);
    expect((await sara.request('PUT', `/site-api/templates/${t}`, {locks: [], hostIds: []})).status).toBe(404);
    expect((await new Browser(app).get('/site-api/templates')).status).toBe(401);
  });

  it('at once: a host’s edit and a new lock never leave the copy different from the template; two shares make one copy each', async () => {
    const t = await template();
    const [first, second] = await Promise.all([share(t, {hostIds: [id.sara]}), share(t, {hostIds: [id.sara]})]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const copies = await db.appointment.findMany({where: {templateId: t}, select: {id: true}});
    expect(copies).toHaveLength(1);
    await shared(t, {hostIds: [id.sara], locks: []});
    for (let i = 0; i < 4; i++) {
      await shared(t, {hostIds: [id.sara], locks: []});
      const [mine, locked] = await Promise.all([edit(sara, copies[0]!.id, {policyText: `Mine ${i}`}), share(t, {hostIds: [id.sara], locks: ['changes']})]);
      expect(locked.status).toBe(200);
      expect([200, 409, 422]).toContain(mine.status);
      expect((await full(copies[0]!.id)).policyText).toBe('Be on time.');
    }
  });
});
