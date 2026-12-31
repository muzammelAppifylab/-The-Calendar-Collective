import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import '../../src/server/background';
import {readyText} from '../../src/lib/automations';
import {app} from '../../src/server/app';
import {wakeCampaigns} from '../../src/server/campaigns';
import {pageLanguage} from '../../src/server/client-language';
import {runEffectsJob} from '../../src/server/effects';
import {ticketPath} from '../../src/server/events';
import {loadBookingSettings} from '../../src/server/routes/booking-settings';
import {addDays} from '../../src/server/slots';
import {sendUnfinished} from '../../src/server/unfinished';
import {Browser, configureEnv, DATABASE_URL, db, emails, ownerSignedIn, resetDatabase, signedIn} from './support/harness';
import {payPlatform, resetMoney} from './support/money';

/**
 * Everything a client does besides booking, in their own language (docs/LANGUAGES.md), against a real Postgres: what a poll
 * answer, a place on the waiting list, a booking not finished and a ticket keep, and what is emailed later from it.
 */
type Json = Record<string, any>;
const day = (n = 3) => addDays(new Date().toISOString().slice(0, 10), n);
const at = (hour: number, days = 3) => `${day(days)}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const key = () => ({'idempotency-key': `test-${crypto.randomUUID()}`});
const said = (lang: string): Record<string, string> => (lang === 'en' ? {} : {'x-client-language': lang});
const mail = (name: string) => emails.filter(m => m.to === `${name}@example.test`);
/** Words of the English emails, which none in another language may hold. */
const ENGLISH = /\b(Hi|Hello|When|Where|Ticket|Your|Open|your|the|we|you)\b/;

describe.skipIf(!DATABASE_URL)('languages for clients, besides bookings (integration, real Postgres)', () => {
  let owner: Browser;
  let ip = 0;
  const guest = () => new Browser(app, `198.51.100.${(ip++ % 250) + 1}`);
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    const saved = await owner.request('PUT', '/site-api/booking-settings', {guestBookingEnabled: true, guestPayEnabled: true, unfinishedEnabled: true, unfinishedHours: 3, clientLanguage: 'en', clientLanguages: ['es', 'ar']});
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    emails.length = 0;
  });

  it('the texts nobody wrote in a language yet: listed, saved one by one, and gone from the list', async () => {
    const made = await owner.post('/site-api/appointments/manage', {title: 'Yoga', description: 'Bring a mat', durationMin: 60, timezone: 'UTC', status: 'LIVE', weeklyHours: [{weekday: 1, start: '10:00', end: '12:00'}], questions: [{label: 'Level', kind: 'select', required: true, options: ['New', 'Old hand']}], texts: {title: {es: 'Yoga suave'}}, reminderMin: null});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const id = (made.json.appointment as Json).id as number;
    const list = async (lang = 'es') => (await owner.get(`/site-api/own-texts/${lang}`)).json.items as Json[];
    const labels = (items: Json[]) => items.map(i => [i.kind, i.field]);
    expect(labels(await list())).toEqual([['service', 'description'], ['question', 'label'], ['question', '=New'], ['question', '=Old hand']]);
    expect(labels(await list('ar'))[0]).toEqual(['service', 'title']);
    // An email in our own words is in every language already; one in the owner's is on the list.
    const mail = async (trigger: 'ended' | 'booked', over = {}) => expect((await owner.post('/site-api/automations', {appointmentId: id, trigger, offsetMin: 0, recipient: 'guest', ...readyText(trigger, 'guest'), ...over})).status).toBe(201);
    await mail('ended');
    await mail('booked', {subject: 'Bring your mat'});
    expect((await list()).filter(i => i.kind === 'email').map(i => [i.field, i.text])).toEqual([['subject', 'Bring your mat']]);
    await db.notificationRule.deleteMany();
    const question = (await list()).find(i => i.kind === 'question')!;
    expect((await owner.request('PUT', `/site-api/own-texts/questions/${question.id}`, {texts: {label: {es: 'Nivel'}, '=New': {es: 'Nuevo'}}})).status).toBe(200);
    expect((await owner.request('PATCH', `/site-api/appointments/manage/${id}`, {texts: {description: {es: 'Trae una esterilla'}}})).status).toBe(200);
    expect(labels(await list())).toEqual([['question', '=Old hand']]);
    const page = (await guest().get('/site-api/appointments/yoga')).json.appointment as Json;
    expect(page.questions[0].texts).toMatchObject({label: {es: 'Nivel'}, '=New': {es: 'Nuevo'}});
    expect(page.texts.title).toEqual({es: 'Yoga suave'});
    // The main language and one not offered have no list; a text too long is refused; a visitor sees and changes nothing.
    expect((await owner.get('/site-api/own-texts/en')).status).toBe(404);
    expect((await owner.get('/site-api/own-texts/de')).status).toBe(404);
    expect((await owner.request('PUT', `/site-api/own-texts/questions/${question.id}`, {texts: {label: {es: 'x'.repeat(201)}}})).status).toBe(422);
    expect((await guest().get('/site-api/own-texts/es')).status).toBe(401);
    expect((await guest().request('PUT', `/site-api/own-texts/questions/${question.id}`, {texts: {label: {es: 'x'}}})).status).toBe(401);
  });

  const service = async (over: Json = {}) => {
    const weeklyHours = Array.from({length: 7}, (_, weekday) => ({weekday, start: '10:00', end: '12:00'}));
    const made = await owner.post('/site-api/appointments/manage', {title: 'Yoga', durationMin: 60, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', weeklyHours, questions: [], ...over});
    expect(made.status, JSON.stringify(made.json)).toBe(201);
  };
  const book = async (hour: number, name: string, lang = 'en') => {
    const made = await guest().request('POST', '/site-api/bookings', {appointment: 'yoga', start: at(hour), timezone: 'UTC', firstName: name, lastName: 'B', email: `${name.toLowerCase()}@example.test`, answers: {}}, said(lang));
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return (await db.booking.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id;
  };
  const makeEvent = async (over: Json = {}) => {
    const kinds = [{id: null, name: 'Asiento', priceKey: null, seats: null, perPerson: 2}];
    const body = {title: 'Charla', description: '', startsAt: `${day(10)}T18:00`, endsAt: `${day(10)}T20:00`, timezone: 'UTC', place: {kind: 'ADDRESS', value: '1 High Street'}, opensAt: null, closesAt: null, seats: null, live: true, agenda: [], kinds, ...over};
    const r = await owner.request('POST', '/site-api/events/admin', body, key());
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.event as Json;
  };
  const signUp = async (e: Json, name: string, lang: string, over: Json = {}) => {
    const r = await guest().request('POST', `/site-api/events/by-slug/${e.slug}/sign-up`, {kindId: e.kinds[0].id, quantity: 1, name, email: `${name.toLowerCase()}@example.test`, ...over}, {...key(), ...said(lang)});
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    const path = await ticketPath((await db.eventSignup.findFirstOrThrow({orderBy: {id: 'desc'}, select: {id: true}})).id);
    return `/site-api/events/by-link/${path!.split('/')[2]}`;
  };

  it('a ticket got in Spanish: its email, its page and what is told to everybody later are Spanish; others’ are theirs', async () => {
    const e = await makeEvent();
    const maria = await signUp(e, 'Maria', 'es', {quantity: 2});
    const ben = await signUp(e, 'Ben', 'en');
    await signUp(e, 'Amal', 'ar');
    expect(await db.eventSignup.findMany({orderBy: {id: 'asc'}, select: {locale: true}})).toEqual([{locale: 'es'}, {locale: null}, {locale: 'ar'}]);
    expect(mail('maria')[0]!.subject).toBe('Tu entrada: Charla');
    expect(mail('maria')[0]!.text).toContain('2 entradas');
    expect(mail('maria')[0]!.text).not.toMatch(ENGLISH);
    expect(mail('ben')[0]!.subject).toBe('Your ticket: Charla');
    expect(mail('amal')[0]!.html).toContain('dir="rtl"');
    // The ticket's page opens in it, whoever holds the link.
    expect((await guest().get(maria)).json).toMatchObject({language: 'es'});
    expect((await guest().get(ben)).json).not.toHaveProperty('language');

    // Moved by staff, on an English dashboard.
    emails.length = 0;
    const now = (await owner.get(`/site-api/events/admin/${e.id}`)).json.event as Json;
    const moved = await owner.request('PUT', `/site-api/events/admin/${e.id}`, {...now.form, seen: now.seen, startsAt: `${day(12)}T18:00`, endsAt: `${day(12)}T20:00`, tell: true});
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    await wakeCampaigns(db);
    expect([mail('maria'), mail('ben'), mail('amal')].map(m => m.length)).toEqual([1, 1, 1]);
    expect(mail('maria')[0]!.subject).toBe('Nueva fecha o lugar: Charla');
    expect(mail('maria')[0]!.text).toContain('Maria');
    expect(mail('maria')[0]!.text).not.toMatch(ENGLISH);
    expect(mail('ben')[0]!.subject).toBe('New date or place: Charla');
    expect(mail('amal')[0]!.text).toMatch(/[\u0600-\u06ff]/);
    expect((await owner.get(`/site-api/events/admin/${e.id}`)).json.event).toMatchObject({notice: {kind: 'moved', status: 'sent', total: 3, sent: 3}});

    // One ticket cancelled, then all of it.
    emails.length = 0;
    const people = (await owner.get(`/site-api/events/admin/${e.id}/people?search=maria@example.test`)).json.items as Json[];
    expect((await owner.post(`/site-api/events/admin/${e.id}/people/${people[0]!.id}/cancel`)).status).toBe(200);
    expect(mail('maria')[0]!.subject).toBe('Tu entrada se ha cancelado: Charla');
    await signUp(e, 'Leo', 'es');
    emails.length = 0;
    expect((await owner.post(`/site-api/events/admin/${e.id}/cancel`)).status).toBe(200);
    await wakeCampaigns(db);
    expect(mail('leo').map(m => m.subject)).toEqual(['Cancelado: Charla']);
    expect(mail('ben').map(m => m.subject)).toEqual(['Cancelled: Charla']);
    expect(mail('maria')).toEqual([]);
  });

  it('money for a ticket that came too late: said in the ticket’s language', async () => {
    const e = await makeEvent({kinds: [{id: null, name: 'Asiento', priceKey: 'short-20', seats: null, perPerson: 1}]});
    const maria = await signUp(e, 'Maria', 'es');
    const checkout = ((await guest().request('POST', `${maria}/checkout`, {}, key())).json.checkout as {id: string}).id;
    expect((await owner.post(`/site-api/events/admin/${e.id}/cancel`)).status).toBe(200);
    emails.length = 0;
    await payPlatform(checkout);
    await runEffectsJob(db, {});
    expect(mail('maria').map(m => m.subject)).toEqual(['Te devolvemos el pago: Charla']);
    expect(mail('maria')[0]!.text).not.toMatch(ENGLISH);
    expect((await guest().get(maria)).json).toMatchObject({status: 'CANCELLED', refund: 'owed', language: 'es'});
  });

  it('what a sign-up is refused for is said in the page’s language, with the same code', async () => {
    const e = await makeEvent();
    const ask = (lang: string) => guest().request('POST', `/site-api/events/by-slug/${e.slug}/sign-up`, {kindId: e.kinds[0].id, quantity: 9, name: 'Ana', email: 'ana@example.test'}, {...key(), ...said(lang)});
    const [en, es] = [await ask('en'), await ask('es')];
    expect(es.status).toBe(en.status);
    expect(es.json.error).toBe(en.json.error);
    expect(JSON.stringify(es.json.fields)).toContain('Elige como máximo 2.');
    expect(JSON.stringify(en.json.fields)).not.toContain('Elige');
  });

  it('a poll: everybody who answered hears the time in the language they answered in', async () => {
    const made = await owner.request('POST', '/site-api/polls', {title: 'Cena', durationMin: 60, location: {kind: 'IN_PERSON', value: '1 High Street'}, timezone: 'UTC', times: [at(12), at(14)], showNames: false, keepFree: false}, key());
    const poll = made.json.poll as Json;
    const link = `/site-api/polls/by-link/${String(poll.path).split('/')[2]}`;
    const send = (name: string, times: number[], lang: string) =>
      guest().request('POST', `${link}/votes`, {name, email: `${name.toLowerCase()}@example.test`, timezone: 'Europe/Madrid', timeIds: times}, {...key(), ...said(lang)});
    const [first] = poll.timeList.map((t: Json) => t.id) as number[];
    for (const [name, lang] of [['Maria', 'es'], ['Ben', 'en'], ['Amal', 'ar']] as const) expect((await send(name, [first!], lang)).status).toBe(200);
    expect((await send('Ana', [999_999], 'es')).json.message).toMatch(/horas/);
    emails.length = 0;
    expect((await owner.post(`/site-api/polls/${poll.id}/choose`, {timeId: first})).status).toBe(200);
    await runEffectsJob(db, {});
    expect(mail('maria').map(m => m.subject)).toEqual(['Hora fijada: Cena']);
    expect(mail('maria')[0]!.text).not.toMatch(ENGLISH);
    expect(mail('ben').map(m => m.subject)).toEqual(['The time is set: Cena']);
    expect(mail('amal')[0]!.html).toContain('dir="rtl"');
    expect((await send('Late', [first!], 'es')).json).toMatchObject({error: 'poll_closed', message: expect.stringMatching(/^(Ya se ha elegido|Esta encuesta)/)});
  });

  it('the waiting list: both emails and the page are in the language it was joined in', async () => {
    await service({waitMin: 30});
    const one = await book(10, 'One');
    await book(11, 'Two');
    await runEffectsJob(db, {});
    emails.length = 0;
    const joined = await guest().request('POST', '/site-api/waiting-list', {appointment: 'yoga', name: 'Maria', email: 'maria@example.test', timezone: 'UTC', from: day(), until: day()}, said('es'));
    expect(joined.status, JSON.stringify(joined.json)).toBe(201);
    await runEffectsJob(db, {});
    expect(mail('maria').map(m => m.subject)).toEqual(['Estás en la lista de espera: Yoga']);
    expect(mail('maria')[0]!.text).not.toMatch(ENGLISH);
    expect((await owner.post(`/site-api/bookings/admin/${one}/cancel`, {})).status).toBe(200);
    await runEffectsJob(db, {});
    expect(mail('maria').map(m => m.subject)).toEqual(['Estás en la lista de espera: Yoga', 'Se ha liberado una hora: Yoga']);
    expect(mail('maria')[1]!.text).not.toMatch(ENGLISH);
    const ref = /\/waiting\/([^/\s]+)/.exec(mail('maria')[1]!.text!)![1]!;
    expect((await guest().get(`/site-api/waiting-list/by-link/${ref}`)).json).toMatchObject({language: 'es'});
  });

  it('talk now: the page, and the booking made when somebody answers, keep the language it was asked in', async () => {
    await service({connectNow: true});
    expect((await owner.post('/site-api/connect/mine', {on: true})).status).toBe(200);
    const asked = await guest().request('POST', '/site-api/connect/requests', {appointment: 'yoga', name: 'Maria Lopez', email: 'maria@example.test', timezone: 'Europe/Madrid'}, said('es'));
    expect(asked.status, JSON.stringify(asked.json)).toBe(201);
    expect((await guest().get(`/site-api/connect/by-link/${String(asked.json.path).split('/')[2]}`)).json).toMatchObject({language: 'es'});
    const [request] = ((await owner.get('/site-api/connect/mine')).json as Json).requests as Json[];
    expect((await owner.post(`/site-api/connect/requests/${request!.id}/accept`)).status).toBe(201);
    expect(await db.booking.findMany({select: {locale: true}})).toEqual([{locale: 'es'}]);
    await runEffectsJob(db, {});
    expect(mail('maria').map(m => m.subject)).toEqual(['Confirmada: Yoga']);
    for (const m of mail('maria')) expect(m.text).not.toMatch(ENGLISH);
  });

  it('a booking not finished: its one email is in the language of the page', async () => {
    await service();
    await book(10, 'Maria');
    const maria = await signedIn(app, 'maria@example.test', undefined, '203.0.113.9');
    const noted = await maria.request('POST', '/site-api/unfinished-bookings', {appointment: 'yoga', on: true, firstName: 'Maria', lastName: 'Lopez'}, said('es'));
    expect(noted.status).toBe(202);
    expect(await db.unfinishedBooking.findMany({select: {locale: true}})).toEqual([{locale: 'es'}]);
    await db.$executeRaw`UPDATE "unfinished_bookings" SET "due_at" = now() - interval '1 minute'`;
    emails.length = 0;
    expect(await sendUnfinished(db)).toBe(1);
    expect(mail('maria').map(m => m.subject)).toEqual(['¿Terminas tu reserva de Yoga?']);
    expect(mail('maria')[0]!.text).not.toMatch(ENGLISH);
  });

  it('how was it: asked in the booking’s language, and its page is too', async () => {
    expect((await owner.request('PUT', '/site-api/booking-settings', {ratingsEnabled: true})).status).toBe(200);
    await service();
    const id = await book(10, 'Maria', 'es');
    await runEffectsJob(db, {});
    emails.length = 0;
    await db.$executeRaw`UPDATE "booking_notices" SET "due_at" = now() - interval '1 second' WHERE "booking_id" = ${id} AND "status" = 'pending'`;
    await runEffectsJob(db, {});
    expect(mail('maria').map(m => m.subject)).toEqual(['¿Qué tal fue Yoga?']);
    const [asked] = mail('maria');
    expect(asked!.text).toContain('Valora tu visita');
    expect(asked!.text).not.toMatch(ENGLISH);
    const ref = /\/rate\/([^/\s]+)/.exec(asked!.text!)![1]!;
    await db.booking.update({where: {id}, data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    expect((await guest().get(`/site-api/ratings/${ref}`)).json).toMatchObject({language: 'es'});
    expect((await guest().request('POST', `/site-api/ratings/${ref}`, {stars: 9}, said('es'))).status).toBe(422);
  });

  it('a payment link is written in the site’s own language: staff send it to somebody who chose none', async () => {
    const link = (await owner.request('POST', '/site-api/pay-links', {title: 'Logo', priceKey: 'long-50', email: 'client@example.test', reusable: false, validUntil: null}, key())).json.link as Json;
    expect((await owner.request('PUT', '/site-api/booking-settings', {clientLanguage: 'es', clientLanguages: ['en']})).status).toBe(200);
    expect((await owner.post(`/site-api/pay-links/${link.id}/send`)).status).toBe(200);
    expect(mail('client').map(m => m.subject)).toEqual(['Pago pendiente: Logo']);
    expect(mail('client')[0]!.text).not.toMatch(ENGLISH);
    // Its page and what it refuses are in the language of who opens it.
    await owner.post(`/site-api/pay-links/${link.id}/stop`, {stopped: true});
    const pay = (lang: string) => guest().request('POST', `/site-api/pay/${String(link.path).split('/')[2]}/checkout`, {}, {...key(), ...said(lang)});
    const [en, es] = [await pay('en'), await pay('es')];
    expect([es.status, es.json.error]).toEqual([en.status, en.json.error]);
    expect(es.json.message).toBe('Este enlace de pago se ha desactivado. Pide uno nuevo.');
    expect(en.json.message).not.toBe(es.json.message);
  });

  it('a language not offered any more isn’t used; and it goes with the person who asks to be forgotten', async () => {
    const e = await makeEvent();
    const maria = await signUp(e, 'Maria', 'es');
    const lang = async (kept: string) => pageLanguage(new Request('https://site.example.test/ticket/x/'), await loadBookingSettings(db), kept, []).lang;
    expect(await lang('es')).toBe('es');
    expect((await owner.request('PUT', '/site-api/booking-settings', {clientLanguage: 'en', clientLanguages: []})).status).toBe(200);
    expect(await lang('es')).toBe('en');
    emails.length = 0;
    expect((await owner.post(`/site-api/events/admin/${e.id}/cancel`)).status).toBe(200);
    await wakeCampaigns(db);
    expect(mail('maria').map(m => m.subject)).toEqual(['Cancelled: Charla']);
    await db.event.updateMany({data: {startsAt: new Date(Date.now() - 7_200_000), endsAt: new Date(Date.now() - 3_600_000)}});
    const {id} = await db.eventSignup.findFirstOrThrow({select: {id: true}});
    expect((await owner.post(`/site-api/contacts/t${id}/erase`, {})).status).toBe(200);
    expect(await db.eventSignup.findMany({select: {locale: true}})).toEqual([{locale: null}]);
    expect((await guest().get(maria)).json).not.toHaveProperty('language');
  });
});
