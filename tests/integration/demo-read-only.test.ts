import {readFileSync} from 'node:fs';

import pg from 'pg';
import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {hashPassword} from '../../src/platform/auth/password';
import {app} from '../../src/server/app';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ownerAccountId, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * The store preview's read-only demo admin (docs/agent/store-apps.md) against a real Postgres: the REAL
 * `prisma/demo-login.sql` is run as the platform runs it, the demo signs in through the normal sign-in, and then
 *   - `/me` gives it the read abilities and no write one;
 *   - every GET the admin screens call answers 200, showing every host's rows (read is "all");
 *   - every write of those screens answers 403 and changes no row;
 *   - no answer carries a webhook's signing secret;
 *   - a host with only `_own` manage permissions still sees and changes only their own rows, and a read
 *     permission on top of `_own` widens what they SEE, never what they change.
 * The password is the only thing replaced: the file holds a hash of a password the test doesn't know.
 */

const DEMO_FILE = new URL('../../prisma/demo-login.sql', import.meta.url);
const DEMO_SQL = readFileSync(DEMO_FILE, 'utf8');
const DEMO_EMAIL = /INSERT INTO "users" \("email"[^\n]*\n {2}\('([^']+)'/.exec(DEMO_SQL)?.[1] ?? '';
const DEMO_PASSWORD = 'the demo password, test only';

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const allWeek = Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'}));
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  visibility: 'PUBLIC',
  weeklyHours: allWeek,
  questions: [],
  ...over,
});
const schedule = (over: Record<string, unknown> = {}) => ({name: 'Mornings', timezone: 'UTC', weeklyHours: allWeek, dateOverrides: [], ...over});
const rule = (over: Record<string, unknown> = {}) => ({appointmentId: null, trigger: 'booked', offsetMin: 0, recipient: 'guest', subject: 'Thanks', body: 'See you soon.', ...over});
const RECEIVER = 'https://hooks.example.com/bookings/demo-path';

/** Run the file the way the platform does: the whole text, one simple query, in its own transaction. */
async function runDemoLoginSql() {
  const client = new pg.Client({connectionString: DATABASE_URL});
  await client.connect();
  try {
    await client.query(DEMO_SQL);
  } finally {
    await client.end();
  }
}

async function giveRole(email: string, slug: string, codenames: string[]) {
  const role = await db.role.upsert({where: {slug}, create: {slug, name: slug}, update: {}, select: {id: true}});
  const perms = await db.permission.findMany({where: {codename: {in: codenames}}, select: {id: true}});
  expect(perms).toHaveLength(codenames.length);
  await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
  await db.userRole.create({data: {userId: await userId(email), roleId: role.id}});
}

/** Every row of the tables the admin screens write, as text: equal before and after = nothing changed. */
const WRITTEN_TABLES = [
  'appointments',
  'appointment_hosts',
  'appointment_prices',
  'invitee_questions',
  'weekly_hours',
  'date_overrides',
  'availability_schedules',
  'schedule_trips',
  'extra_hours',
  'limit_groups',
  'limit_group_services',
  'connected_calendars',
  'calendar_skips',
  'busy_blocks',
  'host_profiles',
  'notification_rules',
  'one_off_links',
  'webhook_subscriptions',
  'webhook_deliveries',
  'provider_settings',
  'provider_prices',
  'platform_settings',
  'bookings',
  'booking_hosts',
  'booking_exports',
  'roles',
  'role_permissions',
  'user_roles',
];
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of WRITTEN_TABLES) {
    const rows = await db.$queryRawUnsafe<unknown[]>(`SELECT * FROM "${table}" ORDER BY 1`);
    out[table] = JSON.stringify(rows, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
  }
  return out;
}

describe.skipIf(!DATABASE_URL)('the read-only demo admin (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let demo: Browser;
  let ownerId: number;
  let hostId: number;
  /** The rows the owner and the host made, by kind. */
  const ids = {} as {
    ownerAppointment: number;
    hostAppointment: number;
    unlisted: number;
    ownerSchedule: number;
    hostSchedule: number;
    ownerTimeOff: number;
    hostTimeOff: number;
    globalRule: number;
    appointmentRule: number;
    link: number;
    webhook: number;
    booking: number;
  };

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    await owner.get('/site-api/me');
    ownerId = await ownerAccountId();
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.2');
    hostId = await userId('host@example.test');
    await giveRole('host@example.test', 'host', ['site:appointment:manage_own', 'site:schedule:manage_own', 'site:host_profile:manage_own', 'site:booking:read_own']);

    // The owner's rows (every area), and the host's own.
    const made = async (res: Promise<{status: number; json: Record<string, unknown>}>, key: string) => {
      const r = await res;
      expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
      return (r.json[key] as {id: number}).id;
    };
    ids.ownerAppointment = await made(owner.post('/site-api/appointments/manage', appointment()), 'appointment');
    ids.unlisted = await made(owner.post('/site-api/appointments/manage', appointment({visibility: 'UNLISTED', title: 'Embed me'})), 'appointment');
    ids.hostAppointment = await made(host.post('/site-api/appointments/manage', appointment({title: 'Host call'})), 'appointment');
    ids.ownerSchedule = await made(owner.post('/site-api/schedules', schedule()), 'schedule');
    ids.hostSchedule = await made(host.post('/site-api/schedules', schedule({name: 'Host hours'})), 'schedule');
    ids.ownerTimeOff = Number(await made(owner.post('/site-api/time-off', {startsAt: slot(9, 5), endsAt: slot(17, 5), note: 'Owner off'}), 'timeOff'));
    ids.hostTimeOff = Number(await made(host.post('/site-api/time-off', {startsAt: slot(9, 6), endsAt: slot(17, 6), note: 'Host off'}), 'timeOff'));
    ids.globalRule = await made(owner.post('/site-api/automations', rule()), 'rule');
    ids.appointmentRule = await made(owner.post('/site-api/automations', rule({appointmentId: ids.ownerAppointment})), 'rule');
    ids.link = await made(owner.post('/site-api/one-off-links', {appointmentId: ids.ownerAppointment}), 'link');
    ids.webhook = await made(owner.post('/site-api/webhooks', {url: RECEIVER, events: ['booking.created']}), 'subscription');
    expect((await owner.request('PUT', '/site-api/hosts/manage', {slug: 'the-owner', bio: 'Owner.', timezone: 'UTC'})).status).toBe(200);
    expect((await host.request('PUT', '/site-api/hosts/manage', {slug: 'the-host', bio: 'Host.', timezone: 'UTC'})).status).toBe(200);
    const booked = await new Browser(app, '198.51.100.9').post('/site-api/bookings', {
      appointment: 'intro-call',
      start: slot(),
      timezone: 'UTC',
      firstName: 'Maria',
      lastName: 'Lopez',
      email: 'maria@example.test',
      answers: {},
    });
    expect(booked.status, JSON.stringify(booked.json)).toBe(201);
    ids.booking = (await db.booking.findFirstOrThrow({select: {id: true}})).id;

    // The platform runs the file after the seed; the test then sets a password it knows and signs in normally.
    await runDemoLoginSql();
    expect(DEMO_EMAIL).toMatch(/@/);
    await db.user.update({where: {email: DEMO_EMAIL}, data: {passwordHash: await hashPassword(DEMO_PASSWORD)}});
    demo = new Browser(app, '203.0.113.50');
    const login = await demo.post('/site-api/auth/login', {email: DEMO_EMAIL, password: DEMO_PASSWORD});
    expect(login.status, JSON.stringify(login.json)).toBe(200);
    // Three sign-ups, a sign-in and a dozen setup requests: more than the default 10 s on a cold first run.
  }, 30_000);

  it('runs twice without harm and holds read permissions only', async () => {
    await runDemoLoginSql();
    const held = await db.rolePermission.findMany({where: {role: {slug: 'demo-read-only'}}, select: {permission: {select: {codename: true}}}});
    const codenames = held.map(r => r.permission.codename).sort();
    expect(codenames).toEqual(expect.arrayContaining(['site:setup:read', 'site:webhook:read', 'site:booking:read', 'site:user:read']));
    for (const codename of codenames) expect(codename).toMatch(/:(read|view)$/);
  });

  it('gets the read abilities from /me, and no write ability', async () => {
    const me = await demo.get('/site-api/me');
    expect(me.status).toBe(200);
    expect(me.json.roles).toEqual(expect.arrayContaining(['demo-read-only', 'member']));
    const abilities = me.json.abilities as Record<string, boolean>;
    expect(abilities).toMatchObject({seeSetup: true, seeWebhooks: true, seePayments: true, seeBookings: true, manageUsers: true, manageRoles: true, readAudit: true});
    const writes = Object.entries(abilities).filter(([key, on]) => on && /^(manage(?!Users$|Roles$)|update|edit|export)/.test(key));
    expect(writes).toEqual([]);
  });

  it('opens every admin screen: each GET they call answers 200, with every host’s rows', async () => {
    const calendarTo = addDays(today(), 30);
    // The GETs of every portal screen (src/portal/queries.ts, src/portal/booking-api.ts), by screen.
    const gets: string[] = [
      // Overview
      '/site-api/health',
      '/site-api/site',
      '/site-api/auth/two-factor',
      '/site-api/booking-settings/email',
      '/site-api/booking-settings/meetings',
      // Appointments (+ the appointment form, host limits, single-use links)
      '/site-api/appointments/manage',
      '/site-api/appointments/manage/hosts',
      `/site-api/appointments/manage/${ids.ownerAppointment}`,
      `/site-api/appointments/manage/${ids.hostAppointment}`,
      `/site-api/appointments/manage/${ids.unlisted}`,
      '/site-api/appointments/host-limits',
      `/site-api/appointments/host-limits?hostId=${hostId}`,
      `/site-api/one-off-links?appointmentId=${ids.ownerAppointment}`,
      // Availability
      '/site-api/schedules',
      `/site-api/schedules?ownerId=${ownerId}`,
      `/site-api/schedules?ownerId=${hostId}`,
      `/site-api/schedules/${ids.ownerSchedule}`,
      `/site-api/schedules/${ids.hostSchedule}`,
      '/site-api/time-off',
      `/site-api/time-off?hostId=${ownerId}`,
      `/site-api/time-off?hostId=${hostId}`,
      // Automations
      '/site-api/automations',
      `/site-api/automations?appointmentId=${ids.ownerAppointment}`,
      // Your page
      '/site-api/hosts/manage',
      `/site-api/hosts/manage?hostId=${hostId}`,
      '/site-api/hosts/manage/people',
      // Bookings, Contacts, Analytics
      '/site-api/bookings/admin',
      '/site-api/bookings/admin/attention',
      `/site-api/bookings/admin/${ids.booking}`,
      `/site-api/bookings/admin/calendar?from=${today()}&to=${calendarTo}&tz=UTC`,
      '/site-api/contacts',
      `/site-api/contacts/g${ids.booking}/card`,
      `/site-api/contacts/g${ids.booking}/notes`,
      '/site-api/contacts/setup',
      '/site-api/contacts/companies',
      '/site-api/contacts/reminders',
      '/site-api/analytics',
      // Booking settings
      '/site-api/booking-settings',
      // Webhooks
      '/site-api/webhooks',
      `/site-api/webhooks/${ids.webhook}/deliveries`,
      // Payments
      '/site-api/payments',
      // Users, Roles, Activity, Your account
      '/site-api/admin/users',
      '/site-api/admin/roles',
      '/site-api/admin/permissions',
      '/site-api/admin/audit',
      '/site-api/role-access/invites',
      '/site-api/activity',
      '/site-api/auth/sessions',
    ];
    const failed: string[] = [];
    for (const path of gets) {
      const res = await demo.get(path);
      if (res.status !== 200) failed.push(`${res.status} GET ${path} ${JSON.stringify(res.json).slice(0, 120)}`);
    }
    expect(failed).toEqual([]);

    // Read is "all": every host's rows, not only the demo's (it has none).
    const appointments = (await demo.get('/site-api/appointments/manage')).json.items as {id: number}[];
    expect(appointments.map(a => a.id).sort()).toEqual([ids.ownerAppointment, ids.unlisted, ids.hostAppointment].sort());
    expect(((await demo.get(`/site-api/schedules?ownerId=${hostId}`)).json.items as {id: number}[]).map(s => s.id)).toEqual([ids.hostSchedule]);
    expect(((await demo.get(`/site-api/time-off?hostId=${ownerId}`)).json.items as {note: string}[]).map(t => t.note)).toEqual(['Owner off']);
    expect(((await demo.get('/site-api/automations')).json.items as {id: number}[]).map(r => r.id)).toEqual([ids.globalRule]);
    expect((await demo.get(`/site-api/one-off-links?appointmentId=${ids.ownerAppointment}`)).json.items).toHaveLength(1);
    expect(((await demo.get(`/site-api/hosts/manage?hostId=${hostId}`)).json.profile as {slug: string}).slug).toBe('the-host');
    expect(((await demo.get('/site-api/webhooks')).json.items as {id: number}[]).map(w => w.id)).toEqual([ids.webhook]);

    // Prices come from the platform (none in tests: 503, as for the owner); the guard lets the demo through.
    const prices = await demo.get('/site-api/appointments/prices');
    expect(prices.status).toBe((await owner.get('/site-api/appointments/prices')).status);
    expect(prices.status).not.toBe(403);
  });

  it('every write of those screens answers 403 and changes nothing; no answer carries a webhook secret', async () => {
    const before = await snapshot();
    const secret = (await db.webhookSubscription.findUniqueOrThrow({where: {id: ids.webhook}, select: {secret: true}})).secret;
    const writes: [string, string, unknown?][] = [
      // Appointments, the form, host limits
      ['POST', '/site-api/appointments/manage', appointment({title: 'Demo call'})],
      ['POST', '/site-api/appointments/manage', appointment({visibility: 'UNLISTED', title: 'Demo embed'})],
      ['PATCH', `/site-api/appointments/manage/${ids.ownerAppointment}`, {title: 'Changed by the demo'}],
      ['PATCH', `/site-api/appointments/manage/${ids.unlisted}`, {title: 'Changed by the demo'}],
      ['DELETE', `/site-api/appointments/manage/${ids.hostAppointment}`],
      ['DELETE', `/site-api/appointments/manage/${ids.unlisted}`],
      ['PUT', '/site-api/appointments/host-limits', {maxPerDay: 3, maxPerWeek: null, maxPerMonth: null}],
      ['PUT', '/site-api/appointments/host-limits', {hostId, maxPerDay: 3, maxPerWeek: null, maxPerMonth: null}],
      // Contacts: the card, notes, reminders, favourites, lists, import, deals, the setup
      ['POST', '/site-api/contacts', {firstName: 'Demo', email: 'new@example.test'}],
      ['PATCH', `/site-api/contacts/g${ids.booking}/card`, {company: 'Demo'}],
      ['POST', `/site-api/contacts/g${ids.booking}/notes`, {body: 'Demo'}],
      ['DELETE', `/site-api/contacts/g${ids.booking}/notes/1`],
      ['PUT', `/site-api/contacts/g${ids.booking}/favourite`, {on: true}],
      ['PUT', `/site-api/contacts/g${ids.booking}/lists/1`, {on: true}],
      ['POST', `/site-api/contacts/g${ids.booking}/reminders`, {body: 'Demo', dueAt: slot(9, 8)}],
      ['PATCH', '/site-api/contacts/reminders/1', {done: true}],
      ['DELETE', '/site-api/contacts/reminders/1'],
      ['POST', '/site-api/contacts/import/check', {header: ['Email'], rows: [{line: 2, cells: ['new@example.test']}]}],
      ['POST', '/site-api/contacts/import', {header: ['Email'], rows: [{line: 2, cells: ['new@example.test']}]}],
      ['POST', `/site-api/contacts/g${ids.booking}/deals`, {title: 'Demo'}],
      ['PATCH', '/site-api/contacts/deals/1', {title: 'Demo'}],
      ['DELETE', '/site-api/contacts/deals/1'],
      ['PUT', '/site-api/contacts/setup/deals', {on: true}],
      ['POST', '/site-api/contacts/setup/fields', {name: 'Demo', kind: 'text'}],
      ['POST', '/site-api/contacts/setup/fields/order', {ids: []}],
      ['PATCH', '/site-api/contacts/setup/lists/1', {name: 'Demo'}],
      ['DELETE', '/site-api/contacts/setup/stages/1'],
      // Single-use links
      ['POST', '/site-api/one-off-links', {appointmentId: ids.ownerAppointment}],
      ['DELETE', `/site-api/one-off-links/${ids.link}`],
      // Availability: schedules and time off
      ['POST', '/site-api/schedules', schedule({name: 'Demo hours'})],
      ['POST', '/site-api/schedules', schedule({name: 'Demo hours', ownerId: hostId})],
      ['PATCH', `/site-api/schedules/${ids.hostSchedule}`, {name: 'Changed by the demo'}],
      ['DELETE', `/site-api/schedules/${ids.ownerSchedule}`],
      ['POST', '/site-api/time-off', {startsAt: slot(9, 8), endsAt: slot(17, 8)}],
      ['POST', '/site-api/time-off', {hostId, startsAt: slot(9, 8), endsAt: slot(17, 8)}],
      ['PATCH', `/site-api/time-off/${ids.hostTimeOff}`, {note: 'Changed by the demo'}],
      ['DELETE', `/site-api/time-off/${ids.ownerTimeOff}`],
      // Automations
      ['POST', '/site-api/automations', rule({subject: 'Demo'})],
      ['POST', '/site-api/automations', rule({appointmentId: ids.ownerAppointment, subject: 'Demo'})],
      ['POST', '/site-api/automations/preview', {subject: 'Hi', body: 'Hello', recipient: 'guest'}],
      ['POST', '/site-api/automations/test', {subject: 'Hi', body: 'Hello', recipient: 'guest'}],
      ['PUT', '/site-api/automations/order', {appointmentId: null, ids: [ids.globalRule]}],
      ['PATCH', `/site-api/automations/${ids.globalRule}`, {subject: 'Changed by the demo'}],
      ['DELETE', `/site-api/automations/${ids.appointmentRule}`],
      // Your page
      ['PUT', '/site-api/hosts/manage', {slug: 'demo-page', bio: '', timezone: 'UTC'}],
      ['PUT', '/site-api/hosts/manage', {hostId, slug: 'taken-over', bio: '', timezone: 'UTC'}],
      // Webhooks
      ['POST', '/site-api/webhooks', {url: RECEIVER, events: ['booking.created']}],
      ['PATCH', `/site-api/webhooks/${ids.webhook}`, {enabled: false}],
      ['POST', `/site-api/webhooks/${ids.webhook}/rotate`],
      ['POST', `/site-api/webhooks/${ids.webhook}/test`],
      ['DELETE', `/site-api/webhooks/${ids.webhook}`],
      // Booking settings
      ['PUT', '/site-api/booking-settings', {guestBookingEnabled: false}],
      // Payments
      ['PUT', '/site-api/payments', {provider: 'platform'}],
      ['POST', '/site-api/payments/prices', {key: 'demo-1', name: 'Demo', amount: '5', currency: 'USD', requestKey: 'rk-demo-0123456789'}],
      ['POST', '/site-api/payments/prices/1/archive'],
      // Bookings (the screen it already saw)
      ['POST', '/site-api/bookings/admin', {appointmentId: ids.ownerAppointment, start: slot(15), firstName: 'Demo'}],
      ['POST', `/site-api/bookings/admin/${ids.booking}/move`, {start: slot(15)}],
      ['POST', `/site-api/bookings/admin/${ids.booking}/move`, {hostId}],
      ['POST', `/site-api/bookings/admin/${ids.booking}/cancel`, {reason: 'demo'}],
      ['POST', `/site-api/bookings/admin/${ids.booking}/no-show`],
      ['POST', `/site-api/bookings/admin/${ids.booking}/refunded`],
      ['POST', `/site-api/bookings/admin/${ids.booking}/resend`],
      ['PUT', `/site-api/bookings/admin/${ids.booking}/email`, {email: 'demo@example.test'}],
      ['POST', `/site-api/contacts/g${ids.booking}/erase`],
      ['POST', '/site-api/bookings/find-links', {email: 'maria@example.test'}],
      ['POST', `/site-api/bookings/mine/${ids.booking}/reschedule`, {start: slot(15), timezone: 'UTC'}],
      ['POST', `/site-api/bookings/admin/${ids.booking}/meeting/start`],
      ['PUT', `/site-api/bookings/admin/${ids.booking}/note`, {note: 'demo'}],
      ['POST', '/site-api/exports', {kind: 'contacts', filter: {}}],
      // Its own account, which every visitor of the store shares
      ['PATCH', '/site-api/auth/me', {name: 'Changed by the demo'}],
      ['POST', '/site-api/auth/change-password', {currentPassword: DEMO_PASSWORD, newPassword: 'a new password, long enough'}],
      ['POST', '/site-api/auth/email', {email: 'taken@example.test', password: DEMO_PASSWORD}],
      ['POST', '/site-api/auth/email/cancel'],
      ['POST', '/site-api/auth/two-factor/setup', {password: DEMO_PASSWORD}],
      ['DELETE', '/site-api/auth/sessions/1'],
      ['POST', '/site-api/auth/logout-all'],
      ['POST', '/site-api/auth/delete-account', {password: DEMO_PASSWORD}],
      // Users and roles
      ['PUT', `/site-api/admin/users/${hostId}/roles`, {roles: ['member', 'admin']}],
      ['POST', '/site-api/admin/roles', {slug: 'demo-made', name: 'Demo made', permissions: []}],
    ];
    const wrong: string[] = [];
    const bodies: string[] = [];
    for (const [method, path, body] of writes) {
      const res = await demo.request(method, path, body);
      bodies.push(JSON.stringify(res.json));
      if (res.status !== 403) wrong.push(`${res.status} ${method} ${path} ${JSON.stringify(res.json).slice(0, 160)}`);
    }
    expect(wrong).toEqual([]);
    expect(await snapshot()).toEqual(before);
    // It still signs out and in again; everybody else goes on changing their own account.
    expect((await demo.post('/site-api/auth/logout')).status).toBe(200);
    expect((await demo.post('/site-api/auth/login', {email: DEMO_EMAIL, password: DEMO_PASSWORD})).status).toBe(200);
    expect((await host.request('PATCH', '/site-api/auth/me', {name: 'The Host'})).status).toBe(200);
    // The snapshot does see a change: the same PATCH by the owner goes through and shows.
    expect((await owner.request('PATCH', `/site-api/appointments/manage/${ids.ownerAppointment}`, {title: 'Changed by the owner'})).status).toBe(200);
    expect(await snapshot()).not.toEqual(before);

    // The signing secret never reaches the demo: not in a write's answer, not in any screen's read.
    for (const path of ['/site-api/webhooks', `/site-api/webhooks/${ids.webhook}/deliveries`]) {
      const res = await demo.get(path);
      expect(res.status).toBe(200);
      bodies.push(JSON.stringify(res.json));
    }
    const secretBody = secret.replace(/^whsec_/, '');
    for (const text of bodies) {
      expect(text).not.toContain(secret);
      expect(text).not.toContain(secretBody);
    }
    const listed = (await demo.get('/site-api/webhooks')).json.items as Record<string, unknown>[];
    expect(Object.keys(listed[0]!)).not.toContain('secret');
  });

  it('a host with only _own permissions still sees and changes only their own rows', async () => {
    const appointments = (await host.get('/site-api/appointments/manage')).json.items as {id: number}[];
    expect(appointments.map(a => a.id)).toEqual([ids.hostAppointment]);
    expect((await host.get(`/site-api/appointments/manage/${ids.ownerAppointment}`)).status).toBe(404);
    expect((await host.get(`/site-api/schedules?ownerId=${ownerId}`)).status).toBe(404);
    expect((await host.get(`/site-api/schedules/${ids.ownerSchedule}`)).status).toBe(404);
    expect((await host.get(`/site-api/time-off?hostId=${ownerId}`)).status).toBe(404);
    expect((await host.get(`/site-api/hosts/manage?hostId=${ownerId}`)).status).toBe(404);
    expect((await host.get(`/site-api/appointments/host-limits?hostId=${ownerId}`)).status).toBe(404);
    expect((await host.get('/site-api/automations')).status).toBe(404);
    expect((await host.get(`/site-api/one-off-links?appointmentId=${ids.ownerAppointment}`)).status).toBe(404);
    expect((await host.get('/site-api/webhooks')).status).toBe(403);
    expect((await host.get('/site-api/booking-settings/email')).status).toBe(403);
    expect(((await host.get('/site-api/schedules')).json.items as {id: number}[]).map(s => s.id)).toEqual([ids.hostSchedule]);
  });

  it('a read permission on top of _own widens what a host sees, never what they change', async () => {
    await giveRole('host@example.test', 'host-reader', ['site:setup:read']);
    // Sees everyone's.
    expect((await host.get(`/site-api/appointments/manage/${ids.ownerAppointment}`)).status).toBe(200);
    expect((await host.get(`/site-api/schedules?ownerId=${ownerId}`)).status).toBe(200);
    expect((await host.get(`/site-api/schedules/${ids.ownerSchedule}`)).status).toBe(200);
    expect((await host.get(`/site-api/time-off?hostId=${ownerId}`)).status).toBe(200);
    expect((await host.get(`/site-api/hosts/manage?hostId=${ownerId}`)).status).toBe(200);
    expect((await host.get('/site-api/automations')).status).toBe(200);
    // Changes only their own: someone else's rows are still a 404.
    const before = await snapshot();
    const tries: [string, string, unknown?][] = [
      ['PATCH', `/site-api/appointments/manage/${ids.ownerAppointment}`, {title: 'Taken'}],
      ['DELETE', `/site-api/appointments/manage/${ids.ownerAppointment}`],
      ['POST', '/site-api/appointments/manage', appointment({title: 'For the owner', hostId: ownerId})],
      ['PUT', '/site-api/appointments/host-limits', {hostId: ownerId, maxPerDay: 1, maxPerWeek: null, maxPerMonth: null}],
      ['POST', '/site-api/limit-groups', {hostId: ownerId, services: [ids.ownerAppointment, ids.ownerAppointment + 1], maxPerDay: 1}],
      ['POST', `/site-api/schedules/${ids.ownerSchedule}/holidays`, {dates: ['2027-12-25']}],
      ['POST', '/site-api/calendars/links', {hostId: ownerId, link: 'https://p42-caldav.icloud.com/published/2/abc', label: ''}],
      ['POST', '/site-api/schedules', schedule({ownerId})],
      ['PATCH', `/site-api/schedules/${ids.ownerSchedule}`, {name: 'Taken'}],
      ['DELETE', `/site-api/schedules/${ids.ownerSchedule}`],
      ['POST', '/site-api/time-off', {hostId: ownerId, startsAt: slot(9, 9), endsAt: slot(17, 9)}],
      ['PATCH', `/site-api/time-off/${ids.ownerTimeOff}`, {note: 'Taken'}],
      ['DELETE', `/site-api/time-off/${ids.ownerTimeOff}`],
      ['PUT', '/site-api/hosts/manage', {hostId: ownerId, slug: 'taken', bio: '', timezone: 'UTC'}],
      ['POST', '/site-api/automations', rule({subject: 'Global'})],
      ['PATCH', `/site-api/automations/${ids.appointmentRule}`, {subject: 'Taken'}],
      ['DELETE', `/site-api/automations/${ids.globalRule}`],
      ['POST', '/site-api/one-off-links', {appointmentId: ids.ownerAppointment}],
      ['DELETE', `/site-api/one-off-links/${ids.link}`],
    ];
    const allowed: string[] = [];
    for (const [method, path, body] of tries) {
      const res = await host.request(method, path, body);
      if (res.status < 400) allowed.push(`${res.status} ${method} ${path}`);
    }
    expect(allowed).toEqual([]);
    expect(await snapshot()).toEqual(before);
  });
});
