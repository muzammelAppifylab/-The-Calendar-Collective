import {createHash} from 'node:crypto';

import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, letHost, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Single-use links against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step 2.3): made, listed and
 * revoked per the appointment permissions (another host: 404), the token shown once and only its hash
 * kept, a race of 20 on one link making exactly one booking, and every way a link stops working.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Private call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  visibility: 'UNLISTED',
  weeklyHours: allWeek,
  questions: [],
  ...over,
});
let ip = 0;
const visitor = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
const book = (over: Record<string, unknown> = {}) =>
  visitor().post('/site-api/bookings', {
    appointment: 'private-call',
    start: slot(),
    timezone: 'UTC',
    firstName: 'Maria',
    lastName: 'Lopez',
    email: `g${ip}@example.test`,
    answers: {},
    ...over,
  });
const sha = (token: string) => createHash('sha256').update(token).digest('hex');
const tokenOf = (path: string) => {
  const match = /^\/book\/[a-z0-9-]+\/\?link#([A-Za-z0-9_-]{43})$/.exec(path);
  if (!match) throw new Error(`not a link path: ${path}`);
  return match[1]!;
};

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('single-use links (integration, real Postgres)', () => {
  let admin: Browser;
  let host: Browser;
  let other: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const own = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
    await giveRole('host@example.test', 'host', own);
    await giveRole('other@example.test', 'host', own);
  });

  /** The host's appointment (UNLISTED by default) and a link for it: its id and token. */
  async function setUp(over: Record<string, unknown> = {}, link: Record<string, unknown> = {}) {
    const made = await host.post('/site-api/appointments/manage', appointment(over));
    expect(made.status).toBe(201);
    const appointmentId = (made.json.appointment as {id: number}).id;
    const created = await host.post('/site-api/one-off-links', {appointmentId, ...link});
    expect(created.status).toBe(201);
    return {appointmentId, id: (created.json.link as {id: number}).id, token: tokenOf(created.json.path as string)};
  }

  it('made once with its token, only the hash kept; listed; revoked; another host gets 404', async () => {
    const {appointmentId, id, token} = await setUp();
    const row = await db.oneOffLink.findUniqueOrThrow({where: {id}});
    expect(row).toMatchObject({appointmentId, tokenHash: sha(token), maxUses: 1, uses: 0});
    expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);

    const list = await host.get(`/site-api/one-off-links?appointmentId=${appointmentId}`);
    expect(list.status).toBe(200);
    expect(list.json.items).toEqual([expect.objectContaining({id, appointmentId, maxUses: 1, uses: 0})]);
    expect(JSON.stringify(list.json)).not.toContain(token);
    expect(JSON.stringify(list.json)).not.toContain(row.tokenHash);
    // The admin (manage) sees it too; another host and a visitor don't.
    expect((await admin.get(`/site-api/one-off-links?appointmentId=${appointmentId}`)).json.items).toHaveLength(1);
    expect((await other.get(`/site-api/one-off-links?appointmentId=${appointmentId}`)).status).toBe(404);
    expect((await other.post('/site-api/one-off-links', {appointmentId})).status).toBe(404);
    expect((await other.request('DELETE', `/site-api/one-off-links/${id}`)).status).toBe(404);
    expect((await visitor().get(`/site-api/one-off-links?appointmentId=${appointmentId}`)).status).toBe(401);
    expect(await db.oneOffLink.count()).toBe(1);

    expect((await host.request('DELETE', `/site-api/one-off-links/${id}`)).status).toBe(200);
    expect((await host.get(`/site-api/one-off-links?appointmentId=${appointmentId}`)).json.items).toEqual([]);
    expect((await host.request('DELETE', `/site-api/one-off-links/${id}`)).status).toBe(404);
    const actions = (await db.auditEvent.findMany({where: {action: {startsWith: 'one_off_link'}}, select: {action: true}})).map(a => a.action);
    expect(actions.sort()).toEqual(['one_off_link_created', 'one_off_link_revoked']);
  });

  it('checks the uses and expiry ranges and caps the active links per appointment', async () => {
    const {appointmentId} = await setUp();
    for (const bad of [{maxUses: 0}, {maxUses: 101}, {maxUses: 1.5}, {expiresInDays: 0}, {expiresInDays: 91}, {expiresInDays: '7'}]) {
      const res = await host.post('/site-api/one-off-links', {appointmentId, ...bad});
      expect(res.status, JSON.stringify(bad)).toBe(422);
    }
    expect((await host.post('/site-api/one-off-links', {appointmentId, maxUses: 100, expiresInDays: 90})).status).toBe(201);
    // 48 more active (50 in all), and used-up and expired ones that don't count.
    const me = await userId('host@example.test');
    const later = new Date(Date.now() + 86_400_000);
    await db.oneOffLink.createMany({
      data: [
        ...Array.from({length: 48}, (_, i) => ({appointmentId, tokenHash: sha(`a${i}`), expiresAt: later, createdBy: me})),
        {appointmentId, tokenHash: sha('used'), expiresAt: later, uses: 1, createdBy: me},
        {appointmentId, tokenHash: sha('old'), expiresAt: new Date(Date.now() - 1000), createdBy: me},
      ],
    });
    const full = await host.post('/site-api/one-off-links', {appointmentId});
    expect(full.status).toBe(409);
    expect(full.json.error).toBe('too_many_links');
    expect((await host.get(`/site-api/one-off-links?appointmentId=${appointmentId}`)).json.items).toHaveLength(50);
  });

  it('20 people racing on one link: exactly one booking, the rest 410', async () => {
    const {id, token} = await setUp();
    // Twenty different free times: the link is the only thing they share.
    const results = await Promise.all(Array.from({length: 20}, (_, i) => book({start: slot(i + 1), link: token})));
    const statuses = results.map(r => r.status);
    expect(statuses.filter(s => s === 201)).toHaveLength(1);
    expect(statuses.filter(s => s === 410)).toHaveLength(19);
    expect(new Set(results.filter(r => r.status === 410).map(r => r.json.error))).toEqual(new Set(['link_used']));
    expect(await db.booking.count()).toBe(1);
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id}})).uses).toBe(1);
  });

  it('a round-robin link: 20 racing over 3 hosts still make one booking', async () => {
    await db.user.createMany({data: [3, 4, 5].map(n => ({email: `p${n}@example.test`, passwordHash: 'x', name: `Pool ${n}`}))});
    const hosts = await Promise.all([3, 4, 5].map(async n => ({userId: await userId(`p${n}@example.test`)})));
    await letHost(...hosts.map(h => h.userId));
    const made = await admin.post('/site-api/appointments/manage', appointment({assignment: 'ROUND_ROBIN', hosts}));
    expect(made.status).toBe(201);
    const created = await admin.post('/site-api/one-off-links', {appointmentId: (made.json.appointment as {id: number}).id, maxUses: 2});
    const token = tokenOf(created.json.path as string);
    const results = await Promise.all(Array.from({length: 20}, (_, i) => book({start: slot((i % 4) + 8), link: token})));
    expect(results.filter(r => r.status >= 500)).toEqual([]);
    expect(results.filter(r => r.status === 201)).toHaveLength(2);
    expect(await db.booking.count()).toBe(2);
    expect((await db.oneOffLink.findFirstOrThrow()).uses).toBe(2);
  });

  it('refuses an expired, a revoked, a used-up and another appointment’s link', async () => {
    const {appointmentId, id, token} = await setUp();
    const status = (t: string, slug = 'private-call') => visitor().post('/site-api/one-off-links/status', {appointment: slug, token: t});
    expect((await status(token)).json.link).toMatchObject({usesLeft: 1});

    // Another appointment's link: unknown here, and its own use untouched.
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Other call', visibility: 'PUBLIC'}))).status).toBe(201);
    const wrong = await book({appointment: 'other-call', link: token});
    expect(wrong.status).toBe(404);
    expect(wrong.json.error).toBe('link_not_found');
    expect((await status(token, 'other-call')).status).toBe(404);
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id}})).uses).toBe(0);

    // Expired.
    await db.oneOffLink.update({where: {id}, data: {expiresAt: new Date(Date.now() - 1000)}});
    const expired = await book({link: token});
    expect([expired.status, expired.json.error]).toEqual([410, 'link_expired']);
    expect((await status(token)).json.error).toBe('link_expired');

    // Used up.
    await db.oneOffLink.update({where: {id}, data: {expiresAt: new Date(Date.now() + 86_400_000), uses: 1}});
    expect((await book({link: token})).json.error).toBe('link_used');
    expect((await status(token)).status).toBe(410);

    // Revoked: gone, like a link that never was.
    await db.oneOffLink.update({where: {id}, data: {uses: 0}});
    expect((await host.request('DELETE', `/site-api/one-off-links/${id}`)).status).toBe(200);
    const revoked = await book({link: token});
    expect([revoked.status, revoked.json.error]).toEqual([404, 'link_not_found']);
    expect((await book({link: 'x'.repeat(10)})).status).toBe(404);
    expect(await db.booking.count()).toBe(0);
    void appointmentId;
  });

  it('a normal booking is unaffected; a taken time keeps the use; a cancel does not give it back', async () => {
    const {id, token} = await setUp({capacity: 1, visibility: 'PUBLIC'});
    // The appointment's own page books without a link and touches no link.
    const plain = await book({start: slot(9)});
    expect(plain.status).toBe(201);
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id}})).uses).toBe(0);
    // A taken time through the link: refused as taken, the use kept.
    const taken = await book({start: slot(9), link: token});
    expect([taken.status, taken.json.error]).toEqual([409, 'slot_unavailable']);
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id}})).uses).toBe(0);
    // Booked through it, then cancelled: the use stays spent (as Calendly).
    const viaLink = await book({start: slot(11), link: token});
    expect(viaLink.status).toBe(201);
    const booking = await db.booking.findFirstOrThrow({where: {startsAt: new Date(slot(11))}, select: {id: true}});
    expect((await host.post(`/site-api/bookings/admin/${booking.id}/cancel`)).status).toBe(200);
    expect((await db.oneOffLink.findUniqueOrThrow({where: {id}})).uses).toBe(1);
    expect((await book({start: slot(12), link: token})).json.error).toBe('link_used');
    // And the plain page still books.
    expect((await book({start: slot(13)})).status).toBe(201);
  });

  it('the cleanup purges links 30 days after they expire', async () => {
    const {appointmentId} = await setUp();
    const me = await userId('host@example.test');
    const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
    await db.oneOffLink.createMany({
      data: [
        {appointmentId, tokenHash: sha('31'), expiresAt: daysAgo(31), createdBy: me},
        {appointmentId, tokenHash: sha('29'), expiresAt: daysAgo(29), uses: 1, createdBy: me},
      ],
    });
    await runBookingCleanup(db);
    const left = await db.oneOffLink.findMany({select: {tokenHash: true}});
    expect(left.map(l => l.tokenHash).sort()).toEqual(expect.arrayContaining([sha('29')]));
    expect(left.map(l => l.tokenHash)).not.toContain(sha('31'));
    expect(left).toHaveLength(2);
  });
});
