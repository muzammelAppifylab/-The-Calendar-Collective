import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import type {CompaniesPage, ContactCard, ContactDetail, ContactsPage, ContactSetup, DealBoard, TodoPage} from '../../src/lib/contacts';
import type {ImportResult} from '../../src/lib/contact-import';
import {app} from '../../src/server/app';
import {purgeContactLeftovers, sendContactReminders} from '../../src/server/contact-reminders';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * What staff keep about their contacts, against a real Postgres: adding and importing people without ever making
 * one twice, own fields, notes, lists, reminders, favourites, companies, deals, booking from a contact, erasing,
 * and who may see and change each of them.
 */

const HOUR = 3_600_000;
const inDays = (n: number) => new Date(Date.now() + n * 24 * HOUR).toISOString();

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

describe.skipIf(!DATABASE_URL)('contacts staff keep (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let host: Browser;
  let other: Browser;
  let reader: Browser;
  let member: Browser;
  let hostId: number;
  let otherId: number;
  let mine: number;
  let theirs: number;

  const appointment = async (title: string, by: number) =>
    (await db.appointment.create({data: {title, slug: title.toLowerCase().replace(/\W+/g, '-'), durationMin: 30, hostId: by, createdBy: by, status: 'LIVE'}, select: {id: true}})).id;
  const booking = async (o: {appointmentId: number; at?: number; email?: string; userId?: number; firstName?: string; lastName?: string; phone?: string}) => {
    const start = new Date(Date.now() + (o.at ?? -48) * HOUR);
    return (
      await db.booking.create({
        data: {
          appointmentId: o.appointmentId,
          startsAt: start,
          endsAt: new Date(start.getTime() + 30 * 60_000),
          email: o.userId ? null : o.email,
          userId: o.userId ?? null,
          firstName: o.firstName ?? 'Sam',
          lastName: o.lastName ?? 'Lee',
          status: 'CONFIRMED',
          ...(o.phone ? {locationKind: 'PHONE_INVITEE', locationValue: o.phone} : {}),
        },
        select: {id: true},
      })
    ).id;
  };
  const list = async (who: Browser, query = '') => {
    const res = await who.get(`/site-api/contacts${query}`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return (res.json as unknown as ContactsPage).items;
  };
  const card = async (who: Browser, id: string) => {
    const res = await who.get(`/site-api/contacts/${id}/card`);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json as unknown as ContactCard;
  };
  const setup = async (who: Browser = owner) => (await who.get('/site-api/contacts/setup')).json as unknown as ContactSetup;
  const make = async (part: string, body: object) => {
    const res = await owner.post(`/site-api/contacts/setup/${part}`, body);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.id as number;
  };
  const code = (res: {status: number; json: Record<string, unknown>}) => [res.status, res.json.error];

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.4');
    other = await signedIn(app, 'other@example.test', undefined, '203.0.113.5');
    reader = await signedIn(app, 'reader@example.test', undefined, '203.0.113.6');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.7');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    const own = ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own'];
    await giveRole('host@example.test', 'host', own);
    await giveRole('other@example.test', 'host', own);
    await giveRole('reader@example.test', 'reader', ['site:booking:read']);
    hostId = await userId('host@example.test');
    otherId = await userId('other@example.test');
    mine = await appointment('Host call', hostId);
    theirs = await appointment('Other call', otherId);
  }, 60_000);

  it('adding somebody: once, whoever is first; only staff of every booking see them; booking later keeps one row and what was saved', async () => {
    const body = {firstName: 'Ana', lastName: 'Lopez', email: ' ANA@example.test ', phone: '+44 20 7946 0000', company: 'Acme'};
    const [a, b] = await Promise.all([admin.post('/site-api/contacts', body), owner.post('/site-api/contacts', body)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const [won, lost] = a.status === 201 ? [a, b] : [b, a];
    expect(lost.json).toMatchObject({error: 'contact_exists', id: won.json.id});
    const id = won.json.id as string;
    expect(id).toMatch(/^c\d+$/);
    expect(await db.contact.count()).toBe(1);

    expect(await list(admin)).toEqual([expect.objectContaining({id, kind: 'saved', name: 'Ana Lopez', email: 'a•••@example.test', phone: '•••• 0000', company: 'Acme', bookings: 0, lastAt: null, nextAt: null, favourite: false, lists: []})]);
    expect(await list(reader)).toHaveLength(1);
    expect((await admin.get(`/site-api/contacts/${id}`)).json).toMatchObject({contact: {id}, bookings: [], nextCursor: null});
    // A host who only sees their own bookings' people: she doesn't exist.
    expect(await list(host)).toEqual([]);
    for (const res of [await host.get(`/site-api/contacts/${id}`), await host.get(`/site-api/contacts/${id}/card`), await host.post(`/site-api/contacts/${id}/notes`, {body: 'x'}), await host.request('PUT', `/site-api/contacts/${id}/favourite`, {on: true})]) expect(res.status).toBe(404);
    expect(code(await host.post('/site-api/contacts', {...body, email: 'new@example.test'}))).toEqual([403, 'forbidden']);
    expect((await reader.post('/site-api/contacts', body)).status).toBe(403);
    expect((await member.get('/site-api/contacts/setup')).status).toBe(403);
    expect((await new Browser(app, '198.51.100.1').post('/site-api/contacts', body)).status).toBe(401);
    expect((await admin.post('/site-api/contacts', {firstName: '', email: 'm•••@example.test'})).json.fields).toEqual({firstName: expect.any(String), email: expect.any(String)});

    // She books as a guest, then with an account: one person, with her card.
    const g = await booking({appointmentId: mine, email: 'ana@example.test', firstName: 'Anna'});
    expect((await list(admin)).map(c => [c.id, c.name, c.company])).toEqual([[`g${g}`, 'Ana Lopez', 'Acme']]);
    expect((await admin.get(`/site-api/contacts/${id}`)).json).toMatchObject({contact: {id: `g${g}`, bookings: 1}});
    expect((await list(host)).map(c => c.name)).toEqual(['Ana Lopez']);
    expect((await host.get(`/site-api/contacts/${id}`)).status).toBe(200);
    expect((await other.get(`/site-api/contacts/${id}`)).status).toBe(404);
    const {id: account} = await db.user.create({data: {email: 'ana@example.test', passwordHash: 'x', name: 'Ana L'}, select: {id: true}});
    await booking({appointmentId: theirs, userId: account});
    expect((await card(other, `u${account}`)).company).toBe('Acme');
    expect(code(await admin.post('/site-api/contacts', body))).toEqual([409, 'contact_exists']);
    expect(await db.contact.count()).toBe(1);
  });

  it('pages of people who haven’t booked follow the others, none skipped or twice; the search and the filters reach all three', async () => {
    for (let i = 0; i < 20; i++) await booking({appointmentId: mine, email: `g${String(i).padStart(2, '0')}@example.test`});
    await db.contact.createMany({data: Array.from({length: 40}, (_, i) => ({email: `z${i}@example.test`, firstName: `Zed${i}`, company: i % 2 ? 'Acme' : null, source: 'import'}))});
    // Known by address and booked: only among those who booked.
    await db.contact.create({data: {email: 'g03@example.test', company: 'ACME', source: 'manual'}});
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const p = (await owner.get(`/site-api/contacts${cursor ? `?cursor=${cursor}` : ''}`)).json as unknown as ContactsPage;
      seen.push(...p.items.map(c => c.email!));
      cursor = p.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(60);
    expect(new Set(seen).size).toBe(60);
    expect(seen[20]).toBe('z0@example.test');
    expect((await list(owner, '?company=acme')).map(c => c.email)).toEqual(['g03@example.test', ...Array.from({length: 20}, (_, i) => `z${i * 2 + 1}@example.test`)]);
    expect((await list(owner, '?search=zed39')).map(c => c.name)).toEqual(['Zed39']);
    expect(await list(owner, '?search=acme')).toHaveLength(21);
    expect((await list(owner, '?search=z39%40')).map(c => c.name)).toEqual(['Zed39']);
    // A masked address isn't spelled out by searching.
    expect(await list(admin, '?search=z39%40')).toEqual([]);
    const companies = async (who: Browser) => ((await who.get('/site-api/contacts/companies')).json as unknown as CompaniesPage).items;
    expect((await companies(admin)).map(c => [c.name.toLowerCase(), c.people])).toEqual([['acme', 21]]);
    expect((await companies(host)).map(c => c.people)).toEqual([1]);
    expect(await companies(other)).toEqual([]);
    expect((await owner.get('/site-api/contacts?list=x')).status).toBe(422);
  });

  it('own fields: the owner’s to define; staff fill them in; only what is sent changes', async () => {
    expect((await admin.post('/site-api/contacts/setup/fields', {name: 'Seats', kind: 'number'})).status).toBe(201);
    expect((await host.post('/site-api/contacts/setup/fields', {name: 'X', kind: 'text'})).status).toBe(403);
    expect((await owner.post('/site-api/contacts/setup/fields', {name: 'seats', kind: 'text'})).json.fields).toHaveProperty('name');
    expect((await owner.post('/site-api/contacts/setup/fields', {name: 'Plan', kind: 'choice', options: [' ']})).json.fields).toHaveProperty('options');
    const plan = await make('fields', {name: 'Plan', kind: 'choice', options: ['Gold', 'gold', 'Silver']});
    const {fields} = await setup(host);
    expect(fields.map(f => [f.name, f.kind, f.options])).toEqual([['Seats', 'number', []], ['Plan', 'choice', ['Gold', 'Silver']]]);
    const seats = fields[0]!.id;

    const g = await booking({appointmentId: mine, email: 'maria@example.test', firstName: 'Maria', phone: '+442079460000'});
    const patch = (who: Browser, body: object) => who.request('PATCH', `/site-api/contacts/g${g}/card`, body);
    expect((await patch(host, {values: {[seats]: 'many', [plan]: 'Bronze'}})).json.fields).toEqual({[`values.${seats}`]: expect.any(String), [`values.${plan}`]: expect.any(String)});
    expect(await db.contact.count()).toBe(0);
    expect((await patch(host, {values: {[seats]: '12', [plan]: 'silver', 999: 'gone'}, company: ' Acme  Ltd '})).status).toBe(200);
    // Two people at once, on different details: both stay.
    const both = await Promise.all([patch(host, {values: {[seats]: '14'}}), patch(admin, {firstName: 'Mary', phone: '+44 20 7946 1111'})]);
    expect(both.map(r => r.status)).toEqual([200, 200]);
    expect(await card(host, `g${g}`)).toMatchObject({firstName: 'Mary', company: 'Acme Ltd', phone: '•••• 1111', values: {[seats]: '14', [plan]: 'Silver'}, canEdit: true});
    expect((await card(owner, `g${g}`)).phone).toBe('+442079461111');
    // Emptied: the booking's name shows again.
    expect((await patch(host, {firstName: '', values: {[plan]: ''}})).status).toBe(200);
    expect((await list(host))[0]).toMatchObject({name: 'Maria Lee', phone: '•••• 1111'});
    expect((await card(host, `g${g}`)).values).toEqual({[seats]: '14'});

    expect((await patch(other, {company: 'x'})).status).toBe(404);
    expect((await patch(reader, {company: 'x'})).status).toBe(403);
    expect(await card(reader, `g${g}`)).toMatchObject({canEdit: false, company: 'Acme Ltd'});
    // A renamed choice; the field gone with its answers.
    expect((await owner.request('PATCH', `/site-api/contacts/setup/fields/${plan}`, {name: 'Level', options: ['Bronze']})).status).toBe(200);
    expect((await owner.request('DELETE', `/site-api/contacts/setup/fields/${seats}`)).status).toBe(200);
    expect(await db.contactValue.count()).toBe(0);
    expect((await owner.request('DELETE', '/site-api/contacts/setup/fields/9999')).status).toBe(404);
    // The audit says what changed, never the words.
    const audits = await db.auditEvent.findMany({where: {action: 'contact_edited'}, select: {meta: true}});
    expect(JSON.stringify(audits)).not.toMatch(/Mary|Acme|7946/);
    expect((await setup()).fields.map(f => f.name)).toEqual(['Level']);
  });

  it('limits of the setup hold for many at once; the order is saved whole or not at all', async () => {
    const made = await Promise.all(Array.from({length: 16}, (_, i) => owner.post('/site-api/contacts/setup/fields', {name: `F${i}`, kind: 'text'})));
    expect(made.filter(r => r.status === 201)).toHaveLength(12);
    expect(made.filter(r => r.status === 409)).toHaveLength(4);
    const ids = (await setup()).fields.map(f => f.id);
    const back = [...ids].reverse();
    expect((await owner.post('/site-api/contacts/setup/fields/order', {ids: back})).status).toBe(200);
    expect((await setup()).fields.map(f => f.id)).toEqual(back);
    expect(code(await owner.post('/site-api/contacts/setup/fields/order', {ids: ids.slice(1)}))).toEqual([409, 'changed']);
    expect((await setup()).fields.map(f => f.id)).toEqual(back);
    expect((await owner.post('/site-api/contacts/setup/nothing', {name: 'x'})).status).toBe(404);
  });

  it('notes, lists and favourites: shared by those who see the person, a favourite each one’s own', async () => {
    const g = `g${await booking({appointmentId: mine, email: 'maria@example.test', firstName: 'Maria'})}`;
    // Two first notes at once: one row for her.
    const two = await Promise.all([host.post(`/site-api/contacts/${g}/notes`, {body: ' Likes\r\nmornings '}), admin.post(`/site-api/contacts/${g}/notes`, {body: 'From the office'})]);
    expect(two.map(r => r.status)).toEqual([201, 201]);
    expect(await db.contact.count()).toBe(1);
    const notes = (await card(host, g)).notes.items;
    expect(notes.map(n => n.body).sort()).toEqual(['From the office', 'Likes\nmornings']);
    const [hosts, office] = [notes.find(n => n.body.startsWith('Likes'))!, notes.find(n => n.body.startsWith('From'))!];
    expect([hosts.canDelete, office.canDelete]).toEqual([true, false]);
    expect((await host.request('DELETE', `/site-api/contacts/${g}/notes/${office.id}`)).status).toBe(404);
    expect((await other.request('DELETE', `/site-api/contacts/${g}/notes/${hosts.id}`)).status).toBe(404);
    expect((await admin.request('DELETE', `/site-api/contacts/${g}/notes/${hosts.id}`)).status).toBe(200);
    expect((await host.post(`/site-api/contacts/${g}/notes`, {body: '  '})).status).toBe(422);
    expect((await host.post(`/site-api/contacts/${g}/notes`, {body: 'x'.repeat(2001)})).status).toBe(422);
    expect((await reader.post(`/site-api/contacts/${g}/notes`, {body: 'x'})).status).toBe(403);
    // A long history comes a page at a time.
    await db.contactNote.createMany({data: Array.from({length: 45}, (_, i) => ({contactId: 1, authorId: hostId, body: `n${i}`}))});
    const bodies: string[] = [];
    let cursor: string | null = null;
    do {
      const p = (await host.get(`/site-api/contacts/${g}/notes${cursor ? `?cursor=${cursor}` : ''}`)).json as unknown as ContactCard['notes'];
      bodies.push(...p.items.map(n => n.body));
      cursor = p.nextCursor;
    } while (cursor);
    expect(new Set(bodies).size).toBe(46);
    expect((await other.get(`/site-api/contacts/${g}/notes`)).status).toBe(404);

    const vip = await make('lists', {name: 'VIP'});
    const put = (who: Browser, on: boolean, id = vip) => who.request('PUT', `/site-api/contacts/${g}/lists/${id}`, {on});
    expect((await put(host, true)).status).toBe(200);
    expect((await put(host, true)).status).toBe(200);
    expect((await put(other, true)).status).toBe(404);
    expect((await put(reader, true)).status).toBe(403);
    expect((await put(host, true, 999)).status).toBe(404);
    expect((await list(admin, `?list=${vip}`)).map(c => [c.id, c.lists])).toEqual([[g, [vip]]]);
    expect(await list(other, `?list=${vip}`)).toEqual([]);

    expect((await host.request('PUT', `/site-api/contacts/${g}/favourite`, {on: true})).status).toBe(200);
    expect((await reader.request('PUT', `/site-api/contacts/${g}/favourite`, {on: true})).status).toBe(200);
    expect((await list(host, '?favourites=1')).map(c => c.favourite)).toEqual([true]);
    expect(await list(admin, '?favourites=1')).toEqual([]);
    expect((await list(admin))[0]!.favourite).toBe(false);
    expect((await host.request('PUT', `/site-api/contacts/${g}/favourite`, {on: false})).status).toBe(200);
    expect(await list(host, '?favourites=1')).toEqual([]);
    expect((await put(host, false)).status).toBe(200);

    // Several at once: who the viewer may not change is left out, whoever is on it already isn't counted.
    const many = (who: Browser, ids: unknown, id = vip) => who.post(`/site-api/contacts/lists/${id}`, {ids});
    const saved = `c${(await db.contact.create({data: {email: 'nobody-booked@example.test', source: 'manual'}, select: {id: true}})).id}`;
    expect((await many(other, [g, saved])).json).toEqual({changed: 0});
    expect((await many(host, [g, saved, g])).json).toEqual({changed: 1});
    expect((await many(admin, [g, saved])).json).toEqual({changed: 1});
    // And off it again, under the same rules.
    const off = (who: Browser, ids: string[]) => who.post(`/site-api/contacts/lists/${vip}`, {ids, on: false});
    expect((await off(other, [g, saved])).json).toEqual({changed: 0});
    expect((await off(host, [g, saved])).json).toEqual({changed: 1});
    expect((await off(reader, [g])).status).toBe(403);
    expect((await list(admin, `?list=${vip}`)).map(c => c.id)).toEqual([saved]);
    expect((await admin.post(`/site-api/contacts/lists/${vip}`, {ids: [g], on: 'no'})).status).toBe(422);
    expect((await many(reader, [g])).status).toBe(403);
    expect((await many(admin, [g], 999)).status).toBe(404);
    for (const wrong of [[], ['x1'], 'g1', Array.from({length: 51}, (_, i) => `c${i + 1}`)]) expect((await many(admin, wrong)).status, JSON.stringify(wrong)).toBe(422);
    expect((await owner.request('DELETE', `/site-api/contacts/setup/lists/${vip}`)).status).toBe(200);
  });

  it('reminders: one’s own, soonest first, done or deleted; emailed once to their own address, only when asked', async () => {
    const g = `g${await booking({appointmentId: mine, email: 'maria@example.test', firstName: 'Maria'})}`;
    const remind = (who: Browser, body: object) => who.post(`/site-api/contacts/${g}/reminders`, body);
    expect((await setup(host)).has).toEqual({companies: false, reminders: false});
    expect((await remind(host, {body: 'Call back', dueAt: inDays(3)})).status).toBe(201);
    expect((await setup(host)).has.reminders).toBe(true);
    expect((await setup(admin)).has.reminders).toBe(false);
    const soon = await remind(host, {body: 'Send the <b>offer</b>', dueAt: inDays(1), byEmail: true});
    expect(soon.status).toBe(201);
    expect((await remind(admin, {body: 'Mine', dueAt: inDays(2)})).status).toBe(201);
    expect((await remind(host, {body: '', dueAt: inDays(-1)})).json.fields).toEqual({body: expect.any(String), dueAt: expect.any(String)});
    expect((await remind(other, {body: 'x', dueAt: inDays(1)})).status).toBe(404);
    const todo = async (who: Browser) => (await who.get('/site-api/contacts/reminders')).json as unknown as TodoPage;
    expect((await todo(host)).items.map(r => [r.body, r.contact?.name])).toEqual([['Send the <b>offer</b>', 'Maria Lee'], ['Call back', 'Maria Lee']]);
    expect((await todo(admin)).items).toHaveLength(1);
    expect((await card(host, g)).reminders).toHaveLength(2);
    expect((await admin.request('PATCH', `/site-api/contacts/reminders/${soon.json.id}`, {done: true})).status).toBe(404);
    expect((await admin.request('DELETE', `/site-api/contacts/reminders/${soon.json.id}`)).status).toBe(404);

    // Not due yet; due; and a second run (or two at once) sends nothing more.
    expect(await sendContactReminders(db)).toBe(0);
    await db.contactReminder.updateMany({data: {dueAt: new Date(Date.now() - HOUR)}});
    emails.length = 0;
    await Promise.all([sendContactReminders(db), sendContactReminders(db)]);
    expect(await sendContactReminders(db)).toBe(0);
    const sent = emails.filter(e => JSON.stringify(e).includes('offer'));
    expect(new Set(sent.map(e => e.to))).toEqual(new Set(['host@example.test']));
    expect(new Set(sent.map(e => (e as {key?: string}).key)).size).toBe(1);
    expect(JSON.stringify(sent)).not.toMatch(/maria@|Maria/);

    expect((await host.request('PATCH', `/site-api/contacts/reminders/${soon.json.id}`, {done: true})).status).toBe(200);
    expect((await todo(host)).items.map(r => r.body)).toEqual(['Call back']);
    // A person they can no longer see: the reminder stays theirs, the name goes.
    await db.appointment.update({where: {id: mine}, data: {hostId: otherId}});
    expect((await todo(host)).items).toEqual([expect.objectContaining({body: 'Call back', contact: null})]);
    // An account that is gone takes its own with it.
    await db.$executeRaw`UPDATE "contact_reminders" SET "user_id" = 999999 WHERE "user_id" = ${hostId}`;
    await purgeContactLeftovers(db);
    expect(await db.contactReminder.count()).toBe(1);
  });

  const HEADER = ['Name', 'Email', 'Phone', 'Company', 'Seats', 'Shoe size'];
  const part = (...rows: string[][]) => ({header: HEADER, rows: rows.map((cells, i) => ({line: i + 2, cells}))});

  it('import: says first what it will do, then does it; again changes nothing; nobody twice; no consent anywhere', async () => {
    const seats = await make('fields', {name: 'Seats', kind: 'number'});
    const vip = await make('lists', {name: 'VIP'});
    await booking({appointmentId: mine, email: 'booked@example.test', firstName: 'Bo'});
    expect((await admin.post('/site-api/contacts', {firstName: 'Old', lastName: 'Name', email: 'old@example.test', company: 'Keep'})).status).toBe(201);
    const file = {...part(['New One', 'new@example.test', '+44 20 7946 0000', '=Acme', '3', '44'], ['Bob', 'booked@example.test', '', 'Bco', '', ''], ['Older', 'old@example.test', '', '', '5', ''], ['', 'bad', '', '', '', ''], ['X', 'x@example.test', '', '', 'many', '']), listId: vip};
    const check = await admin.post('/site-api/contacts/import/check', file);
    expect(check.status, JSON.stringify(check.json)).toBe(200);
    const plan = check.json as unknown as ImportResult;
    expect(plan).toMatchObject({added: 1, updated: 2, same: 0, unused: ['Shoe size']});
    expect(plan.skipped.map(s => s.line)).toEqual([5, 6]);
    expect(await db.contact.count()).toBe(1);

    // The same file twice at the same moment: everybody once.
    const runs = await Promise.all([admin.post('/site-api/contacts/import', file), admin.post('/site-api/contacts/import', file)]);
    expect(runs.map(r => r.status)).toEqual([200, 200]);
    expect(runs.map(r => r.json.added).sort()).toEqual([0, 1]);
    expect((await admin.post('/site-api/contacts/import', file)).json).toMatchObject({added: 0, updated: 0, same: 3});
    expect(await db.contact.count()).toBe(3);
    const rows = await list(owner);
    expect(rows.map(c => [c.kind, c.name, c.email, c.company, c.lists])).toEqual([
      ['guest', 'Bob', 'booked@example.test', 'Bco', [vip]],
      ['saved', 'Older Name', 'old@example.test', 'Keep', [vip]],
      ['saved', 'New One', 'new@example.test', '=Acme', [vip]],
    ].sort((a, b) => rows.findIndex(r => r.email === a[2]) - rows.findIndex(r => r.email === b[2])));
    expect((await card(owner, rows.find(r => r.email === 'old@example.test')!.id)).values).toEqual({[seats]: '5'});
    const [{columns}] = await db.$queryRaw<{columns: string}[]>`SELECT string_agg("column_name", ',') AS columns FROM information_schema.columns WHERE "table_name" = 'contacts'`;
    expect(columns).not.toMatch(/consent|marketing|subscrib/);

    // Who may: staff of every booking, nobody else.
    for (const path of ['/site-api/contacts/import/check', '/site-api/contacts/import']) {
      expect((await host.post(path, file)).status).toBe(403);
      expect((await reader.post(path, file)).status).toBe(403);
      expect((await new Browser(app, '198.51.100.1').post(path, file)).status).toBe(401);
      expect((await admin.post(path, {...file, listId: 999})).status).toBe(404);
      expect((await admin.post(path, {header: ['Name'], rows: [{line: 2, cells: ['x']}]})).status).toBe(422);
      expect((await admin.post(path, {header: HEADER, rows: [{line: 2, cells: 'x'}]})).status).toBe(422);
      expect((await admin.post(path, {header: HEADER, rows: Array.from({length: 201}, (_, i) => ({line: i, cells: []}))})).status).toBe(422);
    }
    const audits = await db.auditEvent.findMany({where: {action: 'contacts_imported'}, select: {meta: true}});
    expect(JSON.stringify(audits)).not.toMatch(/@|Acme/);
  });

  it('an import, somebody adding and a first note at the same moment, for the same people: one row each', async () => {
    const accounts: number[] = [];
    for (let i = 0; i < 5; i++) {
      accounts.push((await db.user.create({data: {email: `p${i}@example.test`, passwordHash: 'x', name: `P${i}`}, select: {id: true}})).id);
      await booking({appointmentId: mine, userId: accounts[i]!});
    }
    const file = part(...Array.from({length: 10}, (_, i) => [`P ${i}`, `p${i}@example.test`, '', 'Co', '', '']));
    const all = await Promise.all([
      admin.post('/site-api/contacts/import', file),
      ...accounts.map(id => host.post(`/site-api/contacts/u${id}/notes`, {body: 'Hello'})),
      ...[6, 7].map(i => owner.post('/site-api/contacts', {firstName: 'P', email: `p${i}@example.test`})),
      booking({appointmentId: mine, email: 'p8@example.test'}),
    ]);
    expect(all.filter(r => typeof r === 'object' && ![200, 201, 409].includes(r.status))).toEqual([]);
    expect(await db.contact.count()).toBe(10);
    const rows = await list(owner);
    expect(rows).toHaveLength(10);
    expect(rows.every(c => c.company === 'Co')).toBe(true);
    // An account's address is never copied beside its id: only a row the import made first, then tied to the account, has both.
    expect(await db.contact.count({where: {source: 'booking', userId: {not: null}, email: {not: null}}})).toBe(0);
  });

  it('deals: nothing of them until the owner turns them on; seen and changed as the contact is; two people at once', async () => {
    const g = `g${await booking({appointmentId: mine, email: 'maria@example.test', firstName: 'Maria'})}`;
    expect((await setup()).deals).toEqual({on: false, stages: []});
    for (const res of [await owner.get('/site-api/contacts/deals'), await owner.get('/site-api/contacts/deals/choices'), await owner.post(`/site-api/contacts/${g}/deals`, {title: 'x'})]) expect(res.status).toBe(404);
    expect((await host.request('PUT', '/site-api/contacts/setup/deals', {on: true})).status).toBe(403);
    const [one] = await Promise.all([owner.request('PUT', '/site-api/contacts/setup/deals', {on: true}), owner.request('PUT', '/site-api/contacts/setup/deals', {on: true})]);
    expect(one!.status).toBe(200);
    const stages = (await setup(host)).deals.stages;
    expect(stages.map(s => s.name)).toEqual(['New', 'Talking', 'Offer sent', 'Won', 'Lost']);
    expect(JSON.stringify((await new Browser(app, '198.51.100.1').get('/site-api/booking-settings')).json)).not.toMatch(/deal/i);

    const add = (who: Browser, body: object) => who.post(`/site-api/contacts/${g}/deals`, body);
    const made = await add(host, {title: 'Website', amountMinor: 140050, currency: 'usd', expectedOn: '2027-01-31', ownerId: hostId});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const id = made.json.id as number;
    expect((await add(host, {title: 'Second', stageId: stages[1]!.id})).status).toBe(201);
    expect((await add(host, {title: '', amountMinor: -1, currency: 'dollars', expectedOn: '2027-02-31'})).json.fields).toEqual({title: expect.any(String), amount: expect.any(String), currency: expect.any(String), expectedOn: expect.any(String)});
    expect((await add(host, {title: 'x', ownerId: await userId('member@example.test')})).json.fields).toHaveProperty('ownerId');
    expect((await add(host, {title: 'x', stageId: 9999})).json.fields).toHaveProperty('stageId');
    expect((await add(other, {title: 'x'})).status).toBe(404);
    expect((await add(reader, {title: 'x'})).status).toBe(403);

    const board = async (who: Browser, q = '') => ((await who.get(`/site-api/contacts/deals${q}`)).json as unknown as DealBoard).stages;
    expect((await board(host)).map(s => [s.count, s.items.map(d => d.title), s.totals])).toEqual([[1, ['Website'], [{currency: 'USD', amountMinor: 140050}]], [1, ['Second'], []], [0, [], []], [0, [], []], [0, [], []]]);
    expect((await board(host))[0]!.items[0]).toMatchObject({expectedOn: '2027-01-31', owner: {id: hostId}, version: 1, contact: {name: 'Maria Lee'}});
    expect((await board(other)).every(s => s.count === 0 && !s.items.length)).toBe(true);
    expect((await board(host, '?mine=1')).map(s => s.count)).toEqual([1, 0, 0, 0, 0]);
    expect((await card(host, g)).deals.map(d => d.title)).toEqual(['Second', 'Website']);

    const patch = (who: Browser, body: object) => who.request('PATCH', `/site-api/contacts/deals/${id}`, body);
    const moves = await Promise.all([patch(host, {version: 1, stageId: stages[2]!.id}), patch(admin, {version: 1, stageId: stages[3]!.id})]);
    expect(moves.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await patch(other, {version: 2, title: 'x'})).status).toBe(404);
    expect((await other.request('DELETE', `/site-api/contacts/deals/${id}`)).status).toBe(404);
    expect((await patch(host, {version: 2, amountMinor: null, expectedOn: null, ownerId: null, title: 'Site'})).status).toBe(200);
    expect(await db.deal.findUniqueOrThrow({where: {id}})).toMatchObject({title: 'Site', amountMinor: null, currency: null, expectedOn: null, ownerId: null, version: 3});

    // A stage with deals needs a new place for them; the last one stays.
    const at = (await db.deal.findUniqueOrThrow({where: {id}, select: {stageId: true}})).stageId;
    const remove = (stage: number, q = '') => owner.request('DELETE', `/site-api/contacts/setup/stages/${stage}${q}`);
    expect(code(await remove(at))).toEqual([409, 'stage_has_deals']);
    expect((await remove(at, `?moveTo=${at}`)).status).toBe(422);
    // Meanwhile somebody puts a deal in it: moved along, or told the stage is gone; never lost.
    const [gone, late] = await Promise.all([remove(at, `?moveTo=${stages[0]!.id}`), add(host, {title: 'Late', stageId: at})]);
    expect(gone.status).toBe(200);
    expect([201, 422]).toContain(late.status);
    expect(await db.deal.count()).toBe(late.status === 201 ? 3 : 2);
    expect(await db.deal.count({where: {stageId: at}})).toBe(0);
    for (const s of (await setup()).deals.stages.slice(1)) expect((await remove(s.id, `?moveTo=${stages[0]!.id}`)).status).toBe(200);
    expect(code(await remove(stages[0]!.id))).toEqual([409, 'last_stage']);

    // Many in one stage: a page, then more.
    await db.deal.createMany({data: Array.from({length: 45}, (_, i) => ({contactId: 1, stageId: stages[0]!.id, title: `D${i}`, createdById: hostId}))});
    const [first] = await board(host);
    expect(first!.items).toHaveLength(20);
    const more = (await host.get(`/site-api/contacts/deals?stage=${stages[0]!.id}&cursor=${first!.nextCursor}`)).json as {items: {id: number}[]; nextCursor: string};
    expect(more.items).toHaveLength(20);
    expect(more.items[0]!.id).toBeLessThan(first!.items.at(-1)!.id);
    expect(code(await add(host, {title: 'One too many', stageId: 9999}))[0]).toBe(422);

    expect((await host.request('DELETE', `/site-api/contacts/deals/${id}`)).status).toBe(200);
    // Off again: hidden, kept.
    expect((await owner.request('PUT', '/site-api/contacts/setup/deals', {on: false})).status).toBe(200);
    expect((await card(host, g)).deals).toEqual([]);
    expect((await host.get('/site-api/contacts/deals')).status).toBe(404);
    expect(await db.deal.count()).toBeGreaterThan(40);
  });

  it('booking from a contact: the address and number come from it without being shown, only for people one may book for', async () => {
    const PHONE = '+442079460000';
    const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
    const service = await host.post('/site-api/appointments/manage', {title: 'Intro', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: allWeek, questions: [], locations: [{kind: 'PHONE_INVITEE'}]});
    expect(service.status).toBe(201);
    const appointmentId = (service.json.appointment as {id: number}).id;
    const g = await booking({appointmentId: mine, email: 'maria@example.test', firstName: 'Maria', phone: PHONE});
    const hidden = await booking({appointmentId: theirs, email: 'secret@example.test'});
    const day = addDays(new Date().toISOString().slice(0, 10), 2);
    const book = (hour: number, contact: object, extra: object = {}) =>
      host.request('POST', '/site-api/bookings/admin', {appointmentId, start: `${day}T${hour}:00:00.000Z`, timezone: 'UTC', firstName: 'Maria', location: 0, contact, ...extra}, {'idempotency-key': crypto.randomUUID()});
    const made = await book(10, {id: `g${g}`, email: true, phone: true});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(JSON.stringify(made.json)).not.toMatch(/maria@|7946/);
    expect(await db.booking.findUniqueOrThrow({where: {id: made.json.id as number}, select: {email: true, locationValue: true}})).toEqual({email: 'maria@example.test', locationValue: PHONE});
    expect((await book(12, {id: `g${hidden}`, email: true, phone: true})).status).toBe(404);
    // Not asked for: a service that calls the client still needs the number.
    expect((await book(13, {id: `g${g}`, email: true, phone: false})).status).toBe(422);
    // Typed by hand wins.
    const typed = await book(14, {id: `g${g}`, email: true, phone: true}, {email: 'new@example.test'});
    expect(typed.status, JSON.stringify(typed.json)).toBe(201);
    expect((await db.booking.findUniqueOrThrow({where: {id: typed.json.id as number}, select: {email: true}})).email).toBe('new@example.test');
  });

  it('erasing a client takes everything staff kept about them, booked or not, and nobody else’s', async () => {
    await owner.request('PUT', '/site-api/contacts/setup/deals', {on: true});
    const field = await make('fields', {name: 'Seats', kind: 'number'});
    const vip = await make('lists', {name: 'VIP'});
    const fill = async (id: string) => {
      const done = [
        await owner.request('PATCH', `/site-api/contacts/${id}/card`, {company: 'Acme', values: {[field]: '1'}}),
        await owner.post(`/site-api/contacts/${id}/notes`, {body: 'Note'}),
        await owner.request('PUT', `/site-api/contacts/${id}/lists/${vip}`, {on: true}),
        await owner.request('PUT', `/site-api/contacts/${id}/favourite`, {on: true}),
        await owner.post(`/site-api/contacts/${id}/reminders`, {body: 'Call', dueAt: inDays(1)}),
        await owner.post(`/site-api/contacts/${id}/deals`, {title: 'Deal'}),
      ];
      expect(done.map(r => r.status)).toEqual([200, 201, 200, 200, 201, 201]);
    };
    const left = async () => [await db.contact.count(), await db.contactValue.count(), await db.contactNote.count(), await db.contactListMember.count(), await db.contactFavourite.count(), await db.contactReminder.count(), await db.deal.count()];
    const g = `g${await booking({appointmentId: mine, email: 'maria@example.test'})}`;
    const saved = (await owner.post('/site-api/contacts', {firstName: 'Ana', email: 'ana@example.test'})).json.id as string;
    const {id: account} = await db.user.create({data: {email: 'zed@example.test', passwordHash: 'x', name: 'Zed'}, select: {id: true}});
    // Kept by address first; then they book with an account.
    const zed = (await owner.post('/site-api/contacts', {firstName: 'Zed', email: 'zed@example.test'})).json.id as string;
    await booking({appointmentId: mine, userId: account});
    const stays = `g${await booking({appointmentId: mine, email: 'stays@example.test'})}`;
    for (const id of [g, saved, zed, stays]) await fill(id);
    expect(await left()).toEqual([4, 4, 4, 4, 4, 4, 4]);

    const erase = (who: Browser, id: string) => who.post(`/site-api/contacts/${id}/erase`, {});
    expect((await erase(host, g)).status).toBe(403);
    expect((await erase(admin, g)).json).toMatchObject({ok: true, bookings: 1});
    expect((await erase(admin, saved)).json).toMatchObject({ok: true, bookings: 0});
    expect((await erase(admin, saved)).status).toBe(404);
    expect((await erase(admin, `u${account}`)).json).toMatchObject({bookings: 1});
    expect(await left()).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect((await list(owner)).map(c => c.id)).toEqual([stays]);

    // Somebody writes a first note in the same moment: before it (gone too) or after it (nobody there).
    const late = `g${await booking({appointmentId: mine, email: 'late@example.test'})}`;
    const [erased, note] = await Promise.all([erase(admin, late), owner.post(`/site-api/contacts/${late}/notes`, {body: 'Too late'})]);
    expect(erased.status).toBe(200);
    expect([201, 404]).toContain(note.status);
    expect(await db.contact.count({where: {email: 'late@example.test'}})).toBe(0);

    // Kept by address, booked since: her handle from before still erases it all, and an upcoming booking still stops it.
    const ben = (await owner.post('/site-api/contacts', {firstName: 'Ben', email: 'ben@example.test'})).json.id as string;
    const next = await booking({appointmentId: mine, email: 'ben@example.test', at: 48});
    expect(code(await erase(admin, ben))).toEqual([409, 'has_upcoming']);
    await db.booking.update({where: {id: next}, data: {status: 'CANCELLED'}});
    expect((await erase(admin, ben)).json).toMatchObject({bookings: 1});
    expect(await db.contact.count()).toBe(1);
  });

  it('what was saved follows a corrected address, and an account that changes its own; an erase then finds it all', async () => {
    const typo = await booking({appointmentId: mine, at: 48, email: 'ana@typo.test', firstName: 'Ana'});
    expect((await admin.post(`/site-api/contacts/g${typo}/notes`, {body: 'Prefers mornings'})).status).toBe(201);
    expect((await admin.request('PUT', `/site-api/bookings/admin/${typo}/email`, {email: 'ana@right.test'})).status).toBe(200);
    expect((await card(admin, `g${typo}`)).notes.items.map(n => n.body)).toEqual(['Prefers mornings']);
    expect(await db.contact.findMany({select: {email: true}})).toEqual([{email: 'ana@right.test'}]);

    // Somebody else still books with the old address: what is saved stays with it.
    const shared = await booking({appointmentId: mine, at: 72, email: 'desk@acme.test'});
    await booking({appointmentId: theirs, at: 72, email: 'desk@acme.test'});
    expect((await admin.post(`/site-api/contacts/g${shared}/notes`, {body: 'Front desk'})).status).toBe(201);
    expect((await admin.request('PUT', `/site-api/bookings/admin/${shared}/email`, {email: 'new@acme.test'})).status).toBe(200);
    expect(await db.contact.count({where: {email: 'desk@acme.test'}})).toBe(1);

    // Imported by address, then an account with it, which changes its address.
    await db.contact.create({data: {email: 'member@example.test', phone: '+442079460000', source: 'import'}});
    const account = await userId('member@example.test');
    await purgeContactLeftovers(db);
    await booking({appointmentId: mine, userId: account});
    await db.user.update({where: {id: account}, data: {email: 'moved@example.test'}});
    expect((await card(owner, `u${account}`)).phone).toBe('+442079460000');
    expect((await owner.post(`/site-api/contacts/u${account}/erase`, {})).status).toBe(200);
    expect(await db.contact.count({where: {OR: [{userId: account}, {email: 'member@example.test'}]}})).toBe(0);
  });

  it('erasing a guest takes the bookings of the account with that address too, and waits for them', async () => {
    const account = await userId('member@example.test');
    const guest = await booking({appointmentId: mine, email: 'member@example.test'});
    const signed = await booking({appointmentId: theirs, at: 24, userId: account, firstName: 'Mem'});
    expect((await owner.post(`/site-api/contacts/g${guest}/erase`, {})).status).toBe(409);
    await db.booking.update({where: {id: signed}, data: {status: 'CANCELLED'}});
    expect((await owner.post(`/site-api/contacts/g${guest}/erase`, {})).status).toBe(200);
    expect(await db.booking.findUnique({where: {id: signed}, select: {firstName: true, userId: true}})).toEqual({firstName: 'Erased', userId: null});
  });
});
