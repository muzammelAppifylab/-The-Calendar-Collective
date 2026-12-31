import {appendFileSync} from 'node:fs';

import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {kickDeps} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {inRequestScope} from '../../src/platform/request-scope';
import {getDb} from '../../src/platform/db';
import {Browser, configureEnv, DATABASE_URL, db, letHost, ORIGIN, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Load and race test of POST /site-api/bookings through the real app (opt-in: LOAD_TEST=1).
 * Each request is its own request scope with its own connection, as on a Worker. Point
 * TEST_DATABASE_URL at a delay proxy to model the network (3 ms round trip to Prisma Postgres).
 * Times are measured to the answer (background work after it, `waitUntil`, is not counted).
 * The kick to the platform's job queue is faked as a 30 ms call (a cold Worker's first kick).
 *
 * What it proves: the race answers (exactly one, exactly the capacity, no false "just taken"). What it
 * can't: live throughput. Every request here shares ONE Node thread (on the platform each has its own
 * Worker), so the app's own CPU caps it near 70 bookings/s even with no network; per-host lock
 * throughput is measured with pgbench on the same SQL instead.
 *
 *   LOAD_TEST=1 LOAD_OUT=/tmp/load.txt TEST_DATABASE_URL=postgresql://…/site_load npx vitest run tests/integration/booking-load.test.ts
 */

const LOAD = !!process.env.LOAD_TEST;
const today = () => new Date().toISOString().slice(0, 10);
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const at = (days: number, minute: number) => new Date(`${addDays(today(), days)}T00:00:00.000Z`).getTime() + minute * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

let ipSeq = 0;
const nextIp = () => {
  ipSeq++;
  return `198.18.${Math.floor(ipSeq / 250) % 250}.${(ipSeq % 250) + 1}`;
};

/** A guest browser with its CSRF cookie already set (not timed). */
async function guestBrowser(): Promise<Browser> {
  const b = new Browser(app, nextIp());
  await b.get('/site-api/auth/csrf');
  return b;
}

/** POST a booking, timed to the answer; background work is awaited after the clock stops. */
async function timedBook(b: Browser, body: Record<string, unknown>): Promise<{status: number; ms: number; code?: string}> {
  const headers = new Headers({
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    'cf-connecting-ip': b.ip,
    'user-agent': 'load-test',
    'content-type': 'application/json',
    'x-csrf-token': b.cookie('site_csrf') ?? '',
    'idempotency-key': `load-${crypto.randomUUID()}`,
    cookie: [...b.jar].map(([k, v]) => `${k}=${v}`).join('; '),
  });
  return inRequestScope(async () => {
    const pending: Promise<unknown>[] = [];
    const ctx = {waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {}, props: {}};
    const t0 = performance.now();
    const res = await app.request(`${ORIGIN}/site-api/bookings`, {method: 'POST', headers, body: JSON.stringify(body)}, {}, ctx as never);
    const text = await res.text();
    const ms = performance.now() - t0;
    while (pending.length) await pending.shift();
    await getDb()?.$disconnect();
    let code: string | undefined;
    try {
      code = (JSON.parse(text) as {code?: string}).code;
    } catch {
      code = text.slice(0, 80);
    }
    return {status: res.status, ms, code};
  });
}

function stats(rows: {status: number; ms: number; code?: string}[], wallMs: number) {
  const ms = rows.map(r => r.ms).sort((x, y) => x - y);
  const pct = (p: number) => Math.round(ms[Math.min(ms.length - 1, Math.floor((p / 100) * ms.length))]!);
  const by: Record<string, number> = {};
  for (const r of rows) by[`${r.status}${r.code ? ` ${r.code}` : ''}`] = (by[`${r.status}${r.code ? ` ${r.code}` : ''}`] ?? 0) + 1;
  return {n: rows.length, wallMs: Math.round(wallMs), okPerSec: +((rows.filter(r => r.status === 201).length / wallMs) * 1000).toFixed(1), p50: pct(50), p95: pct(95), p99: pct(99), max: Math.round(ms.at(-1)!), by};
}

async function burst(n: number, body: (i: number) => Record<string, unknown>) {
  const browsers = [];
  for (let i = 0; i < n; i += 25) browsers.push(...(await Promise.all(Array.from({length: Math.min(25, n - i)}, guestBrowser))));
  const t0 = performance.now();
  const rows = await Promise.all(browsers.map((b, i) => timedBook(b, body(i))));
  return stats(rows, performance.now() - t0);
}

const report = (name: string, value: unknown) => {
  const line = `LOAD ${name} ${JSON.stringify(value)}\n`;
  if (process.env.LOAD_OUT) appendFileSync(process.env.LOAD_OUT, line);
  else console.log(line);
};

describe.skipIf(!DATABASE_URL || !LOAD)('booking load (opt-in)', () => {
  let admin: Browser;
  let pool: number[];
  const send = kickDeps.send;

  beforeAll(() => {
    configureEnv();
    kickDeps.send = (async () => {
      await new Promise(r => setTimeout(r, 30));
      return {id: 'fake', deduplicated: false};
    }) as unknown as typeof kickDeps.send;
  });
  afterAll(async () => {
    kickDeps.send = send;
    await db.$disconnect();
  });
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await db.user.createMany({data: [1, 2, 3].map(n => ({email: `p${n}@example.test`, passwordHash: 'x', name: `Pool ${n}`}))});
    pool = await Promise.all([1, 2, 3].map(n => userId(`p${n}@example.test`)));
    await letHost(...pool);
  });

  const make = async (over: Record<string, unknown>) => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Load call', durationMin: 15, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], ...over});
    expect(made.status).toBe(201);
    return (made.json.appointment as {slug: string}).slug;
  };
  const guest = (slug: string, start: number, i: number) => ({appointment: slug, start: iso(start), timezone: 'UTC', firstName: 'Load', lastName: `G${i}`, email: `g${ipSeq}-${i}@example.test`, answers: {}});

  it('1:1, 50 people race for ONE slot: exactly one booking', async () => {
    const slug = await make({});
    const start = at(2, 600);
    const s = await burst(50, i => guest(slug, start, i));
    report('one-slot-race-50', s);
    expect(s.by['201']).toBe(1);
    expect(await db.bookingHost.count({where: {active: true}})).toBe(1);
  });

  it('1:1, one host, 100 people book 100 different slots at once', async () => {
    const slug = await make({});
    const s = await burst(100, i => guest(slug, at(2, 15 * i), i));
    report('one-host-100-distinct', s);
    expect(s.by['201']).toBe(100);
  });

  it('group of 50 seats, 200 people race for the same slot: exactly 50', async () => {
    const slug = await make({capacity: 50});
    const start = at(2, 600);
    const s = await burst(200, i => guest(slug, start, i));
    report('group-50-race-200', s);
    expect(s.by['201']).toBe(50);
  });

  it('round robin over 3 hosts, 30 people book 30 different slots at once', async () => {
    const slug = await make({assignment: 'ROUND_ROBIN', hosts: pool.map(id => ({userId: id}))});
    const s = await burst(30, i => guest(slug, at(2, 15 * i), i));
    report('round-robin-3-hosts-30-distinct', s);
    // Every one of the 30 times is free on all 3 hosts: nobody should be turned away.
    expect(s.by['201']).toBe(30);
  });

  it('round robin over 3 hosts, 10 people race for ONE slot: exactly 3 (one per host)', async () => {
    const slug = await make({assignment: 'ROUND_ROBIN', hosts: pool.map(id => ({userId: id}))});
    const s = await burst(10, i => guest(slug, at(2, 600), i));
    report('round-robin-3-hosts-one-slot-10', s);
    expect(s.by['201']).toBe(3);
  });

  it('slots read: 200 visitors open a busy 1:1 calendar (100 bookings) at once', async () => {
    const slug = await make({});
    await burst(100, i => guest(slug, at(2, 15 * i), i));
    const from = addDays(today(), 1);
    const to = addDays(today(), 7);
    const visitors = await Promise.all(Array.from({length: 200}, () => new Browser(app, nextIp())));
    const t0 = performance.now();
    const rows = await Promise.all(
      visitors.map(async v => {
        const t = performance.now();
        const res = await v.get(`/site-api/appointments/${slug}/slots?from=${from}&to=${to}&tz=UTC`);
        return {status: res.status, ms: performance.now() - t};
      })
    );
    const s = stats(rows.map(r => ({...r, status: r.status === 200 ? 201 : r.status})), performance.now() - t0);
    report('slots-read-200', s);
    expect(s.by['201']).toBe(200);
  });
});
