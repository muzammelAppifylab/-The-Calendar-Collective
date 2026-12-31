import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {type Browser, configureEnv, DATABASE_URL, db, letHost, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/** The services list (paused, hosts, badges), a copy's title and what it lacks, and an emptied booking link, against a real Postgres. */
const role = async (slug: string, codenames: string[], user: number) => {
  const made = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: made.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: user, roleId: made.id}});
};

describe.skipIf(!DATABASE_URL)('the services list and copies (integration, real Postgres)', () => {
  let owner: Browser;
  let lena: Browser;
  let sara: Browser;
  let id: {lena: number; sara: number; client: number};

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    lena = await signedIn(app, 'lena@example.test', undefined, '203.0.113.2');
    sara = await signedIn(app, 'sara@example.test', undefined, '203.0.113.3');
    await signedIn(app, 'client@example.test', undefined, '203.0.113.4');
    id = {lena: await userId('lena@example.test'), sara: await userId('sara@example.test'), client: await userId('client@example.test')};
    await role('host', ['site:appointment:manage_own'], id.lena);
    await role('host', ['site:appointment:manage_own'], id.sara);
    await letHost(id.lena!, id.sara!);
  }, 60_000);

  const make = async (title: string, over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', {title, durationMin: 30, timezone: 'UTC', status: 'LIVE', weeklyHours: [{weekday: 1, start: '09:00', end: '12:00'}], ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as {id: number; slug: string};
  };
  const edit = (service: number, body: Record<string, unknown>, who = owner) => who.request('PATCH', `/site-api/appointments/manage/${service}`, body);
  const list = async (query: string, who = owner) => (await who.get(`/site-api/appointments/manage?${query}`)).json.items as {title: string; membersOnly: boolean; approval: string}[];
  const hosts = async (who: Browser) => {
    const res = await who.get('/site-api/appointments/manage/hosts');
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json.items as {id: number; name: string; active: boolean}[];
  };
  const copy = (of: number) => owner.request('POST', `/site-api/appointments/manage/${of}/duplicate`, {}, {'idempotency-key': `xlists-${crypto.randomUUID()}`});

  it('lists the paused ones, live or draft, and says who a service is for', async () => {
    const live = await make('Paused live', {approval: 'ALWAYS'});
    const draft = await make('Paused draft', {status: 'DRAFT'});
    await make('Open');
    for (const s of [live, draft]) expect((await edit(s.id, {paused: true})).status).toBe(200);
    await db.appointment.update({where: {id: live.id}, data: {membersOnly: true, memberPlans: ['gold']}, select: {id: true}});
    const paused = await list('status=PAUSED');
    expect(paused.map(a => a.title)).toEqual(['Paused draft', 'Paused live']);
    expect(paused.map(a => [a.membersOnly, a.approval])).toEqual([[false, 'OFF'], [true, 'ALWAYS']]);
    expect((await list('status=LIVE')).map(a => a.title)).toEqual(['Open', 'Paused live']);
    expect((await list('status=PAUSED&search=draft')).map(a => a.title)).toEqual(['Paused draft']);
  });

  it('offers every host with a service, a suspended one marked, and nobody outside the viewer’s reach', async () => {
    await make('Of Lena', {hostId: id.lena});
    await make('Shared', {assignment: 'ROUND_ROBIN', hosts: [{userId: id.sara}, {userId: id.lena}]});
    await db.user.update({where: {id: id.sara}, data: {status: 'suspended'}, select: {id: true}});
    const all = await hosts(owner);
    expect(all.find(h => h.id === id.sara)).toMatchObject({active: false});
    expect(all.find(h => h.id === id.lena)).toMatchObject({active: true});
    expect(all.some(h => h.id === id.client)).toBe(false);
    for (const h of all) expect(Object.keys(h).sort()).toEqual(['active', 'id', 'name']);
    expect((await list(`hostId=${id.sara}`)).map(a => a.title)).toEqual(['Shared']);
    // Her own only: the shared one isn't hers to manage.
    expect((await hosts(lena)).map(h => h.id)).toEqual([id.lena]);
  });

  it('a role that manages every service but sees no users gets the names; a client gets nothing', async () => {
    await make('Of Lena', {hostId: id.lena});
    await db.userRole.deleteMany({where: {userId: id.sara}});
    expect((await sara.get('/site-api/appointments/manage/hosts')).status).toBe(403);
    await role('desk', ['site:appointment:manage'], id.sara);
    const desk = await signedIn(app, 'sara@example.test', undefined, '203.0.113.9').catch(() => sara);
    expect((await desk.get('/site-api/hosts/manage/people')).status).toBe(403);
    expect((await hosts(desk)).map(h => h.id)).toContain(id.lena);
  });

  it('a team’s admin gets the team’s people, a suspended one too', async () => {
    const team = await owner.post('/site-api/groups', {name: 'Sales', members: [{userId: id.lena, isAdmin: true}, {userId: id.sara, isAdmin: false}]});
    expect(team.status, JSON.stringify(team.json)).toBe(201);
    await make('Of Sara', {hostId: id.sara});
    await make('Of the owner');
    await db.user.update({where: {id: id.sara}, data: {status: 'suspended'}, select: {id: true}});
    expect((await hosts(lena)).map(h => [h.id, h.active])).toEqual([[id.sara, false]]);
  });

  it('a copy drops the translated title, keeps the other texts, and names what it lacks', async () => {
    const plain = await make('Plain');
    expect((await copy(plain.id)).json.notCopied).toEqual([]);
    const a = await make('Intro', {texts: {title: {es: 'Consulta'}, description: {es: 'Una charla.'}}, description: 'A talk.'});
    await db.coupon.create({data: {code: 'TEN', appointmentId: a.id, durationMin: 30, priceKey: 'p', createdBy: id.lena}});
    const rule = {trigger: 'booked', subject: 'Hi', body: 'There'};
    await db.notificationRule.create({data: {...rule, conditions: [{kind: 'service', ids: [plain.id, a.id]}]}});
    const made = await copy(a.id);
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(made.json.notCopied).toEqual(['coupons', 'emails']);
    const texts = async (of: number) => (await db.appointment.findUniqueOrThrow({where: {id: of}, select: {texts: true}})).texts;
    expect(await texts(made.json.id as number)).toEqual({description: {es: 'Una charla.'}});
    expect(await texts(a.id)).toMatchObject({title: {es: 'Consulta'}});
  });

  it('an emptied booking link is made from the title; the old address stops, and an edit without it changes nothing', async () => {
    const a = await make('Intro call');
    const made = (await copy(a.id)).json as {id: number; slug: string};
    expect(made.slug).toBe('intro-call-copy');
    expect((await edit(made.id, {title: 'Follow-up', status: 'LIVE'})).json.appointment).toMatchObject({slug: 'intro-call-copy'});
    expect((await owner.get('/site-api/appointments/intro-call-copy')).status).toBe(200);
    expect((await edit(made.id, {slug: ''})).json.appointment).toMatchObject({slug: 'follow-up'});
    expect((await owner.get('/site-api/appointments/intro-call-copy')).status).toBe(404);
    expect((await owner.get('/site-api/appointments/follow-up')).status).toBe(200);
    // Taken by another: one like it, and the same one on the next save.
    const taken = (await edit(made.id, {title: 'Intro call', slug: ''})).json.appointment as {slug: string};
    expect(taken.slug).toMatch(/^intro-call-[0-9a-f]{6}$/);
    expect((await edit(made.id, {slug: ''})).json.appointment).toMatchObject({slug: taken.slug});
    // A word the site keeps for itself.
    expect((await edit(made.id, {title: 'Manage', slug: ''})).json.appointment).toMatchObject({slug: 'manage-1'});
    // Somebody else's: a 404, as any edit.
    expect((await edit(a.id, {slug: ''}, lena)).status).toBe(404);
  });
});
