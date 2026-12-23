import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {ENDPOINTS} from '../../src/server/public-api/endpoints';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ORIGIN, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * The public API and the assistants' address (docs/PUBLIC-API.md), against a real Postgres: keys, what each reach may
 * do, that a key never does more than its maker, retries, the per-minute limit, erasing, and the MCP protocol.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const V = '/site-api/v1';

type Json = Record<string, any>;

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

/** A program: no cookies, no CSRF token, no origin; a key. */
async function call(key: string | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
  // The harness sends its request inside a request scope and waits for the background work.
  const machine = new Browser(app, '198.51.100.50');
  machine.jar.set('__Host-site_csrf', 'x');
  const res = await machine.request(method, path, body, {origin: ORIGIN, ...(key ? {authorization: `Bearer ${key}`} : {}), ...extra});
  return {status: res.status, json: res.json as Json, headers: res.headers};
}

describe.skipIf(!DATABASE_URL)('the public API (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let service: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    await giveRole('host@example.test', 'host', ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']);
    service = await makeService(host, 'Intro call');
  });

  const makeService = async (who: Browser, title: string, over: Json = {}) => {
    const made = await who.post('/site-api/appointments/manage', {
      title, durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [],
      locations: [{kind: 'LINK', value: 'https://meet.example.test/room'}], ...over,
    });
    expect(made.status).toBe(201);
    return (made.json.appointment as {id: number}).id;
  };
  const keyOf = async (who: Browser, reach: string, over: Json = {}) => {
    const res = await who.post('/site-api/api-keys', {name: 'Zapier', reach, ...over});
    expect(res.status).toBe(201);
    return {secret: res.json.secret as string, id: (res.json.key as {id: number}).id};
  };
  const booking = (over: Json = {}) => ({serviceId: service, start: slot(), timezone: 'Europe/London', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', ...over});
  const once = (name = crypto.randomUUID()) => ({'idempotency-key': name});

  it('keys: only their permission, shown once, kept as a hash, capped, removed at once, expired, wrong', async () => {
    expect((await host.get('/site-api/api-keys')).status).toBe(403);
    expect((await host.post('/site-api/api-keys', {name: 'x', reach: 'read'})).status).toBe(403);
    expect((await new Browser(app).get('/site-api/api-keys')).status).toBe(401);
    const bad = await owner.post('/site-api/api-keys', {name: ' ', reach: 'everything', days: 5});
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.json.fields as object).sort()).toEqual(['days', 'name', 'reach']);

    const {secret, id} = await keyOf(owner, 'read', {days: 30});
    expect(secret).toMatch(/^bk_[A-Za-z0-9_-]{43}$/);
    const list = await owner.get('/site-api/api-keys');
    expect(JSON.stringify(list.json)).not.toContain(secret);
    expect(list.json.items).toMatchObject([{id, name: 'Zapier', reach: 'read', hint: secret.slice(-4), mine: true, lastUsedAt: null}]);
    expect(JSON.stringify(await db.apiKey.findMany())).not.toContain(secret);

    const used = await call(secret, 'GET', `${V}/services`);
    expect(used.status).toBe(200);
    expect(used.headers.get('cache-control')).toBe('private, no-store');
    expect(used.headers.get('ratelimit-remaining')).toBe('119');
    expect(used.headers.getSetCookie()).toEqual([]);
    expect(used.headers.get('access-control-allow-origin')).toBeNull();
    expect((await db.apiKey.findUniqueOrThrow({where: {id}})).lastUsedAt).not.toBeNull();

    expect((await call(null, 'GET', `${V}/services`, undefined, {'x-api-key': secret})).status).toBe(200);
    for (const wrong of [null, 'nonsense', `bk_${'a'.repeat(43)}`]) {
      const res = await call(wrong, 'GET', `${V}/services`);
      expect(res.status).toBe(401);
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
    }
    // A signed-in person's cookies are not a key.
    expect((await owner.get(`${V}/services`)).status).toBe(401);
    // A key is not a way into the dashboard.
    expect((await call(secret, 'GET', '/site-api/bookings/admin')).status).toBe(401);

    await db.apiKey.update({where: {id}, data: {expiresAt: new Date(Date.now() - 1000)}});
    expect((await call(secret, 'GET', `${V}/services`)).status).toBe(401);
    const second = await keyOf(owner, 'read');
    expect((await owner.delete(`/site-api/api-keys/${second.id}`)).status).toBe(200);
    expect((await owner.delete(`/site-api/api-keys/${second.id}`)).status).toBe(404);
    expect((await call(second.secret, 'GET', `${V}/services`)).status).toBe(401);

    await db.apiKey.createMany({data: Array.from({length: 18}, (_, i) => ({userId: 1, name: `k${i}`, tokenHash: i.toString(16).padStart(64, '0'), hint: 'aaaa', reach: 'read'}))});
    // Two at once for the last place: one gets it.
    const race = await Promise.all([0, 1].map(() => owner.post('/site-api/api-keys', {name: 'Last', reach: 'read'})));
    expect(race.map(r => r.status).sort()).toEqual([201, 409]);
  });

  it('read, times, book, move, cancel: the dashboard’s rules, one email, and the log names the key', async () => {
    const {secret} = await keyOf(owner, 'book');
    const services = await call(secret, 'GET', `${V}/services`);
    expect(services.json).toMatchObject({more: false, items: [{id: service, title: 'Intro call', durations: [60], places: [{position: 0, kind: 'LINK', value: 'https://meet.example.test/room'}], prices: [], lengthPrices: []}]});
    expect((await call(secret, 'GET', `${V}/services/${service}`)).json.service.id).toBe(service);
    expect((await call(secret, 'GET', `${V}/services/999`)).status).toBe(404);

    const day = slot().slice(0, 10);
    const times = await call(secret, 'GET', `${V}/services/${service}/times?from=${day}&to=${day}`);
    expect(times.json.times).toHaveLength(24);
    expect(times.json.times[10]).toMatchObject({start: slot(), date: day, time: '10:00', placesLeft: 1});
    const noDays = await call(secret, 'GET', `${V}/services/${service}/times?timezone=Mars`);
    expect(noDays.status).toBe(422);
    expect(Object.keys(noDays.json.fields).sort()).toEqual(['from', 'timezone', 'to']);

    expect((await call(secret, 'POST', `${V}/bookings`, booking(), {'idempotency-key': ''})).json.error).toBe('idempotency_key_required');
    const wrong = await call(secret, 'POST', `${V}/bookings`, {start: 'soon'}, once());
    expect(wrong.status).toBe(422);
    expect(Object.keys(wrong.json.fields).sort()).toEqual(['firstName', 'serviceId', 'start']);

    const key = crypto.randomUUID();
    const made = await call(secret, 'POST', `${V}/bookings`, booking({note: 'From Zapier', outside: true}), once(key));
    expect(made.status).toBe(201);
    expect(made.json.booking).toMatchObject({status: 'CONFIRMED', start: slot(), service: {id: service}, client: {name: 'Maria Lopez', email: 'maria@example.test'}, note: 'From Zapier'});
    const id = made.json.booking.id as number;
    // The same call again (a lost answer): the same booking, not another. The same key for something else: refused.
    const again = await call(secret, 'POST', `${V}/bookings`, booking({note: 'From Zapier', outside: true}), once(key));
    expect([again.status, again.json.booking.id]).toEqual([201, id]);
    expect((await call(secret, 'POST', `${V}/bookings`, booking({start: slot(12)}), once(key))).status).toBe(409);
    expect(emails.filter(e => e.to === 'maria@example.test')).toHaveLength(1);
    expect((await call(secret, 'POST', `${V}/bookings`, booking({email: 'zed@example.test'}), once())).json.error).toBe('slot_unavailable');

    const moved = await call(secret, 'POST', `${V}/bookings/${id}/move`, {start: slot(15)});
    expect(moved.json.booking.start).toBe(slot(15));
    expect((await call(secret, 'POST', `${V}/bookings/${id}/no-show`)).status).toBe(409);
    const list = await call(secret, 'GET', `${V}/bookings?search=maria`);
    expect(list.json).toMatchObject({nextCursor: null, items: [{id, start: slot(15)}]});
    expect((await call(secret, 'GET', `${V}/bookings?period=someday`)).json.fields).toHaveProperty('period');
    const off = await call(secret, 'POST', `${V}/bookings/${id}/cancel`, {reason: 'Closed that day'});
    expect(off.json.booking).toMatchObject({status: 'CANCELLED', cancelledBy: 'host', cancelNote: 'Closed that day'});
    expect((await call(secret, 'POST', `${V}/bookings/999/cancel`)).status).toBe(404);
    expect((await call(secret, 'POST', `${V}/bookings/abc/cancel`)).status).toBe(404);

    const log = await db.auditEvent.findMany({where: {action: 'api_key_used'}, orderBy: {id: 'asc'}, select: {meta: true}});
    expect(log.map(l => (l.meta as Json).did)).toEqual(['book', 'book', 'move', 'cancel']);
    expect(log[0]!.meta).toMatchObject({key: 'Zapier', booking: id});
  });

  it('two programs at once for one time: one booking', async () => {
    const {secret} = await keyOf(owner, 'book');
    const both = await Promise.all(['a', 'b'].map(n => call(secret, 'POST', `${V}/bookings`, booking({email: `${n}@example.test`}), once())));
    expect(both.map(r => r.status).sort()).toEqual([201, 409]);
    expect(await db.booking.count()).toBe(1);
  });

  it('reach: a reading key can’t book, a booking key can’t see contacts', async () => {
    const read = await keyOf(owner, 'read');
    const book = await keyOf(owner, 'book');
    for (const [method, path] of [['POST', '/bookings'], ['POST', '/bookings/1/move'], ['POST', '/bookings/1/cancel'], ['POST', '/bookings/1/no-show']] as const) {
      expect((await call(read.secret, method, `${V}${path}`, booking(), once())).json.error).toBe('key_reach');
    }
    for (const [method, path] of [['GET', '/contacts'], ['GET', '/contacts/g1'], ['DELETE', '/contacts/g1'], ['POST', '/contacts/erase']] as const) {
      expect((await call(book.secret, method, `${V}${path}`, method === 'POST' ? {email: 'maria@example.test'} : undefined)).json.error).toBe('key_reach');
    }
    expect(await db.booking.count()).toBe(0);
  });

  it('a key never does more than its maker, now: own services only, masked addresses, a lost role, a suspension', async () => {
    await giveRole('host@example.test', 'keys', ['site:api_key:manage']);
    const other = await makeService(owner, 'Owner talk');
    const mine = await keyOf(host, 'all');
    const all = await keyOf(owner, 'all');
    const theirs = await call(all.secret, 'POST', `${V}/bookings`, booking({serviceId: other, start: slot(8)}), once());
    expect(theirs.status).toBe(201);
    expect((await call(mine.secret, 'POST', `${V}/bookings`, booking(), once())).status).toBe(201);

    expect((await call(mine.secret, 'GET', `${V}/services`)).json.items.map((s: Json) => s.id)).toEqual([service]);
    expect((await call(mine.secret, 'GET', `${V}/services/${other}`)).status).toBe(404);
    const list = await call(mine.secret, 'GET', `${V}/bookings`);
    expect(list.json.items).toHaveLength(1);
    expect(list.json.items[0].client.email).toBe('m•••@example.test');
    expect((await call(mine.secret, 'GET', `${V}/bookings/${theirs.json.booking.id}`)).status).toBe(404);
    expect((await call(mine.secret, 'POST', `${V}/bookings/${theirs.json.booking.id}/cancel`)).status).toBe(404);
    expect((await call(mine.secret, 'POST', `${V}/bookings`, booking({serviceId: other, start: slot(9)}), once())).status).toBe(404);
    // Erasing is for people who manage every booking; whether the address exists is not said.
    for (const email of ['maria@example.test', 'nobody@example.test']) expect((await call(mine.secret, 'POST', `${V}/contacts/erase`, {email})).status).toBe(403);

    // The reading role goes: the key loses it on the next call. The key permission goes: the key stops.
    const me = await userId('host@example.test');
    await db.userRole.deleteMany({where: {userId: me, role: {slug: 'host'}}});
    expect((await call(mine.secret, 'GET', `${V}/bookings`)).status).toBe(403);
    await db.userRole.deleteMany({where: {userId: me, role: {slug: 'keys'}}});
    expect((await call(mine.secret, 'GET', `${V}/services`)).json.error).toBe('forbidden');
    await giveRole('host@example.test', 'keys', ['site:api_key:manage']);
    await db.user.update({where: {id: me}, data: {status: 'suspended'}});
    expect((await call(mine.secret, 'GET', `${V}/services`)).status).toBe(401);
  });

  it('contacts: list, one, and erasing by id and by address with the dashboard’s refusals', async () => {
    const {secret} = await keyOf(owner, 'all');
    const made = await call(secret, 'POST', `${V}/bookings`, booking(), once());
    const id = made.json.booking.id as number;
    const list = await call(secret, 'GET', `${V}/contacts?search=maria`);
    expect(list.json.items).toMatchObject([{name: 'Maria Lopez', email: 'maria@example.test', bookings: 1, nextVisit: slot()}]);
    const handle = list.json.items[0].id as string;
    expect((await call(secret, 'GET', `${V}/contacts/${handle}`)).json).toMatchObject({contact: {id: handle}, bookings: [{id, service: {title: 'Intro call'}}]});
    expect((await call(secret, 'GET', `${V}/contacts/..%2Fsetup`)).status).toBe(404);
    expect((await call(secret, 'DELETE', `${V}/contacts/${handle}`)).json.error).toBe('has_upcoming');
    await call(secret, 'POST', `${V}/bookings/${id}/cancel`);
    expect((await call(secret, 'POST', `${V}/contacts/erase`, {email: 'not an address'})).status).toBe(422);
    expect((await call(secret, 'POST', `${V}/contacts/erase`, {email: 'nobody@example.test'})).status).toBe(404);
    expect((await call(secret, 'POST', `${V}/contacts/erase`, {email: 'Maria@Example.test'})).json).toEqual({ok: true, bookings: 1});
    const row = await db.booking.findUniqueOrThrow({where: {id}});
    expect([row.email, row.firstName]).toEqual([null, 'Erased']);
    const log = await db.auditEvent.findMany({where: {action: {in: ['api_key_used', 'contact_erased']}}});
    expect(JSON.stringify(log.map(l => l.meta))).not.toContain('example.test');
    // Somebody with an account AND a saved card, who hasn't booked, is found too.
    await db.contact.create({data: {userId: await userId('host@example.test'), firstName: 'Hana', source: 'manual', createdById: 1}});
    expect((await call(secret, 'POST', `${V}/contacts/erase`, {email: 'host@example.test'})).json).toEqual({ok: true, bookings: 0});
    expect(await db.contact.count()).toBe(0);
  });

  it('120 calls a minute, then 429 until the next', async () => {
    const {secret, id} = await keyOf(owner, 'read');
    await call(secret, 'GET', `${V}/services`);
    await db.$executeRaw`UPDATE "api_keys" SET "window_count" = 120, "window_start" = date_trunc('minute', now()) WHERE "id" = ${id}`;
    const over = await call(secret, 'GET', `${V}/services`);
    // The minute may just have turned.
    if (over.status !== 200) {
      expect(over.status).toBe(429);
      expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(over.headers.get('ratelimit-remaining')).toBe('0');
    }
    await db.$executeRaw`UPDATE "api_keys" SET "window_start" = "window_start" - interval '1 minute' WHERE "id" = ${id}`;
    expect((await call(secret, 'GET', `${V}/services`)).status).toBe(200);
  });

  it('the OpenAPI file lists every address, needs no key and names nothing of the site', async () => {
    const res = await call(null, 'GET', `${V}/openapi.json`);
    expect(res.status).toBe(200);
    expect(res.json.openapi).toBe('3.1.0');
    const listed = Object.entries(res.json.paths as Record<string, Json>).flatMap(([path, ops]) => Object.keys(ops).map(m => `${m} ${path}`));
    expect(listed.sort()).toEqual(ENDPOINTS.map(e => `${e.method} ${e.path.replace(/:(\w+)/g, '{$1}')}`).sort());
    const refs = [...JSON.stringify(res.json).matchAll(/#\/components\/schemas\/(\w+)/g)].map(m => m[1]!);
    for (const name of refs) expect(Object.keys(res.json.components.schemas)).toContain(name);
    // Each is really there: without a key it is refused, never "no such route".
    for (const e of ENDPOINTS) expect((await call(null, e.method.toUpperCase(), `${V}${e.path.replace(':id', '1')}`, e.method === 'post' ? {} : undefined)).status).toBe(401);
    expect((await call(null, 'POST', `${V}/contacts/erase`, {})).status).toBe(401);
    // What is answered is what the file promises.
    const {secret} = await keyOf(owner, 'all');
    const made = await call(secret, 'POST', `${V}/bookings`, booking(), once());
    const promised = (name: string) => Object.keys(res.json.components.schemas[name].properties).sort();
    expect(Object.keys(made.json.booking).sort()).toEqual(promised('BookingDetail'));
    expect(Object.keys((await call(secret, 'GET', `${V}/bookings`)).json.items[0]).sort()).toEqual(promised('Booking'));
    expect(Object.keys((await call(secret, 'GET', `${V}/services`)).json.items[0]).sort()).toEqual(promised('Service'));
    expect(Object.keys((await call(secret, 'GET', `${V}/contacts`)).json.items[0]).sort()).toEqual(promised('Contact'));
  });

  describe('AI assistants (MCP)', () => {
    let n = 0;
    const META = (version = '2026-07-28') => ({'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {}});
    const modern = (key: string | null, method: string, params: Json = {}, headers: Record<string, string> = {}) =>
      call(key, 'POST', '/site-api/mcp', {jsonrpc: '2.0', id: ++n, method, params: {...params, _meta: META()}}, {'mcp-protocol-version': '2026-07-28', 'mcp-method': method, ...(typeof params.name === 'string' ? {'mcp-name': params.name} : {}), ...headers});
    const legacy = (key: string, method: string, params: Json = {}, over: Json = {}) => call(key, 'POST', '/site-api/mcp', {jsonrpc: '2.0', id: ++n, method, params, ...over}, method === 'initialize' ? {} : {'mcp-protocol-version': '2025-11-25'});
    const tool = async (key: string, name: string, args: Json = {}) => {
      const res = await modern(key, 'tools/call', {name, arguments: args});
      expect(res.status).toBe(200);
      return {error: res.json.result.isError as boolean, data: JSON.parse(res.json.result.content[0].text) as Json};
    };

    it('the current protocol: discovery, tools by reach, and every refusal the specification asks for', async () => {
      const book = await keyOf(owner, 'book');
      const read = await keyOf(owner, 'read');
      const found = await modern(book.secret, 'server/discover');
      expect(found.json.result).toMatchObject({resultType: 'complete', supportedVersions: ['2026-07-28', '2025-11-25', '2025-06-18'], capabilities: {tools: {}}, cacheScope: 'private'});
      const names = async (key: string) => (await modern(key, 'tools/list')).json.result.tools.map((t: Json) => t.name);
      expect(await names(book.secret)).toEqual(['list_services', 'find_times', 'list_bookings', 'get_booking', 'book', 'move_booking', 'cancel_booking']);
      expect(await names(read.secret)).toEqual(['list_services', 'find_times', 'list_bookings', 'get_booking']);
      for (const t of (await modern(book.secret, 'tools/list')).json.result.tools as Json[]) {
        expect(t.annotations.readOnlyHint).toBe(!['book', 'move_booking', 'cancel_booking'].includes(t.name));
        expect(Object.keys(t.inputSchema.properties)).toEqual(expect.arrayContaining(t.inputSchema.required));
        expect(Object.values(t.inputSchema.properties).every(Boolean)).toBe(true);
      }

      expect((await modern(null, 'tools/list')).status).toBe(401);
      expect((await modern(book.secret, 'tools/list', {}, {origin: 'https://evil.example'})).status).toBe(403);
      const code = async (res: ReturnType<typeof modern>) => [(await res).status, (await res).json.error?.code];
      expect(await code(modern(book.secret, 'resources/list'))).toEqual([404, -32601]);
      expect(await code(modern(book.secret, 'ping'))).toEqual([404, -32601]);
      expect(await code(modern(read.secret, 'tools/call', {name: 'book', arguments: {}}))).toEqual([400, -32602]);
      expect(await code(modern(book.secret, 'tools/list', {}, {'mcp-method': 'tools/call'}))).toEqual([400, -32020]);
      expect(await code(modern(book.secret, 'tools/call', {name: 'list_services'}, {'mcp-name': 'book'}))).toEqual([400, -32020]);
      expect(await code(modern(book.secret, 'tools/list', {}, {'mcp-protocol-version': '2025-11-25'}))).toEqual([400, -32020]);
      const old = await call(book.secret, 'POST', '/site-api/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/list', params: {_meta: META('1900-01-01')}}, {'mcp-protocol-version': '1900-01-01', 'mcp-method': 'tools/list'});
      expect(old.status).toBe(400);
      expect(old.json.error).toMatchObject({code: -32022, data: {requested: '1900-01-01', supported: ['2026-07-28', '2025-11-25', '2025-06-18']}});
      const bare = await call(book.secret, 'POST', '/site-api/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/list', params: {_meta: {'io.modelcontextprotocol/protocolVersion': '2026-07-28'}}}, {'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list'});
      expect([bare.status, bare.json.error.code]).toEqual([400, -32602]);
      expect((await call(book.secret, 'POST', '/site-api/mcp', [{jsonrpc: '2.0', id: 1, method: 'ping'}])).json.error.code).toBe(-32600);
      const encoded = await modern(book.secret, 'tools/call', {name: 'list_services'}, {'mcp-name': `=?base64?${btoa('list_services')}?=`});
      expect(encoded.status).toBe(200);
      const get = await call(book.secret, 'GET', '/site-api/mcp');
      expect([get.status, get.headers.get('allow')]).toEqual([405, 'POST']);
    });

    it('assistants from before it: initialize, a notification, ping, tools', async () => {
      const {secret} = await keyOf(owner, 'read');
      const hello = await legacy(secret, 'initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'x', version: '1'}});
      expect(hello.json.result).toMatchObject({protocolVersion: '2025-06-18', capabilities: {tools: {}}, serverInfo: {name: 'booking-site'}});
      expect(hello.json.result).not.toHaveProperty('resultType');
      expect((await legacy(secret, 'initialize', {protocolVersion: '2024-11-05'})).json.result.protocolVersion).toBe('2025-11-25');
      const note = await legacy(secret, 'notifications/initialized', {}, {id: undefined});
      expect(note.status).toBe(202);
      expect((await legacy(secret, 'ping')).json.result).toEqual({});
      expect((await legacy(secret, 'tools/list')).json.result.tools).toHaveLength(4);
      expect((await legacy(secret, 'tools/call', {name: 'list_services', arguments: {}})).json.result.structuredContent.items).toHaveLength(1);
      expect((await legacy(secret, 'resources/list')).json.error.code).toBe(-32601);
    });

    it('book, move, cancel: says it first, does it when confirmed, and a repeat is not a second booking', async () => {
      const {secret} = await keyOf(owner, 'book');
      const args = {serviceId: service, start: slot(), timezone: 'Europe/London', firstName: 'Maria', email: 'maria@example.test'};
      expect((await tool(secret, 'book', {...args, email: undefined})).data.message).toContain('email');
      expect((await tool(secret, 'book', {...args, surprise: 1})).error).toBe(true);
      const plan = await tool(secret, 'book', args);
      expect(plan).toMatchObject({error: false, data: {done: false, start: slot()}});
      expect(plan.data.would).toContain('Intro call');
      // Two places: the preview asks which, instead of promising a booking that would be refused.
      const first = await db.appointmentLocation.findFirstOrThrow({where: {appointmentId: service}});
      const second = await db.appointmentLocation.create({data: {appointmentId: service, position: first.position + 1, kind: 'PHONE_INVITEE'}});
      expect((await tool(secret, 'book', args)).data.message).toContain(`${second.position} = by phone`);
      expect((await tool(secret, 'book', {...args, place: second.position})).data.message).toContain('phone number');
      expect((await tool(secret, 'book', {...args, place: second.position, phone: '+44 20 7946 0000'})).data.would).toContain('+442079460000');
      await db.appointmentLocation.deleteMany({where: {appointmentId: service, position: second.position}});
      expect(await db.booking.count()).toBe(0);
      expect(emails.filter(e => e.to === 'maria@example.test')).toHaveLength(0);

      const made = await tool(secret, 'book', {...args, confirm: true});
      const id = made.data.booking.id as number;
      expect((await tool(secret, 'book', {...args, confirm: true})).data.booking.id).toBe(id);
      expect(await db.booking.count()).toBe(1);
      expect((await tool(secret, 'book', args)).data.error).toBe('slot_unavailable');

      expect((await tool(secret, 'move_booking', {bookingId: id, start: slot(14)})).data.done).toBe(false);
      expect((await tool(secret, 'get_booking', {bookingId: id})).data.booking.start).toBe(slot());
      expect((await tool(secret, 'move_booking', {bookingId: id, start: slot(14), confirm: true})).data.booking.start).toBe(slot(14));
      expect((await tool(secret, 'cancel_booking', {bookingId: id})).data.done).toBe(false);
      expect((await tool(secret, 'cancel_booking', {bookingId: id, confirm: true})).data.booking.status).toBe('CANCELLED');
      expect((await tool(secret, 'cancel_booking', {bookingId: 999, confirm: true})).error).toBe(true);
      // Cancelled, then wanted again: a new booking, not the old answer.
      const back = await tool(secret, 'book', {...args, confirm: true});
      expect(back.data.booking).toMatchObject({status: 'CONFIRMED'});
      expect(back.data.booking.id).not.toBe(id);
      const times = await tool(secret, 'find_times', {serviceId: service, from: slot().slice(0, 10), to: slot().slice(0, 10), timezone: 'Europe/London'});
      expect(times.data.times.some((t: Json) => t.start === slot())).toBe(false);
    });
  });
});
