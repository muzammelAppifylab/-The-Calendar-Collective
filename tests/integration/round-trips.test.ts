import {appendFileSync} from 'node:fs';

import pg from 'pg';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {runStatsRollup} from '../../src/server/analytics';
import {drainEffects, kickDeps} from '../../src/server/effects';
import {runExportJob} from '../../src/server/exports';
import {exportJobDeps} from '../../src/server/routes/exports';
import {drainWebhooks, webhookDeps} from '../../src/server/webhooks/deliver';
import {newWebhookSecret} from '../../src/server/webhooks/sign';
import {sendJob} from '../../src/platform/background';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, letHost, ownerSignedIn, resetDatabase, signedIn} from './support/harness';

/**
 * Database round trips per request (performance.md: at most ~5 in a row). Every statement the app's
 * driver sends is counted (`pg.Client#query`, BEGIN and COMMIT included), on a warm cache, with the
 * effects drain switched off (it runs after the answer, in a job).
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));

let sent = 0;
const report = (line: string) => process.env.ROUND_TRIPS_OUT && appendFileSync(process.env.ROUND_TRIPS_OUT, `${line}\n`);
const original = pg.Client.prototype.query;

type Stat = {relname: string; n: bigint};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Rows inserted + updated + deleted per table so far (the app's connections flush their counts when they close). */
async function written(): Promise<Map<string, number>> {
  await sleep(2500);
  await db.$executeRaw`SELECT pg_stat_clear_snapshot()`;
  const rows = await db.$queryRaw<Stat[]>`SELECT relname, (n_tup_ins + n_tup_upd + n_tup_del)::bigint AS n FROM pg_stat_user_tables`;
  return new Map(rows.map(r => [r.relname, Number(r.n)]));
}

/** The request's round trips, and the rows it wrote per table. */
async function trips<T>(run: () => Promise<T>): Promise<{trips: number; rows: string; value: T}> {
  const before = await written();
  sent = 0;
  const value = await run();
  const count = sent;
  const after = await written();
  const rows = [...after].filter(([t, n]) => n !== (before.get(t) ?? 0)).map(([t, n]) => `${t} ${n - (before.get(t) ?? 0)}`).sort().join(', ');
  return {trips: count, rows, value};
}

describe.skipIf(!DATABASE_URL)('round trips per request (integration, real Postgres)', () => {
  let admin: Browser;

  beforeAll(async () => {
    configureEnv();
    pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
      sent++;
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as typeof original;
  });
  afterAll(async () => {
    pg.Client.prototype.query = original;
    kickDeps.send = sendJob;
    exportJobDeps.send = sendJob;
    await db.$disconnect();
  });
  beforeEach(async () => {
    await resetDatabase();
    const owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${(await db.user.findFirstOrThrow({where: {email: 'admin@example.test'}})).id}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    kickDeps.send = (async () => ({id: 'job_test', deduplicated: false})) as unknown as typeof kickDeps.send;
  }, 60_000);

  it('single host: slots, book, reschedule, cancel', async () => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek});
    expect(made.status).toBe(201);
    const visitor = new Browser(app, '198.51.100.9');
    const day = addDays(today(), 2);
    await visitor.get(`/site-api/appointments/intro-call/slots?from=${day}&to=${day}&tz=UTC`); // warm the cache
    const slots = await trips(() => visitor.get(`/site-api/appointments/intro-call/slots?from=${day}&to=${day}&tz=UTC`));
    const book = await trips(() =>
      visitor.post('/site-api/bookings', {appointment: 'intro-call', start: slot(), timezone: 'UTC', firstName: 'A', lastName: 'B', email: 'a@example.test', answers: {}})
    );
    expect(book.value.status).toBe(201);
    const id = (await db.booking.findFirstOrThrow({select: {id: true}})).id;
    // The manage token is only emailed: make one we know.
    const token = 'T'.repeat(43);
    const {createHash} = await import('node:crypto');
    await db.booking.update({where: {id}, data: {manageTokenHash: createHash('sha256').update(token).digest('hex')}});
    const move = await trips(() => visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)}));
    const cancel = await trips(() => visitor.post(`/site-api/bookings/by-token/${token}/cancel`));
    for (const [what, m] of [['slots', slots], ['book', book], ['reschedule', move], ['cancel', cancel]] as const) {
      report(`single ${what}: ${m.trips} trips; rows: ${m.rows || 'none'}`);
    }
    void emails;
  }, 90_000);

  it('several locations and durations (step 2.4): slots for a duration, book a phone call, reschedule', async () => {
    const made = await admin.post('/site-api/appointments/manage', {
      title: 'Intro call',
      durationMin: 60,
      durationOptions: [60, 30],
      locations: [{kind: 'PLATFORM_MEETING'}, {kind: 'PHONE_INVITEE'}],
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      weeklyHours: allWeek,
    });
    expect(made.status).toBe(201);
    const visitor = new Browser(app, '198.51.100.9');
    const day = addDays(today(), 2);
    await visitor.get(`/site-api/appointments/intro-call/slots?from=${day}&to=${day}&tz=UTC&duration=30`); // warm the cache
    const slots = await trips(() => visitor.get(`/site-api/appointments/intro-call/slots?from=${day}&to=${day}&tz=UTC&duration=30`));
    const book = await trips(() =>
      visitor.post('/site-api/bookings', {
        appointment: 'intro-call',
        start: slot(),
        timezone: 'UTC',
        firstName: 'A',
        lastName: 'B',
        email: 'a@example.test',
        answers: {},
        location: 1,
        phone: '+44 20 7946 0000',
        duration: 30,
      })
    );
    expect(book.value.status).toBe(201);
    const id = (await db.booking.findFirstOrThrow({select: {id: true}})).id;
    const token = 'T'.repeat(43);
    const {createHash} = await import('node:crypto');
    await db.booking.update({where: {id}, data: {manageTokenHash: createHash('sha256').update(token).digest('hex')}});
    const move = await trips(() => visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)}));
    expect(move.value.status).toBe(200);
    for (const [what, m] of [['slots', slots], ['book', book], ['reschedule', move]] as const) {
      report(`choice ${what}: ${m.trips} trips; rows: ${m.rows || 'none'}`);
    }
  }, 90_000);

  it('round robin over 5 hosts and collective over 3: slots, book, cancel', async () => {
    await db.user.createMany({data: [1, 2, 3, 4, 5].map(n => ({email: `p${n}@example.test`, passwordHash: 'x', name: `Pool ${n}`}))});
    const hosts = (await db.user.findMany({where: {email: {startsWith: 'p'}}, select: {id: true}, orderBy: {id: 'asc'}})).map(u => ({userId: u.id}));
    await letHost(...hosts.map(h => h.userId));
    const base = {durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek};
    expect((await admin.post('/site-api/appointments/manage', {...base, title: 'Team call', assignment: 'ROUND_ROBIN', rrMode: 'EQUAL', hosts})).status).toBe(201);
    expect((await admin.post('/site-api/appointments/manage', {...base, title: 'Panel', assignment: 'COLLECTIVE', hosts: hosts.slice(0, 3)})).status).toBe(201);
    const visitor = new Browser(app, '198.51.100.9');
    const day = addDays(today(), 2);
    const person = {timezone: 'UTC', firstName: 'A', lastName: 'B', answers: {}};
    for (const slug of ['team-call', 'panel']) await visitor.get(`/site-api/appointments/${slug}/slots?from=${day}&to=${day}&tz=UTC`); // warm
    const rrSlots = await trips(() => visitor.get(`/site-api/appointments/team-call/slots?from=${day}&to=${day}&tz=UTC`));
    const colSlots = await trips(() => visitor.get(`/site-api/appointments/panel/slots?from=${day}&to=${day}&tz=UTC`));
    const rrBook = await trips(() => visitor.post('/site-api/bookings', {...person, appointment: 'team-call', start: slot(), email: 'r@example.test'}));
    expect(rrBook.value.status).toBe(201);
    const colBook = await trips(() => visitor.post('/site-api/bookings', {...person, appointment: 'panel', start: slot(14), email: 'c@example.test'}));
    expect(colBook.value.status).toBe(201);
    const id = (await db.booking.findFirstOrThrow({where: {email: 'r@example.test'}, select: {id: true}})).id;
    const token = 'U'.repeat(43);
    const {createHash} = await import('node:crypto');
    await db.booking.update({where: {id}, data: {manageTokenHash: createHash('sha256').update(token).digest('hex')}});
    const rrMove = await trips(() => visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(16)}));
    expect(rrMove.value.status).toBe(200);
    const rrCancel = await trips(() => visitor.post(`/site-api/bookings/by-token/${token}/cancel`));
    expect(rrCancel.value.status).toBe(200);
    for (const [what, m] of [
      ['rr slots', rrSlots],
      ['collective slots', colSlots],
      ['rr book', rrBook],
      ['collective book', colBook],
      ['rr reschedule', rrMove],
      ['rr cancel', rrCancel],
    ] as const) {
      report(`${what}: ${m.trips} trips; rows: ${m.rows || 'none'}`);
    }
  }, 90_000);

  it('guests and cancel reason (step 2.5): book with 3 guests, cancel with a reason', async () => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, cancelCutoffMin: 60});
    expect(made.status).toBe(201);
    const visitor = new Browser(app, '198.51.100.9');
    const day = addDays(today(), 2);
    await visitor.get(`/site-api/appointments/intro-call/slots?from=${day}&to=${day}&tz=UTC`); // warm the cache
    const book = await trips(() =>
      visitor.post('/site-api/bookings', {
        appointment: 'intro-call',
        start: slot(),
        timezone: 'UTC',
        firstName: 'A',
        lastName: 'B',
        email: 'a@example.test',
        answers: {},
        guests: ['g1@example.test', 'g2@example.test', 'g3@example.test'],
      })
    );
    expect(book.value.status).toBe(201);
    const id = (await db.booking.findFirstOrThrow({select: {id: true}})).id;
    const token = 'T'.repeat(43);
    const {createHash} = await import('node:crypto');
    await db.booking.update({where: {id}, data: {manageTokenHash: createHash('sha256').update(token).digest('hex')}});
    const cancel = await trips(() => visitor.post(`/site-api/bookings/by-token/${token}/cancel`, {reason: 'Something came up'}));
    expect(cancel.value.status).toBe(200);
    for (const [what, m] of [['guests book', book], ['guests cancel', cancel]] as const) {
      report(`${what}: ${m.trips} trips; rows: ${m.rows || 'none'}`);
    }
  }, 90_000);

  it('single-use link: make one, check it, book through it', async () => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Private call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', visibility: 'UNLISTED', weeklyHours: allWeek});
    expect(made.status).toBe(201);
    const appointmentId = (made.json.appointment as {id: number}).id;
    const visitor = new Browser(app, '198.51.100.9');
    const day = addDays(today(), 2);
    await visitor.get(`/site-api/appointments/private-call/slots?from=${day}&to=${day}&tz=UTC`); // warm the cache
    await admin.get(`/site-api/one-off-links?appointmentId=${appointmentId}`); // warm the permission cache
    const create = await trips(() => admin.post('/site-api/one-off-links', {appointmentId}));
    expect(create.value.status).toBe(201);
    const token = /#(.+)$/.exec(create.value.json.path as string)![1]!;
    const status = await trips(() => visitor.post('/site-api/one-off-links/status', {appointment: 'private-call', token}));
    expect(status.value.status).toBe(200);
    const book = await trips(() =>
      visitor.post('/site-api/bookings', {appointment: 'private-call', start: slot(), timezone: 'UTC', firstName: 'A', lastName: 'B', email: 'l@example.test', answers: {}, link: token})
    );
    expect(book.value.status).toBe(201);
    for (const [what, m] of [['link create', create], ['link status', status], ['link book', book]] as const) {
      report(`${what}: ${m.trips} trips; rows: ${m.rows || 'none'}`);
    }
  }, 90_000);

  it('webhooks (step 2.6): book, reschedule and cancel make the same trips and rows with a webhook on; the drain adds the rest', async () => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek});
    expect(made.status).toBe(201);
    const visitor = new Browser(app, '198.51.100.9');
    const day = addDays(today(), 2);
    await visitor.get(`/site-api/appointments/intro-call/slots?from=${day}&to=${day}&tz=UTC`); // warm the cache
    const {createHash} = await import('node:crypto');
    const life = async (email: string, hour: number, token: string) => {
      const book = await trips(() => visitor.post('/site-api/bookings', {appointment: 'intro-call', start: slot(hour), timezone: 'UTC', firstName: 'A', lastName: 'B', email, answers: {}}));
      expect(book.value.status).toBe(201);
      const id = (await db.booking.findFirstOrThrow({where: {email}, select: {id: true}})).id;
      await db.booking.update({where: {id}, data: {manageTokenHash: createHash('sha256').update(token).digest('hex')}});
      const move = await trips(() => visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(hour + 1)}));
      expect(move.value.status).toBe(200);
      const cancel = await trips(() => visitor.post(`/site-api/bookings/by-token/${token}/cancel`));
      expect(cancel.value.status).toBe(200);
      return {book, move, cancel};
    };
    await life('w@example.test', 4, 'W'.repeat(43)); // warm every first-time read
    const before = await life('a@example.test', 8, 'A'.repeat(43));
    await db.webhookSubscription.create({data: {url: 'https://hooks.example.com/in', events: 15, secret: newWebhookSecret(), createdBy: 0}});
    const after = await life('b@example.test', 12, 'B'.repeat(43));
    for (const what of ['book', 'move', 'cancel'] as const) {
      expect(after[what].trips, what).toBe(before[what].trips);
      expect(after[what].rows.replace(/\d+/g, 'n'), what).toBe(before[what].rows.replace(/\d+/g, 'n'));
      report(`webhooks ${what}: ${before[what].trips} trips without, ${after[what].trips} with a webhook on; rows: ${after[what].rows || 'none'}`);
    }

    // The drain, one booking at a time: without a webhook, then with one (a new booking each).
    const drainOne = async (email: string, hour: number) => {
      await db.$executeRaw`DELETE FROM "booking_fx_queue"`;
      expect((await visitor.post('/site-api/bookings', {appointment: 'intro-call', start: slot(hour), timezone: 'UTC', firstName: 'A', lastName: 'B', email, answers: {}})).status).toBe(201);
      return trips(() => drainEffects(db, 'https://platform.example.test'));
    };
    await db.webhookSubscription.updateMany({data: {status: 'off'}});
    const fxOff = await drainOne('c@example.test', 16);
    await db.webhookSubscription.updateMany({data: {status: 'active'}});
    const fxOn = await drainOne('d@example.test', 18);
    report(`webhooks outbox drain per booking: ${fxOff.trips} trips with no webhook on, ${fxOn.trips} with one; rows: ${fxOn.rows || 'none'}`);
    // The delivery the drain queued, posted.
    await db.$executeRaw`UPDATE "webhook_deliveries" SET "status" = 'cancelled' WHERE "booking_id" <> (SELECT max("booking_id") FROM "webhook_deliveries")`;
    webhookDeps.fetch = async () => new Response(null, {status: 200});
    try {
      const post = await trips(() => drainWebhooks(db));
      expect(post.value.delivered).toBe(1);
      report(`webhooks delivery drain (one delivery): ${post.trips} trips; rows: ${post.rows || 'none'}`);
    } finally {
      webhookDeps.fetch = (url, init) => fetch(url, init);
    }
  }, 120_000);
  it('analytics (step 2.7): the read, and the rollup of one day', async () => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek});
    expect(made.status).toBe(201);
    const visitor = new Browser(app, '198.51.100.9');
    for (const [i, hour] of [8, 10, 12].entries()) {
      expect((await visitor.post('/site-api/bookings', {appointment: 'intro-call', start: slot(hour), timezone: 'UTC', firstName: 'A', lastName: 'B', email: `s${i}@example.test`, answers: {}})).status).toBe(201);
    }
    // Made yesterday, as far as analytics is concerned; one of them cancelled yesterday.
    await db.$executeRaw`UPDATE "bookings" SET "created_at" = "created_at" - interval '1 day'`;
    await db.$executeRaw`UPDATE "bookings" SET "status" = 'CANCELLED', "cancel_reason" = 'invitee', "cancelled_at" = now() - interval '1 day' WHERE "email" = 's0@example.test'`;
    const range = `?from=${addDays(today(), -29)}&to=${today()}`;
    await admin.get(`/site-api/analytics${range}`); // warm the permission cache
    const live = await trips(() => admin.get(`/site-api/analytics${range}`));
    expect(live.value.status).toBe(200);
    const first = await trips(() => runStatsRollup(db));
    const again = await trips(() => runStatsRollup(db));
    expect(again.value.written).toBe(0);
    const rolled = await trips(() => admin.get(`/site-api/analytics${range}`));
    expect((rolled.value.json.report as {summary: {created: number}}).summary.created).toBe(3);
    // The sign-in check every staff route pays (the viewer: user + sign-in in parallel; their access), for comparison.
    const me = await trips(() => admin.get('/site-api/me'));
    report(`signed-in baseline (GET /me: viewer + access): ${me.trips} trips`);
    report(`analytics read (30 days, nothing rolled up yet): ${live.trips} trips; rows: ${live.rows || 'none'}`);
    report(`analytics read (30 days, rolled up through yesterday): ${rolled.trips} trips; rows: ${rolled.rows || 'none'}`);
    report(`analytics rollup, first run (90 days, ${first.value.written} rows): ${first.trips} trips; rows: ${first.rows || 'none'}`);
    report(`analytics rollup, rerun of yesterday: ${again.trips} trips; rows: ${again.rows || 'none'}`);
    // Beyond the sign-in check: ONE statement (the rollup's days and the live ones together).
    expect(live.trips - me.trips).toBeLessThanOrEqual(1);
    expect(rolled.trips - me.trips).toBeLessThanOrEqual(1);
  }, 90_000);

  it('contacts (step 2.8): the list page, one contact, a host note save', async () => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek});
    expect(made.status).toBe(201);
    const visitor = new Browser(app, '198.51.100.9');
    for (const [i, hour] of [8, 10, 12].entries()) {
      expect((await visitor.post('/site-api/bookings', {appointment: 'intro-call', start: slot(hour), timezone: 'UTC', firstName: 'A', lastName: 'B', email: `s${i}@example.test`, answers: {}})).status).toBe(201);
    }
    const id = (await db.booking.findFirstOrThrow({where: {email: 's0@example.test'}, select: {id: true}})).id;
    await admin.get('/site-api/contacts'); // warm the permission cache
    const me = await trips(() => admin.get('/site-api/me'));
    const list = await trips(() => admin.get('/site-api/contacts'));
    expect((list.value.json.items as unknown[]).length).toBe(3);
    const one = await trips(() => admin.get(`/site-api/contacts/g${id}`));
    expect(one.value.status).toBe(200);
    const note = await trips(() => admin.request('PUT', `/site-api/bookings/admin/${id}/note`, {note: 'Prefers mornings'}));
    expect(note.value.status).toBe(200);
    const same = await trips(() => admin.request('PUT', `/site-api/bookings/admin/${id}/note`, {note: 'Prefers mornings'}));
    report(`contacts list page: ${list.trips} trips (${list.trips - me.trips} beyond the sign-in check); rows: ${list.rows || 'none'}`);
    report(`contact detail: ${one.trips} trips (${one.trips - me.trips} beyond); rows: ${one.rows || 'none'}`);
    report(`host note save: ${note.trips} trips (${note.trips - me.trips} beyond); rows: ${note.rows || 'none'}`);
    report(`host note save, same text: ${same.trips} trips (${same.trips - me.trips} beyond); rows: ${same.rows || 'none'}`);
    expect(list.trips - me.trips).toBeLessThanOrEqual(1);
    expect(one.trips - me.trips).toBeLessThanOrEqual(2);
    expect(note.trips - me.trips).toBeLessThanOrEqual(2);
    expect(same.trips - me.trips).toBeLessThanOrEqual(1);
    // What staff keep about them: the first save makes their row, the next ones don't.
    const notes = `/site-api/contacts/g${id}/notes`;
    const first = await trips(() => admin.post(notes, {body: 'First'}));
    const second = await trips(() => admin.post(notes, {body: 'Second'}));
    const card = await trips(() => admin.get(`/site-api/contacts/g${id}/card`));
    const rows = Array.from({length: 200}, (_, i) => ({line: i + 2, cells: [`i${i}@example.test`, `Name ${i}`]}));
    const run = await trips(() => admin.post('/site-api/contacts/import', {header: ['Email', 'Name'], rows}));
    expect([first.value.status, second.value.status, card.value.status, run.value.json.added]).toEqual([201, 201, 200, 200]);
    for (const [name, t] of Object.entries({'first note': first, 'next note': second, card, 'import of 200 lines': run})) report(`contact ${name}: ${t.trips} trips (${t.trips - me.trips} beyond); rows: ${t.rows || 'none'}`);
    expect(second.trips - me.trips).toBeLessThanOrEqual(3);
    // Who it is, then the row, the notes and the deals side by side.
    expect(card.trips - me.trips).toBeLessThanOrEqual(4);
    expect(run.trips - me.trips).toBeLessThanOrEqual(8);
  }, 90_000);

  it('CSV export (step 2.9): the request, the download link, and the job per batch of 1,000', async () => {
    const made = await admin.post('/site-api/appointments/manage', {title: 'Intro call', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek});
    expect(made.status).toBe(201);
    const appointmentId = (await db.appointment.findFirstOrThrow({select: {id: true}})).id;
    const bookings = (from: number, count: number) => db.$executeRaw`
      INSERT INTO "bookings" ("appointment_id", "starts_at", "ends_at", "email", "first_name", "last_name", "status", "updated_at")
      SELECT ${appointmentId}, now() - make_interval(hours => g), now() - make_interval(hours => g) + interval '30 minutes', 'e' || g || '@example.test', 'Guest', 'No ' || g, 'CONFIRMED', now()
      FROM generate_series(${from}::int, ${from + count - 1}::int) g`;
    await bookings(1, 2500);
    // The job is run here, by hand, to count it apart from the request.
    // `local: false`, as live: the request does not wait for the file.
    exportJobDeps.send = (async () => ({id: 'job_test', list: 'booking-exports', runAt: '', deduplicated: false, local: false})) as typeof sendJob;
    await admin.get('/site-api/exports/latest?kind=bookings'); // warm the permission cache
    const me = await trips(() => admin.get('/site-api/me'));
    const start = async (kind: 'bookings' | 'contacts') => {
      const req = await trips(() => admin.post('/site-api/exports', {kind, filter: kind === 'bookings' ? {when: 'all', tz: 'UTC'} : {}}));
      expect(req.value.status).toBe(202);
      const id = (req.value.json.export as {id: number}).id;
      const job = await trips(() => runExportJob(db, {id}, {attempt: 1, maxAttempts: 3}));
      return {req, job, id};
    };
    const three = await start('bookings'); // 2,500 rows: 3 batches
    await bookings(2501, 1000);
    const four = await start('bookings'); // 3,500 rows: 4 batches
    const people = await start('contacts'); // 3,500 people: 4 batches
    const link = await trips(() => admin.get(`/site-api/exports/${four.id}/download`));
    expect(link.value.status).toBe(200);
    const perBatch = four.job.trips - three.job.trips;
    report(`export request: ${three.req.trips} trips (${three.req.trips - me.trips} beyond the sign-in check); rows: ${three.req.rows || 'none'}`);
    report(`export job, bookings: ${perBatch} trips a batch of 1,000 + ${three.job.trips - 3 * perBatch} for the run; rows: ${four.job.rows || 'none'}`);
    report(`export job, contacts: ${people.job.trips} trips for 4 batches; rows: ${people.job.rows || 'none'}`);
    report(`export download link: ${link.trips} trips (${link.trips - me.trips} beyond); rows: ${link.rows || 'none'}`);
    expect(three.req.trips - me.trips).toBeLessThanOrEqual(1);
    expect(perBatch).toBeLessThanOrEqual(2);
    expect(link.trips - me.trips).toBeLessThanOrEqual(3);
  }, 120_000);
});
