import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {app} from '../../src/server/app';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * What the screens ask for so that people find things by name: people, companies, what an activity line is about, bookings
 * by full name, a meeting that is going on, and the request for a price. Each with who may and who may not.
 */
const MINUTE = 60_000;
const ASK = {name: 'Consultation', amount: '49.50', currency: 'USD', note: 'For the new service'};

describe.skipIf(!DATABASE_URL)('finding things by name (integration, real Postgres)', () => {
  let owner: Browser;
  let admin: Browser;
  let host: Browser;
  let member: Browser;
  let hostId: number;
  const signedOut = () => new Browser(app, '198.51.100.9');
  const savedOwnerEmail = (ownerEmail: string | null, contactEmail: string | null = null) =>
    db.platformSetting.upsert({where: {id: 1}, create: {id: 1, ownerEmail, contactEmail}, update: {ownerEmail, contactEmail}});

  beforeAll(configureEnv);
  afterAll(async () => {
    await savedOwnerEmail(null);
    await db.$disconnect();
  });
  beforeEach(async () => {
    await resetDatabase();
    await savedOwnerEmail(null);
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    admin = await signedIn(app, 'admin@example.test', undefined, '203.0.113.2');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.3');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.4');
    await owner.get('/site-api/me');
    expect((await owner.request('PUT', `/site-api/admin/users/${await userId('admin@example.test')}/roles`, {roles: ['member', 'admin']})).status).toBe(200);
    hostId = await userId('host@example.test');
    const role = await db.role.upsert({where: {slug: 'host'}, create: {slug: 'host', name: 'Host'}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    await db.userRole.create({data: {userId: hostId, roleId: role.id}});
    emails.length = 0;
  });

  const service = async (title: string, of: number | null) =>
    (await db.appointment.create({data: {title, slug: title.toLowerCase().replace(/\W+/g, '-'), durationMin: 60, hostId: of, createdBy: of ?? 0, status: 'LIVE'}, select: {id: true}})).id;
  const booked = async (appointmentId: number, startsIn: number, firstName: string, lastName: string, of?: number) => {
    const startsAt = new Date(Date.now() + startsIn * MINUTE);
    const endsAt = new Date(startsAt.getTime() + 60 * MINUTE);
    const row = await db.booking.create({
      data: {
        appointmentId, startsAt, endsAt, email: `${firstName}@example.test`.toLowerCase(), firstName, lastName, status: 'CONFIRMED',
        ...(of ? {hosts: {create: {hostId: of, appointmentId, blockedFrom: startsAt, blockedTo: endsAt, seatKey: BigInt(startsAt.getTime())}}} : {}),
      },
      select: {id: true},
    });
    return row.id;
  };

  it('people by part of a name: who may see the list, addresses masked but for the owner', async () => {
    await db.user.update({where: {id: await userId('member@example.test')}, data: {name: 'Nadia Rahman'}});
    const path = '/site-api/people?name=rahm';
    expect((await signedOut().get(path)).status).toBe(401);
    expect((await member.get(path)).status).toBe(403);
    expect((await host.get(path)).status).toBe(403);
    const seen = await admin.get(path);
    expect(seen.status).toBe(200);
    expect((seen.json.users as {name: string}[]).map(u => u.name)).toEqual(['Nadia Rahman']);
    expect(JSON.stringify(seen.json)).not.toContain('member@example.test');
    expect(JSON.stringify((await owner.get(path)).json)).toContain('member@example.test');
    // Never by address, and `%` is a character like any other.
    expect((await admin.get('/site-api/people?name=member%40example')).json.users).toEqual([]);
    expect((await admin.get('/site-api/people?name=%25')).json.users).toEqual([]);
    expect((await admin.get('/site-api/people?name=rahm&status=suspended')).json.users).toEqual([]);
    expect((await admin.get('/site-api/people?name=')).status).toBe(422);
    // Staff only: whoever has a role beside the one every client gets; no name needed.
    const staff = (await admin.get('/site-api/people?name=&staff=1')).json.users as {name: string; roles: string[]}[];
    expect(staff.length).toBeGreaterThan(1);
    expect(staff.map(u => u.name)).not.toContain('Nadia Rahman');
    expect((await admin.get('/site-api/people?name=rahm&staff=1')).json.users).toEqual([]);
    expect((await member.get('/site-api/people?name=&staff=1')).status).toBe(403);
    expect((await admin.get(`/site-api/people?name=${'a'.repeat(81)}`)).status).toBe(422);
  });

  it('companies to pick from: of the people one may see, one per spelling', async () => {
    const mine = await service('Mine', hostId);
    await booked(mine, 60, 'Ana', 'Diaz', hostId);
    await db.contact.createMany({
      data: [
        {email: 'ana@example.test', firstName: 'Ana', company: 'Acme Ltd', source: 'manual'},
        {email: 'ben@example.test', firstName: 'Ben', company: 'ACME LTD', source: 'manual'},
        {email: 'cy@example.test', firstName: 'Cy', company: 'Acme Labs', source: 'manual'},
      ],
    });
    const path = '/site-api/contacts/company-names?search=acm';
    expect((await signedOut().get(path)).status).toBe(401);
    expect((await member.get(path)).status).toBe(403);
    const all = await admin.get(path);
    expect(all.status).toBe(200);
    expect((all.json.items as string[]).map(c => c.toLowerCase())).toEqual(['acme labs', 'acme ltd']);
    // A host reads only what is on their own clients.
    expect((await host.get(path)).json.items).toEqual(['Acme Ltd']);
    expect((await admin.get('/site-api/contacts/company-names?search=%25')).json.items).toEqual([]);
    // From an address's domain: the usual one there, of the people one may see. Free mail says nothing.
    await db.contact.createMany({data: [{email: 'dee@example.test', company: 'acme labs', source: 'manual'}, {email: 'eva@gmail.com', company: 'Eva & Co', source: 'manual'}, {email: 'fay@sub.example.test', company: 'Other', source: 'manual'}]});
    const at = async (who: Browser, domain: string) => (await who.get(`/site-api/contacts/company-names?domain=${domain}`)).json.items;
    await db.contact.update({where: {email: 'ben@example.test'}, data: {company: 'Acme Labs'}});
    expect(((await at(admin, 'example.test')) as string[]).map(c => c.toLowerCase())).toEqual(['acme labs']);
    expect(await at(host, 'Example.test')).toEqual(['Acme Ltd']);
    expect(await at(admin, 'gmail.com')).toEqual([]);
    expect(await at(admin, 'nobody.test')).toEqual([]);
    expect((await member.get('/site-api/contacts/company-names?domain=example.test')).status).toBe(403);
    expect((await admin.get('/site-api/contacts/company-names?domain=a%40b.test')).status).toBe(422);
    expect((await admin.get('/site-api/contacts/company-names?search=%20')).status).toBe(422);
    expect((await admin.get(`/site-api/contacts/company-names?search=${'a'.repeat(121)}`)).status).toBe(422);
  });

  it('a meeting going on is upcoming until it is over; a full name finds a booking', async () => {
    const id = await service('Coaching', hostId);
    const now = await booked(id, -30, 'Maria', 'Lopez', hostId);
    const done = await booked(id, -120, 'Omar', 'Khan', hostId);
    const next = await booked(id, 120, 'Priya', 'Shah', hostId);
    const list = async (query: string) => {
      const res = await admin.get(`/site-api/bookings/admin?${query}`);
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      return (res.json.items as {id: number}[]).map(b => b.id);
    };
    expect(await list('when=upcoming')).toEqual([now, next]);
    expect(await list('when=past')).toEqual([done]);
    expect(await list('when=all&search=maria%20lopez')).toEqual([now]);
    expect(await list('when=all&search=maria%20khan')).toEqual([]);
  });

  it('activity says what a line is about by name, only to who may see every booking', async () => {
    const id = await service('Secret plan', null);
    await db.auditEvent.create({data: {actorUserId: hostId, action: 'appointment_updated', targetType: 'appointment', targetId: String(id)}});
    const line = async (who: Browser) => ((await who.get('/site-api/activity?work=1')).json.events as {action: string; targetName: string | null}[]).find(e => e.action === 'appointment_updated');
    expect((await line(admin))?.targetName).toBe('Secret plan');
    // Reads the log, not the bookings.
    const role = await db.role.create({data: {slug: 'auditor', name: 'Auditor'}, select: {id: true}});
    const perm = await db.permission.findFirstOrThrow({where: {codename: 'site:audit:read'}, select: {id: true}});
    await db.rolePermission.create({data: {roleId: role.id, permissionId: perm.id}});
    await db.userRole.create({data: {userId: await userId('member@example.test'), roleId: role.id}});
    expect(await line(member)).toMatchObject({targetName: null});
    const actions = ((await admin.get('/site-api/activity?work=1')).json.events as {action: string}[]).map(e => e.action);
    expect(actions.filter(a => a.startsWith('login'))).toEqual([]);
  });

  it('asking the owner for a price: only staff who make services, only to the saved address, once a day', async () => {
    const path = '/site-api/payments/price-request';
    expect((await signedOut().post(path, ASK)).status).toBe(401);
    expect((await member.post(path, ASK)).status).toBe(403);
    const none = await admin.post(path, ASK);
    expect(none.status).toBe(409);
    expect(none.json).toMatchObject({error: 'no_email'});
    expect(emails).toEqual([]);

    await savedOwnerEmail('boss@example.test');
    for (const bad of [{...ASK, name: ''}, {...ASK, amount: '0'}, {...ASK, amount: 50}, {...ASK, currency: 'dollars'}, {...ASK, note: 'x'.repeat(501)}]) {
      expect((await admin.post(path, bad)).status, JSON.stringify(bad)).toBe(422);
    }
    expect(emails).toEqual([]);

    // An address in the request changes nothing.
    expect((await admin.post(path, {...ASK, name: '<b>Consultation</b>', to: 'evil@example.test'})).status).toBe(200);
    expect(emails.map(e => e.to)).toEqual(['boss@example.test']);
    expect(emails[0]!.html).toContain('&lt;b&gt;Consultation&lt;/b&gt;');
    expect(emails[0]!.html).not.toContain('<b>Consultation</b>');
    expect(emails[0]!.text).toContain('49.50 USD');
    expect((await admin.post(path, {...ASK, name: '<b>Consultation</b>'})).status).toBe(200);
    expect(emails).toHaveLength(1);
    // A host who makes their own services may ask too.
    expect((await host.post(path, ASK)).status).toBe(200);
    expect(emails).toHaveLength(2);
    expect(await db.auditEvent.count({where: {action: 'payments_price_asked'}})).toBe(3);
    // On the owner's own provider a price is made in Settings: the owner isn't sent to the dashboard for it.
    await db.providerSettings.create({data: {id: 1, provider: 'stripe'}});
    const own = await admin.post(path, {...ASK, name: 'Another'});
    expect([own.status, own.json.error]).toEqual([409, 'own_provider']);
    expect(emails).toHaveLength(2);
    // Nothing was made: a price is the owner's to add.
    expect(await db.providerPrice.count()).toBe(0);
  });

  it('a link for one client is named by the service it books', async () => {
    const id = await service('Coaching', hostId);
    expect((await admin.post('/site-api/one-off-links', {appointmentId: id, maxUses: 1, expiresInDays: 7})).status).toBe(201);
    const events = (await admin.get('/site-api/activity?work=1')).json.events as {action: string; targetName: string | null}[];
    expect(events.find(e => e.action === 'one_off_link_created')?.targetName).toBe('Coaching');
  });

  it('a schedule in the list says its hours', async () => {
    const weeklyHours = [{weekday: 1, start: '09:00', end: '17:00'}];
    expect((await admin.post('/site-api/schedules', {name: 'Mondays', timezone: 'UTC', weeklyHours, dateOverrides: []})).status).toBe(201);
    expect((await admin.get('/site-api/schedules')).json.items).toMatchObject([{name: 'Mondays', weeklyHours}]);
  });
});
