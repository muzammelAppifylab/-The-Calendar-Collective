import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {formatWhen} from '../../src/server/booking-notices';
import {loadBookingSettings} from '../../src/server/routes/booking-settings';
import {pageLanguage} from '../../src/server/client-language';
import {runEffectsJob} from '../../src/server/effects';
import {addDays} from '../../src/server/slots';
import {languageOf} from '../../src/lib/i18n/languages';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn} from './support/harness';

/**
 * Pages and emails for clients in their own language, against a real Postgres (docs/LANGUAGES.md): what a booking keeps, who
 * writes in which language, the setting, and that nothing shared holds one person's language.
 */

const today = () => new Date().toISOString().slice(0, 10);
const slot = (hour = 10, days = 2) => `${addDays(today(), days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const appointment = (over: Record<string, unknown> = {}) => ({
  title: 'Intro call',
  durationMin: 60,
  timezone: 'UTC',
  minNoticeMin: 0,
  status: 'LIVE',
  meetingUrl: 'https://meet.example.test/room',
  weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})),
  ...over,
});
const booking = (over: Record<string, unknown> = {}) => ({
  appointment: 'intro-call',
  start: slot(),
  timezone: 'Europe/Madrid',
  firstName: 'Maria',
  lastName: 'Lopez',
  email: 'maria@example.test',
  answers: {},
  ...over,
});
const SETTINGS = '/site-api/booking-settings';
const said = (lang: string) => ({'x-client-language': lang});
const mailTo = (to: string) => emails.filter(e => e.to === to);
const tokenOf = (to: string) => [...emails].reverse().find(e => e.to === to && e.path?.startsWith('/book/manage/'))!.path!.split('/')[3]!;
const row = (email = 'maria@example.test') => db.booking.findFirstOrThrow({where: {email}, orderBy: {id: 'desc'}, select: {id: true, locale: true, startsAt: true, status: true}});
const makeDue = () => db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "status" = 'pending'`;

describe.skipIf(!DATABASE_URL)('languages for clients (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let visits = 0;
  const visitor = () => new Browser(app, `198.51.100.${(visits = (visits % 250) + 1)}`);
  const offer = async (clientLanguage: string, clientLanguages: string[]) => {
    const saved = await owner.request('PUT', SETTINGS, {clientLanguage, clientLanguages});
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
  };
  const make = async (over: Record<string, unknown> = {}) => expect((await owner.post('/site-api/appointments/manage', appointment(over))).status).toBe(201);
  const book = (over: Record<string, unknown> = {}, headers: Record<string, string> = {}, who = visitor()) => who.request('POST', '/site-api/bookings', booking(over), headers);

  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    await owner.get('/site-api/me');
  });

  it('booked in Spanish: the booking keeps it, and its confirmation, reminder and cancellation are Spanish, whoever sends them', async () => {
    await offer('en', ['es', 'ar']);
    await make({reminderMin: 60});
    const made = await book({}, said('es'));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const b = await row();
    expect(b.locale).toBe('es');

    const [confirmed] = mailTo('maria@example.test');
    expect(confirmed!.subject).toBe('Confirmada: Intro call');
    expect(confirmed!.text).toContain('Tu reserva está confirmada.');
    expect(confirmed!.text).toContain(formatWhen(b.startsAt, 'Europe/Madrid', 'es'));
    expect(confirmed!.html).toContain('lang="es"');
    expect(confirmed!.text).not.toMatch(/Your booking|When:|Join:|Hi Maria/);
    // The host reads the dashboard's language.
    expect(emails.filter(e => e.to !== 'maria@example.test' && /booking/i.test(e.subject ?? '')).every(e => !/reserva/i.test(`${e.subject}${e.text}`))).toBe(true);

    // The booking's own page reads what it was made in, for anybody who opens the link.
    const view = await visitor().get(`/site-api/bookings/by-token/${tokenOf('maria@example.test')}`);
    expect(view.json.booking).toMatchObject({language: 'es'});

    // A job sends the reminder: nobody's browser is there to say a language.
    emails.length = 0;
    await makeDue();
    await runEffectsJob(db, {});
    const [reminder] = mailTo('maria@example.test');
    expect(reminder!.subject).toBe('Recordatorio: Intro call');
    expect(reminder!.text).toContain('Hola, Maria');

    // Staff cancel, on an English dashboard.
    emails.length = 0;
    expect((await owner.post(`/site-api/bookings/admin/${b.id}/cancel`, {reason: 'Estoy enferma'})).status).toBe(200);
    const [cancelled] = mailTo('maria@example.test');
    expect(cancelled!.subject).toBe('Cancelada: Intro call');
    expect(cancelled!.text).toContain('Estoy enferma');
    expect(cancelled!.text).not.toMatch(/cancelled|When:/);
  });

  it('Arabic is written from the right, with the date in Arabic', async () => {
    await offer('en', ['ar']);
    await make();
    expect((await book({}, said('ar'))).status).toBe(201);
    const [mail] = mailTo('maria@example.test');
    expect(mail!.html).toMatch(/lang="ar"[^>]*dir="rtl"|dir="rtl"[^>]*lang="ar"/);
    expect(mail!.text).toMatch(/[\u0600-\u06ff]/);
    expect(mail!.text).not.toMatch(/Your booking|When:/);
  });

  // A row per language: the page a browser that asks for it gets, then the email of a booking made there.
  it.each([
    {lang: 'fr', browser: 'fr-CA,fr;q=0.9', title: 'Réserver Intro call', button: 'Confirmer la réservation', subject: 'Confirmée\u00a0: Intro call', says: 'Votre réservation est confirmée.'},
    {lang: 'de', browser: 'de-AT', title: 'Intro call buchen', button: 'Buchung bestätigen', subject: 'Bestätigt: Intro call', says: 'Ihre Buchung ist bestätigt.'},
    {lang: 'pt-BR', browser: 'pt-PT,pt;q=0.9', title: 'Agendar Intro call', button: 'Confirmar agendamento', subject: 'Confirmado: Intro call', says: 'Seu agendamento está confirmado.'},
    {lang: 'it', browser: 'it-CH', title: 'Prenota Intro call', button: 'Conferma prenotazione', subject: 'Confermata: Intro call', says: 'La sua prenotazione è confermata.'},
    {lang: 'nl', browser: 'nl-BE', title: 'Intro call boeken', button: 'Boeking bevestigen', subject: 'Bevestigd: Intro call', says: 'Uw boeking is bevestigd.'},
    {lang: 'bn', browser: 'bn-BD', title: 'Intro call বুক করুন', button: 'বুকিং নিশ্চিত করুন', subject: 'নিশ্চিত হয়েছে: Intro call', says: 'আপনার বুকিং নিশ্চিত হয়েছে।'},
  ] as const)('the booking page and the confirmation in $lang', async ({lang, browser, title, button, subject, says}) => {
    await offer('en', [lang]);
    await make();
    const page = pageLanguage(new Request('https://site.example.test/book/intro-call/', {headers: {'accept-language': browser}}), await loadBookingSettings(db));
    expect([page.lang, page.dir, page.t('page.book', {title: 'Intro call'})]).toEqual([lang, 'ltr', title]);
    expect([page.texts.lang, page.texts.texts['book.confirm']]).toEqual([lang, button]);

    const made = await book({}, said(page.texts.lang));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const b = await row();
    expect(b.locale).toBe(lang);
    const [mail] = mailTo('maria@example.test');
    expect(mail!.subject).toBe(subject);
    expect(mail!.text).toContain(says);
    expect(mail!.text).toContain(formatWhen(b.startsAt, 'Europe/Madrid', languageOf(lang).tag));
    expect(mail!.html).toContain(`lang="${lang}"`);
    expect(mail!.text).not.toMatch(/Your booking|When:|Join:|Hi Maria|Need to|\{@|undefined/);
    expect((await visitor().get(`/site-api/bookings/by-token/${tokenOf('maria@example.test')}`)).json.booking).toMatchObject({language: lang});
  });

  it('a language the owner does not offer is not kept; without one the default writes', async () => {
    await make();
    // English alone: a page that says Spanish changes nothing.
    expect((await book({}, said('es'))).status).toBe(201);
    expect((await row()).locale).toBeNull();
    expect(mailTo('maria@example.test')[0]!.subject).toBe('Confirmed: Intro call');
    // Spanish by default: a booking that says nothing (made before, or by another program) reads the default.
    await offer('es', []);
    emails.length = 0;
    for (const [email, headers] of [['ana@example.test', {}], ['ben@example.test', said('xx')], ['cleo@example.test', said('en')]] as const) {
      expect((await book({email, start: slot(10, 3 + mailCount())}, headers)).status).toBe(201);
      expect((await row(email)).locale).toBeNull();
      expect(mailTo(email)[0]!.subject).toBe('Confirmada: Intro call');
    }
    // The owner stops offering it: later emails are in the default, the booking keeps what it was.
    await offer('en', ['es']);
    expect((await book({email: 'dora@example.test', start: slot(10, 9)}, said('es'))).status).toBe(201);
    await offer('en', []);
    emails.length = 0;
    const dora = await row('dora@example.test');
    expect(dora.locale).toBe('es');
    expect((await owner.post(`/site-api/bookings/admin/${dora.id}/cancel`, {})).status).toBe(200);
    expect(mailTo('dora@example.test')[0]!.subject).toMatch(/^Cancelled/);
  });
  const mailCount = () => new Set(emails.map(e => e.to).filter(to => to !== 'owner@example.test')).size;

  it('the choice on the booking’s page changes its later emails; only a language offered, only with its own link', async () => {
    await offer('en', ['es']);
    await make();
    expect((await book()).status).toBe(201);
    const token = tokenOf('maria@example.test');
    const path = `/site-api/bookings/by-token/${token}/language`;
    expect((await visitor().post(path, {language: 'ar'})).status).toBe(422);
    expect((await visitor().post(path, {language: 'nonsense'})).status).toBe(422);
    expect((await visitor().post(path, {})).status).toBe(422);
    expect((await row()).locale).toBeNull();
    expect((await visitor().post(`/site-api/bookings/by-token/${'x'.repeat(token.length)}/language`, {language: 'es'})).status).toBe(404);
    expect((await row()).locale).toBeNull();
    expect((await visitor().post(path, {language: 'es'})).status).toBe(200);
    expect((await row()).locale).toBe('es');
    emails.length = 0;
    expect((await visitor().post(`/site-api/bookings/by-token/${token}/cancel`, {})).status).toBe(200);
    expect(mailTo('maria@example.test')[0]!.subject).toBe('Cancelada: Intro call');
  });

  it('what the server refuses is said in the page’s language, with the same code', async () => {
    await offer('en', ['es']);
    await make({emailRule: 'ALLOW', emailDomains: ['acme.test']});
    const [en, es] = [await book(), await book({}, said('es'))];
    expect([en.status, es.status]).toEqual([422, 422]);
    expect((en.json.fields as Record<string, string>).email).toBe('Only email addresses at acme.test can book this.');
    expect((es.json.fields as Record<string, string>).email).toContain('acme.test');
    expect((es.json.fields as Record<string, string>).email).not.toMatch(/Only|addresses/);
    expect(es.json.error).toBe(en.json.error);
    expect(es.json.message).not.toBe(en.json.message);
  });

  it('the setting: who may change it, and what it takes', async () => {
    for (const who of [visitor(), member]) expect([401, 403]).toContain((await who.request('PUT', SETTINGS, {clientLanguage: 'es', clientLanguages: []})).status);
    const put = (body: Record<string, unknown>) => owner.request('PUT', SETTINGS, body);
    expect((await put({clientLanguage: 'xx', clientLanguages: []})).json.fields).toHaveProperty('clientLanguage');
    expect((await put({clientLanguage: 'en', clientLanguages: ['xx']})).json.fields).toHaveProperty('clientLanguages');
    expect((await put({clientLanguage: 'en', clientLanguages: ['es', 'es']})).json.fields).toHaveProperty('clientLanguages');
    expect((await put({clientLanguages: ['es']})).json.fields).toHaveProperty('clientLanguage');
    // Off is invisible: no new keys in what everybody reads.
    await offer('en', []);
    expect((await visitor().get(SETTINGS)).json.settings).not.toHaveProperty('clientLanguage');
    // The default among the others counts once.
    await offer('es', ['es', 'en']);
    expect((await visitor().get(SETTINGS)).json.settings).toMatchObject({clientLanguage: 'es', clientLanguages: ['en']});
    await offer('en', []);
    expect((await visitor().get(SETTINGS)).json.settings).not.toHaveProperty('clientLanguages');
  });

  it('nothing shared holds one person’s language', async () => {
    await offer('en', ['es', 'ar']);
    await make();
    const asked = (path: string, lang: string) => visitor().request('GET', path, undefined, {...said(lang), 'accept-language': lang, cookie: `client_language=${lang}`});
    // What a cache may keep is the same for everybody, whatever language they ask in, and no answer sets the choice.
    for (const path of [SETTINGS, '/site-api/appointments', '/site-api/appointments/intro-call']) {
      const [es, ar, en] = [await asked(path, 'es'), await asked(path, 'ar'), await asked(path, 'en')];
      expect(es.json, path).toEqual(en.json);
      expect(ar.json, path).toEqual(en.json);
      expect(es.headers.get('set-cookie') ?? '', path).not.toContain('language');
    }
    // The times say sentences ("Nobody is free…"), so they are nobody's to keep.
    const times = await asked(`/site-api/appointments/intro-call/slots?from=${today()}&to=${addDays(today(), 3)}&tz=UTC`, 'es');
    expect(times.headers.get('cache-control')).toContain('no-store');
    // One after another from the same settings: each request's own.
    const settings = await loadBookingSettings(db);
    const page = (headers: Record<string, string>, query = '') => pageLanguage(new Request(`https://site.example.test/book/intro-call${query}`, {headers}), settings).lang;
    expect(page({'accept-language': 'es-MX,es;q=0.9'})).toBe('es');
    expect(page({'accept-language': 'de-DE'})).toBe('en');
    expect(page({'accept-language': 'es', cookie: 'client_language=ar'})).toBe('ar');
    expect(page({'accept-language': 'es', cookie: 'client_language=ar'}, '?lang=en')).toBe('en');
    expect(page({})).toBe('en');
  });
});
