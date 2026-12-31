import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, join} from 'node:path/posix';

import {describe, expect, it, vi} from 'vitest';

import {changeKind, changesAllowed, changeWindowText, contactLine, cutoffIn, cutoffText, durationText, entryNote, joinOpen} from '../src/lib/booking';
import {emailRefusal} from '../src/lib/booking-page';
import {joinWords} from '../src/lib/choose-hosts';
import {eventDay, eventHour, eventWhen, zoneText} from '../src/lib/events';
import {formatDate, formatMoney} from '../src/lib/format';
import {texts as ar} from '../src/lib/i18n/ar';
import {texts as bn} from '../src/lib/i18n/bn';
import {texts as de} from '../src/lib/i18n/de';
import {texts as en} from '../src/lib/i18n/en';
import {texts as es} from '../src/lib/i18n/es';
import {texts as fr} from '../src/lib/i18n/fr';
import {texts as itTexts} from '../src/lib/i18n/it';
import {texts as nl} from '../src/lib/i18n/nl';
import {texts as ptBR} from '../src/lib/i18n/pt-BR';
import {chooseLanguage, fromHeader, LANGS, type Lang, languageOf, offered, offeredOne} from '../src/lib/i18n/languages';
import {type Entry, fill, type LanguageTexts, translator} from '../src/lib/i18n/translate';
import {toPayText} from '../src/lib/prices';
import {bookingLanguage, clientLanguage, english, pageLanguage} from '../src/server/client-language';

const TEXTS: Record<Lang, LanguageTexts> = {en, es, ar, fr, de, 'pt-BR': ptBR, it: itTexts, nl, bn};
const OTHERS = LANGS.filter(lang => lang !== 'en');
const keys = Object.keys(en.all);
const wordings = (entry: Entry) => (typeof entry === 'string' ? [entry] : Object.values(entry));
const names = (text: string) => [...new Set([...text.matchAll(/\{([A-Za-z]+)\}/g)].map(m => m[1]!))].sort();
const roles = (text: string) => [...text.matchAll(/\{@([A-Za-z]*)\}/g)].map(m => m[1]!);

describe.each(LANGS)('the texts of %s', lang => {
  const {all, browser} = TEXTS[lang];

  it('has exactly the keys of English, for the page’s scripts too', () => {
    expect(Object.keys(all).sort()).toEqual([...keys].sort());
    expect(Object.keys(browser).sort()).toEqual(Object.keys(en.browser).sort());
  });

  it('has a wording for every plural form of the language, and no other', () => {
    const forms = [...new Intl.PluralRules(lang).resolvedOptions().pluralCategories].sort();
    for (const key of keys) {
      const entry = all[key]!;
      expect(typeof entry, key).toBe(typeof en.all[key]);
      if (typeof entry !== 'string') expect(Object.keys(entry).sort(), key).toEqual(forms);
    }
  });

  it('uses the variables of English', () => {
    for (const key of keys) {
      const wanted = names(wordings(en.all[key]!).join(' '));
      for (const [form, text] of Object.entries(typeof all[key] === 'string' ? {other: all[key]} : all[key]!)) {
        expect(text.trim(), `${key} ${form}`).not.toBe('');
        const used = names(text);
        // One, two and none may be a word instead of the number (`{count}`, or the same number written nicely).
        const free = ['one', 'two', 'zero'].includes(form) ? ['count', 'seats'] : ['count'];
        expect(used.filter(n => !wanted.includes(n)), `${key} ${form}`).toEqual([]);
        expect(wanted.filter(n => !used.includes(n) && !free.includes(n)), `${key} ${form}`).toEqual([]);
      }
    }
  });

  it('names only the roles there are, and leaves none unfilled', () => {
    const {t} = clientLanguage(lang);
    for (const key of keys) {
      for (const text of wordings(all[key]!)) for (const role of roles(text)) expect(['host', 'guest', 'guests', 'appointment'], key).toContain(role.toLowerCase());
      const said = (t as (key: string, vars: Record<string, string | number>) => string)(key, {count: 3});
      expect(said, key).not.toMatch(/\{@|undefined/);
    }
  });
});

describe('the keys the code says', () => {
  const files = (dir: string): string[] => readdirSync(dir, {withFileTypes: true}).flatMap(f => (f.name === 'i18n' || f.name === 'generated' ? [] : f.isDirectory() ? files(join(dir, f.name)) : /\.(astro|ts)$/.test(f.name) ? [join(dir, f.name)] : []));
  const groups = new Set(keys.map(k => k.split('.')[0]!));

  it('are all in the texts (an .astro page is not type-checked)', () => {
    const missing: string[] = [];
    let seen = 0;
    for (const file of ['src/pages', 'src/components', 'src/layouts', 'src/lib', 'src/server'].flatMap(files)) {
      const source = readFileSync(file, 'utf8');
      if (!/i18n|client-language|ClientLanguage|PageLanguage/.test(source)) continue;
      for (const [, key] of source.matchAll(/\b(?:t|own|english)\(\s*'([a-z]+\.[A-Za-z_.]+)'/g)) {
        seen++;
        if (groups.has(key!.split('.')[0]!) && !keys.includes(key!)) missing.push(`${file}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
    expect(seen).toBeGreaterThan(300);
  });

  it('are sent with the page whose scripts say them', () => {
    // Shared helpers that say more than these pages use of them; and what is in a file of two pages but belongs to the other one.
    const shared = /\/(booking|booking-ask|booking-picker|events)\.ts$/;
    const others = ['ticket: start.sending', 'waiting: cal.slot', 'waiting: poll.canCome'];
    const known = {...en.browser, ...en.scripts};
    const imported = (source: string, from: string) =>
      [...source.matchAll(/^\s*import (?!type\b)[^;]*?from '(\.[^']+)'/gm)].map(([, path]) => join(dirname(from), path!)).flatMap(path => [path, `${path}.ts`].filter(p => /\.(astro|ts)$/.test(p) && !/i18n|platform/.test(p) && existsSync(p)));
    const missing: string[] = [];
    let pages = 0;
    for (const page of files('src/pages').filter(f => f.endsWith('.astro'))) {
      const groups = /pageLanguage\(.*, \[(.*)\]\)/.exec(readFileSync(page, 'utf8'))?.[1];
      if (groups === undefined) continue;
      pages++;
      const sent = [...groups.matchAll(/'([^']+)'/g)].map(m => m[1]!);
      const seen = new Set<string>();
      const read = (file: string) => {
        if (seen.has(file) || shared.test(file)) return;
        seen.add(file);
        const source = readFileSync(file, 'utf8');
        const code = file.endsWith('.astro') ? [...source.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]!).join('\n') : source;
        for (const [, key] of code.matchAll(/'([a-z]+\.[A-Za-z_.]+)'/g))
          if (Object.hasOwn(known, key!) && !sent.some(g => key === g || key!.startsWith(`${g}.`)) && !others.includes(`${page.split('/')[2]}: ${key}`)) missing.push(`${page}: ${key} (${file})`);
        imported(code, file).forEach(read);
        // The scripts of the parts a page is made of.
        if (file.endsWith('.astro')) imported(source, file).filter(f => f.endsWith('.astro')).forEach(read);
      };
      read(page);
    }
    expect(missing).toEqual([]);
    expect(pages).toBeGreaterThan(15);
  });
});

describe('saying a text', () => {
  it('fills variables once: a value with braces of its own stays', () => {
    expect(fill('Hi {name}, {title}', {name: '{title}', title: 'Yoga'}, 'en')).toBe('Hi {title}, Yoga');
    expect(fill('Cancelled: {title}', {title: '{{event}}'}, 'en')).toBe('Cancelled: {{event}}');
  });

  it('falls back to English for a text a language lacks', () => {
    const t = translator('es', {'price.free': 'Gratis'}, en.all);
    expect(t('price.free')).toBe('Gratis');
    expect(t('cal.goTo', {date: 'lunes'})).toBe(english('cal.goTo', {date: 'lunes'}));
    expect(t('span.days', {count: 1})).toBe('1 day');
  });

  it('picks the plural of the language', () => {
    const {t} = clientLanguage('ar');
    expect([1, 2, 3, 11, 100].map(count => t('span.days', {count}))).toEqual(['يوم واحد', 'يومين', '3 أيام', '11 يومًا', '100 يوم']);
    expect([1, 2].map(count => clientLanguage('es').t('span.days', {count}))).toEqual(['1 día', '2 días']);
  });

  it('puts the owner’s own words where the language has a place for them', () => {
    const own = {wordHost: 'Estilista', wordGuest: 'acompañante', wordEvent: null};
    const {t, say} = clientLanguage('es', own);
    expect(t('mail.change.host')).toBe('Si cambian tus planes, contacta con tu Estilista.');
    expect(t('guests.title')).toBe('Acompañantes');
    expect(say('Contact the host.')).toBe('Contact the host.');
    expect(clientLanguage('es').t('mail.change.host')).toBe('Si cambian tus planes, contacta con tu anfitrión.');
    // English: the sentence, not what is put into it.
    expect(clientLanguage('en', {wordHost: 'coach', wordGuest: null, wordEvent: null}).own('mail.hostNow', {name: 'The Host'})).toBe('Your coach is now The Host.');
  });

  // One sentence with the owner's word, one plural, one date.
  it.each([
    {
      lang: 'fr',
      own: {wordHost: 'coach', wordGuest: 'accompagnatrice'},
      host: 'Votre coach est désormais Ben.',
      guests: 'Accompagnatrices',
      days: {0: '0 jour', 1: '1 jour', 2: '2 jours'},
      date: '4 janvier 2027',
    },
    {
      lang: 'de',
      own: {wordHost: 'Coach', wordGuest: 'Begleitung'},
      host: 'Ihre Buchung ist jetzt bei Ben (Coach).',
      guests: 'Begleitungen',
      days: {0: '0 Tage', 1: '1 Tag', 2: '2 Tage'},
      date: '4. Januar 2027',
    },
    {
      lang: 'pt-BR',
      own: {wordHost: 'terapeuta', wordGuest: 'acompanhante'},
      host: 'Agora quem atende você é Ben (terapeuta).',
      guests: 'Acompanhantes',
      days: {0: '0 dia', 1: '1 dia', 2: '2 dias'},
      date: '4 de janeiro de 2027',
    },
    {
      lang: 'it',
      own: {wordHost: 'terapeuta', wordGuest: 'accompagnatrice'},
      host: 'Ora a riceverla sarà Ben (terapeuta).',
      guests: 'Accompagnatrici',
      days: {0: '0 giorni', 1: '1 giorno', 2: '2 giorni'},
      date: '4 gennaio 2027',
    },
    {
      lang: 'nl',
      own: {wordHost: 'coach', wordGuest: 'bezoeker'},
      host: 'Uw coach is nu Ben.',
      guests: 'Bezoekers',
      days: {0: '0 dagen', 1: '1 dag', 2: '2 dagen'},
      date: '4 januari 2027',
    },
    {
      lang: 'bn',
      own: {wordHost: 'প্রশিক্ষক', wordGuest: 'সঙ্গী'},
      host: 'এখন আপনার প্রশিক্ষক হলেন Ben।',
      guests: 'সঙ্গী',
      days: {0: '0 দিন', 1: '1 দিন', 2: '2 দিন'},
      date: '4 জানুয়ারি, 2027',
    },
  ] as const)('says a role word, a number and a date in $lang', ({lang, own, host, guests, days, date}) => {
    const {t} = clientLanguage(lang, {...own, wordEvent: null});
    expect(t('mail.hostNow', {name: 'Ben'})).toBe(host);
    expect(t('guests.title')).toBe(guests);
    for (const [count, said] of Object.entries(days)) expect(t('span.days', {count: Number(count)})).toBe(said);
    const pkg = {name: 'Yoga', date: formatDate('2027-01-04T10:00:00Z', t.tag)};
    expect(pkg.date).toBe(date);
    expect(t('err.pkgOver', pkg)).toContain(date);
  });

  it('keeps the direction of names in Arabic, never inside a link or a number', () => {
    const {t} = clientLanguage('ar');
    expect(t('mail.hi', {name: 'Ana'})).toContain('\u2068Ana\u2069');
    // A value of several such parts is read from the right as a whole: the start stays before the end.
    expect(fill('{when}', {when: '\u20684:30\u2069–\u20685:00\u2069'}, 'ar')).toBe('\u2067\u20684:30\u2069–\u20685:00\u2069\u2069');
    expect(t('mail.join', {link: 'https://a.test/b/x/join'})).toMatch(/ https:\/\/a\.test\/b\/x\/join$/);
    expect(t('span.minutes', {count: 90})).toBe('90 دقيقة');
  });
});

describe('English is what it was', () => {
  it('says what the helpers say without a language', () => {
    for (const min of [0, 1, 60, 90, 240, 1440, 2880]) {
      expect(cutoffIn(min, english)).toBe(cutoffText(min));
      expect(changeWindowText(min, english)).toBe(changeWindowText(min));
      if (min) expect(durationText(min, english)).toBe(durationText(min));
    }
    for (const allowCancel of [true, false])
      for (const allowMove of [true, false]) {
        const a = {allowCancel, allowMove};
        expect(entryNote(a, english)).toBe(entryNote(a));
        const kind = changeKind(a);
        if (kind) expect(english(`mail.change.${kind}`, {window: 'until the start'})).toBe(`Need to ${changesAllowed(a)}? Use the link in this email (until the start).`);
        if (kind) expect(english(`policy.${kind}`, {window: 'until the start'})).toBe(`You can ${changesAllowed(a)} until the start.`);
      }
    for (const c of [{contactEmail: 'a@b.test', contactPhone: '+441'}, {contactEmail: 'a@b.test', contactPhone: null}, {contactEmail: null, contactPhone: '+441'}, {contactEmail: null, contactPhone: null}])
      expect(contactLine(c, english)).toBe(contactLine(c));
    for (const [min, max] of [[1, 1], [2, 2], [1, 3]] as const) expect(joinWords(min, max, english)).toBe(joinWords(min, max));
    expect(english('pay.toPay', {amount: '£4'})).toBe(toPayText('£4'));
    for (const domains of [['acme.com'], ['a.com', 'b.com'], ['a.com', 'b.com', 'c.com', 'd.com']])
      for (const rule of ['ALLOW', 'BLOCK'] as const) for (const email of ['x@a.com', 'x@z.com', null]) expect(emailRefusal(rule, domains, email, english)).toBe(emailRefusal(rule, domains, email));
  });

  it('promises no change online once the cutoff has passed', () => {
    const now = Date.parse('2026-12-24T12:00:00.000Z');
    const start = new Date('2026-12-24T14:00:00.000Z');
    const a = {allowCancel: true, allowMove: true};
    expect(changeKind({...a, cancelCutoffMin: 60}, start, now)).toBe('both');
    expect(changeKind({...a, cancelCutoffMin: 120}, start, now)).toBeNull();
    // None of its own: 4 hours.
    expect(changeKind({...a, cancelCutoffMin: null}, start, now)).toBeNull();
    expect(changeKind(a)).toBe('both');
    expect(entryNote(a, english, true, new Date())).toBe('Join this booking from your confirmation email.');
  });

  it('opens a platform meeting 15 minutes before; a host’s own link always works', () => {
    const startsAt = '2026-12-24T14:00:00.000Z';
    const at = (time: string) => Date.parse(`2026-12-24T${time}:00.000Z`);
    expect(joinOpen({startsAt, platformMeeting: true}, at('13:44'))).toBe(false);
    expect(joinOpen({startsAt, platformMeeting: true}, at('13:45'))).toBe(true);
    expect(joinOpen({startsAt, platformMeeting: false}, at('09:00'))).toBe(true);
  });

  it('and so are an event’s day, hours and zone', () => {
    const [start, end, later] = ['2026-12-24T18:00:00.000Z', '2026-12-24T20:00:00.000Z', '2026-12-25T01:30:00.000Z'];
    expect(eventDay(start, 'UTC', english)).toBe(eventDay(start, 'UTC'));
    expect(eventHour(start, 'Europe/Madrid', english)).toBe(eventHour(start, 'Europe/Madrid'));
    expect(zoneText('Europe/Madrid', english)).toBe(zoneText('Europe/Madrid'));
    for (const until of [end, later]) expect(eventWhen(start, until, 'UTC', english)).toBe(eventWhen(start, until, 'UTC'));
    expect(eventWhen(start, end, 'UTC', clientLanguage('es').t)).toContain('24 de diciembre');
  });
});

describe('which language', () => {
  const langs: Lang[] = ['en', 'es', 'ar'];

  it('reads the browser’s list, whatever is in it', () => {
    expect(fromHeader('es-MX,es;q=0.9,en;q=0.8', langs)).toBe('es');
    expect(fromHeader('fr-FR,fr;q=0.9,ar;q=0.8,en;q=0.7', langs)).toBe('ar');
    expect(fromHeader('en;q=0.1, es;q=0.9', langs)).toBe('es');
    expect(fromHeader('ES', langs)).toBe('es');
    expect(fromHeader('es;q=0, en', langs)).toBe('en');
    expect(fromHeader('es;q=abc, ar', langs)).toBe('ar');
    for (const odd of [null, undefined, '', '*', ';;;,,,', 'fr', '<script>', '__proto__', 'constructor;q=1', 'e'.repeat(9000), `${'xx,'.repeat(400)}es`]) expect(fromHeader(odd, langs)).toBeNull();
  });

  it('gives Brazilian Portuguese to anybody who reads Portuguese, and only to them', () => {
    const offer: Lang[] = ['en', 'pt-BR', 'es'];
    for (const header of ['pt-BR', 'pt-br', 'pt', 'pt-PT', 'pt-PT,en;q=0.8', 'fr, pt-AO;q=0.5, es;q=0.4']) expect(fromHeader(header, offer), header).toBe('pt-BR');
    expect(fromHeader('en-GB, pt-BR;q=0.9', offer)).toBe('en');
    expect(fromHeader('pt-PT', ['en', 'es'])).toBeNull();
    // Whatever a code with a country goes through: the address, the cookie, the settings, a booking.
    expect(chooseLanguage({param: 'pt-BR'}, offer)).toBe('pt-BR');
    expect(chooseLanguage({cookies: 'a=b; client_language=pt-BR; c=d', header: 'es'}, offer)).toBe('pt-BR');
    expect(offered({clientLanguage: 'en', clientLanguages: ['pt-BR', 'pt']})).toEqual(['en', 'pt-BR']);
    expect(bookingLanguage('pt-BR', {wordHost: null, wordGuest: null, wordEvent: null, clientLanguage: 'en', clientLanguages: ['pt-BR']}).lang).toBe('pt-BR');
  });

  it('takes their own choice first, then the browser, then the default', () => {
    const header = 'es';
    expect(chooseLanguage({param: 'ar', cookies: 'client_language=es', header}, langs)).toBe('ar');
    expect(chooseLanguage({cookies: 'a=b; client_language=ar', header}, langs)).toBe('ar');
    expect(chooseLanguage({param: 'xx', cookies: 'client_language=xx', header}, langs)).toBe('es');
    expect(chooseLanguage({header: 'fr'}, ['es', 'en'])).toBe('es');
    // Not offered: never given, whoever asks.
    expect(chooseLanguage({param: 'ar', cookies: 'client_language=ar', header: 'ar'}, ['en', 'es'])).toBe('en');
    expect(chooseLanguage({header: 'es'}, ['en'])).toBe('en');
  });

  it('understands a language typed by hand in the address', () => {
    const asked = (param: string) => chooseLanguage({param, header: 'ar'}, ['en', 'es', 'ar', 'pt-BR']);
    expect(['es', 'ES', 'es-MX', 'pt', 'pt-br', 'fr', '<b>', ''].map(asked)).toEqual(['es', 'es', 'es', 'pt-BR', 'pt-BR', 'ar', 'ar', 'ar']);
  });

  it('knows only its own languages in the settings', () => {
    expect(offered(null)).toEqual(['en']);
    expect(offered({})).toEqual(['en']);
    expect(offered({clientLanguage: 'es', clientLanguages: ['en', 'es', 'xx', 'toString']})).toEqual(['es', 'en']);
    expect(offered({clientLanguage: 'xx', clientLanguages: []})).toEqual(['en']);
    expect(offeredOne('__proto__', langs)).toBeNull();
  });

  const own = {wordHost: null, wordGuest: null, wordEvent: null};

  it('a booking keeps its language while it is offered', () => {
    const settings = {...own, clientLanguage: 'en', clientLanguages: ['es']};
    expect(bookingLanguage('es', settings).lang).toBe('es');
    expect(bookingLanguage('ar', settings).lang).toBe('en');
    expect(bookingLanguage(null, {...settings, clientLanguage: 'es', clientLanguages: []}).lang).toBe('es');
  });

  it('gives a page only its own language, and says when nothing changed', () => {
    const ask = (header: string) => new Request('https://a.test/book/x/', {headers: {'accept-language': header}});
    const plain = pageLanguage(ask('es'), own);
    expect([plain.lang, plain.plain, plain.langs]).toEqual(['en', true, ['en']]);
    const page = pageLanguage(ask('ar'), {...own, clientLanguage: 'en', clientLanguages: ['es', 'ar']});
    expect([page.lang, page.dir, page.plain]).toEqual(['ar', 'rtl', false]);
    expect(page.texts.texts['cal.nextMonth']).toBe(ar.browser['cal.nextMonth']);
    expect(JSON.stringify(page.texts)).not.toContain(es.browser['cal.nextMonth'] as string);
    expect(Object.keys(page.texts.texts)).not.toContain('manage.title');
  });

  it('gives a page only the groups its scripts say, from any file', () => {
    const settings = {...own, clientLanguage: 'es', clientLanguages: []};
    const page = pageLanguage(new Request('https://a.test/poll/x/'), settings, null, ['form.failed', 'poll']);
    expect(Object.keys(page.texts.texts).sort()).toEqual(['form.failed', ...Object.keys(en.scripts!).filter(k => k.startsWith('poll.'))].sort());
    expect(page.texts.texts['poll.save']).toBe(es.scripts!['poll.save']);
    expect(pageLanguage(new Request('https://a.test/services/'), settings, null, []).texts.texts).toEqual({});
  });

  it('writes a page’s dates as this visitor’s browser does, when it is the same language', async () => {
    const tagIn = async (lang: Lang, languages: string[]) => {
      vi.stubGlobal('document', {getElementById: () => ({textContent: JSON.stringify({lang, texts: {}})})});
      vi.stubGlobal('navigator', {languages});
      return (await import('../src/lib/i18n/page')).pageTag();
    };
    try {
      expect(await tagIn('fr', ['en-GB', 'fr-CA'])).toBe('fr-CA');
      expect(await tagIn('bn', ['bn-BD'])).toBe('bn-BD-u-nu-latn');
      expect(await tagIn('de', ['en-GB'])).toBe('de');
      // Brazilian texts, so Brazilian dates.
      for (const theirs of ['pt-BR', 'pt-PT', 'pt']) expect(await tagIn('pt-BR', [theirs]), theirs).toBe('pt-BR');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('writes numbers, prices and clocks of Bangla in the same digits', () => {
    const {t} = clientLanguage('bn');
    const said = [t('span.days', {count: 14}), formatMoney(123450, 'BDT', t.tag), new Intl.DateTimeFormat(t.tag, {dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC'}).format(new Date(0))];
    for (const text of said) expect(text).toMatch(/[0-9]/);
    expect([...keys.flatMap(key => wordings(bn.all[key]!)), ...said].join(' ')).not.toMatch(/[০-৯]/);
  });

  it('writes dates in ways Intl knows', () => {
    for (const lang of LANGS) expect(new Intl.DateTimeFormat(languageOf(lang).tag, {dateStyle: 'full', timeStyle: 'short'}).format(new Date(0))).toMatch(/1970/);
    expect(OTHERS.length).toBe(LANGS.length - 1);
  });
});
