import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

type Event = {action: string; actor: {id: number; name: string} | null};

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

  it('says the names of what was changed, only to who may see them; a deleted one keeps its number', async () => {
    const team = await db.hostGroup.create({data: {name: 'Front desk', slug: 'front-desk'}, select: {id: true}});
    const log = (type: string, id: number | string, action: string) => db.auditEvent.create({data: {actorUserId: memberId, action, targetType: type, targetId: String(id)}});
    await log('group', team.id, 'group_changed');
    await log('group', 999_999, 'group_deleted');
    await log('role', 'admin', 'role_updated');
    const role = await db.role.create({data: {slug: 'auditor', name: 'Auditor'}, select: {id: true}});
    const permission = await db.permission.findUniqueOrThrow({where: {codename: 'site:audit:read'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId: permission.id}});
    await db.userRole.create({data: {userId: memberId, roleId: role.id}});

    const named = async (who: Browser) => {
      const res = await who.get('/site-api/activity');
      expect(res.status).toBe(200);
      return Object.fromEntries((res.json.events as {action: string; targetName: string | null}[]).map(e => [e.action, e.targetName]));
    };
    expect(await named(owner)).toMatchObject({group_changed: 'Front desk', group_deleted: null, role_updated: expect.any(String)});
    expect(await named(member)).toMatchObject({group_changed: null});
  });

  it('pages newest first with a keyset', async () => {
    const first = await owner.get('/site-api/activity');
    const ids = (first.json.events as {id: string}[]).map(e => BigInt(e.id));
    expect([...ids].sort((a, b) => (a < b ? 1 : -1))).toEqual(ids);
    const older = await owner.get(`/site-api/activity?before=${ids[0]}`);
    expect((older.json.events as {id: string}[]).every(e => BigInt(e.id) < ids[0]!)).toBe(true);
  });
});
