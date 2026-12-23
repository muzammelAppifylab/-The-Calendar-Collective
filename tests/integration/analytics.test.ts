import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {ANALYTICS_LIMITS, type AnalyticsReport} from '../../src/lib/analytics';
import {app} from '../../src/server/app';
import {readAnalytics, ROLLUP_BATCH_DAYS, runStatsRollup, statsToday} from '../../src/server/analytics';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Analytics against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step 2.7): the rollup counts what the
 * bookings say, a rerun writes nothing new, the past from the rollup and today counted live add up with no
 * day counted twice, own-only hosts see only their numbers, and the range is capped.
 */

const HOUR = 3_600_000;
const today = () => statsToday();
/** The instant `hours` after midnight UTC (the analytics zone) of `day`. */
const at = (day: string, hours: number) => new Date(Date.parse(`${day}T00:00:00.000Z`) + hours * HOUR);

let seq = 0;
async function appointment(title: string, hostId: number | null, assignment = 'SINGLE'): Promise<number> {
  const slug = title.toLowerCase().replace(/\W+/g, '-');
  return (await db.appointment.create({data: {title, slug, durationMin: 30, hostId, createdBy: hostId ?? 0, assignment, status: 'LIVE'}, select: {id: true}})).id;
}

/** A booking written as the routes leave it (times set by hand), with its `booking_hosts` rows. */
async function booking(o: {
  appointmentId: number;
  hostId: number | null;
  createdAt: Date;
  status?: string;
  cancelledAt?: Date;
  cancelReason?: string;
  rescheduledAt?: Date;
  noShowAt?: Date;
  hosts?: number[];
}): Promise<number> {
  seq++;
  const start = new Date(Date.UTC(2031, 0, 1) + seq * HOUR);
  const end = new Date(start.getTime() + 30 * 60_000);
  const status = o.status ?? 'CONFIRMED';
  const {id} = await db.booking.create({
    data: {
      appointmentId: o.appointmentId,
      hostId: o.hostId,
      startsAt: start,
      endsAt: end,
      email: `b${seq}@example.test`,
      status,
      createdAt: o.createdAt,
      cancelledAt: o.cancelledAt ?? null,
      cancelReason: o.cancelReason ?? null,
      rescheduledAt: o.rescheduledAt ?? null,
      noShowAt: o.noShowAt ?? null,
    },
    select: {id: true},
  });
  const hosts = o.hosts ?? (o.hostId ? [o.hostId] : []);
  if (hosts.length) {
    await db.bookingHost.createMany({
      data: hosts.map(h => ({bookingId: id, hostId: h, appointmentId: o.appointmentId, blockedFrom: start, blockedTo: end, seatKey: BigInt(seq), active: status === 'CONFIRMED'})),
    });
  }
  return id;
}

type Row = {day: string; appointmentId: number; hostId: number; created: number; cancelled: number; rescheduled: number; noShow: number};
const stats = async (): Promise<Row[]> =>
  (await db.bookingDailyStat.findMany({orderBy: [{day: 'asc'}, {appointmentId: 'asc'}, {hostId: 'asc'}]})).map(r => ({...r, day: r.day.toISOString().slice(0, 10)}));

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

const read = async (who: Browser, query = ''): Promise<AnalyticsReport> => {
  const res = await who.get(`/site-api/analytics${query}`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json.report as AnalyticsReport;
};

describe.skipIf(!DATABASE_URL)('analytics (integration, real Postgres)', () => {
  let admin: Browser;
  let host: Browser;
  let other: Browser;
  let hostId: number;
  let otherId: number;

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
    hostId = await userId('host@example.test');
    otherId = await userId('other@example.test');
  });

  it("the rollup counts yesterday's bookings as they are: made, cancelled, moved, no-shows, per host, a collective booking once in the totals", async () => {
    const y = addDays(today(), -1);
    const solo = await appointment('Solo call', hostId);
    const team = await appointment('Team call', hostId, 'COLLECTIVE');
    // Solo: 3 made yesterday (one later cancelled by the invitee yesterday, one moved yesterday, one a no-show
    // marked yesterday); an unpaid hold that ran out yesterday (never a booking); one made the day before,
    // cancelled by the host yesterday; one made today (not yesterday's).
    await booking({appointmentId: solo, hostId, createdAt: at(y, 1), status: 'CANCELLED', cancelledAt: at(y, 2), cancelReason: 'invitee'});
    await booking({appointmentId: solo, hostId, createdAt: at(y, 3), rescheduledAt: at(y, 4)});
    await booking({appointmentId: solo, hostId, createdAt: at(y, 5), status: 'NO_SHOW', noShowAt: at(y, 23.99)});
    await booking({appointmentId: solo, hostId, createdAt: at(y, 6), status: 'CANCELLED', cancelledAt: at(y, 6.25), cancelReason: 'payment_timeout'});
    await booking({appointmentId: solo, hostId, createdAt: at(addDays(y, -1), 12), status: 'CANCELLED', cancelledAt: at(y, 0), cancelReason: 'host'});
    await booking({appointmentId: solo, hostId, createdAt: at(today(), 0)});
    // Team (collective, both hosts): 2 made yesterday, one cancelled yesterday.
    await booking({appointmentId: team, hostId, createdAt: at(y, 9), hosts: [hostId, otherId]});
    await booking({appointmentId: team, hostId, createdAt: at(y, 10), status: 'CANCELLED', cancelledAt: at(y, 11), cancelReason: 'invitee', hosts: [hostId, otherId]});

    const run = await runStatsRollup(db);
    expect(run.to).toBe(y);
    expect(run.more).toBe(false);
    const c = (created: number, cancelled: number, rescheduled: number, noShow: number) => ({created, cancelled, rescheduled, noShow});
    const rows = (await stats()).filter(r => r.day === y);
    const of = (appointmentId: number, h: number) => {
      const r = rows.find(x => x.appointmentId === appointmentId && x.hostId === h);
      return r && c(r.created, r.cancelled, r.rescheduled, r.noShow);
    };
    expect(of(solo, 0)).toEqual(c(3, 2, 1, 1));
    expect(of(solo, hostId)).toEqual(c(3, 2, 1, 1));
    expect(of(team, 0)).toEqual(c(2, 1, 0, 0));
    expect(of(team, hostId)).toEqual(c(2, 1, 0, 0));
    expect(of(team, otherId)).toEqual(c(2, 1, 0, 0));
    expect(rows).toHaveLength(5);
    // Only yesterday and the day before it have anything; the rest of the 90 days are empty, and today is never rolled up.
    expect(new Set((await stats()).map(r => r.day))).toEqual(new Set([addDays(y, -1), y]));
    const settings = await db.platformSetting.findUniqueOrThrow({where: {id: 1}, select: {statsFrom: true, statsThrough: true}});
    expect(settings.statsThrough?.toISOString().slice(0, 10)).toBe(y);
    expect(settings.statsFrom?.toISOString().slice(0, 10)).toBe(addDays(y, -(ANALYTICS_LIMITS.backfillDays - 1)));

    // The admin's report for yesterday: the totals count the collective bookings once, the hosts each.
    const report = await read(admin, `?from=${y}&to=${y}`);
    expect(report.summary).toEqual(c(5, 3, 1, 1));
    expect(report.appointments.items.map(a => [a.title, a.created])).toEqual([
      ['Solo call', 3],
      ['Team call', 2],
    ]);
    expect(report.hosts.items.map(h => [h.id, h.created, h.cancelled])).toEqual([
      [hostId, 5, 3],
      [otherId, 2, 1],
    ]);
    expect(report.gap).toBeNull();
  });

  it('a rerun writes nothing new and leaves the same rows; a changed day is rebuilt, a count that went away removed', async () => {
    const y = addDays(today(), -1);
    const solo = await appointment('Solo call', hostId);
    const gone = await booking({appointmentId: solo, hostId, createdAt: at(y, 8), rescheduledAt: at(y, 9)});
    await booking({appointmentId: solo, hostId, createdAt: at(y, 10)});
    const first = await runStatsRollup(db);
    expect(first.written).toBe(2);
    const before = await stats();
    const again = await runStatsRollup(db);
    expect(again).toMatchObject({from: y, to: y, written: 0, deleted: 0, more: false});
    expect(await stats()).toEqual(before);
    // Its move is undone in the source (a later move on another day replaces `rescheduled_at`): yesterday rebuilt.
    await db.booking.update({where: {id: gone}, data: {rescheduledAt: at(today(), 0)}});
    const third = await runStatsRollup(db);
    expect(third).toMatchObject({written: 2, deleted: 0});
    expect((await stats()).map(r => r.rescheduled)).toEqual([0, 0]);
    // Every booking of that day gone: its rows are removed.
    await db.booking.deleteMany({});
    expect(await runStatsRollup(db)).toMatchObject({written: 0, deleted: 2});
    expect(await stats()).toEqual([]);
  });

  it('the first run builds the last 90 days oldest first in batches; a run with no time left goes on next time', async () => {
    const y = addDays(today(), -1);
    const solo = await appointment('Solo call', hostId);
    const oldest = addDays(y, -(ANALYTICS_LIMITS.backfillDays - 1));
    await booking({appointmentId: solo, hostId, createdAt: at(addDays(oldest, -1), 12)}); // before the window: never built
    await booking({appointmentId: solo, hostId, createdAt: at(oldest, 12)});
    await booking({appointmentId: solo, hostId, createdAt: at(addDays(oldest, ROLLUP_BATCH_DAYS), 12)});
    await booking({appointmentId: solo, hostId, createdAt: at(y, 12)});
    // No time left after the first batch.
    const part = await runStatsRollup(db, {budgetMs: -1});
    expect(part).toMatchObject({from: oldest, to: addDays(oldest, ROLLUP_BATCH_DAYS - 1), more: true});
    expect((await stats()).map(r => r.day)).toEqual([oldest, oldest]);
    // The read meanwhile: the days the rollup hasn't reached (beyond the live week) are reported as not counted yet.
    const mid = await read(admin, `?from=${oldest}&to=${today()}`);
    expect(mid.gap).toEqual({from: addDays(oldest, ROLLUP_BATCH_DAYS), to: addDays(today(), -ANALYTICS_LIMITS.liveDays)});
    expect(mid.summary.created).toBe(2); // the oldest (rolled up) and yesterday (live)
    const rest = await runStatsRollup(db);
    expect(rest).toMatchObject({from: addDays(oldest, ROLLUP_BATCH_DAYS), to: y, more: false});
    expect([...new Set((await stats()).map(r => r.day))]).toEqual([oldest, addDays(oldest, ROLLUP_BATCH_DAYS), y]);
    const full = await read(admin, `?from=${addDays(oldest, -1)}&to=${today()}`);
    expect(full.gap).toBeNull();
    expect(full.countsFrom).toBe(oldest);
    expect(full.summary.created).toBe(3);
  });

  it('the past from the rollup and today counted live add up, with no day counted twice at the boundary', async () => {
    const t = today();
    const y = addDays(t, -1);
    const solo = await appointment('Solo call', hostId);
    // The last instant of yesterday and the first of today, and a cancellation across midnight.
    const late = await booking({appointmentId: solo, hostId, createdAt: new Date(at(t, 0).getTime() - 1)});
    await booking({appointmentId: solo, hostId, createdAt: at(t, 0), status: 'CANCELLED', cancelledAt: new Date(Math.min(Date.now(), at(t, 0).getTime() + 1)), cancelReason: 'invitee'});
    await booking({appointmentId: solo, hostId, createdAt: at(addDays(t, -3), 12)});
    const expectWeek = (r: AnalyticsReport) => {
      expect(r.summary).toEqual({created: 3, cancelled: 1, rescheduled: 0, noShow: 0});
      const byDay = Object.fromEntries(r.series.map(d => [d.day, d.created]));
      expect([byDay[addDays(t, -3)], byDay[y], byDay[t]]).toEqual([1, 1, 1]);
      expect(r.series.find(d => d.day === t)?.cancelled).toBe(1);
      expect(r.series).toHaveLength(7);
    };
    const range = `?from=${addDays(t, -6)}&to=${t}`;
    // Never rolled up: every day of the week is counted live.
    const live = await read(admin, range);
    expectWeek(live);
    expect(live.gap).toBeNull();
    expect(live.countsFrom).toBeNull();
    // Rolled up through yesterday: the same numbers, yesterday from the rollup, today live.
    await runStatsRollup(db);
    expectWeek(await read(admin, range));
    // The rollup's rows hold the past; making them wrong on purpose shows the read takes yesterday from them, not live.
    await db.bookingDailyStat.updateMany({where: {day: new Date(`${y}T00:00:00Z`), hostId: 0}, data: {created: 7}});
    expect((await read(admin, range)).summary.created).toBe(9);
    await runStatsRollup(db); // rebuilt as it should be
    expectWeek(await read(admin, range));
    // A booking made now counts today at once (live), once.
    await booking({appointmentId: solo, hostId, createdAt: new Date()});
    expect((await read(admin, range)).summary.created).toBe(4);
    // Only yesterday: the rollup alone; only today: live alone.
    expect((await read(admin, `?from=${y}&to=${y}`)).summary.created).toBe(1);
    expect((await read(admin, `?from=${t}&to=${t}`)).summary.created).toBe(2);
    void late;
  });

  it('a real reschedule sets rescheduled_at and counts today, live', async () => {
    const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
    const made = await admin.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek});
    expect(made.status).toBe(201);
    const slot = (hour: number) => `${addDays(today(), 2)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
    const visitor = new Browser(app, '198.51.100.9');
    expect((await visitor.post('/site-api/bookings', {appointment: 'intro-call', start: slot(10), timezone: 'UTC', firstName: 'A', lastName: 'B', email: 'a@example.test', answers: {}})).status).toBe(201);
    const token = [...emails].reverse().find(e => e.to === 'a@example.test' && e.path?.startsWith('/book/manage/'))?.path?.split('/')[3];
    expect(token).toBeTruthy();
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    expect((await db.booking.findFirstOrThrow({select: {rescheduledAt: true}})).rescheduledAt).not.toBeNull();
    const r = await read(admin, `?from=${today()}&to=${today()}`);
    expect(r.summary).toEqual({created: 1, cancelled: 0, rescheduled: 1, noShow: 0});
  });

  it('own-only hosts see only their numbers; another host is a 404; staff see everything', async () => {
    const y = addDays(today(), -1);
    const mine = await appointment('Host call', hostId);
    const theirs = await appointment('Other call', otherId);
    const adminId = await userId('admin@example.test');
    const team = await appointment('Team call', adminId, 'COLLECTIVE'); // the admin's, host and other in its pool
    const rr = await appointment('Rotation', adminId, 'ROUND_ROBIN');
    await booking({appointmentId: mine, hostId, createdAt: at(y, 1)});
    await booking({appointmentId: mine, hostId, createdAt: at(y, 2), status: 'CANCELLED', cancelledAt: at(y, 3), cancelReason: 'invitee'});
    await booking({appointmentId: theirs, hostId: otherId, createdAt: at(y, 4)});
    await booking({appointmentId: team, hostId: adminId, createdAt: at(y, 5), hosts: [hostId, otherId]});
    await booking({appointmentId: rr, hostId: otherId, createdAt: at(y, 6)});
    await booking({appointmentId: rr, hostId, createdAt: at(y, 7)});
    // A booking made today (live) on each of the two own appointments.
    await booking({appointmentId: mine, hostId, createdAt: new Date()});
    await booking({appointmentId: theirs, hostId: otherId, createdAt: new Date()});
    await runStatsRollup(db);

    const range = `?from=${y}&to=${today()}`;
    const h = await read(host, range);
    expect(h.scope).toBe('own');
    // Their own appointment (3 made, 1 cancelled), the collective one they're in (1), their round-robin one (1).
    expect(h.summary).toEqual({created: 5, cancelled: 1, rescheduled: 0, noShow: 0});
    expect(h.appointments.items.map(a => [a.title, a.created]).sort()).toEqual([
      ['Host call', 3],
      ['Rotation', 1],
      ['Team call', 1],
    ]);
    expect(h.hosts.items.map(x => x.id)).toEqual([hostId]);
    // Nothing of the other host's own appointment, nor their round-robin booking.
    expect(h.appointments.items.some(a => a.id === theirs)).toBe(false);
    expect((await host.get(`/site-api/analytics${range}&hostId=${otherId}`)).status).toBe(404);
    expect((await read(host, `${range}&hostId=${hostId}`)).summary.created).toBe(5);
    expect((await read(host, `${range}&appointmentId=${theirs}`)).summary).toEqual({created: 0, cancelled: 0, rescheduled: 0, noShow: 0});

    const o = await read(other, range);
    expect(o.summary.created).toBe(4); // their call (2, one today), the collective (1), their round-robin one (1)

    // Staff: every booking once; per host, each host's.
    const a = await read(admin, range);
    expect(a.scope).toBe('all');
    expect(a.summary.created).toBe(8);
    expect(new Map(a.hosts.items.map(x => [x.id, x.created]))).toEqual(new Map([[hostId, 5], [otherId, 4], [adminId, 1]]));
    expect((await read(admin, `${range}&hostId=${otherId}`)).summary.created).toBe(4);
    expect((await read(admin, `${range}&appointmentId=${team}`)).summary.created).toBe(1);

    // Without either booking permission: 403. Signed out: 401.
    const plain = await signedIn(app, 'plain@example.test', undefined, '203.0.113.9');
    expect((await plain.get('/site-api/analytics')).status).toBe(403);
    expect((await new Browser(app, '203.0.113.10').get('/site-api/analytics')).status).toBe(401);
  });

  it('the range is checked: at most 366 days, never after today, real dates, from before to', async () => {
    const t = today();
    const ok = await read(admin, `?from=${addDays(t, -365)}&to=${t}`);
    expect(ok.series).toHaveLength(366);
    const def = await read(admin);
    expect([def.from, def.to, def.series.length]).toEqual([addDays(t, -29), t, 30]);
    const bad = async (q: string, field: string) => {
      const res = await admin.get(`/site-api/analytics${q}`);
      expect(res.status, q).toBe(422);
      expect(Object.keys(res.json.fields as object), q).toContain(field);
    };
    await bad(`?from=${addDays(t, -366)}&to=${t}`, 'from');
    await bad(`?from=${t}&to=${addDays(t, 1)}`, 'to');
    await bad(`?from=${t}&to=${addDays(t, -1)}`, 'from');
    await bad('?from=2026-02-30', 'from');
    await bad('?appointmentId=abc', 'appointmentId');
    await bad('?hostId=-1', 'hostId');
  });

  it('reads in one statement whatever the range', async () => {
    const solo = await appointment('Solo call', hostId);
    await booking({appointmentId: solo, hostId, createdAt: new Date()});
    let sent = 0;
    const counting = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === '$queryRaw') return (...args: unknown[]) => (sent++, Reflect.apply(target.$queryRaw, target, args));
        return Reflect.get(target, prop, receiver);
      },
    });
    const r = await readAnalytics(counting, {from: addDays(today(), -365), to: today(), today: today(), appointmentId: null, hostId: null, scope: {all: true}});
    expect(r.summary.created).toBe(1);
    expect(sent).toBe(1);
  });
});
