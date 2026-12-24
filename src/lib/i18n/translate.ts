import type {browser} from './en/browser';
import type {emails} from './en/emails';
import type {errors} from './en/errors';
import type {otherEmails} from './en/other-emails';
import type {otherErrors} from './en/other-errors';
import type {otherPages} from './en/other-pages';
import type {pages} from './en/pages';
import type {scripts} from './en/scripts';
import {dirOf, type Lang, LANGUAGES, SOURCE} from './languages';

/** A text with a number in it: one wording per plural form of the language (`Intl.PluralRules`), picked by `{count}`. */
export type Plural = {other: string} & Partial<Record<Intl.LDMLPluralRule, string>>;
export type Entry = string | Plural;
export type Catalogue = Readonly<Record<string, Entry>>;

/** The same keys as `T`, each the same kind (a text or a plural): what every language but English is checked against. */
export type Same<T extends Catalogue> = {readonly [K in keyof T]: T[K] extends string ? string : Plural};

type Names<S> = S extends `${string}{${infer V}}${infer Rest}` ? V | Names<Rest> : never;
type VarsOf<E> = E extends string ? Names<E> : E extends {other: infer O} ? Names<O> | 'count' : never;
type Args<E> = [VarsOf<E>] extends [never] ? [] : [vars: Record<VarsOf<E>, string | number>];

/** Every text there is, by key: the English ones (types only; what a browser gets is one language of `browser` and `scripts`). */
type Texts = typeof browser & typeof scripts & typeof pages & typeof emails & typeof errors & typeof otherPages & typeof otherEmails & typeof otherErrors;
export type Key = keyof Texts & string;
/** The texts the page's own scripts say, and the ones they share with the server. */
export type BrowserKey = keyof (typeof browser & typeof scripts) & string;

/** Says a text in one language: `t('cal.goTo', {date})`. What its variables are comes from the English text. */
export interface Say<K0 extends Key = Key> {
  <K extends K0>(key: K, ...args: Args<Texts[K]>): string;
  readonly lang: Lang;
  /** For Intl: dates, times, lists and money. '' = the browser's own. */
  readonly tag: string;
}
export type BrowserSay = Say<BrowserKey>;

/**
 * The words for the three roles inside a translated text: `{@host}`, `{@guest}`, `{@guests}`, `{@appointment}`, and
 * `{@Host}` … at the start of a sentence. The owner's own word when they gave one, as they wrote it. English has none of
 * them: `sayWith` (booking-page.ts) puts the owner's words into the English sentence.
 */
export type Roles = Readonly<Record<'host' | 'guest' | 'guests' | 'appointment', string>>;

/** Stands for a piece of markup in a text: `t('cal.timesIn', {zone: SLOT})`, then `cut` (server) or `withNodes` (browser). */
export const SLOT = '\uE000';
/** The text around its `SLOT`s, in order. */
export const cut = (text: string): string[] => text.replace(/[\u2068\u2069]?\uE000[\u2068\u2069]?/g, SLOT).split(SLOT);

/** One language: its texts, the ones for the page's scripts apart. English has no role words of its own (see `Roles`). */
export interface LanguageTexts {
  all: Catalogue;
  browser: Catalogue;
  /** Those of the other pages' scripts: a page gets only the groups it names. */
  scripts?: Catalogue;
  roles?: Roles;
  /** The owner's word for one guest, for several. */
  many: (word: string) => string;
}

const upper = (text: string, tag: string) => text.replace(/^\p{L}/u, c => c.toLocaleUpperCase(tag));

/**
 * In a right-to-left text a name, a time or a number keeps its own direction (first-strong isolate … pop). A value that is
 * made of such parts already (`4:30 م–5:00 م`) is read from the right itself: what is inside them doesn't count for its
 * direction, so it would turn left-to-right and put the end before the start.
 */
const isolate = (value: string) => (!value || PLAIN.test(value) ? value : `${value.includes('\u2068') ? '\u2067' : '\u2068'}${value}\u2069`);
/**
 * Not marked: a number, which every text knows; a link, since a mail program may take the mark after it for a part of it; and
 * the tag of a whole line or paragraph, which may end in a link.
 */
const PLAIN = /^(?:\d+|https?:\/\/\S+|\{\{(?:location|message)\}\})$/;

/** Fills `{name}` and `{@role}` in ONE pass: a value that has braces itself (an email's `{{event}}`) is left as it is. */
export function fill(text: string, vars: Readonly<Record<string, string | number>>, lang: Lang, roles?: Roles): string {
  const rtl = dirOf(lang) === 'rtl';
  return text.replace(/\{(@?)([A-Za-z]+)\}/g, (all, role: string, name: string) => {
    if (role) {
      const word = roles?.[(name[0]!.toLowerCase() + name.slice(1)) as keyof Roles];
      return word === undefined ? all : name[0] === name[0]!.toUpperCase() ? upper(word, LANGUAGES[lang].tag) : word;
    }
    const value = vars[name];
    return value === undefined ? all : rtl ? isolate(String(value)) : String(value);
  });
}

const rules = new Map<Lang, Intl.PluralRules>();
const formOf = (lang: Lang, count: number) => {
  let rule = rules.get(lang);
  if (!rule) rules.set(lang, (rule = new Intl.PluralRules(lang)));
  return rule.select(count);
};

const pick = (entry: Entry, lang: Lang, count: unknown): string => (typeof entry === 'string' ? entry : (entry[formOf(lang, Number(count))] ?? entry.other));

/**
 * The texts of one language, English (`source`) where it has none. `tag`: the visitor's own way of writing dates in it
 * (`en-US`), when known. `words`: what happens to a sentence before anything is put into it (`sayWith`).
 */
export function translator<K extends Key = Key>(lang: Lang, texts: Catalogue, source: Catalogue | null = null, options: {roles?: Roles; tag?: string; words?: (text: string) => string} = {}): Say<K> {
  const say = (key: string, vars: Record<string, string | number> = {}) => {
    const own = texts[key];
    if (own !== undefined) return fill(options.words ? options.words(pick(own, lang, vars.count)) : pick(own, lang, vars.count), vars, lang, options.roles);
    const english = source?.[key];
    return english === undefined ? key : fill(pick(english, SOURCE, vars.count), vars, SOURCE);
  };
  return Object.assign(say, {lang, tag: options.tag ?? LANGUAGES[lang].tag}) as Say<K>;
}
