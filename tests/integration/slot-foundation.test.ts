import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * The slot foundation against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step 1.1): every
 * booking's time in `booking_hosts`, the exclusion constraint as the backstop, meeting limits on the
 * slots AND on the booking, races for one slot, and who may set a host's limits.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  weeklyHours: allWeek,
  questions: [],
  ...over,
});
const guest = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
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

/** The free starts of an appointment on one day (UTC). */
async function startsOn(slug: string, day: string): Promise<string[]> {
  const res = await new Browser(app, '192.0.2.200').get(`/site-api/appointments/${slug}/slots?from=${day}&to=${day}&tz=UTC`);
  expect(res.status).toBe(200);
  return (res.json.days as {slots: {start: string}[]}[]).flatMap(d => d.slots.map(s => s.start));
}

const manageToken = (to: string) => {
  const mail = [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'));
  const token = mail?.path?.split('/')[3];
  if (!token) throw new Error(`no confirmation email to ${to}`);
  return token;
};

describe.skipIf(!DATABASE_URL)('slot foundation (integration, real Postgres)', () => {
  let admin: Browser;
  let member: Browser;
  let host: Browser;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    await giveRole('host@example.test', 'host', ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']);
  });

  it('40 people racing for one slot: exactly 1 booking, one interval', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment())).status).toBe(201);
    const results = await Promise.all(
      Array.from({length: 40}, (_, i) => new Browser(app, `198.51.100.${i + 1}`).post('/site-api/bookings', guest({email: `r${i}@example.test`})))
    );
    const statuses = results.map(r => r.status);
    expect(statuses.filter(s => s === 201)).toHaveLength(1);
    expect(statuses.filter(s => s === 409)).toHaveLength(39);
    expect(await db.booking.count({where: {status: 'CONFIRMED'}})).toBe(1);
    expect(await db.bookingHost.count({where: {active: true}})).toBe(1);
  });

  it('40 people racing for a group slot of 5 seats: exactly 5, sharing one interval key', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment({capacity: 5}))).status).toBe(201);
    const results = await Promise.all(
      Array.from({length: 40}, (_, i) => new Browser(app, `198.51.100.${i + 1}`).post('/site-api/bookings', guest({email: `g${i}@example.test`})))
    );
    expect(results.filter(r => r.status === 201)).toHaveLength(5);
    expect(results.filter(r => r.status === 409)).toHaveLength(35);
    const rows = await db.bookingHost.findMany({where: {active: true}, select: {seatKey: true, hostId: true}});
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map(r => r.seatKey)).size).toBe(1);
    expect(new Set(rows.map(r => r.hostId))).toEqual(new Set([await userId('admin@example.test')]));
  });

  it("a host's two appointments share one calendar: an overlap is refused (409), by the check and by the constraint", async () => {
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Long call', durationMin: 120}))).status).toBe(201);
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Short call', durationMin: 30, bufferBeforeMin: 15}))).status).toBe(201);
    expect((await new Browser(app, '198.51.100.50').post('/site-api/bookings', guest({appointment: 'long-call'}))).status).toBe(201);
    // 11:00 is inside 10:00–12:00; 12:00 with 15 minutes before reaches back into it.
    const inside = await new Browser(app, '198.51.100.51').post('/site-api/bookings', guest({appointment: 'short-call', start: slot(11), email: 'b@example.test'}));
    expect(inside.status).toBe(409);
    expect(inside.json.error).toBe('slot_unavailable');
    expect(await startsOn('short-call', addDays(today(), 2))).not.toContain(slot(12));
    expect(await startsOn('short-call', addDays(today(), 2))).toContain(slot(13));

    // The backstop: an overlapping interval written past the route is refused by Postgres itself (23P01).
    const [row] = await db.bookingHost.findMany({select: {bookingId: true, hostId: true, appointmentId: true, seatKey: true}});
    const clash = db.$executeRaw`
      INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key")
      VALUES (${row!.bookingId}, ${row!.hostId + 1000}, ${row!.appointmentId}, ${new Date(slot(11))}, ${new Date(slot(12))}, 1)`;
    await expect(clash).resolves.toBe(1); // another host: fine
    const other = await db.booking.create({
      data: {appointmentId: row!.appointmentId, startsAt: new Date(slot(11)), endsAt: new Date(slot(12)), email: 'x@example.test', status: 'CANCELLED'},
      select: {id: true},
    });
    const same = db.$executeRaw`
      INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key")
      VALUES (${other.id}, ${row!.hostId}, ${row!.appointmentId}, ${new Date(slot(11))}, ${new Date(slot(12))}, 1)`;
    await expect(same).rejects.toThrow(/23P01|booking_hosts_no_overlap|exclusion/);

    // Through a route: a new host who is busy at that time can't take the appointment over (23P01 → 409).
    const adminCall = await admin.post('/site-api/appointments/manage', appointment({title: 'Admin call'}));
    const adminCallId = (adminCall.json.appointment as {id: number}).id;
    expect((await new Browser(app, '198.51.100.52').post('/site-api/bookings', guest({appointment: 'admin-call', email: 'c@example.test'}))).status).toBe(201);
    const moved = await admin.request('PATCH', `/site-api/appointments/manage/${adminCallId}`, {hostId: await userId('host@example.test')});
    expect(moved.status).toBe(409);
    expect(Object.keys(moved.json.fields as object)).toEqual(['hostId']);
    expect((await db.appointment.findUniqueOrThrow({where: {id: adminCallId}})).hostId).toBe(await userId('admin@example.test'));
  });

  it('a change of host moves the bookings still to come onto the new host’s calendar', async () => {
    const created = await admin.post('/site-api/appointments/manage', appointment());
    const id = (created.json.appointment as {id: number}).id;
    expect((await new Browser(app, '198.51.100.53').post('/site-api/bookings', guest())).status).toBe(201);
    const hostId = await userId('host@example.test');
    expect((await admin.request('PATCH', `/site-api/appointments/manage/${id}`, {hostId})).status).toBe(200);
    expect((await db.booking.findFirstOrThrow({select: {hostId: true}})).hostId).toBe(hostId);
    expect((await db.bookingHost.findFirstOrThrow({select: {hostId: true}})).hostId).toBe(hostId);
    // The host's own appointment now sees that time as taken.
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Host call'}))).status).toBe(201);
    expect(await startsOn('host-call', addDays(today(), 2))).not.toContain(slot(10));
  });

  it("meeting limits: the appointment's own, on the slots and on the booking", async () => {
    const created = await admin.post('/site-api/appointments/manage', appointment({maxPerDay: 1, maxPerWeek: 50, maxPerMonth: null}));
    expect(created.status).toBe(201);
    expect(created.json.appointment).toMatchObject({maxPerDay: 1, maxPerWeek: 50, maxPerMonth: null});
    expect((await admin.post('/site-api/appointments/manage', appointment({title: 'Bad', maxPerDay: 0}))).status).toBe(422);
    const day = addDays(today(), 2);
    expect(await startsOn('intro-call', day)).toContain(slot(14));
    expect((await new Browser(app, '198.51.100.54').post('/site-api/bookings', guest())).status).toBe(201);
    expect(await startsOn('intro-call', day)).toEqual([]);
    // Even asked for directly, a second meeting that day is refused; the next day is open.
    const second = await new Browser(app, '198.51.100.55').post('/site-api/bookings', guest({start: slot(14), email: 'b@example.test'}));
    expect(second.status).toBe(409);
    expect(second.json.error).toBe('slot_unavailable');
    expect((await new Browser(app, '198.51.100.56').post('/site-api/bookings', guest({start: slot(14, 3), email: 'b@example.test'}))).status).toBe(201);
    // Cancelling frees the day again.
    const token = manageToken('maria@example.test');
    expect((await new Browser(app, '198.51.100.57').post(`/site-api/bookings/by-token/${token}/cancel`)).status).toBe(200);
    expect(await startsOn('intro-call', day)).toContain(slot(14));
  });

  it("meeting limits: the host's, across every appointment they host", async () => {
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Call A'}))).status).toBe(201);
    expect((await host.post('/site-api/appointments/manage', appointment({title: 'Call B'}))).status).toBe(201);
    // Cached before the limit is set: saving the limit clears it.
    expect(await startsOn('call-b', addDays(today(), 2))).toContain(slot(14));
    const saved = await host.request('PUT', '/site-api/appointments/host-limits', {maxPerDay: 1, maxPerWeek: null, maxPerMonth: ''});
    expect(saved.status).toBe(200);
    expect(saved.json.limits).toEqual({hostId: await userId('host@example.test'), maxPerDay: 1, maxPerWeek: null, maxPerMonth: null, maxPerYear: null, maxMinutesPerDay: null, maxMinutesPerWeek: null, maxMinutesPerMonth: null});
    expect((await new Browser(app, '198.51.100.58').post('/site-api/bookings', guest({appointment: 'call-a'}))).status).toBe(201);
    expect(await startsOn('call-b', addDays(today(), 2))).toEqual([]);
    expect((await new Browser(app, '198.51.100.59').post('/site-api/bookings', guest({appointment: 'call-b', start: slot(15), email: 'b@example.test'}))).status).toBe(409);
    // Another host is not limited by it.
    expect((await admin.post('/site-api/appointments/manage', appointment({title: 'Admin call'}))).status).toBe(201);
    expect((await new Browser(app, '198.51.100.60').post('/site-api/bookings', guest({appointment: 'admin-call', start: slot(15), email: 'c@example.test'}))).status).toBe(201);
  });

  it('host limits: who may and who may not', async () => {
    const hostId = await userId('host@example.test');
    const adminId = await userId('admin@example.test');
    expect((await new Browser(app).get('/site-api/appointments/host-limits')).status).toBe(401);
    expect((await new Browser(app).request('PUT', '/site-api/appointments/host-limits', {maxPerDay: 2})).status).toBe(401);
    expect((await member.get('/site-api/appointments/host-limits')).status).toBe(403);
    expect((await member.request('PUT', '/site-api/appointments/host-limits', {maxPerDay: 2})).status).toBe(403);
    // A host: their own only. Another host's id answers 404, as if there were none.
    const own = await host.get('/site-api/appointments/host-limits');
    expect(own.status).toBe(200);
    expect(own.json.limits).toEqual({hostId, maxPerDay: null, maxPerWeek: null, maxPerMonth: null, maxPerYear: null, maxMinutesPerDay: null, maxMinutesPerWeek: null, maxMinutesPerMonth: null});
    expect((await host.get(`/site-api/appointments/host-limits?hostId=${adminId}`)).status).toBe(404);
    expect((await host.request('PUT', '/site-api/appointments/host-limits', {hostId: adminId, maxPerDay: 2})).status).toBe(404);
    expect(await db.hostProfile.count()).toBe(0);
    // An admin (all appointments): anyone's; an unknown user is a 404; bad numbers a 422.
    expect((await admin.request('PUT', '/site-api/appointments/host-limits', {hostId, maxPerWeek: 4})).status).toBe(200);
    expect((await host.get('/site-api/appointments/host-limits')).json.limits).toMatchObject({maxPerWeek: 4});
    expect((await admin.get('/site-api/appointments/host-limits?hostId=999999')).status).toBe(404);
    expect((await admin.get('/site-api/appointments/host-limits?hostId=abc')).status).toBe(404);
    const bad = await admin.request('PUT', '/site-api/appointments/host-limits', {maxPerDay: 0, maxPerMonth: 10000});
    expect(bad.status).toBe(422);
    expect(Object.keys(bad.json.fields as object).sort()).toEqual(['maxPerDay', 'maxPerMonth']);
    // A slug can't take the route's name.
    expect((await admin.post('/site-api/appointments/manage', appointment({slug: 'host-limits'}))).status).toBe(422);
  });

  it('reschedule moves the interval and cancel frees it; each raises the version', async () => {
    expect((await admin.post('/site-api/appointments/manage', appointment())).status).toBe(201);
    const visitor = new Browser(app, '198.51.100.61');
    expect((await visitor.post('/site-api/bookings', guest())).status).toBe(201);
    const token = manageToken('maria@example.test');
    const moved = await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14), timezone: 'Europe/London'});
    expect(moved.status).toBe(200);
    expect(moved.json.booking).toMatchObject({startsAt: slot(14), timezone: 'Europe/London'});
    const after = await db.booking.findFirstOrThrow({select: {version: true, timezone: true, hosts: {select: {blockedFrom: true, active: true}}}});
    expect(after).toMatchObject({version: 2, timezone: 'Europe/London', hosts: [{blockedFrom: new Date(slot(14)), active: true}]});
    const day = addDays(today(), 2);
    expect(await startsOn('intro-call', day)).toContain(slot(10));
    expect(await startsOn('intro-call', day)).not.toContain(slot(14));
    // Onto a taken time: refused, nothing moves.
    expect((await new Browser(app, '198.51.100.62').post('/site-api/bookings', guest({start: slot(16), email: 'b@example.test'}))).status).toBe(201);
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(16)})).status).toBe(409);
    expect((await db.booking.findFirstOrThrow({where: {email: 'maria@example.test'}, select: {startsAt: true, version: true}}))).toMatchObject({startsAt: new Date(slot(14)), version: 2});

    const cancelled = await visitor.post(`/site-api/bookings/by-token/${token}/cancel`);
    expect(cancelled.json.booking).toMatchObject({status: 'CANCELLED'});
    const gone = await db.booking.findFirstOrThrow({where: {email: 'maria@example.test'}, select: {version: true, hosts: {select: {active: true}}}});
    expect(gone).toEqual({version: 3, hosts: [{active: false}]});
    expect(await startsOn('intro-call', day)).toContain(slot(14));
    // The same cancel again: the same answer, no second change.
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/cancel`)).status).toBe(200);
    expect((await db.booking.findFirstOrThrow({where: {email: 'maria@example.test'}, select: {version: true}})).version).toBe(3);
  });

  it("a hold that ran out is freed in the booking's transaction; staff and own cancels free the time", async () => {
    const created = await admin.post('/site-api/appointments/manage', appointment());
    const appointmentId = (created.json.appointment as {id: number}).id;
    const adminId = await userId('admin@example.test');
    const start = new Date(slot());
    const lapsed = await db.booking.create({
      data: {
        appointmentId,
        startsAt: start,
        endsAt: new Date(start.getTime() + 3600_000),
        email: 'late@example.test',
        status: 'PENDING_PAYMENT',
        hostId: adminId,
        holdExpiresAt: new Date(Date.now() - 60_000),
        hosts: {
          create: {
            hostId: adminId,
            appointmentId,
            blockedFrom: start,
            blockedTo: new Date(start.getTime() + 3600_000),
            seatKey: (BigInt(appointmentId) << 32n) | BigInt(Math.floor(start.getTime() / 60_000)),
            holdUntil: new Date(Date.now() - 60_000),
          },
        },
      },
      select: {id: true},
    });
    // The slot read already ignores it; the booking frees it, then takes the time.
    expect(await startsOn('intro-call', addDays(today(), 2))).toContain(slot());
    expect((await new Browser(app, '198.51.100.63').post('/site-api/bookings', guest())).status).toBe(201);
    expect((await db.bookingHost.findFirstOrThrow({where: {bookingId: lapsed.id}})).active).toBe(false);

    // A staff cancel and a signed-in booker's own cancel both free the time.
    const staffRow = (await db.booking.findFirstOrThrow({where: {email: 'maria@example.test'}, select: {id: true}})).id;
    expect((await host.post(`/site-api/bookings/admin/${staffRow}/cancel`)).status).toBe(404);
    expect((await admin.post(`/site-api/bookings/admin/${staffRow}/cancel`)).status).toBe(200);
    expect((await db.bookingHost.findFirstOrThrow({where: {bookingId: staffRow}})).active).toBe(false);
    const mine = await member.post('/site-api/bookings', {appointment: 'intro-call', start: slot(), timezone: 'UTC'});
    expect(mine.status).toBe(201);
    const mineId = (await db.booking.findFirstOrThrow({where: {userId: await userId('member@example.test')}, select: {id: true}})).id;
    expect((await host.post(`/site-api/bookings/mine/${mineId}/cancel`)).status).toBe(404);
    expect((await member.post(`/site-api/bookings/mine/${mineId}/cancel`)).status).toBe(200);
    expect((await db.bookingHost.findFirstOrThrow({where: {bookingId: mineId}})).active).toBe(false);
    expect(await startsOn('intro-call', addDays(today(), 2))).toContain(slot());
  });

  it('the slot read and the clash check use the GiST index, whatever else the site holds', async () => {
    // 6,000 intervals over 300 hosts, then ask about one host.
    await db.$executeRaw`
      INSERT INTO "appointments" ("id", "title", "slug", "duration_min", "host_id", "created_by", "updated_at")
      VALUES (900001, 'Load', 'load', 30, 1, 1, now())`;
    await db.$executeRaw`
      INSERT INTO "bookings" ("id", "appointment_id", "starts_at", "ends_at", "email", "status", "updated_at")
      SELECT g, 900001, now() + g * interval '1 hour', now() + g * interval '1 hour' + interval '30 minutes', 'load' || g || '@example.test', 'CONFIRMED', now()
      FROM generate_series(1, 6000) g`;
    await db.$executeRaw`
      INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key")
      SELECT b."id", b."id" % 300, 900001, b."starts_at", b."ends_at", (900001::bigint << 32) | b."id" FROM "bookings" b`;
    await db.$executeRaw`ANALYZE "booking_hosts"`;
    const from = new Date();
    const to = new Date(Date.now() + 42 * 86_400_000);
    const plan = await db.$queryRaw<{'QUERY PLAN': string}[]>`
      EXPLAIN SELECT ("seat_key" >> 32)::int AS appointment_id, "blocked_from", "blocked_to" FROM "booking_hosts"
      WHERE "host_id" = ${7} AND "active" AND ("hold_until" IS NULL OR "hold_until" > now())
        AND tstzrange("blocked_from", "blocked_to") && tstzrange(${from}::timestamptz, ${to}::timestamptz)
        AND "booking_id" <> ${0}
      LIMIT 5000`;
    const text = plan.map(p => p['QUERY PLAN']).join('\n');
    expect(text).toMatch(/Index Scan using booking_hosts_no_overlap|Bitmap Index Scan on booking_hosts_no_overlap/);
    expect(text).not.toMatch(/Seq Scan/);
    // The booking's clash check (inside its CTE) has the same shape.
    const lo = new Date(Date.now() + 86_400_000);
    const clash = await db.$queryRaw<{'QUERY PLAN': string}[]>`
      EXPLAIN SELECT EXISTS (
        SELECT 1 FROM "booking_hosts" h
        WHERE h."host_id" = ${7} AND h."active" AND (h."hold_until" IS NULL OR h."hold_until" > now()) AND h."booking_id" <> ${0}
          AND h."seat_key" <> ${1}::bigint AND tstzrange(h."blocked_from", h."blocked_to") && tstzrange(${lo}::timestamptz, ${new Date(lo.getTime() + 3600_000)}::timestamptz))`;
    const clashText = clash.map(p => p['QUERY PLAN']).join('\n');
    expect(clashText).toMatch(/booking_hosts_no_overlap/);
    expect(clashText).not.toMatch(/Seq Scan/);
  });
});
