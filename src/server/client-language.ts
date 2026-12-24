import type {Context} from 'hono';

import type {OwnWords} from '../lib/booking-page';
import {sayWith} from '../lib/booking-page';
import {texts as ar} from '../lib/i18n/ar';
import {texts as bn} from '../lib/i18n/bn';
import {texts as de} from '../lib/i18n/de';
import {texts as en} from '../lib/i18n/en';
import {texts as es} from '../lib/i18n/es';
import {texts as fr} from '../lib/i18n/fr';
import {texts as it} from '../lib/i18n/it';
import {texts as nl} from '../lib/i18n/nl';
import {texts as ptBR} from '../lib/i18n/pt-BR';
import {chooseLanguage, dirOf, englishOnly, type Lang, LANG_HEADER, LANG_PARAM, type LanguageSettings, offered, offeredOne, SOURCE} from '../lib/i18n/languages';
import type {PageTexts} from '../lib/i18n/page';
import {type Catalogue, type LanguageTexts, type Roles, type Say, translator} from '../lib/i18n/translate';

/**
 * The language a client reads: a page, an answer to their browser, an email to them. The server holds every language; a page
 * carries only its own (`ClientTexts.astro`). docs/LANGUAGES.md: how it is chosen, and how to add one.
 *
 * Never kept in a cache: the texts are code, and which language a visitor gets is read from their own request each time.
 */
const TEXTS: Record<Lang, LanguageTexts> = {en, es, ar, fr, de, 'pt-BR': ptBR, it, nl, bn};

/** What a client reads: a text in their language (`t`), and what puts the owner's words into an English sentence (`say`). */
export interface ClientLanguage {
  lang: Lang;
  t: Say;
  /** `t`, with the owner's words in an English sentence too: for our own sentences only. */
  own: Say;
  /**
   * The owner's words for host, guest and appointment (`sayWith`). Only English needs it: every other language's texts have a
   * place for them, so there it changes nothing.
   */
  say: (text: string) => string;
}

function rolesOf(lang: Lang, own: OwnWords | null | undefined): Roles | undefined {
  const {roles, many} = TEXTS[lang];
  if (!roles) return undefined;
  return {
    host: own?.wordHost || roles.host,
    guest: own?.wordGuest || roles.guest,
    guests: own?.wordGuest ? many(own.wordGuest) : roles.guests,
    appointment: own?.wordEvent || roles.appointment,
  };
}

/** That language, with the owner's own words. */
export function clientLanguage(lang: Lang, own?: OwnWords | null): ClientLanguage {
  const roles = rolesOf(lang, own);
  const t = translator(lang, TEXTS[lang].all, en.all, roles ? {roles} : {});
  if (lang !== SOURCE) return {lang, t, own: t, say: text => text};
  const say = sayWith(own);
  return {lang, t, own: translator(lang, en.all, null, {words: say}), say};
}

/** What a booking was made in (`bookings.locale`), when it is still offered; else the owner's default. */
export const bookingLanguage = (locale: string | null | undefined, settings: (LanguageSettings & OwnWords) | null | undefined): ClientLanguage => {
  const langs = offered(settings);
  return clientLanguage(offeredOne(locale, langs) ?? langs[0]!, settings);
};

/** The language of a page, and what its layout needs to say so. */
export interface PageLanguage extends ClientLanguage {
  dir: 'ltr' | 'rtl';
  /** All offered, the default first: more than one = there is something to choose. */
  langs: Lang[];
  /** English and nothing else offered: the page is as it was without languages. */
  plain: boolean;
  /** For the page's own scripts. */
  texts: PageTexts;
  /** Which of them, by the start of their keys; null = the booking page's (`browser.ts`). */
  scripts: readonly string[] | null;
}

/** The texts whose key is one of `groups`, or starts with one (`form` = `form.name`, …). */
const only = (texts: Catalogue, groups: readonly string[]): Catalogue => Object.fromEntries(Object.entries(texts).filter(([key]) => groups.some(g => key === g || key.startsWith(`${g}.`))));

/**
 * `known`: what a booking is in already; else their own choice, the browser's language, the default. `scripts`: the groups of
 * texts the page's own scripts say (`[]` = it has none that say any); left out = the booking page's.
 */
export function pageLanguage(request: Request, settings: (LanguageSettings & OwnWords) | null | undefined, known?: string | null, scripts: readonly string[] | null = null): PageLanguage {
  const langs = offered(settings);
  const lang =
    offeredOne(known, langs) ??
    chooseLanguage({param: new URL(request.url).searchParams.get(LANG_PARAM), cookies: request.headers.get('cookie'), header: request.headers.get('accept-language')}, langs);
  const roles = rolesOf(lang, settings);
  const {browser} = TEXTS[lang];
  const texts = scripts ? only({...en.browser, ...en.scripts, ...browser, ...TEXTS[lang].scripts}, scripts) : {...en.browser, ...browser};
  return {
    ...clientLanguage(lang, settings),
    dir: dirOf(lang),
    langs,
    plain: englishOnly(langs),
    texts: {lang, texts, ...(roles ? {roles} : {})},
    scripts,
  };
}

/** What the page a request came from is in; null = it didn't say (a site in English, an embed of before, another program). */
const askedOf = (c: Pick<Context, 'req'>): Lang | null => offeredOne(c.req.header(LANG_HEADER), Object.keys(TEXTS) as Lang[]);

/** The same, with the owner's own words, which are read (`settings`) only when it isn't English. */
export async function answerWith(c: Pick<Context, 'req'>, settings: () => Promise<OwnWords>): Promise<Say> {
  const lang = askedOf(c) ?? SOURCE;
  return lang === SOURCE ? english : clientLanguage(lang, await settings()).t;
}

/** Says the answers of this request: in its page's language, English when it didn't say. */
export const answerIn = (c: Pick<Context, 'req'>, own?: OwnWords | null): Say => clientLanguage(askedOf(c) ?? SOURCE, own).t;

/** What a booking made now keeps (`bookings.locale`): its page's language while it is offered; null = the default. */
export const localeOf = (c: Pick<Context, 'req'>, settings: LanguageSettings): string | null => offeredOne(askedOf(c), offered(settings));

/** English, for what has no reader's language: the same sentences as ever. */
export const english: Say = clientLanguage(SOURCE).t;
