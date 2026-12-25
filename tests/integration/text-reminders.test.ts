import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {drainNotices} from '../../src/server/automations';
import {runBookingCleanup} from '../../src/server/booking-notices';
import {drainEffects} from '../../src/server/effects';
import {eraseClient} from '../../src/server/erase';
import {addDays} from '../../src/server/slots';
import {drainTexts, textDeps} from '../../src/server/texts';
import {env} from './support/cloudflare-workers';
import {Browser, configureEnv, DATABASE_URL, db, ownerSignedIn, resetDatabase, signedIn} from './support/harness';

/** Text reminders (C34): only after a tick, beside the reminder email, never twice, through the owner's Twilio (a fake here). */
const KEYS = {TWILIO_ACCOUNT_SID: `AC${'a1'.repeat(16)}`, TWILIO_AUTH_TOKEN: 'b2'.repeat(16), TWILIO_FROM: '+447700900000'};
const vars = env as Record<string, string | undefined>;
const slot = (hour = 10, days = 3) => `${addDays(new Date().toISOString().slice(0, 10), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const URL_OF = 'https://platform.example.test';

describe.skipIf(!DATABASE_URL)('text reminders (integration, real Postgres)', () => {
  let owner: Browser;
  let ip = 0;
  let asked: {url: string; to: string | null; from: string | null; service: string | null; body: string; auth: string | null}[] = [];
  let answer: () => Response | Promise<Response> = () => new Response('{"sid":"SM1"}', {status: 201});
  const real = textDeps.fetch;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    Object.assign(vars, KEYS);
    asked = [];
    answer = () => new Response('{"sid":"SM1"}', {status: 201});
    textDeps.fetch = async (url, init) => {
      const form = new URLSearchParams(String(init.body));
      asked.push({url, to: form.get('To'), from: form.get('From'), service: form.get('MessagingServiceSid'), body: form.get('Body') ?? '', auth: new Headers(init.headers).get('authorization')});
      return answer();
    };
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    // The reminder every site starts with (the reset empties the rules).
    await db.notificationRule.create({data: {trigger: 'before_start', offsetMin: 1440, recipient: 'guest', subject: 'Reminder: {{event}}', body: 'See you.', active: true}});
  });
  afterEach(() => {
    textDeps.fetch = real;
    for (const name of Object.keys(KEYS)) delete vars[name];
  });
  const service = async (over: Record<string, unknown> = {}) => {
    const made = await owner.post('/site-api/appointments/manage', {title: 'Haircut', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})), questions: [], ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
  };
  const turn = (on: boolean, by = owner) => by.request('PUT', '/site-api/text-reminders', {on});
  const page = async () => (await new Browser(app).get('/site-api/appointments/haircut')).json.appointment as {textReminder: boolean};
  const book = async (over: Record<string, unknown> = {}) => {
    const n = ++ip;
    const r = await new Browser(app, `198.51.100.${n}`).post('/site-api/bookings', {appointment: 'haircut', start: slot(), timezone: 'Europe/Paris', firstName: 'Ana', lastName: 'Ruiz', email: `g${n}@example.test`, answers: {}, ...over});
    return {...r, id: r.status === 201 ? (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id : 0};
  };
  const remind = async () => {
    await drainEffects(db, URL_OF);
    await db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "status" = 'pending'`;
    await drainNotices(db);
  };
  const texts = () => db.bookingText.findMany({select: {status: true, attempts: true, error: true}, orderBy: {id: 'asc'}});

  it('is off until the owner has the keys and turns it on', async () => {
    await service();
    expect((await owner.get('/site-api/text-reminders')).json).toEqual({on: false, keys: Object.keys(KEYS).map(name => ({name, state: 'ready'})), reminds: true, problem: null});
    expect((await page()).textReminder).toBe(false);
    // Not offered: a tick sent anyway keeps no number.
    const early = await book({textMe: true, textPhone: '+447700900111'});
    expect((await db.booking.findUniqueOrThrow({where: {id: early.id}, select: {textPhone: true}})).textPhone).toBeNull();

    delete vars.TWILIO_AUTH_TOKEN;
    vars.TWILIO_FROM = 'My Salon';
    const refused = await turn(true);
    expect([refused.status, refused.json.error]).toEqual([409, 'texts_keys_missing']);
    const said = await owner.get('/site-api/text-reminders');
    expect((said.json.keys as {state: string}[]).map(k => k.state)).toEqual(['ready', 'missing', 'invalid']);
    expect(JSON.stringify(said.json)).not.toContain(KEYS.TWILIO_ACCOUNT_SID);

    Object.assign(vars, KEYS);
    expect((await turn(true)).json).toMatchObject({on: true});
    expect((await page()).textReminder).toBe(true);
    const member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    expect([(await turn(false, member)).status, (await member.get('/site-api/text-reminders')).status]).toEqual([403, 403]);
    // Clients who get no reminder email are not offered a text.
    await db.notificationRule.updateMany({where: {trigger: 'before_start', recipient: 'guest'}, data: {active: false}});
    expect((await page()).textReminder).toBe(false);
  });

  it('one text with the reminder email, only to who ticked, in their time and never twice', async () => {
    await service();
    await turn(true);
    expect((await book({textMe: true})).json.fields).toEqual({textPhone: 'Enter your phone number.'});
    expect((await book({textMe: true, textPhone: '12345'})).json.fields).toHaveProperty('textPhone');
    const yes = await book({textMe: true, textPhone: '+44 7700 900111'});
    expect(yes.status, JSON.stringify(yes.json)).toBe(201);
    // A number without the tick is not a yes.
    await book({start: slot(15), textPhone: '+447700900222'});
    expect(await db.booking.findUniqueOrThrow({where: {id: yes.id}, select: {textPhone: true, textYesAt: true}})).toEqual({textPhone: '+447700900111', textYesAt: expect.any(Date)});

    await remind();
    await Promise.all([drainTexts(db), drainTexts(db)]);
    await remind();
    await drainTexts(db);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({url: `https://api.twilio.com/2010-04-01/Accounts/${KEYS.TWILIO_ACCOUNT_SID}/Messages.json`, to: '+447700900111', from: KEYS.TWILIO_FROM, service: null, auth: `Basic ${btoa(`${KEYS.TWILIO_ACCOUNT_SID}:${KEYS.TWILIO_AUTH_TOKEN}`)}`});
    expect(asked[0]!.body).toMatch(/a reminder of Haircut, .*(Europe\/Paris)\)\. Reply STOP to stop these texts\.$/);
    expect(await texts()).toEqual([{status: 'sent', attempts: 1, error: null}]);
  });

  it('is in the client’s language, from a messaging service, to the number they are called on', async () => {
    await service({locations: [{kind: 'PHONE_INVITEE'}]});
    await turn(true);
    vars.TWILIO_FROM = `MG${'c3'.repeat(16)}`;
    await owner.request('PUT', '/site-api/booking-settings', {clientLanguage: 'en', clientLanguages: ['de']});
    const b = await book({textMe: true, phone: '+4915112345678'});
    expect(b.status, JSON.stringify(b.json)).toBe(201);
    await db.booking.update({where: {id: b.id}, data: {locale: 'de'}});
    await remind();
    await drainTexts(db);
    expect(asked).toMatchObject([{to: '+4915112345678', from: null, service: vars.TWILIO_FROM}]);
    expect(asked[0]!.body).toContain('Erinnerung an Haircut');
  });

  it('waits when Twilio is busy, and never repeats one that may have gone out', async () => {
    const quiet = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await service();
    await turn(true);
    await book({textMe: true, textPhone: '+447700900111'});
    await remind();
    answer = () => new Response('{"code":20429,"message":"to +447700900111"}', {status: 429});
    await drainTexts(db);
    expect(await texts()).toEqual([{status: 'pending', attempts: 1, error: '20429'}]);
    await drainTexts(db);
    expect(asked).toHaveLength(1);

    const again = () => db.$executeRaw`UPDATE "booking_texts" SET "next_at" = now() - interval '1 second'`;
    await again();
    answer = () => Promise.reject(Object.assign(new Error('timeout +447700900111'), {name: 'TimeoutError'}));
    await drainTexts(db);
    await again();
    await drainTexts(db);
    expect(asked).toHaveLength(2);
    expect(await texts()).toEqual([{status: 'failed', attempts: 2, error: 'timeout'}]);
    expect((await owner.get('/site-api/text-reminders')).json.problem).toMatchObject({code: 'timeout'});
    expect(JSON.stringify(quiet.mock.calls)).not.toContain('447700900111');
    quiet.mockRestore();
  });

  it('a cancelled or moved booking, or texts turned off, sends nothing', async () => {
    await service();
    await turn(true);
    const a = await book({textMe: true, textPhone: '+447700900111'});
    const b = await book({start: slot(15), textMe: true, textPhone: '+447700900222'});
    await remind();
    await db.booking.update({where: {id: a.id}, data: {status: 'CANCELLED'}});
    await db.booking.update({where: {id: b.id}, data: {startsAt: new Date(slot(16)), endsAt: new Date(slot(17))}});
    await drainTexts(db);
    expect((await texts()).map(t => t.status)).toEqual(['skipped', 'skipped']);
    await turn(false);
    await book({start: slot(18), textMe: true, textPhone: '+447700900333'});
    await remind();
    await drainTexts(db);
    expect([asked.length, await db.bookingText.count()]).toEqual([0, 2]);
  });

  it('is erased with the client, and goes after 30 days', async () => {
    await service();
    await turn(true);
    const a = await book({textMe: true, textPhone: '+447700900111'});
    await book({start: slot(15), textMe: true, textPhone: '+447700900222'});
    await remind();
    await drainTexts(db);
    expect(await db.bookingText.count()).toBe(2);
    await db.booking.update({where: {id: a.id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    expect(await eraseClient(db, {kind: 'g', id: a.id})).toEqual({done: 1});
    expect(await db.booking.findUniqueOrThrow({where: {id: a.id}, select: {textPhone: true, textYesAt: true}})).toEqual({textPhone: null, textYesAt: null});
    expect(await db.bookingText.count()).toBe(1);
    await db.bookingText.updateMany({data: {createdAt: new Date(Date.now() - 31 * 86_400_000)}});
    await runBookingCleanup(db);
    expect(await db.bookingText.count()).toBe(0);
  });
});
