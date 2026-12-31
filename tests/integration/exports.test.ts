import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {readImportFile} from '../../src/lib/contact-import';
import type {ExportStatus} from '../../src/lib/exports';
import {sendJob} from '../../src/platform/background';
import {app} from '../../src/server/app';
import {EXPORT_READ_BUDGET_MS, exportDeps, purgeExports, runExportJob} from '../../src/server/exports';
import {exportJobDeps} from '../../src/server/routes/exports';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn, storageMode, storedFiles, uploadPuts, userId} from './support/harness';

/**
 * CSV exports against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step 2.9): 10,000 bookings in batches of
 * 1,000, each batch far inside a job's 60 s, stored as one private platform file (the fake storage in the
 * harness); the export holds exactly the list (filter, order, scope) with the list's masking; only its requester
 * reaches it, and only while they still may; formula-safe cells; one running export per person; the cleanup.
 */

const HOUR = 3_600_000;
const JOB = {attempt: 1, maxAttempts: 3};

/** RFC 4180, as a spreadsheet reads it (a BOM first, CRLF, quoted cells with commas, quotes and line breaks). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += ch;
  }
  if (cell !== '' || row.length) rows.push([...row, cell]);
  return rows;
}

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

async function appointment(title: string, hostId: number | null): Promise<number> {
  const slug = title.toLowerCase().replace(/\W+/g, '-');
  return (await db.appointment.create({data: {title, slug, durationMin: 30, hostId, createdBy: hostId ?? 0, status: 'LIVE'}, select: {id: true}})).id;
}

/** `count` past guest bookings of an appointment, one an hour back from `fromHour` hours ago, in ONE statement. */
async function manyBookings(appointmentId: number, count: number, prefix: string, fromHour = 1) {
  await db.$executeRaw`
    INSERT INTO "bookings" ("appointment_id", "starts_at", "ends_at", "email", "first_name", "last_name", "status", "updated_at")
    SELECT ${appointmentId}, now() - make_interval(hours => ${fromHour} + g), now() - make_interval(hours => ${fromHour} + g) + interval '30 minutes',
      ${prefix} || g || '@example.test', 'Guest', 'No ' || g, 'CONFIRMED', now()
    FROM generate_series(1, ${count}) g`;
}

/** The stored file of an export, as text. */
const fileText = async (id: number) => {
  const row = await db.bookingExport.findUniqueOrThrow({where: {id}, select: {fileId: true}});
  const file = storedFiles.get(row.fileId!);
  // ignoreBOM keeps the BOM in the text, so the test sees it.
  return new TextDecoder('utf-8', {ignoreBOM: true}).decode(file!.bytes!);
};

describe.skipIf(!DATABASE_URL)('CSV exports (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let host: Browser;
  let other: Browser;
  let reader: Browser;
  let hostId: number;
  let otherId: number;
  const realDeps = {...exportDeps};
  const noJob = (async () => ({id: 'job_test', list: 'booking-exports', runAt: '', deduplicated: false, local: false})) as typeof sendJob;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  afterEach(() => {
    exportJobDeps.send = sendJob;
    Object.assign(exportDeps, realDeps);
  });
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    reader = await signedIn(app, 'reader@example.test', undefined, '203.0.113.6');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const own = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own', 'site:booking:export_own'];
    await giveRole('host@example.test', 'host', own);
    await giveRole('other@example.test', 'host', own);
    // Reads every booking; no export permission.
    await giveRole('reader@example.test', 'reader', ['site:booking:read']);
    hostId = await userId('host@example.test');
    otherId = await userId('other@example.test');
  }, 60_000);

  it('10,000 bookings: batches of 1,000, each far inside 60 s; one private file; the list’s rows, order and filter', async () => {
    const a = await appointment('Intro call', hostId);
    await manyBookings(a, 10_000, 'g');
    // The job is run here, by hand, to time it (the route would run it in-process locally).
    exportJobDeps.send = (async () => ({id: 'job_test', list: 'booking-exports', runAt: '', deduplicated: false, local: false})) as typeof sendJob;
    const started = await admin.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
    expect(started.status, JSON.stringify(started.json)).toBe(202);
    const id = (started.json.export as ExportStatus).id;
    expect(started.json.export).toMatchObject({status: 'running', rows: 0, kind: 'bookings'});

    const t0 = Date.now();
    const result = await runExportJob(db, {id}, JOB);
    const took = Date.now() - t0;
    expect(result!.rows).toBe(10_000);
    expect(result!.batchMs).toHaveLength(10);
    for (const ms of result!.batchMs) expect(ms).toBeLessThan(60_000);
    expect(took).toBeLessThan(60_000);
    console.info(`[exports] 10,000 bookings: ${took} ms in all; batches ${result!.batchMs.join(', ')} ms; ${result!.bytes} bytes`);

    const status = (await admin.get(`/site-api/exports/${id}`)).json.export as ExportStatus;
    expect(status).toMatchObject({status: 'ready', rows: 10_000, truncated: false, fileName: expect.stringMatching(/^bookings \d{4}-\d{2}-\d{2}\.csv$/)});
    const file = storedFiles.get((await db.bookingExport.findUniqueOrThrow({where: {id}})).fileId!)!;
    expect(file).toMatchObject({contentType: 'text/csv', visibility: 'private', status: 'ready'});
    const text = await fileText(id);
    expect(text.startsWith('﻿Booking ID,Status,Starts (UTC)')).toBe(true);
    const rows = parseCsv(text.slice(1));
    expect(rows).toHaveLength(10_001);
    // The list's order (all: latest first) and its rows.
    const list = await admin.get('/site-api/bookings/admin?when=all&tz=UTC');
    expect(rows.slice(1, 26).map(r => Number(r[0]))).toEqual((list.json.items as Array<{id: number}>).map(b => b.id));
    expect(new Set(rows.slice(1).map(r => r[0])).size).toBe(10_000);

    // A filter narrows it the same way: one name.
    exportJobDeps.send = sendJob;
    const one = await admin.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC', search: 'No 4321'}});
    expect(one.json.export).toMatchObject({status: 'ready', rows: 1});
    expect(parseCsv((await fileText((one.json.export as ExportStatus).id)).slice(1))[1]![7]).toBe('Guest No 4321');

    // Out of time with more to read: the file holds what was read, and says so.
    let clock = Date.now();
    exportDeps.now = () => (clock += EXPORT_READ_BUDGET_MS);
    const cut = await admin.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
    expect(cut.json.export).toMatchObject({status: 'ready', rows: 1000, truncated: true});
  }, 120_000);

  it('only its requester reaches it; _own exports hold only their bookings; access is checked again at download', async () => {
    const mine = await appointment('Host call', hostId);
    const theirs = await appointment('Other call', otherId);
    await manyBookings(mine, 3, 'mine');
    await manyBookings(theirs, 2, 'theirs');

    const made = await host.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
    expect(made.status).toBe(202);
    const exp = made.json.export as ExportStatus;
    expect(exp).toMatchObject({status: 'ready', rows: 3});
    const text = await fileText(exp.id);
    expect(text).toContain('Host call');
    expect(text).not.toContain('Other call');
    const contacts = await host.post('/site-api/exports', {kind: 'contacts', filter: {}});
    expect(contacts.json.export).toMatchObject({status: 'ready', rows: 3});
    expect(await fileText((contacts.json.export as ExportStatus).id)).not.toContain('theirs');

    // Theirs alone: another host, staff and the owner get a 404.
    for (const who of [other, admin, owner]) {
      expect((await who.get(`/site-api/exports/${exp.id}`)).status).toBe(404);
      expect((await who.get(`/site-api/exports/${exp.id}/download`)).status).toBe(404);
    }
    expect((await other.get('/site-api/exports/latest?kind=bookings')).json.export).toBeNull();
    expect(((await host.get('/site-api/exports/latest?kind=contacts')).json.export as ExportStatus).id).toBe((contacts.json.export as ExportStatus).id);

    // The download: a fresh short link, audited; it serves the same bytes.
    const link = await host.get(`/site-api/exports/${exp.id}/download`);
    expect(link.status).toBe(200);
    expect(link.headers.get('cache-control')).toContain('no-store');
    const got = await fetch(link.json.url as string);
    expect(new TextDecoder('utf-8', {ignoreBOM: true}).decode(await got.arrayBuffer())).toBe(text);
    const audits = await db.auditEvent.findMany({where: {targetType: 'booking_export'}, orderBy: {id: 'asc'}, select: {actorUserId: true, action: true, meta: true}});
    expect(audits.map(a => [a.actorUserId, a.action])).toEqual([
      [hostId, 'booking_export_made'],
      [hostId, 'booking_export_made'],
      [hostId, 'booking_export_downloaded'],
    ]);
    expect(audits[0]!.meta).toMatchObject({kind: 'bookings', rows: 3, scope: 'own', emails: false, when: 'all', search: false});

    // Without the export permission (reading is not enough), or signed out: refused, whatever the body.
    expect((await reader.post('/site-api/exports', {kind: 'bookings', filter: {}})).status).toBe(403);
    expect((await reader.post('/site-api/exports', {kind: 'users'})).status).toBe(403);
    const signedOut = new Browser(app, '198.51.100.1');
    expect((await signedOut.post('/site-api/exports', {kind: 'bookings', filter: {}})).status).toBe(401);
    expect((await signedOut.post('/site-api/exports', {kind: 'users'})).status).toBe(401);
    expect((await signedOut.post('/site-api/exports', {kind: 'bookings', filter: {when: 'range', from: 'x'}})).status).toBe(401);
    // Bad input.
    expect((await host.post('/site-api/exports', {kind: 'users', filter: {}})).status).toBe(422);
    expect((await host.post('/site-api/exports', {kind: 'bookings', filter: {when: 'range', from: 'x'}})).status).toBe(422);

    // Someone who exported everything, then lost "everything": that file stays closed to them.
    await giveRole('reader@example.test', 'exporter', ['site:booking:export', 'site:booking:read_own', 'site:booking:export_own']);
    const wide = await reader.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
    expect(wide.json.export).toMatchObject({status: 'ready', rows: 5});
    await db.userRole.deleteMany({where: {userId: await userId('reader@example.test'), role: {slug: 'reader'}}});
    // Roles are read on every request: the same session sees the change.
    const refused = await reader.get(`/site-api/exports/${(wide.json.export as ExportStatus).id}/download`);
    expect([refused.status, refused.json.error]).toEqual([403, 'access_changed']);

    // An `_own` export, then the read permission taken away (the export one kept): closed too.
    const own = await reader.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
    expect(own.json.export).toMatchObject({status: 'ready'});
    expect((await reader.get(`/site-api/exports/${(own.json.export as ExportStatus).id}/download`)).status).toBe(200);
    await db.rolePermission.deleteMany({where: {role: {slug: 'exporter'}, permission: {codename: 'site:booking:read_own'}}});
    const noRead = await reader.get(`/site-api/exports/${(own.json.export as ExportStatus).id}/download`);
    expect([noRead.status, noRead.json.error]).toEqual([403, 'access_changed']);

    // The host's appointment handed to another host: the file holds its bookings, so it is closed to them now
    // (the bookings and the contacts export alike), though the permissions didn't change.
    await db.appointment.update({where: {id: mine}, data: {hostId: otherId}});
    for (const id of [exp.id, (contacts.json.export as ExportStatus).id]) {
      const lost = await host.get(`/site-api/exports/${id}/download`);
      expect([lost.status, lost.json.error]).toEqual([403, 'access_changed']);
    }
  });

  it('an _own export of a pool’s bookings closes once its host leaves the pool; bookings of appointments they never hosted don’t count', async () => {
    const pool = await appointment('Pool call', otherId);
    const left = await appointment('Old team call', otherId);
    await db.appointmentHost.create({data: {appointmentId: pool, userId: hostId}});
    await manyBookings(pool, 2, 'pool', 1);
    await manyBookings(left, 1, 'left', 10);
    // Booked with the host (round robin, collective): `_own` reaches them through `booking_hosts`.
    await db.$executeRaw`
      INSERT INTO "booking_hosts" ("booking_id", "host_id", "appointment_id", "blocked_from", "blocked_to", "seat_key", "active")
      SELECT "id", ${hostId}, "appointment_id", "starts_at", "ends_at", "id", true FROM "bookings"`;
    const made = await host.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
    const exp = made.json.export as ExportStatus;
    expect(exp).toMatchObject({status: 'ready', rows: 3});
    // Only the pool's appointment is held: the host never hosted the other one, which stays in their list.
    expect((await db.bookingExport.findUniqueOrThrow({where: {id: exp.id}, select: {appointmentIds: true}})).appointmentIds).toEqual([pool]);
    expect((await host.get(`/site-api/exports/${exp.id}/download`)).status).toBe(200);
    // Out of the pool: closed.
    await db.appointmentHost.deleteMany({where: {appointmentId: pool, userId: hostId}});
    const lost = await host.get(`/site-api/exports/${exp.id}/download`);
    expect([lost.status, lost.json.error]).toEqual([403, 'access_changed']);
    // An `all` export holds no appointments: nothing to check.
    const wide = (await admin.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}})).json.export as ExportStatus;
    expect((await db.bookingExport.findUniqueOrThrow({where: {id: wide.id}, select: {appointmentIds: true}})).appointmentIds).toEqual([]);
    expect((await admin.get(`/site-api/exports/${wide.id}/download`)).status).toBe(200);
  });

  it('no stray file: its id is saved before the upload, a slow upload is cut off, the cleanup deletes the file of an export that stopped', async () => {
    const a = await appointment('Intro call', hostId);
    await manyBookings(a, 3, 'x');
    exportJobDeps.send = noJob;
    const id = ((await admin.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}})).json.export as ExportStatus).id;

    // A slow upload: the file's id is on the row before the PUT, the PUT is cut off, and the file is deleted at once.
    exportDeps.stopAfterMs = 200;
    let onRow: string | null = null;
    let cutAt = 0;
    const t0 = Date.now();
    exportDeps.putFile = (async (_upload: unknown, _body: Blob, {signal}: {signal?: AbortSignal} = {}) => {
      onRow = (await db.bookingExport.findUniqueOrThrow({where: {id}, select: {fileId: true}})).fileId;
      await new Promise(resolve => signal!.addEventListener('abort', resolve));
      cutAt = Date.now() - t0;
      return {ok: false, status: 0, code: 'E_UPLOAD_FAILED', message: 'The upload stopped. Try again.'};
    }) as typeof exportDeps.putFile;
    await expect(runExportJob(db, {id}, JOB)).rejects.toThrow(/upload failed/);
    expect(onRow).toMatch(/^file_/);
    expect(cutAt).toBeLessThan(5_000);
    expect(storedFiles.has(onRow!)).toBe(false);

    // A run killed after its PUT (simulated: the storage call never returns and nothing runs after it).
    Object.assign(exportDeps, realDeps);
    exportDeps.completeUpload = (async () => {
      throw new Error('killed at 60 s');
    }) as typeof exportDeps.completeUpload;
    exportDeps.deleteFile = (async () => {
      throw new Error('killed at 60 s');
    }) as typeof exportDeps.deleteFile;
    await expect(runExportJob(db, {id}, JOB)).rejects.toThrow(/killed/);
    Object.assign(exportDeps, realDeps);
    const stray = (await db.bookingExport.findUniqueOrThrow({where: {id}, select: {fileId: true}})).fileId!;
    expect(storedFiles.has(stray)).toBe(true);
    // Still inside its time: left alone.
    expect(await purgeExports(db)).toBe(0);
    expect(storedFiles.has(stray)).toBe(true);
    // Past it: marked failed, its file deleted; a later try of its job does nothing.
    await db.$executeRaw`UPDATE "booking_exports" SET "created_at" = now() - interval '20 minutes' WHERE "id" = ${id}`;
    expect(await purgeExports(db)).toBe(1);
    expect(storedFiles.has(stray)).toBe(false);
    expect(await db.bookingExport.findUniqueOrThrow({where: {id}, select: {status: true, fileId: true}})).toEqual({status: 'failed', fileId: null});
    expect(await runExportJob(db, {id}, JOB)).toBeNull();
    expect(storedFiles.size).toBe(0);
  });

  it('formula-safe, quoted cells; addresses and numbers masked without site:booking:emails, whole with it', async () => {
    const a = await appointment('Intro call', hostId);
    const tricky = [
      ['=HYPERLINK("http://evil.example","x")', 'Smith'],
      ['+1', '-2'],
      ['@SUM(A1)', 'Zoë, "the" boss'],
    ];
    let hour = 10;
    for (const [firstName, lastName] of tricky) {
      const start = new Date(Math.floor(Date.now() / HOUR) * HOUR - hour++ * HOUR);
      await db.booking.create({
        data: {
          appointmentId: a,
          startsAt: start,
          endsAt: new Date(start.getTime() + 30 * 60_000),
          email: `${hour}@example.test`,
          firstName: firstName!,
          lastName: lastName!,
          status: 'CONFIRMED',
          locationKind: 'PHONE_INVITEE',
          locationValue: '+44 20 7946 0000',
          hostNote: 'line one\nline two',
          answers: [{questionId: 1, label: 'Work email', kind: 'email', value: 'work@example.test'}],
        },
      });
    }
    const masked = await admin.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
    const text = await fileText((masked.json.export as ExportStatus).id);
    expect(text).not.toMatch(/\d+@example\.test|work@example|7946/);
    const rows = parseCsv(text.slice(1));
    const header = rows[0]!;
    const col = (name: string) => header.indexOf(name);
    const names = rows.slice(1).map(r => r[col('Name')]);
    // `+1 -2` is only digits and dashes after the +, as a phone number: it can't call anything, so no quote.
    expect(names).toEqual([`'=HYPERLINK("http://evil.example","x") Smith`, '+1 -2', `'@SUM(A1) Zoë, "the" boss`]);
    expect(rows[1]![col('Email')]).toMatch(/^1•••@example\.test$/);
    expect(rows[1]![col('Where (details)')]).toBe('•••• 0000');
    expect(rows[1]![col('Host note')]).toBe('line one\nline two');
    expect(rows[1]![col('Answers')]).toBe('Work email: w•••@example.test');
    // Every text cell that would start a formula starts with a quote (a plain phone number aside).
    for (const r of rows) for (const cell of r) if (!/^\+[0-9 ().-]+$/.test(cell)) expect(cell).not.toMatch(/^[=+\-@\t\r]/);

    const whole = await owner.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
    const wholeRows = parseCsv((await fileText((whole.json.export as ExportStatus).id)).slice(1));
    expect(wholeRows[1]![col('Email')]).toBe('11@example.test');
    // A phone number keeps its + and gets no quote (a quote would show in the spreadsheet).
    expect(wholeRows[1]![col('Where (details)')]).toBe('+44 20 7946 0000');
    expect(wholeRows[1]![col('Answers')]).toBe('Work email: work@example.test');

    // Contacts: the same rule.
    const people = parseCsv((await fileText(((await admin.post('/site-api/exports', {kind: 'contacts', filter: {}})).json.export as ExportStatus).id)).slice(1));
    expect(people[0]).toEqual(['Name', 'Email', 'Phone', 'Booked as', 'Bookings', 'Last booking (UTC)', 'Next booking (UTC)', 'Company', 'Lists']);
    expect(people.slice(1).map(r => [r[1]!.replace(/^\d+/, 'n'), r[2], r[3], r[4]])).toEqual([
      ['n•••@example.test', '•••• 0000', 'Guest', '1'],
      ['n•••@example.test', '•••• 0000', 'Guest', '1'],
      ['n•••@example.test', '•••• 0000', 'Guest', '1'],
    ]);
  });

  it('bookings end with their money: the screen’s words, then only what was really paid, given back and owed, as numbers', async () => {
    const a = await appointment('Intro call', hostId);
    const paid = {priceKey: 'cut', checkoutId: 'x'};
    const cases: [object, string[]][] = [
      [paid, ['$30.00, paid online', '30.00', '', '', 'USD']],
      [{...paid, partRefundMinor: 1000, partRefundCurrency: 'USD'}, ['$30.00, paid online', '30.00', '10.00', '', 'USD']],
      [{...paid, status: 'CANCELLED', refundedAt: new Date()}, ['$30.00, refunded', '30.00', '30.00', '', 'USD']],
      [{...paid, status: 'CANCELLED', needsRefund: true, partRefundMinor: 1000, partRefundCurrency: 'USD'}, ['$30.00, paid online', '30.00', '10.00', '20.00', 'USD']],
      [{...paid, status: 'CANCELLED', cancelReason: 'payment_failed'}, ['Not paid', '', '', '', '']],
      [{priceKey: 'cut', createdById: hostId}, ['Not paid online', '', '', '', '']],
      [{priceKey: 'cut', dueMinor: 4500, dueCurrency: 'USD'}, ['To pay at the location: $45.00', '', '', '', '']],
      [{priceKey: 'cut', dueMinor: 4500, dueCurrency: 'USD', duePaidAt: new Date(), duePaidHow: 'cash'}, ['$45.00, paid at the location', '45.00', '', '', 'USD']],
      [{}, ['Free', '', '', '', '']],
    ];
    for (const [i, [data]] of cases.entries()) {
      const startsAt = new Date(Date.now() - (i + 2) * HOUR);
      const checkoutId = 'checkoutId' in data ? {checkoutId: `pcs_${i}`} : {};
      if (checkoutId.checkoutId) await db.order.create({data: {checkoutId: checkoutId.checkoutId, priceKey: 'cut', status: 'paid', amountCents: 3000, currency: 'USD'}});
      await db.booking.create({data: {appointmentId: a, startsAt, endsAt: new Date(startsAt.getTime() + 30 * 60_000), email: `m${i}@example.test`, status: 'CONFIRMED', ...data, ...checkoutId}});
    }
    const made = await owner.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all', tz: 'UTC'}});
    const [header, ...rows] = parseCsv((await fileText((made.json.export as ExportStatus).id)).slice(1));
    expect(header!.slice(-5)).toEqual(['Payment', 'Paid', 'Refunded', 'Refund owed', 'Currency']);
    const byEmail = new Map(rows.map(r => [r[header!.indexOf('Email')], r.slice(-5)]));
    expect(cases.map((_, i) => byEmail.get(`m${i}@example.test`))).toEqual(cases.map(([, cells]) => cells));
  });

  it('contacts: people who haven’t booked, their company, lists and own fields too; the filter holds; importing the file back changes nothing', async () => {
    const make = async (part: string, body: object) => (await owner.post(`/site-api/contacts/setup/${part}`, body)).json.id as number;
    await make('fields', {name: 'Budget', kind: 'number'});
    await make('fields', {name: '=Source', kind: 'text'});
    const vip = await make('lists', {name: 'VIP'});
    const lines = [
      ['ann@example.test', 'Ann Lee', '+44 20 7946 0000', 'Lee, "Sons"', '-5', '@fair'],
      ['bob@example.test', '=1+1 Bob', '', '', '', ''],
    ];
    const header = ['Email', 'Name', 'Phone', 'Company', 'Budget', '=Source'];
    const rows = lines.map((cells, i) => ({line: i + 2, cells}));
    expect((await owner.post('/site-api/contacts/import', {header, rows, listId: vip})).json).toMatchObject({added: 2, skipped: []});
    await owner.post('/site-api/contacts', {firstName: 'Cid', email: 'cid@example.test'});

    const file = async (who: Browser, filter: object) => {
      const made = (await who.post('/site-api/exports', {kind: 'contacts', filter})).json.export as ExportStatus;
      return (await fileText(made.id)).slice(1);
    };
    const text = await file(owner, {list: String(vip)});
    const sheet = parseCsv(text);
    expect(sheet[0]!.slice(7)).toEqual(['Company', 'Lists', 'Budget', "'=Source"]);
    const byName = Object.fromEntries(sheet.slice(1).map(r => [r[1], r]));
    expect(Object.keys(byName).sort()).toEqual(['ann@example.test', 'bob@example.test']);
    expect(byName['ann@example.test']).toEqual(['Ann Lee', 'ann@example.test', expect.stringContaining('+44'), 'Not booked yet', '0', '', '', 'Lee, "Sons"', 'VIP', '-5', "'@fair"]);
    expect(byName['bob@example.test']![0]).toBe("'=1+1 Bob");
    // Read back in as the screen does it.
    const read = readImportFile(text);
    if ('error' in read) throw new Error(read.error);
    expect((await owner.post('/site-api/contacts/import', {header: read.header, rows: read.rows, listId: vip})).json).toMatchObject({added: 0, updated: 0, same: 2, skipped: []});

    // Masked for staff without the emails permission; a host of their own bookings gets nobody who hasn't booked.
    expect(await file(admin, {})).not.toContain('ann@example.test');
    expect((await host.post('/site-api/exports', {kind: 'contacts', filter: {}})).json.export).toMatchObject({status: 'ready', rows: 0});
  });

  it('no direct storage: the file goes through the platform’s relay on SITE_URL (server code, never the site’s own address)', async () => {
    const a = await appointment('Intro call', hostId);
    await manyBookings(a, 3, 'r');
    storageMode.current = 'relay';
    const made = (await admin.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all'}})).json.export as ExportStatus;
    expect(made).toMatchObject({status: 'ready', rows: 3});
    // files.md / the platform: a relay path from server code is prefixed with SITE_URL.
    expect(uploadPuts).toHaveLength(1);
    expect(uploadPuts[0]).toMatch(/^https:\/\/platform\.example\.test\/__platform\/files\/relay\/file_/);
    const file = [...storedFiles.values()][0]!;
    expect(new TextDecoder().decode(file.bytes!).split('\n').filter(Boolean)).toHaveLength(4);
  });

  it('a small list comes at once, with no job and no file storage; a long one is left to the job', async () => {
    const mine = await appointment('Intro call', hostId);
    const theirs = await appointment('Other call', otherId);
    await manyBookings(mine, 3, 'a');
    await manyBookings(theirs, 2, 'b', 50);
    const now = async (by: Browser, body: object = {kind: 'bookings', filter: {when: 'past', tz: 'UTC'}}) => {
      const res = await by.post('/site-api/exports/now', body);
      return {status: res.status, file: (res.json.file ?? null) as {fileName: string; rows: number; csv: string} | null};
    };
    const all = await now(admin);
    expect(all.status).toBe(200);
    const [header, ...rows] = parseCsv(all.file!.csv.slice(1));
    expect([all.file!.csv.charCodeAt(0), header!.length, rows.length, all.file!.rows]).toEqual([0xfeff, rows[0]!.length, 5, 5]);
    expect(rows[0]![header!.indexOf('Email')]).toBe('a•••@example.test');
    // Words and times people read: the status as the dashboard says it, the time in the zone asked for, named in the header.
    const tokyo = parseCsv((await now(admin, {kind: 'bookings', filter: {when: 'past', tz: 'Asia/Tokyo'}})).file!.csv.slice(1));
    const start = await db.booking.findUniqueOrThrow({where: {id: Number(tokyo[1]![0])}, select: {startsAt: true}});
    expect([tokyo[0]!.slice(1, 3), tokyo[1]!.slice(1, 3)]).toEqual([
      ['Status', 'Starts (Asia/Tokyo)'],
      ['Confirmed', new Date(start.startsAt.getTime() + 9 * HOUR).toISOString().slice(0, 16).replace('T', ' ')],
    ]);
    expect(parseCsv((await now(admin, {kind: 'contacts', filter: {tz: 'Asia/Tokyo'}})).file!.csv.slice(1))[0]![5]).toBe('Last booking (Asia/Tokyo)');
    // A host's own only; nothing without the permission; nothing is stored either way.
    expect((await now(host)).file!.rows).toBe(3);
    expect((await now(reader)).status).toBe(403);
    expect((await now(new Browser(app, '203.0.113.40'))).status).toBe(401);
    expect([await db.bookingExport.count(), storedFiles.size]).toEqual([0, 0]);
    expect(await db.auditEvent.count({where: {action: 'booking_export_downloaded'}})).toBe(4);
    await manyBookings(mine, 2000, 'c', 100);
    expect(await now(admin)).toEqual({status: 200, file: null});
  }, 60_000);

  it('one running export per person; ten an hour; no storage fails it in words; a day later the file is gone', async () => {
    const a = await appointment('Intro call', hostId);
    await manyBookings(a, 2, 'x');
    const me = await userId('admin@example.test');
    // A running one blocks a second; one older than 15 minutes is taken as stopped.
    await db.bookingExport.create({data: {userId: me, kind: 'bookings', scope: 'all', fileName: 'x.csv', status: 'running'}});
    const busy = await admin.post('/site-api/exports', {kind: 'contacts', filter: {}});
    expect([busy.status, busy.json.error, (busy.json.export as ExportStatus).status]).toEqual([409, 'export_running', 'running']);
    await db.$executeRaw`UPDATE "booking_exports" SET "created_at" = now() - interval '20 minutes'`;
    const after = await admin.post('/site-api/exports', {kind: 'contacts', filter: {}});
    expect(after.json.export).toMatchObject({status: 'ready', rows: 2});
    expect((await db.bookingExport.findFirstOrThrow({where: {id: 1}})).status).toBe('failed');
    // Two at once: the database lets one in.
    await db.bookingExport.deleteMany({});
    exportJobDeps.send = noJob;
    const both = await Promise.all([admin.post('/site-api/exports', {kind: 'bookings', filter: {}}), admin.post('/site-api/exports', {kind: 'contacts', filter: {}})]);
    expect(both.map(r => r.status).sort()).toEqual([202, 409]);
    exportJobDeps.send = sendJob;
    await db.bookingExport.updateMany({data: {status: 'failed'}});
    // Ten an hour.
    for (let i = 0; i < 9; i++) expect((await admin.post('/site-api/exports', {kind: 'contacts', filter: {}})).status).toBe(202);
    expect((await admin.post('/site-api/exports', {kind: 'contacts', filter: {}})).status).toBe(429);
    await db.bookingExport.deleteMany({});
    storedFiles.clear();

    // No storage on the account: failed at once, in words.
    storageMode.current = 'needs_pack';
    const none = await admin.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all'}});
    expect(none.json.export).toMatchObject({status: 'failed', error: expect.stringContaining('Storage page')});
    storageMode.current = 'ok';

    // A day later: expired, the file deleted by the cleanup, the download says so.
    const ok = (await admin.post('/site-api/exports', {kind: 'bookings', filter: {when: 'all'}})).json.export as ExportStatus;
    expect(ok.status).toBe('ready');
    expect(storedFiles.size).toBe(1);
    expect(await purgeExports(db)).toBe(0);
    await db.$executeRaw`UPDATE "booking_exports" SET "finished_at" = now() - interval '25 hours' WHERE "id" = ${ok.id}`;
    expect(((await admin.get(`/site-api/exports/${ok.id}`)).json.export as ExportStatus).status).toBe('expired');
    expect((await admin.get(`/site-api/exports/${ok.id}/download`)).status).toBe(410);
    expect(await purgeExports(db)).toBe(1);
    expect(storedFiles.size).toBe(0);
    expect(await db.bookingExport.findUniqueOrThrow({where: {id: ok.id}, select: {status: true, fileId: true}})).toEqual({status: 'expired', fileId: null});
  });
});
