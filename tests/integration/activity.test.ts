import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

type Event = {action: string; actor: {id: number; name: string} | null; targetName: string | null};

/** `GET /site-api/activity`: the filtered audit log, against a real Postgres. */
describe.skipIf(!DATABASE_URL)('activity (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let memberId: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    memberId = await userId('member@example.test');
    expect((await owner.request('PUT', `/site-api/admin/users/${memberId}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    expect((await owner.request('PUT', `/site-api/admin/users/${memberId}/roles`, {roles: ['member']})).status).toBe(200);
  });

  it('needs site:audit:read', async () => {
    expect((await new Browser(app).get('/site-api/activity')).status).toBe(401);
    expect((await member.get('/site-api/activity')).status).toBe(403);
  });

  it('filters by kind, period and who; refuses unknown filters', async () => {
    const all = await owner.get('/site-api/activity');
    expect(all.status).toBe(200);
    const actions = (all.json.events as Event[]).map(e => e.action);
    expect(actions).toContain('user_roles_changed');
    expect(JSON.stringify(all.json)).not.toContain('@example.test');

    const roles = await owner.get('/site-api/activity?kind=roles&period=day');
    // The two role changes, plus the owner claiming the site on first sign-in (ownership counts as roles).
    expect((roles.json.events as Event[]).map(e => e.action).sort()).toEqual(['owner_claimed', 'user_roles_changed', 'user_roles_changed']);

    const accounts = await owner.get('/site-api/activity?kind=accounts');
    expect((accounts.json.events as Event[]).every(e => e.action !== 'user_roles_changed')).toBe(true);

    const nobody = await owner.get('/site-api/activity?who=zzzz-no-such-person');
    expect(nobody.status).toBe(200);
    expect(nobody.json.events).toEqual([]);

    const memberName = (await db.user.findUniqueOrThrow({where: {id: memberId}, select: {name: true}})).name;
    const byMember = await owner.get(`/site-api/activity?who=${encodeURIComponent(memberName.slice(0, 4).toUpperCase())}`);
    expect((byMember.json.events as Event[]).every(e => e.actor?.id === memberId)).toBe(true);

    expect((await owner.get('/site-api/activity?kind=passwords')).status).toBe(422);
    expect((await owner.get('/site-api/activity?period=year')).status).toBe(422);
  });

  it('names the schedule a line is about', async () => {
    expect((await owner.post('/site-api/schedules', {name: 'Mornings', timezone: 'UTC', weeklyHours: [], dateOverrides: []})).status).toBe(201);
    const events = (await owner.get('/site-api/activity')).json.events as Event[];
    expect(events.find(e => e.action === 'schedule_created')?.targetName).toBe('Mornings');
  });

  it('pages newest first with a keyset', async () => {
    const first = await owner.get('/site-api/activity');
    const ids = (first.json.events as {id: string}[]).map(e => BigInt(e.id));
    expect([...ids].sort((a, b) => (a < b ? 1 : -1))).toEqual(ids);
    const older = await owner.get(`/site-api/activity?before=${ids[0]}`);
    expect((older.json.events as {id: string}[]).every(e => BigInt(e.id) < ids[0]!)).toBe(true);
  });
});
