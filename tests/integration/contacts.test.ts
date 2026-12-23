import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import type {BookingAdminDetail} from '../../src/lib/booking';
import type {ContactDetail, ContactRow, ContactsPage} from '../../src/lib/contacts';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {webhookDeps} from '../../src/server/webhooks/deliver';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * Contacts and host notes against a real Postgres (docs/CALENDLY-PARITY-DESIGN.md step 2.8): one row per person
 * who booked, keyset pages that never skip or repeat (ties on names and times included), addresses and numbers
 * masked without `site:booking:emails`, `_own` hosts reaching only their bookings' people, and the host note
 * kept away from the invitee, their emails and webhooks.
 */

const HOUR = 3_600_000;
const PHONE = '+44 20 7946 0000';
const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));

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

/** A booking as the routes leave it; `at`: hours from now. */
async function booking(o: {appointmentId: number; at: number; email?: string; userId?: number; firstName?: string; lastName?: string; status?: string; phone?: string}) {
  const start = new Date(Math.floor(Date.now() / HOUR) * HOUR + o.at * HOUR);
  const {id} = await db.booking.create({
    data: {
      appointmentId: o.appointmentId,
      startsAt: start,
      endsAt: new Date(start.getTime() + 30 * 60_000),
      email: o.userId ? null : (o.email ?? null),
      userId: o.userId ?? null,
      firstName: o.firstName ?? 'Sam',
      lastName: o.lastName ?? 'Lee',
      status: o.status ?? 'CONFIRMED',
      ...(o.phone ? {locationKind: 'PHONE_INVITEE', locationValue: o.phone} : {}),
    },
    select: {id: true},
  });
  return id;
}

const page = async (who: Browser, query = ''): Promise<ContactsPage> => {
  const res = await who.get(`/site-api/contacts${query}`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as unknown as ContactsPage;
};

/** Every page, following the cursor. */
async function walk(who: Browser, search = ''): Promise<ContactRow[]> {
  const all: ContactRow[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 50; i++) {
    const q = new URLSearchParams({...(search ? {search} : {}), ...(cursor ? {cursor} : {})}).toString();
    const p = await page(who, q ? `?${q}` : '');
    all.push(...p.items);
    cursor = p.nextCursor;
    if (!cursor) return all;
  }
  throw new Error('too many pages');
}

describe.skipIf(!DATABASE_URL)('contacts and host notes (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let host: Browser;
  let other: Browser;
  let reader: Browser;
  let hostId: number;
  let otherId: number;
  const realFetch = webhookDeps.fetch;

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  afterEach(() => {
    webhookDeps.fetch = realFetch;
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
    const own = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
    await giveRole('host@example.test', 'host', own);
    await giveRole('other@example.test', 'host', own);
    // Sees every booking, may change none.
    await giveRole('reader@example.test', 'reader', ['site:booking:read']);
    hostId = await userId('host@example.test');
    otherId = await userId('other@example.test');
  }, 60_000);


  it('one row per person; keyset pages never skip or repeat, with ties on names and times; accounts, then guests by address', async () => {
    const past = await appointment('Past call', hostId);
    const next = await appointment('Next call', hostId);
    // 30 accounts and 30 guests, every booking named "Sam Lee", all at the same two times (ties everywhere);
    // guests made in reverse order, so their ids run against their addresses.
    const accounts: number[] = [];
    for (let i = 0; i < 30; i++) {
      const u = await db.user.create({data: {email: `acct${String(i).padStart(2, '0')}@example.test`, passwordHash: 'x', name: `Account ${i}`}, select: {id: true}});
      accounts.push(u.id);
      await booking({appointmentId: past, at: -48, userId: u.id});
      await booking({appointmentId: next, at: 48, userId: u.id});
    }
    const guests = Array.from({length: 30}, (_, i) => `guest${String(i).padStart(2, '0')}@example.test`);
    for (const email of [...guests].reverse()) {
      await booking({appointmentId: past, at: -48, email});
      await booking({appointmentId: next, at: 48, email});
    }
    // A cancelled booking still counts as a booking, never as the next one.
    await booking({appointmentId: next, at: 72, email: guests[0], status: 'CANCELLED'});

    const first = await page(owner);
    expect(first.items).toHaveLength(25);
    expect(first.nextCursor).toBe(first.items.at(-1)!.id);
    const all = await walk(owner);
    expect(all).toHaveLength(60);
    expect(new Set(all.map(r => r.id)).size).toBe(60);
    expect(all.slice(0, 30).map(r => r.id)).toEqual(accounts.map(id => `u${id}`));
    expect(all.slice(30).map(r => r.email)).toEqual(guests);
    const pastAt = new Date(Math.floor(Date.now() / HOUR) * HOUR - 48 * HOUR).toISOString();
    const nextAt = new Date(Math.floor(Date.now() / HOUR) * HOUR + 48 * HOUR).toISOString();
    for (const r of all) {
      expect(r).toMatchObject({name: 'Sam Lee', lastAt: pastAt, nextAt, bookings: r.email === guests[0] ? 3 : 2});
    }
    expect(all[0]).toMatchObject({kind: 'user', email: 'acct00@example.test'});

    // Between pages: an account already listed books again, a new guest sorts before every guest. Nothing repeats.
    const p1 = await page(owner);
    const later = await appointment('Later call', hostId);
    await booking({appointmentId: later, at: 96, userId: accounts[0]!, firstName: 'Late'});
    await booking({appointmentId: later, at: 96, email: 'aaa@example.test'});
    const rest: ContactRow[] = [];
    let cursor = p1.nextCursor;
    while (cursor) {
      const p = await page(owner, `?cursor=${cursor}`);
      rest.push(...p.items);
      cursor = p.nextCursor;
    }
    const ids = [...p1.items, ...rest].map(r => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(61);
    expect(rest.find(r => r.kind === 'guest')!.email).toBe('aaa@example.test');

    // A bad cursor is a 422, never a 500.
    expect((await owner.get('/site-api/contacts?cursor=x1')).status).toBe(422);
  });

  it('addresses and numbers masked without site:booking:emails; the search only matches an address with it', async () => {
    const a = await appointment('Intro call', hostId);
    const maria = await booking({appointmentId: a, at: 24, email: 'maria@example.test', firstName: 'Maria', lastName: 'Lopez', phone: PHONE});
    const zed = await db.user.create({data: {email: 'zed@example.test', passwordHash: 'x', name: 'Zed Account'}, select: {id: true}});
    await booking({appointmentId: a, at: -24, userId: zed.id, firstName: '', lastName: ''});

    const masked = await page(admin);
    expect(masked.items.map(r => [r.kind, r.name, r.email, r.phone])).toEqual([
      ['user', 'Zed Account', 'z•••@example.test', null],
      ['guest', 'Maria Lopez', 'm•••@example.test', '•••• 0000'],
    ]);
    expect(JSON.stringify(masked)).not.toMatch(/maria@|zed@|7946/);
    expect((await page(admin, '?search=mar')).items.map(r => r.name)).toEqual(['Maria Lopez']);
    expect((await page(admin, '?search=maria%20lo')).items.map(r => r.name)).toEqual(['Maria Lopez']);
    expect((await page(admin, '?search=lopez')).items.map(r => r.name)).toEqual(['Maria Lopez']);
    expect((await page(admin, '?search=zed')).items.map(r => r.name)).toEqual(['Zed Account']);
    // An address prefix would spell out a masked address: not without the permission.
    expect((await page(admin, '?search=maria%40')).items).toEqual([]);
    expect((await page(admin, '?search=zed%40')).items).toEqual([]);
    // A wildcard typed in the box is only itself.
    expect((await page(admin, '?search=%25')).items).toEqual([]);
    expect((await page(admin, '?search=_')).items).toEqual([]);

    const detail = await admin.get(`/site-api/contacts/g${maria}`);
    expect(detail.status).toBe(200);
    const d = detail.json as unknown as ContactDetail;
    expect(d.contact).toMatchObject({id: `g${maria}`, email: 'm•••@example.test', phone: '•••• 0000', bookings: 1});
    expect(d.bookings.map(b => [b.id, b.appointment.title, b.hasNote])).toEqual([[maria, 'Intro call', false]]);
    expect(JSON.stringify(d)).not.toMatch(/maria@|7946/);

    // Owners hold every permission: whole addresses and numbers, and the address search.
    const full = await page(owner);
    expect(full.items.map(r => [r.email, r.phone])).toEqual([
      ['zed@example.test', null],
      ['maria@example.test', PHONE],
    ]);
    expect((await page(owner, '?search=MARIA%40ex')).items.map(r => r.name)).toEqual(['Maria Lopez']);
    expect((await page(owner, '?search=zed%40')).items.map(r => r.name)).toEqual(['Zed Account']);
    expect((await owner.get(`/site-api/contacts/u${zed.id}`)).json.contact).toMatchObject({kind: 'user', email: 'zed@example.test', bookings: 1, nextAt: null});
    expect((await owner.get('/site-api/contacts/u999999')).status).toBe(404);
    expect((await owner.get('/site-api/contacts/x1')).status).toBe(404);
  });

  it('_own: only the people of bookings they host or were booked with, counted on those; anyone else is a 404', async () => {
    const mine = await appointment('Host call', hostId);
    const theirs = await appointment('Other call', otherId);
    await booking({appointmentId: mine, at: 24, email: 'a@example.test'});
    const b = await booking({appointmentId: theirs, at: 24, email: 'b@example.test'});
    // A collective booking on the other host's appointment that the host is booked with too.
    const c = await booking({appointmentId: theirs, at: 30, email: 'c@example.test'});
    const start = new Date(Math.floor(Date.now() / HOUR) * HOUR + 30 * HOUR);
    await db.bookingHost.createMany({
      data: [hostId, otherId].map(h => ({bookingId: c, hostId: h, appointmentId: theirs, blockedFrom: start, blockedTo: new Date(start.getTime() + 30 * 60_000), seatKey: BigInt(c)})),
    });
    await booking({appointmentId: mine, at: 40, email: 'd@example.test'});
    await booking({appointmentId: theirs, at: 40, email: 'd@example.test'});

    const counts = (rows: ContactRow[]) => rows.map(r => [r.name && r.email, r.bookings]);
    expect(counts(await walk(host))).toEqual([
      ['a•••@example.test', 1],
      ['c•••@example.test', 1],
      ['d•••@example.test', 1],
    ]);
    expect(counts(await walk(other))).toEqual([
      ['b•••@example.test', 1],
      ['c•••@example.test', 1],
      ['d•••@example.test', 1],
    ]);
    expect(counts(await walk(admin)).map(r => r[1])).toEqual([1, 1, 1, 2]);
    // The other host's guest, by id, by cursor: nothing.
    expect((await host.get(`/site-api/contacts/g${b}`)).status).toBe(404);
    expect((await page(host, `?cursor=g${b}`)).items).toEqual([]);
    // Someone with no booking permission at all.
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.9');
    expect((await member.get('/site-api/contacts')).status).toBe(403);
    expect((await new Browser(app, '198.51.100.1').get('/site-api/contacts')).status).toBe(401);
  });

  it('the host note: a host of the booking or bookings staff write it; never in the invitee’s page, emails or webhooks', async () => {
    const posts: string[] = [];
    webhookDeps.fetch = async (_url, init) => {
      posts.push(String(init.body));
      return new Response('ok', {status: 200});
    };
    const made = await host.post('/site-api/appointments/manage', {
      title: 'Intro call',
      durationMin: 60,
      timezone: 'UTC',
      minNoticeMin: 0,
      status: 'LIVE',
      weeklyHours: allWeek,
      questions: [],
      locations: [{kind: 'PLATFORM_MEETING'}, {kind: 'PHONE_INVITEE'}],
    });
    expect(made.status).toBe(201);
    expect((await owner.post('/site-api/webhooks', {url: 'https://hooks.example.com/in', events: ['booking.created', 'booking.rescheduled']})).status).toBe(201);
    const res = await new Browser(app, '198.51.100.7').post('/site-api/bookings', {
      appointment: 'intro-call',
      start: slot(10),
      timezone: 'UTC',
      firstName: 'Maria',
      lastName: 'Lopez',
      email: 'maria@example.test',
      answers: {},
      location: 1,
      phone: PHONE,
    });
    expect(res.status).toBe(201);
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.9');
    expect((await member.post('/site-api/bookings', {appointment: 'intro-call', start: slot(12), timezone: 'UTC', firstName: 'Mem', lastName: 'Ber', answers: {}, location: 0})).status).toBe(201);
    const [maria, mem] = (await db.booking.findMany({orderBy: {id: 'asc'}, select: {id: true}})).map(r => r.id);

    const NOTE = 'Prefers mornings.\nAsked about the =SUM(A1) <b>plan</b>';
    const saved = await host.request('PUT', `/site-api/bookings/admin/${maria}/note`, {note: `  ${NOTE}\r\n `});
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    expect(saved.json).toEqual({ok: true, hostNote: NOTE});
    expect((await host.request('PUT', `/site-api/bookings/admin/${mem}/note`, {note: 'Member note'})).status).toBe(200);
    const detail = (await host.get(`/site-api/bookings/admin/${maria}`)).json.booking as BookingAdminDetail;
    expect(detail).toMatchObject({hostNote: NOTE, canEditNote: true});
    // Saving the same text again writes nothing and audits nothing.
    expect((await host.request('PUT', `/site-api/bookings/admin/${maria}/note`, {note: NOTE})).status).toBe(200);

    // Another host: not theirs (404). Staff who only read: they see it, may not write it (403). Bookings staff may.
    expect((await other.request('PUT', `/site-api/bookings/admin/${maria}/note`, {note: 'x'})).status).toBe(404);
    expect((await other.get(`/site-api/bookings/admin/${maria}`)).status).toBe(404);
    const readerView = (await reader.get(`/site-api/bookings/admin/${maria}`)).json.booking as BookingAdminDetail;
    expect(readerView).toMatchObject({hostNote: NOTE, canEditNote: false});
    const refused = await reader.request('PUT', `/site-api/bookings/admin/${maria}/note`, {note: 'x'});
    expect([refused.status, refused.json.error]).toEqual([403, 'not_host']);
    expect((await admin.get(`/site-api/bookings/admin/${maria}`)).json.booking).toMatchObject({canEditNote: true});
    // Too long, not text.
    expect((await admin.request('PUT', `/site-api/bookings/admin/${maria}/note`, {note: 'x'.repeat(2001)})).status).toBe(422);
    expect((await admin.request('PUT', `/site-api/bookings/admin/${maria}/note`, {note: 5})).status).toBe(422);
    expect((await admin.request('PUT', `/site-api/bookings/admin/${maria}/note`, {note: 'x'.repeat(2000)})).status).toBe(200);
    expect((await admin.request('PUT', `/site-api/bookings/admin/${maria}/note`, {note: NOTE})).status).toBe(200);

    // The contact's bookings say a note is there; the audit keeps its length, never its words.
    const contacts = await page(host);
    const mariaRow = contacts.items.find(r => r.name === 'Maria Lopez')!;
    expect(((await host.get(`/site-api/contacts/${mariaRow.id}`)).json as unknown as ContactDetail).bookings[0]).toMatchObject({id: maria, hasNote: true});
    const audits = await db.auditEvent.findMany({where: {action: 'booking_note_saved'}, orderBy: {id: 'asc'}, select: {actorUserId: true, targetId: true, meta: true}});
    expect(audits.map(a => [a.actorUserId, a.targetId, (a.meta as {length: number}).length])).toEqual([
      [hostId, String(maria), NOTE.length],
      [hostId, String(mem), 'Member note'.length],
      [await userId('admin@example.test'), String(maria), 2000],
      [await userId('admin@example.test'), String(maria), NOTE.length],
    ]);

    // The invitee's own views, their emails and every webhook: never the note. A reschedule sends more of each.
    const token = [...emails].reverse().find(e => e.to === 'maria@example.test' && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;
    const visitor = new Browser(app, '198.51.100.8');
    const view = await visitor.get(`/site-api/bookings/by-token/${token}`);
    expect(view.status).toBe(200);
    expect((await visitor.post(`/site-api/bookings/by-token/${token}/reschedule`, {start: slot(14)})).status).toBe(200);
    const ics = await app.request(`/site-api/bookings/by-token/${token}/invite.ics`);
    expect(ics.status).toBe(200);
    const mine = await member.get('/site-api/bookings/mine');
    expect(mine.status).toBe(200);
    expect(posts.length).toBeGreaterThanOrEqual(3);
    const seen = [JSON.stringify(view.json), await ics.text(), JSON.stringify(mine.json), ...posts, ...emails.map(e => JSON.stringify(e))];
    for (const text of seen) {
      expect(text).not.toContain('Prefers mornings');
      expect(text).not.toContain('Member note');
    }

    // Blank clears it.
    expect((await host.request('PUT', `/site-api/bookings/admin/${maria}/note`, {note: '   '})).json).toEqual({ok: true, hostNote: null});
    expect((await db.booking.findUniqueOrThrow({where: {id: maria}, select: {hostNote: true}})).hostNote).toBeNull();
  });
});
