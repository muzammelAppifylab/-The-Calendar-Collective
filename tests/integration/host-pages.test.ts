import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {bannerDeps} from '../../src/server/routes/banners';
import {suggestSlug} from '../../src/server/routes/hosts';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Host pages and unlisted appointments against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step
 * 1.4): an UNLISTED appointment is missing from its host's page and the sitemap but its link still
 * books (with `noindex` on its answer); a draft is never listed; the page lists in the host's order;
 * an address taken by another host is a 409; an unknown or malformed address a 404; who may edit whose.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = (start: string, end: string) => Array.from({length: 7}, (_, weekday) => ({weekday, start, end}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek('00:00', '24:00'),
  questions: [],
  ...over,
});
const guest = (over: Record<string, unknown> = {}) => ({
  appointment: 'secret-call',
  start: slot(),
  timezone: 'UTC',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.test',
  answers: {},
  ...over,
});

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

const HOST_CODENAMES = ['site:appointment:manage_own', 'site:host_profile:manage_own', 'site:booking:read_own'];

type Listed = {slug: string; title: string};
const pageOf = async (slug: string) => new Browser(app, '192.0.2.50').get(`/site-api/hosts/${slug}`);
const listedOn = async (slug: string) => ((await pageOf(slug)).json.host as {appointments: Listed[]}).appointments.map(a => a.slug);
const sitemap = async () =>
  (await new Browser(app, '192.0.2.51').get('/site-api/appointments/sitemap')).json as {appointments: {slug: string}[]; hosts: {slug: string}[]};

describe.skipIf(!DATABASE_URL)('host pages and unlisted appointments (integration, real Postgres)', () => {
  let admin: Browser;
  let host: Browser;
  let other: Browser;
  let member: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('host@example.test', 'host', HOST_CODENAMES);
    await giveRole('other@example.test', 'host', HOST_CODENAMES);
  });

  it('the host pickers get every host and no client, however many clients signed up after them', async () => {
    await db.user.createMany({data: Array.from({length: 30}, (_, i) => ({email: `client${i}@example.test`, name: `Client ${i}`, passwordHash: 'x', emailVerifiedAt: new Date()}))});
    const {status, json} = await admin.get('/site-api/hosts/manage/people');
    expect(status).toBe(200);
    const ids = (json.items as {id: number; canHost: boolean}[]).map(p => p.id);
    expect(ids).toEqual(expect.arrayContaining([await userId('host@example.test'), await userId('other@example.test'), await userId('admin@example.test')]));
    expect(ids).not.toContain(await userId('member@example.test'));
    expect(ids).not.toContain(await userId('client0@example.test'));
    // Names only: no address of anybody.
    expect(JSON.stringify(json)).not.toContain('@');
    // Whoever may not see the accounts gets nothing.
    expect((await host.get('/site-api/hosts/manage/people')).status).toBe(403);
    expect((await member.get('/site-api/hosts/manage/people')).status).toBe(403);
  });

  it('an unlisted appointment is missing from the host page and the sitemap, but its link still books', async () => {
    expect((await host.request('PUT', '/site-api/hosts/manage', {slug: 'maria-lopez', bio: 'Coach.', timezone: 'Europe/London'})).status).toBe(200);
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Open call'}))).status).toBe(201);
    const secret = await host.post('/site-api/appointments/manage', appointment({title: 'Secret call', visibility: 'UNLISTED'}));
    expect(secret.status).toBe(201);
    expect(secret.json.appointment).toMatchObject({visibility: 'UNLISTED', position: 0});

    const page = await pageOf('maria-lopez');
    expect(page.status).toBe(200);
    expect(page.json.host).toMatchObject({slug: 'maria-lopez', bio: 'Coach.', timezone: 'Europe/London'});
    expect(await listedOn('maria-lopez')).toEqual(['open-call']);
    const map = await sitemap();
    expect(map.appointments.map(a => a.slug)).toEqual(['open-call']);
    expect(map.hosts.map(h => h.slug)).toEqual(['maria-lopez']);

    // Its own answer: readable by link, kept out of search and of every shared cache.
    const read = await new Browser(app, '192.0.2.52').get('/site-api/appointments/secret-call');
    expect(read.status).toBe(200);
    expect(read.json.appointment).toMatchObject({visibility: 'UNLISTED'});
    expect(read.headers.get('x-robots-tag')).toBe('noindex');
    expect(read.headers.get('cache-control')).toBe('private, no-store');
    const open = await new Browser(app, '192.0.2.52').get('/site-api/appointments/open-call');
    expect(open.headers.get('x-robots-tag')).toBeNull();

    // The link books.
    const booked = await new Browser(app, '198.51.100.30').post('/site-api/bookings', guest());
    expect(booked.status).toBe(201);

    // Back to Public: listed again (the sitemap cache was cleared by the save).
    const id = (secret.json.appointment as {id: number}).id;
    expect((await host.request('PATCH', `/site-api/appointments/manage/${id}`, {visibility: 'PUBLIC'})).status).toBe(200);
    expect(await listedOn('maria-lopez')).toEqual(['open-call', 'secret-call']);
    expect((await sitemap()).appointments.map(a => a.slug).sort()).toEqual(['open-call', 'secret-call']);
    expect((await new Browser(app, '192.0.2.53').get('/site-api/appointments/secret-call')).headers.get('x-robots-tag')).toBeNull();
  });

  it('a draft is never listed; one only for people with the link is not either; the page keeps the host order', async () => {
    expect((await host.request('PUT', '/site-api/hosts/manage', {slug: 'maria-lopez', bio: '', timezone: 'UTC'})).status).toBe(200);
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Draft call', status: 'DRAFT'}))).status).toBe(201);
    expect(await listedOn('maria-lopez')).toEqual([]);
    // A host page with nothing listed is not in the sitemap.
    expect((await sitemap()).hosts).toEqual([]);
    expect((await sitemap()).appointments).toEqual([]);

    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Second', position: 2}))).status).toBe(201);
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'First', position: 1}))).status).toBe(201);
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Also second', position: 2}))).status).toBe(201);
    const secret = await admin.post('/site-api/appointments/manage', appointment({title: 'Embed me', visibility: 'UNLISTED', hostId: await userId('host@example.test')}));
    expect(secret.status).toBe(201);
    expect(await listedOn('maria-lopez')).toEqual(['first', 'second', 'also-second']);
    expect((await sitemap()).hosts.map(h => h.slug)).toEqual(['maria-lopez']);
    expect((await sitemap()).appointments.map(a => a.slug).sort()).toEqual(['also-second', 'first', 'second']);

    // Another host's appointments never show on this page; a suspended host's page is gone.
    expect((await other.request('PUT', '/site-api/hosts/manage', {slug: 'other-host', timezone: 'UTC'})).status).toBe(200);
    expect((await other.post('/site-api/appointments/manage', appointment({title: 'Theirs'}))).status).toBe(201);
    expect(await listedOn('maria-lopez')).not.toContain('theirs');
    await db.user.update({where: {id: await userId('other@example.test')}, data: {status: 'suspended'}});
    expect((await pageOf('other-host')).status).toBe(404);
  });

  it('an address another host has is a 409; a bad or unknown address a 404; reserved words are refused', async () => {
    expect((await host.request('PUT', '/site-api/hosts/manage', {slug: 'maria-lopez', timezone: 'UTC'})).status).toBe(200);
    const taken = await other.request('PUT', '/site-api/hosts/manage', {slug: 'maria-lopez', timezone: 'UTC'});
    expect(taken.status).toBe(409);
    expect(taken.json.fields).toMatchObject({slug: 'That address is taken. Choose another.'});
    // The same address again for its own host is fine (no change).
    expect((await host.request('PUT', '/site-api/hosts/manage', {slug: 'maria-lopez', bio: 'Hello', timezone: 'UTC'})).status).toBe(200);

    for (const slug of ['nobody-here', 'Maria-Lopez', 'bad_slug', '-x-', 'a'.repeat(61)]) {
      expect((await pageOf(slug)).status, slug).toBe(404);
    }
    for (const slug of ['manage', 'admin', 'ab', 'Bad Slug', 'x--y']) {
      const res = await other.request('PUT', '/site-api/hosts/manage', {slug, timezone: 'UTC'});
      expect(res.status, slug).toBe(422);
      expect(res.json.fields).toHaveProperty('slug');
    }
    expect((await other.request('PUT', '/site-api/hosts/manage', {slug: 'other-host', timezone: 'Mars/Base'})).status).toBe(422);
    // An old address stops working once changed.
    expect((await host.request('PUT', '/site-api/hosts/manage', {slug: 'maria-l', timezone: 'UTC'})).status).toBe(200);
    expect((await pageOf('maria-lopez')).status).toBe(404);
    expect((await pageOf('maria-l')).status).toBe(200);
  });

  it("who may edit whose profile: their own with manage_own; another host's is a 404; staff any", async () => {
    const mine = await host.get('/site-api/hosts/manage');
    expect(mine.status).toBe(200);
    const hostId = await userId('host@example.test');
    expect(mine.json.profile).toMatchObject({hostId, slug: null, bio: '', timezone: 'UTC'});
    expect((mine.json.profile as {suggestedSlug: string}).suggestedSlug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);

    expect((await other.get(`/site-api/hosts/manage?hostId=${hostId}`)).status).toBe(404);
    expect((await other.request('PUT', '/site-api/hosts/manage', {hostId, slug: 'hijack', timezone: 'UTC'})).status).toBe(404);
    expect((await member.get('/site-api/hosts/manage')).status).toBe(403);
    expect((await new Browser(app, '192.0.2.60').get('/site-api/hosts/manage')).status).toBe(401);

    const staff = await admin.request('PUT', '/site-api/hosts/manage', {hostId, slug: 'set-by-staff', bio: 'Hi', timezone: 'Asia/Dhaka'});
    expect(staff.status).toBe(200);
    expect(staff.json.profile).toMatchObject({hostId, slug: 'set-by-staff', timezone: 'Asia/Dhaka'});
    expect((await host.get('/site-api/hosts/manage')).json.profile).toMatchObject({slug: 'set-by-staff', bio: 'Hi'});
    // Meeting limits live in the same row and are kept.
    expect((await host.request('PUT', '/site-api/appointments/host-limits', {maxPerDay: 3})).status).toBe(200);
    expect((await host.request('PUT', '/site-api/hosts/manage', {slug: 'set-by-staff', bio: 'Hi again', timezone: 'UTC'})).status).toBe(200);
    expect(await db.hostProfile.findUnique({where: {userId: hostId}, select: {maxPerDay: true, bio: true}})).toEqual({maxPerDay: 3, bio: 'Hi again'});
  });

  it('the page is as it was until its host chooses more; what is left out of a save stays', async () => {
    const put = (body: Record<string, unknown>) => host.request('PUT', '/site-api/hosts/manage', {slug: 'maria-lopez', bio: 'Coach.', timezone: 'UTC', ...body});
    const first = await put({});
    expect(first.status).toBe(200);
    expect(first.json.profile).toMatchObject({pageOn: true, inSearch: true, headline: '', website: null, photo: null, accent: null, layout: 'LIST', border: 'EDGE', corners: 'SOFT', showDetails: true, showPrice: true, services: []});

    const chosen = {headline: 'Yoga teacher', website: 'https://example.com/me', accent: 3, layout: 'GRID', border: 'BOLD', corners: 'ROUND', showPrice: false};
    expect((await put({...chosen, headline: '  Yoga   teacher '})).json.profile).toMatchObject(chosen);
    expect((await pageOf('maria-lopez')).json.host).toMatchObject({...chosen, inSearch: true, photoUrl: null});
    expect((await put({bio: 'New'})).json.profile).toMatchObject({...chosen, bio: 'New'});
    expect((await put({website: '', accent: null})).json.profile).toMatchObject({website: null, accent: null, headline: 'Yoga teacher'});

    for (const [field, value] of [['border', 'DOTTED'], ['corners', 1], ['layout', 'list'], ['accent', 7], ['pageOn', 'yes'], ['headline', 'x'.repeat(81)], ['website', 'javascript:alert(1)'], ['website', 'http://example.com'], ['photoFileId', 'nope'], ['hiddenServices', ['1']], ['hiddenServices', 5]] as const) {
      const res = await put({[field]: value});
      expect(res.status, field).toBe(422);
      expect(res.json.fields).toHaveProperty(field);
    }
  });

  it('a page that is off is a 404 that nothing links to; one kept out of search opens and says so', async () => {
    const put = (body: Record<string, unknown>) => host.request('PUT', '/site-api/hosts/manage', {slug: 'maria-lopez', timezone: 'UTC', ...body});
    const hostId = await userId('host@example.test');
    const made = await host.post('/site-api/appointments/manage', appointment({title: 'Open call'}));
    expect(made.status).toBe(201);
    expect((await admin.post('/site-api/groups', {name: 'Sales', slug: 'sales', pageOn: true, members: [{userId: hostId, isAdmin: false}]})).status).toBe(201);
    const inTeam = async () => ((await new Browser(app, '192.0.2.61').get('/site-api/groups/page/sales')).json.team as {members: {slug: string | null}[]}).members[0]!.slug;
    const cover = async () => ((await admin.get('/site-api/time-off/colleagues')).json.items as {id: number; page: boolean}[]).find(i => i.id === hostId)?.page;

    expect((await put({})).status).toBe(200);
    expect([await inTeam(), await cover(), (await sitemap()).hosts.length]).toEqual(['maria-lopez', true, 1]);

    expect((await put({inSearch: false})).status).toBe(200);
    const quiet = await pageOf('maria-lopez');
    expect([quiet.status, quiet.headers.get('x-robots-tag')]).toEqual([200, 'noindex']);
    expect((await sitemap()).hosts).toEqual([]);

    expect((await put({inSearch: true, pageOn: false})).status).toBe(200);
    expect((await pageOf('maria-lopez')).status).toBe(404);
    expect([await inTeam(), await cover(), (await sitemap()).hosts.length]).toEqual([null, false, 0]);
    // Its own link still books, and the page comes back as it was.
    expect((await new Browser(app, '192.0.2.62').get('/site-api/appointments/open-call')).status).toBe(200);
    expect((await put({pageOn: true})).status).toBe(200);
    expect(await listedOn('maria-lopez')).toEqual(['open-call']);
  });

  it('a hidden service is off the page only, and hidden words are never sent', async () => {
    const put = (body: Record<string, unknown>) => host.request('PUT', '/site-api/hosts/manage', {slug: 'maria-lopez', timezone: 'UTC', ...body});
    const one = (await host.post('/site-api/appointments/manage', appointment({title: 'One', description: 'Quiet words'}))).json.appointment as {id: number};
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Two'}))).status).toBe(201);
    const saved = await put({hiddenServices: [one.id, one.id]});
    expect((saved.json.profile as {services: {title: string; hidden: boolean}[]}).services.map(s => [s.title, s.hidden])).toEqual([['One', true], ['Two', false]]);
    expect(await listedOn('maria-lopez')).toEqual(['two']);
    expect((await sitemap()).appointments.map(a => a.slug).sort()).toEqual(['one', 'two']);
    // Not live for a while: a save in between, which can't name it, doesn't bring it back.
    const status = (to: string) => host.request('PATCH', `/site-api/appointments/manage/${one.id}`, {status: to});
    expect((await status('DRAFT')).status).toBe(200);
    expect((await put({hiddenServices: []})).status).toBe(200);
    expect((await status('LIVE')).status).toBe(200);
    expect(await listedOn('maria-lopez')).toEqual(['two']);
    expect((await put({hiddenServices: [], showDetails: false})).status).toBe(200);
    expect(await listedOn('maria-lopez')).toEqual(['one', 'two']);
    expect(JSON.stringify((await pageOf('maria-lopez')).json)).not.toContain('Quiet words');
  });

  it('a photo is one its host uploaded that nothing else has; the one replaced is deleted', async () => {
    const put = (who: Browser, slug: string, photoFileId: string | null) => who.request('PUT', '/site-api/hosts/manage', {slug, timezone: 'UTC', photoFileId});
    const id = (n: number) => `file_${String(n).padStart(26, '0')}`;
    const [me, them] = [await userId('host@example.test'), await userId('other@example.test')];
    await db.bannerFile.createMany({
      data: [
        {fileId: id(1), uploadedBy: me, url: 'https://cdn.example.test/1.jpg'},
        {fileId: id(2), uploadedBy: me, url: 'https://cdn.example.test/2.jpg'},
        {fileId: id(3), uploadedBy: them, url: 'https://cdn.example.test/3.jpg'},
        {fileId: id(4), uploadedBy: me},
      ],
    });
    const deleted: string[] = [];
    const real = bannerDeps.deleteFile;
    bannerDeps.deleteFile = (async (_url: unknown, fileId: string) => (deleted.push(fileId), {ok: true, data: {}})) as unknown as typeof real;
    try {
      expect((await put(host, 'maria-lopez', id(1))).json.profile).toMatchObject({photo: {fileId: id(1), url: 'https://cdn.example.test/1.jpg'}});
      expect((await pageOf('maria-lopez')).json.host).toMatchObject({photoUrl: 'https://cdn.example.test/1.jpg'});
      // Somebody else's, one that never finished, and one already on a page.
      for (const wrong of [id(3), id(4), id(9)]) expect((await put(host, 'maria-lopez', wrong)).status, wrong).toBe(422);
      expect((await put(other, 'other-host', id(1))).status).toBe(422);
      expect((await host.post('/site-api/appointments/manage', appointment({bannerFileId: id(1)}))).status).toBe(422);
      expect((await put(host, 'maria-lopez', id(2))).status).toBe(200);
      await vi.waitFor(async () => expect(await db.bannerFile.findUnique({where: {fileId: id(1)}, select: {fileId: true}})).toBeNull());
      expect(deleted).toEqual([id(1)]);
      expect((await put(host, 'maria-lopez', null)).json.profile).toMatchObject({photo: null});
    } finally {
      bannerDeps.deleteFile = real;
    }
  });
});

describe('suggested host addresses', () => {
  it('follow the migration: the name as a slug, else with the user id', () => {
    expect(suggestSlug('Maria López', 7)).toBe('maria-lopez');
    expect(suggestSlug('Al', 7)).toBe('al-7');
    expect(suggestSlug('John 5', 7)).toBe('john-5-7');
    expect(suggestSlug('Admin', 7)).toBe('admin-7');
    expect(suggestSlug('李', 7)).toBe('host-7');
    expect(suggestSlug('  --Zed--  ', 7)).toBe('zed');
  });
});
