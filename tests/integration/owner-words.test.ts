import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {pageLanguage} from '../../src/server/client-language';
import {runEffectsJob} from '../../src/server/effects';
import {loadBookingSettings} from '../../src/server/routes/booking-settings';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn, userId} from './support/harness';

/**
 * What the owner writes in the languages they offer, and their corrections of ours, against a real Postgres
 * (docs/LANGUAGES.md): who may write it, where clients read it, and that a choice stays the one value everybody else reads.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const service = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  meetingUrl: 'https://meet.example.test/room',
  weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
  ...over,
});
const SETTINGS = '/site-api/booking-settings';
const TEXTS = `${SETTINGS}/translations`;
const said = (lang: string) => ({'x-client-language': lang});
const mailTo = (to: string) => emails.filter(e => e.to === to);
const tokenOf = (to: string) => [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;
const makeDue = () => db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "status" = 'pending'`;
type Made = {id: number; questions: {id: number; label: string; texts?: unknown}[]; texts?: unknown};

describe.skipIf(!DATABASE_URL)('the owner’s words in each language (integration, real Postgres)', () => {
  let owner: Browser;
  let host: Browser;
  let member: Browser;
  let visits = 0;
  const visitor = () => new Browser(app, `198.51.100.${(visits = (visits % 250) + 1)}`);
  const offer = async (...clientLanguages: string[]) => expect((await owner.request('PUT', SETTINGS, {clientLanguage: 'en', clientLanguages})).status).toBe(200);
  const make = async (over: Record<string, unknown> = {}, who = owner) => {
    const made = await who.post('/site-api/appointments/manage', service(over));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.appointment as Made;
  };
  const edit = (id: number, body: Record<string, unknown>, who = owner) => who.request('PATCH', `/site-api/appointments/manage/${id}`, body);
  const book = (over: Record<string, unknown> = {}, lang?: string) =>
    visitor().request('POST', '/site-api/bookings', {appointment: 'intro-call', start: slot(), timezone: 'Europe/Madrid', firstName: 'Maria', lastName: 'Lopez', email: 'maria@example.test', answers: {}, ...over}, lang ? said(lang) : {});
  const correct = (body: Record<string, unknown>, who = owner) => who.request('PUT', TEXTS, body);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    host = await signedIn(app, 'host@example.test', undefined, '203.0.113.2');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    await owner.get('/site-api/me');
    const role = await db.role.upsert({where: {slug: 'host'}, create: {slug: 'host', name: 'host'}, update: {}, select: {id: true}});
    const perms = await db.permission.findMany({where: {codename: {in: ['site:appointment:manage_own', 'site:booking:read_own', 'site:booking:manage_own']}}, select: {id: true}});
    await db.rolePermission.createMany({data: perms.map(p => ({roleId: role.id, permissionId: p.id})), skipDuplicates: true});
    await db.userRole.create({data: {userId: await userId('host@example.test'), roleId: role.id}});
  });

  it('with nothing written, no answer says anything about it', async () => {
    const a = await make({questions: [{label: 'When?', kind: 'select', required: false, options: ['Morning', 'Evening']}]});
    expect(JSON.stringify(a)).not.toContain('"texts"');
    for (const path of [SETTINGS, '/site-api/appointments/intro-call', '/site-api/automations']) expect(JSON.stringify((await owner.get(path)).json), path).not.toMatch(/"texts"|"corrections"/);
    expect((await book()).status).toBe(201);
    expect(JSON.stringify((await visitor().get(`/site-api/bookings/by-token/${tokenOf('maria@example.test')}`)).json)).not.toContain('"texts"');
  });

  it('a service in Spanish: the page, the answer, the emails and the calendar file; the host and everybody else as typed', async () => {
    await offer('es', 'ar');
    const a = await make({policyText: 'Tell us a day before.', texts: {title: {es: 'Primera llamada'}, policyText: {es: 'Avísanos un día antes.'}, calendarText: {es: 'solo mío'}}}, host);
    const seen = (await visitor().get('/site-api/appointments/intro-call')).json.appointment as Made;
    expect(seen.texts).toEqual({title: {es: 'Primera llamada'}, policyText: {es: 'Avísanos un día antes.'}});

    const made = await book({}, 'es');
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect(made.json.booking).toMatchObject({appointment: {title: 'Primera llamada'}, policyText: 'Avísanos un día antes.', calendar: {title: 'Primera llamada', text: 'solo mío'}});
    const [mail] = mailTo('maria@example.test');
    expect(mail!.subject).toBe('Confirmada: Primera llamada');
    expect(mail!.text).not.toContain('Intro call');
    expect(mailTo('host@example.test').some(e => e.subject === 'New booking: Intro call')).toBe(true);
    const token = tokenOf('maria@example.test');
    expect((await visitor().get(`/site-api/bookings/by-token/${token}`)).json.booking).toMatchObject({appointment: {title: 'Intro call', texts: {title: {es: 'Primera llamada'}}}, calendar: {title: 'Intro call', texts: {title: {es: 'Primera llamada'}}}});
    const file = await app.request(`https://shop.example.test/site-api/bookings/by-token/${token}/invite.ics`);
    expect(await file.text()).toContain('SUMMARY:Primera llamada');

    // Nothing written in Arabic: as it was typed.
    expect((await book({email: 'omar@example.test', start: slot(12)}, 'ar')).json.booking).toMatchObject({appointment: {title: 'Intro call'}});

    // A field sent takes the place of that field; the others stay; an empty one is as typed again.
    expect((await edit(a.id, {texts: {title: {es: ''}}})).json.appointment).toMatchObject({texts: {policyText: {es: 'Avísanos un día antes.'}}});
    expect((await visitor().get('/site-api/appointments/intro-call')).json.appointment).toMatchObject({texts: {policyText: {es: 'Avísanos un día antes.'}}});
    // An edit that says nothing about them leaves them.
    expect((await edit(a.id, {title: 'First call'})).json.appointment).toMatchObject({title: 'First call', texts: {calendarText: {es: 'solo mío'}}});
  });

  it('checks what is sent, and only who may change the service may write it', async () => {
    await offer('es');
    const a = await make();
    const wrong = await edit(a.id, {texts: {title: {es: 'x'.repeat(500)}}});
    expect(wrong.status).toBe(422);
    expect((wrong.json.fields as Record<string, string>)['texts.title.es']).toMatch(/^Spanish: Use at most/);
    for (const texts of ['x', {slug: {es: 'x'}}, {title: {xx: 'x'}}, {title: {es: 3}}]) expect((await edit(a.id, {texts})).status, JSON.stringify(texts)).toBe(422);
    expect((await edit(a.id, {texts: {title: {es: 'Mía'}}}, member)).status).toBe(403);
    expect((await edit(a.id, {texts: {title: {es: 'Mía'}}}, host)).status).toBe(404);
    expect((await edit(a.id, {texts: {title: {es: 'Mía'}}}, visitor())).status).toBe(401);
    expect(await db.appointment.findUniqueOrThrow({where: {id: a.id}, select: {texts: true}})).toEqual({texts: {}});
    const mine = await make({title: 'My own'}, host);
    expect((await edit(mine.id, {texts: {title: {es: 'Mía'}}}, host)).status).toBe(200);
  });

  it('a choice keeps one value: Spanish on the page, what was typed in the answer, the reminder in Spanish', async () => {
    await offer('es', 'ar');
    const a = await make({questions: [{label: 'When?', kind: 'select', required: true, options: ['Morning', 'Evening'], texts: {label: {es: '¿Cuándo?'}, '=Morning': {es: 'Por la mañana'}, '=Gone': {es: 'x'}}}]});
    const [q] = a.questions;
    expect(q!.texts).toEqual({label: {es: '¿Cuándo?'}, '=Morning': {es: 'Por la mañana'}});
    expect((await visitor().get('/site-api/appointments/intro-call')).json.appointment).toMatchObject({questions: [{label: 'When?', options: ['Morning', 'Evening'], texts: q!.texts}]});
    // What the page shows is not a value.
    expect((await book({answers: {[q!.id]: 'Por la mañana'}}, 'es')).status).toBe(422);
    const rule = {appointmentId: a.id, trigger: 'before_start', offsetMin: 60, recipient: 'guest', subject: 'Soon: {{event}}', body: `You said {{answer_${q!.id}}}. See you.`};
    const texts = {subject: {es: 'Pronto: {{event}}'}, body: {es: `Dijiste {{answer_${q!.id}}}. Hasta pronto.`}};
    expect((await owner.post('/site-api/automations', {...rule, texts})).status).toBe(201);
    expect((await book({answers: {[q!.id]: 'Morning'}}, 'es')).status).toBe(201);
    expect((await book({answers: {[q!.id]: 'Morning'}, email: 'omar@example.test', start: slot(14)}, 'ar')).status).toBe(201);
    const kept = await db.booking.findFirstOrThrow({where: {email: 'maria@example.test'}, select: {answers: true}});
    expect(JSON.stringify(kept.answers)).toContain('Morning');
    expect(JSON.stringify(kept.answers)).not.toContain('mañana');

    emails.length = 0;
    await makeDue();
    await runEffectsJob(db, {});
    const [es] = mailTo('maria@example.test');
    expect(es!.subject).toBe('Pronto: Intro call');
    expect(es!.text).toContain('Dijiste Por la mañana. Hasta pronto.');
    expect(es!.html).toMatch(/^<div lang="es" dir="ltr"/);
    // Nothing written for Arabic: the English text says it is English, so its full stops stay where they belong.
    const [ar] = mailTo('omar@example.test');
    expect(ar!.text).toContain('You said Morning. See you.');
    expect(ar!.html).toMatch(/^<div lang="en" dir="ltr"/);
  });

  it('an automation’s variables are checked in every language, as in the text itself', async () => {
    await offer('es');
    const rule = {appointmentId: null, trigger: 'booked', offsetMin: 0, recipient: 'guest', subject: 'Hello', body: 'Hello {{nobody}}'};
    const plain = await owner.post('/site-api/automations', rule);
    const es = await owner.post('/site-api/automations', {...rule, body: 'Hello', texts: {body: {es: 'Hola {{nobody}}'}}});
    expect([plain.status, es.status]).toEqual([422, 422]);
    expect((es.json.fields as Record<string, string>)['texts.body.es']).toBe(`Spanish: ${(plain.json.fields as Record<string, string>).body}`);
    // An answer of a question this rule can't ask.
    expect((await owner.post('/site-api/automations', {...rule, body: 'Hello', texts: {body: {es: 'Hola {{answer_999999}}'}}})).json.fields).toHaveProperty('texts.body.es');
    expect((await member.post('/site-api/automations', {...rule, body: 'Hello', texts: {body: {es: 'Hola'}}})).status).toBe(403);
  });

  it('the words for the roles, and the yes to news emails, in Spanish', async () => {
    await offer('es');
    const put = (body: Record<string, unknown>, who = owner) => who.request('PUT', SETTINGS, body);
    expect((await put({wordHost: 'Coach', newsEnabled: true, newsText: 'Send me news', texts: {wordHost: {es: 'entrenadora'}, newsText: {es: 'Quiero noticias'}}})).status).toBe(200);
    expect((await put({texts: {wordHost: {es: 'dos 2'}}})).json.fields).toHaveProperty('texts.wordHost.es');
    expect((await put({texts: {wordHost: {es: 'x'}}}, member)).status).toBe(403);
    const settings = await loadBookingSettings(db);
    const page = (lang: string) => pageLanguage(new Request(`https://shop.example.test/book/intro-call/?lang=${lang}`), settings);
    expect(page('es').t('contact.hostIfChange')).toContain('entrenadora');
    expect(page('en').say('Contact the host.')).toBe('Contact the coach.');
    await make();
    expect((await book({news: true}, 'es')).status).toBe(201);
    expect(JSON.stringify(await db.emailConsent.findMany())).toContain('Quiero noticias');
    // A correction of the words alone leaves the others.
    expect((await put({texts: {wordHost: {}}})).json.settings).toMatchObject({wordHost: 'Coach', texts: {newsText: {es: 'Quiero noticias'}}});
  });

  it('a correction is read at once, on the page and in an email, and can be taken back', async () => {
    await offer('es');
    await make();
    const settings = () => loadBookingSettings(db);
    const button = async () => pageLanguage(new Request('https://shop.example.test/?lang=es'), await settings()).texts.texts['book.confirm'];
    expect(await button()).toBe('Confirmar reserva');
    expect((await correct({language: 'es', key: 'book.confirm', text: 'Reservar ya'})).status).toBe(200);
    expect((await correct({language: 'es', key: 'mail.confirmed', text: '¡Listo, te esperamos!'})).status).toBe(200);
    expect(await button()).toBe('Reservar ya');
    expect((await book({}, 'es')).status).toBe(201);
    expect(mailTo('maria@example.test')[0]!.text).toContain('¡Listo, te esperamos!');
    const list = (await owner.get(`${TEXTS}/es`)).json.items as {key: string; ours: string; yours?: string}[];
    expect(list.filter(i => i.yours).map(i => [i.key, i.ours, i.yours])).toEqual(expect.arrayContaining([['book.confirm', 'Confirmar reserva', 'Reservar ya']]));
    // What the server refuses is said in the corrected words too.
    expect((await correct({language: 'es', key: 'time.taken', text: 'Esa hora ya voló.'})).status).toBe(200);
    expect((await book({email: 'ana@example.test'}, 'es')).json.message).toBe('Esa hora ya voló.');

    expect((await correct({language: 'es', key: 'book.confirm', text: null})).status).toBe(200);
    expect(await button()).toBe('Confirmar reserva');
    // The log says which text, never its words.
    const log = JSON.stringify(await db.auditEvent.findMany({where: {action: 'translation_changed'}}), (_k, v) => (typeof v === 'bigint' ? String(v) : v));
    expect(log).toContain('mail.confirmed');
    expect(log).not.toContain('esperamos');
  });

  it('a correction without one of its variables is refused, and so is whoever may not change the settings', async () => {
    await offer('es');
    const wrong = await correct({language: 'es', key: 'mail.confirmed.subject', text: 'Confirmada'});
    expect([wrong.status, (wrong.json.fields as Record<string, string>).text]).toEqual([422, '{title} is missing. Put it back where it belongs.']);
    expect((await correct({language: 'en', key: 'mail.confirmed', text: 'x'})).status).toBe(404);
    expect((await correct({language: 'es', key: 'no.such', text: 'x'})).status).toBe(404);
    expect((await correct({language: 'es', key: 'mail.confirmed', text: 'x'}, member)).status).toBe(403);
    expect((await correct({language: 'es', key: 'mail.confirmed', text: 'x'}, visitor())).status).toBe(401);
    expect((await member.get(`${TEXTS}/es`)).status).toBe(403);
    expect((await owner.get(`${TEXTS}/en`)).status).toBe(404);
    expect(await loadBookingSettings(db)).not.toHaveProperty('corrections');
  });

  it('a template’s texts go to its copies, and are locked there with their part', async () => {
    await offer('es');
    const t = await make({isTemplate: true, status: 'DRAFT', reminderMin: null, description: 'About us', texts: {title: {es: 'Primera llamada'}, description: {es: 'Nosotros'}}, questions: [{label: 'When?', kind: 'text', required: false, texts: {label: {es: '¿Cuándo?'}}}]});
    const shared = await owner.request('PUT', `/site-api/templates/${t.id}`, {locks: ['title', 'questions'], groupId: null, forGroup: false, hostIds: [await userId('host@example.test')], startLive: true});
    expect(shared.status, JSON.stringify(shared.json)).toBe(200);
    const copy = (shared.json.template as {copies: {id: number}[]}).copies[0]!.id;
    const read = async () => (await host.get(`/site-api/appointments/manage/${copy}`)).json.appointment as Made;
    expect(await read()).toMatchObject({texts: {title: {es: 'Primera llamada'}, description: {es: 'Nosotros'}}, questions: [{texts: {label: {es: '¿Cuándo?'}}}]});
    // Their own part they may write; the locked one they may not.
    expect((await edit(copy, {texts: {title: {es: 'Mía'}}}, host)).status).toBe(422);
    expect((await edit(copy, {texts: {description: {es: 'Yo'}}}, host)).status).toBe(200);
    // The template changes: the locked part follows, what the host wrote stays.
    expect((await edit(t.id, {texts: {title: {es: 'La primera'}, description: {es: 'Otra cosa'}}})).status).toBe(200);
    expect((await read()).texts).toEqual({title: {es: 'La primera'}, description: {es: 'Yo'}});
  });
});
