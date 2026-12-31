import {describe, expect, it} from 'vitest';

import {calendarView} from '../src/lib/booking-page';
import {asRead, correctionProblem, correctionsFor, findTexts, type Translations} from '../src/lib/i18n/corrections';
import {bookingIn, choiceKey, choiceText, inLanguage, keepChoices, mergeTexts, otherLanguages, ownText, parseTexts, sameTexts, serviceIn, textsOf, titleIn} from '../src/lib/own-texts';
import {ruleText} from '../src/server/automations';
import {bookLinkHtml, lineLinksHtml, noticeHtml} from '../src/server/booking-notices';
import {clientLanguage, ourTexts, pageLanguage, rolesOf} from '../src/server/client-language';

describe('what the owner wrote in other languages', () => {
  const service = {
    title: 'Intro call',
    description: 'Talk to us',
    texts: {title: {es: 'Primera llamada'}},
    questions: [{label: 'When?', options: ['Morning', 'Evening'], texts: {label: {es: '¿Cuándo?'}, [choiceKey('Morning')]: {es: 'Por la mañana'}}}],
    combos: [{title: 'Massage', texts: {title: {es: 'Masaje'}}}],
  };

  it('is read where it is written; everything else as it was typed', () => {
    const es = serviceIn(service, 'es');
    expect([es.title, es.description, es.questions[0]!.label, es.combos[0]!.title]).toEqual(['Primera llamada', 'Talk to us', '¿Cuándo?', 'Masaje']);
    expect(serviceIn(service, 'ar').title).toBe('Intro call');
    expect(inLanguage({title: 'Yoga'}, 'es')).toEqual({title: 'Yoga'});
    expect([titleIn(service, 'es'), titleIn(service, 'fr'), ownText(service.texts, 'title', 'fr'), ownText(null, 'title', 'es'), ownText({}, 'constructor', 'es')]).toEqual(['Primera llamada', 'Intro call', '', '', '']);
  });

  it('a choice keeps its one value, whatever it is shown as', () => {
    const [q] = serviceIn(service, 'es').questions;
    expect(q!.options).toEqual(['Morning', 'Evening']);
    expect(q!.options.map(o => choiceText(q!, o, 'es'))).toEqual(['Por la mañana', 'Evening']);
  });

  it('a choice put in other words keeps what is written for it; one that is gone doesn’t pass it on', () => {
    const texts = {label: {es: '¿Cuándo?'}, '=Morning': {es: 'Mañana'}};
    expect(keepChoices(texts, ['Morning', 'Evening'], ['Early', 'Evening'])).toEqual({label: {es: '¿Cuándo?'}, '=Early': {es: 'Mañana'}});
    expect(keepChoices(texts, ['Morning', 'Evening'], ['Evening', 'Morning'])).toEqual(texts);
    expect(keepChoices(texts, ['Morning', 'Evening'], ['Evening'])).toEqual(texts);
  });

  it('is checked field by field, and says which language is wrong', () => {
    const rules = {title: {max: 10}, text: {max: 100, long: true}};
    expect(parseTexts({title: {es: '  Una   cita ', ar: ' '}, text: {es: 'a\r\nb'}}, rules)).toEqual({texts: {title: {es: 'Una cita'}, text: {es: 'a\nb'}}});
    expect(parseTexts({title: {es: 'x'.repeat(11)}}, rules)).toEqual({error: 'Spanish: Use at most 10 characters.', field: 'title', lang: 'es'});
    for (const bad of [null, 'x', [], {nope: {es: 'x'}}, {title: 'x'}, {title: {xx: 'x'}}, {title: {es: 1}}, {constructor: {es: 'x'}}]) expect(parseTexts(bad, rules), JSON.stringify(bad)).toHaveProperty('error');
  });

  it('a field sent takes the place of that field; an empty one is taken out', () => {
    const stored = {title: {es: 'Uno', fr: 'Un'}, text: {es: 'x'}};
    expect(mergeTexts(stored, {title: {es: 'Dos'}})).toEqual({title: {es: 'Dos'}, text: {es: 'x'}});
    expect(mergeTexts(stored, {title: {}})).toEqual({text: {es: 'x'}});
    expect(sameTexts({a: {es: '1', fr: '2'}, b: {}}, {a: {fr: '2', es: '1'}})).toBe(true);
    expect(textsOf({title: {es: ''}})).toEqual({});
    expect(textsOf(stored, ['text'])).toEqual({texts: {text: {es: 'x'}}});
  });

  it('is written for the other languages offered: none while there is one', () => {
    expect(otherLanguages({clientLanguage: 'en', clientLanguages: []})).toEqual([]);
    expect(otherLanguages({clientLanguage: 'en', clientLanguages: ['es', 'ar']})).toEqual(['es', 'ar']);
    // Spanish became the default after texts were written for it: they can still be seen and taken out.
    expect(otherLanguages({clientLanguage: 'es', clientLanguages: ['en']}, [{title: {es: 'Uno'}}])).toEqual(['en', 'es']);
  });

  it('a calendar entry is made in each language something of it is written in', () => {
    const a = {title: 'Intro call', calendarTitle: '{service} with {host}', calendarText: '', texts: {title: {es: 'Llamada'}, calendarTitle: {ar: '{host}: {service}'}}};
    const view = calendarView(a, {client: 'Ana', host: 'Lena'});
    expect(view.title).toBe('Intro call with Lena');
    expect([inLanguage(view, 'es').title, inLanguage(view, 'ar').title, inLanguage(view, 'fr').title]).toEqual(['Llamada with Lena', 'Lena: Intro call', 'Intro call with Lena']);
    expect(calendarView({...a, texts: {}}, {client: null, host: null})).toEqual({title: 'Intro call', text: null});
    expect(bookingIn({policyText: 'Be on time', texts: {policyText: {es: 'Sé puntual'}}, appointment: {title: 'Intro call', texts: a.texts}, calendar: view}, 'es')).toMatchObject({policyText: 'Sé puntual', appointment: {title: 'Llamada'}, calendar: {title: 'Llamada with Lena'}});
  });

  it('several of a word follow the language the word is written in', () => {
    const own = {wordHost: null, wordEvent: null, wordGuest: 'Friend', clientLanguage: 'en' as const};
    expect(rolesOf('es', own)).toMatchObject({guest: 'Friend', guests: 'Friends'});
    expect(rolesOf('es', {...own, texts: {wordGuest: {es: 'familiar'}}})).toMatchObject({guest: 'familiar', guests: 'familiares'});
    expect(rolesOf('ar', {...own, texts: {wordGuest: {es: 'familiar'}}})).toMatchObject({guest: 'Friend', guests: 'Friends'});
  });
});

describe('the text of an automation', () => {
  const booking = {firstName: 'Ana', lastName: ''};
  const rule = {recipient: 'guest', subject: 'See you soon', body: 'Bring your notes.', texts: {body: {es: 'Trae tus notas.'}}};

  it('says the language it is really in', () => {
    const [es, ar] = [ruleText({rule, booking}, clientLanguage('es')), ruleText({rule, booking}, clientLanguage('ar'))];
    expect(es).toEqual({subject: 'See you soon', body: 'Trae tus notas.', written: 'es'});
    expect(ar).toEqual({subject: 'See you soon', body: 'Bring your notes.', written: 'en'});
    expect(noticeHtml(ar.body, [], 'https://x.test', 'نعم', ar.written, 'ar')).toMatch(/^<div lang="en" dir="ltr"[^>]*>.*<a href="[^"]*" lang="ar" dir="rtl"/s);
    expect(noticeHtml(es.body, [], null, 'x', es.written, 'es')).toMatch(/^<div lang="es" dir="ltr"/);
    // The host's own text is never another one.
    expect(ruleText({rule: {...rule, recipient: 'host'}, booking}, clientLanguage('es')).body).toBe('Bring your notes.');
  });

  it('the link to book again has words in the html, in the language around it', () => {
    expect(bookLinkHtml(noticeHtml('Again:\n{{booking_url}}', [], null), clientLanguage('es').t)).toContain('Again:<br><a href="{{booking_url}}" style="color:#111827">Reservar otra hora</a></p>');
  });

  it('the address to join at is a link, in every language; no other address in a text is', () => {
    const html = (lang: 'en' | 'fr' | 'ar', link: string) => lineLinksHtml(noticeHtml(`Hi https://evil.test/\n${clientLanguage(lang).t('mail.join', {link})}\nWhen: now`, [], null), clientLanguage(lang).t);
    for (const lang of ['en', 'fr', 'ar'] as const) {
      const said = html(lang, 'https://a.test/b/x?a=1&b="2');
      expect(said, lang).toContain('<a href="https://a.test/b/x?a=1&amp;b=&quot;2" style="color:#111827">https://a.test/b/x?a=1&amp;b=&quot;2</a><br>When: now');
      expect(said.match(/<a /g), lang).toHaveLength(1);
      expect(html(lang, 'javascript:alert(1)'), lang).not.toContain('<a ');
      expect(html(lang, 'http://a.test/'), lang).not.toContain('<a ');
    }
  });

  it('an English email to somebody who reads English says nothing about languages', () => {
    expect(noticeHtml('Hello\n\n{{message}}', [], 'https://x.test')).not.toMatch(/lang=|dir=/);
  });
});

describe('a correction of a translation', () => {
  it('keeps every variable, and says which one is missing', () => {
    expect(correctionProblem('Hola, {name}: {when}', 'Buenas, {name}')).toEqual({error: '{when} is missing. Put it back where it belongs.'});
    expect(correctionProblem('Hola, {name}', 'Buenas, {name}')).toBeNull();
    expect(correctionProblem('Hola, {name}', 'Buenas, {name} {email}')?.error).toContain('{email}');
    expect(correctionProblem('Hola, {name}', '{name} {name}')?.error).toContain('twice');
    expect(correctionProblem('Llama {@host}', 'Llama la persona')).toBeNull();
    expect(correctionProblem('Llama', 'Llama {@Host}')).toBeNull();
    for (const bad of ['', '  ', 7, null, 'a\nb', 'x'.repeat(1001), 'a { b']) expect(correctionProblem('Hola', bad), String(bad)).not.toBeNull();
  });

  it('gives each plural form', () => {
    const ours = {one: '{count} visita', other: '{count} visitas'};
    expect(correctionProblem(ours, {one: 'Una cita', other: '{count} citas'})).toBeNull();
    expect(correctionProblem(ours, {one: 'Una cita', other: 'citas'})).toEqual({error: '{count} is missing. Put it back where it belongs.', form: 'other'});
    expect(correctionProblem(ours, {one: 'Una cita'})).toMatchObject({form: 'other'});
    expect(correctionProblem(ours, {one: '1', other: '{count}', few: 'x'})).not.toBeNull();
    expect(correctionProblem(ours, 'citas')).not.toBeNull();
  });

  it('is said instead of ours, on the page and by the server; one that no longer fits is not', () => {
    const own = {wordHost: null, wordGuest: null, wordEvent: null, corrections: {es: {'book.confirm': 'Reservar ya', 'mail.confirmed': 'Listo.', 'mail.hi': 'Sin nombre', nope: 'x'}}};
    const es = clientLanguage('es', own);
    expect([es.t('mail.confirmed'), es.t('mail.hi', {name: 'Ana'})]).toEqual(['Listo.', 'Hola, Ana:']);
    expect(clientLanguage('en', {...own, corrections: {en: {'mail.confirmed': 'x'}}}).t('mail.confirmed')).toBe('Your booking is confirmed.');
    const page = pageLanguage(new Request('https://x.test/?lang=es'), {...own, clientLanguage: 'en', clientLanguages: ['es']});
    expect([page.t('book.confirm'), page.texts.texts['book.confirm']]).toEqual(['Reservar ya', 'Reservar ya']);
    expect(Object.keys(page.texts.texts)).not.toContain('mail.confirmed');
    expect(correctionsFor(ourTexts('es').all, undefined)).toEqual({});
  });

  it('is found by the words somebody saw, with or without accents, or by the English ones', () => {
    const roles = rolesOf('es', {wordHost: 'Asesora', wordGuest: null, wordEvent: null})!;
    const data: Translations = {language: 'es', roles, items: Object.entries(ourTexts('es').all).map(([key, ours]) => ({key, ours, english: ourTexts('en').all[key]!}))};
    const keys = (search: string) => findTexts(data, search).map(i => i.key);
    expect(keys('Tu reserva está confirmada.')[0]).toBe('mail.confirmed');
    expect(keys('tu reserva esta CONFIRMADA')[0]).toBe('mail.confirmed');
    expect(keys('Your booking is confirmed')[0]).toBe('mail.confirmed');
    // A name was among the words: the text that has all the others.
    expect(keys('Hola Maria')).toContain('mail.hi');
    expect(keys('asesora').length).toBeGreaterThan(0);
    expect(keys('zzzz')).toEqual([]);
    expect(keys('  ')).toEqual([]);
    expect(asRead('{@Host}: {when}', 'es', roles)).toBe('Asesora: {when}');
  });
});
