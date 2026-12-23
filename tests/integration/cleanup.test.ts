import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {runBookingCleanup} from '../../src/server/booking-notices';
import {configureEnv, DATABASE_URL, db, resetDatabase} from './support/harness';

/**
 * The `booking-cleanup` purges against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md retention): sync rows go
 * 90 days after their booking ended, inactive host intervals after 13 months, and the rate-limit ledger keeps up
 * with more than 5,000 rows a run.
 */

const DAY = 86_400_000;

describe.skipIf(!DATABASE_URL)('booking cleanup (integration, real Postgres)', () => {
  let appointmentId: number;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    appointmentId = (await db.appointment.create({data: {title: 'Intro call', slug: 'intro-call', durationMin: 30, hostId: 7, createdBy: 7, status: 'LIVE'}, select: {id: true}})).id;
  }, 60_000);

  /** A confirmed booking that ended `daysAgo` days ago (negative: in the future), with its host interval and a sync row. */
  async function booking(daysAgo: number, active = true): Promise<number> {
    const endsAt = new Date(Date.now() - daysAgo * DAY);
    const startsAt = new Date(endsAt.getTime() - 30 * 60_000);
    const {id} = await db.booking.create({data: {appointmentId, startsAt, endsAt, email: `g${daysAgo}-${active}@example.test`, status: active ? 'CONFIRMED' : 'CANCELLED'}, select: {id: true}});
    await db.$executeRaw`
      INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key", "active")
      VALUES (${id}, 7, ${appointmentId}, ${startsAt}, ${endsAt}, ${id}, ${active})`;
    await db.bookingSync.create({data: {bookingId: id, hostId: 7, target: 'platform_meeting', appliedVersion: 1, status: 'active'}});
    return id;
  }

  it('sync rows go 90 days after their booking ended; inactive host intervals after 13 months, active ones stay', async () => {
    const ancient = await booking(400, false);
    const ancientActive = await booking(400, true);
    const year = await booking(300, false);
    const old = await booking(91);
    const recent = await booking(89);
    const future = await booking(-30);

    await runBookingCleanup(db);

    const syncs = await db.bookingSync.findMany({select: {bookingId: true}, orderBy: {bookingId: 'asc'}});
    expect(syncs.map(s => s.bookingId)).toEqual([recent, future]);
    const hosts = await db.bookingHost.findMany({select: {bookingId: true}, orderBy: {bookingId: 'asc'}});
    expect(hosts.map(h => h.bookingId)).toEqual([ancientActive, year, old, recent, future]);
    expect(hosts.map(h => h.bookingId)).not.toContain(ancient);
  });

  it('the rate-limit ledger keeps up: more than 5,000 rows a day old go in one run, newer ones stay', async () => {
    await db.$executeRaw`
      INSERT INTO "booking_attempts" ("kind", "ip_hash", "created_at")
      SELECT 'book', md5(g::text) || md5(g::text), now() - interval '2 days' + make_interval(secs => g) FROM generate_series(1, 12000) g`;
    await db.$executeRaw`
      INSERT INTO "booking_attempts" ("kind", "ip_hash", "created_at")
      SELECT 'book', md5(g::text) || md5(g::text), now() - make_interval(mins => g) FROM generate_series(1, 30) g`;

    await runBookingCleanup(db);

    expect(await db.bookingAttempt.count()).toBe(30);
  });
});
