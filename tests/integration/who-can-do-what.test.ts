import {readFileSync} from 'node:fs';

import {Hono, type MiddlewareHandler} from 'hono';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {CATALOGUE} from '../../src/server/permissions';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Who may do what: every call of the Site API × a guest, a client, a host, an admin and the owner, with the ready-made
 * roles. Only each call's own guards run, never the call itself, so nothing is made or deleted here.
 *
 * The answers are kept in `tests/golden/who-can-do-what.txt`: `yes` (let through; the call may still say "not yours"),
 * else the status that stopped them. A new call, or one that is open to more people than before, fails this test until
 * its line is changed there too, on purpose.
 */
const GOLDEN = new URL('../golden/who-can-do-what.txt', import.meta.url);

/** One guard. A form refused for what is in it is passed by: the question is who, not what. */
const guard =
  (handler: MiddlewareHandler): MiddlewareHandler =>
  async (c, next) => {
    let passed = false;
    const answer = await handler(c, async () => {
      passed = true;
      await next();
    });
    if (!passed && answer instanceof Response && (answer.status === 422 || answer.status === 400)) return next() as never;
    return answer;
  };

describe.skipIf(!DATABASE_URL)('who can do what (integration, real Postgres)', () => {
  beforeAll(async () => {
    configureEnv();
    await resetDatabase();
  });
  afterAll(() => db.$disconnect());

  it('every call lets through exactly the people it did before', async () => {
    const probe = new Hono();
    const calls = new Map<string, MiddlewareHandler[]>();
    for (const route of app.routes) {
      if (route.method === 'ALL') probe.all(route.path, guard(route.handler as MiddlewareHandler));
      else calls.set(`${route.method} ${route.path}`, [...(calls.get(`${route.method} ${route.path}`) ?? []), route.handler as MiddlewareHandler]);
    }
    for (const [call, handlers] of calls) {
      const [method, path] = call.split(' ') as [string, string];
      // The last one is the call itself.
      for (const handler of handlers.slice(0, -1)) probe.on(method, path, guard(handler));
      probe.on(method, path, c => c.json({}, 299 as never));
    }

    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    const client = await signedIn(app, 'client@example.test', undefined, '203.0.113.2');
    const host = await signedIn(app, 'host@example.test', undefined, '203.0.113.3');
    const admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.4');
    const role = await db.role.upsert({where: {slug: 'host'}, create: {slug: 'host', name: 'Host'}, update: {}, select: {id: true}});
    const own = await db.permission.findMany({where: {codename: {in: Object.values(CATALOGUE).filter(p => (p as {roles?: readonly string[]}).roles?.includes('host')).map(p => p.codename)}}, select: {id: true}});
    await db.rolePermission.createMany({data: own.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);

    const people = [new Browser(app, '203.0.113.5'), client, host, admin, owner];
    // The same people, with their cookies, asking the guards only.
    const asking = people.map((who, i) => {
      const twin = new Browser(probe, `203.0.113.${i + 10}`);
      for (const [name, value] of who.jar) twin.jar.set(name, value);
      twin.jar.set('__Host-site_csrf', who.cookie('site_csrf') ?? 'x'.repeat(43));
      return twin;
    });
    const lines: string[] = [];
    for (const call of calls.keys()) {
      const [method, path] = call.split(' ') as [string, string];
      // Called by the platform and the payment companies, who sign what they send.
      if (!path.startsWith('/site-api/') || /_platform|payment-webhooks/.test(path)) continue;
      const url = path
        .replace(/\{[^}]*\}/g, '')
        .replace(/:slug/g, 'no-such')
        .replace(/:token/g, 'x'.repeat(43))
        .replace(/:[a-zA-Z]+/g, '999999');
      const answers = await Promise.all(asking.map(async who => {
        const {status} = await who.request(method, url, method === 'GET' ? undefined : {});
        return status === 299 ? 'yes' : String(status);
      }));
      lines.push(`${answers.join(' ')} | ${call.replace('/site-api', '')}`);
    }
    const now = lines.sort().join('\n');
    if (process.env.WRITE_WHO_CAN) console.log(`GOLDEN>>>\n${now}\n<<<GOLDEN`);
    const kept = readFileSync(GOLDEN, 'utf8')
      .split('\n')
      .filter(line => line && !line.startsWith('#'))
      .join('\n');
    expect(now).toBe(kept);
  }, 120_000);
});
