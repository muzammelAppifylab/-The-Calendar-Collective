/**
 * The languages client pages and client emails can be in, and which one a visitor gets. Pure and browser-safe.
 * Adding one: docs/LANGUAGES.md.
 */

export interface Language {
  /** As its own speakers write it: the choice on the page. */
  name: string;
  dir: 'ltr' | 'rtl';
  /** For dates, times, lists and money (Intl). */
  tag: string;
  /** Added to a visitor's own tag of this language too: Arabic and Bangla always with the digits their clocks and prices use. */
  ext?: string;
  /** Its short names of the days don't fit the head of a month: one letter each. */
  narrowDays?: boolean;
}

export const LANGUAGES = {
  en: {name: 'English', dir: 'ltr', tag: 'en-GB'},
  es: {name: 'Español', dir: 'ltr', tag: 'es'},
  ar: {name: 'العربية', dir: 'rtl', tag: 'ar-u-ca-gregory-nu-latn', ext: 'u-ca-gregory-nu-latn', narrowDays: true},
  fr: {name: 'Français', dir: 'ltr', tag: 'fr'},
  de: {name: 'Deutsch', dir: 'ltr', tag: 'de'},
  'pt-BR': {name: 'Português do Brasil', dir: 'ltr', tag: 'pt-BR'},
  it: {name: 'Italiano', dir: 'ltr', tag: 'it'},
  nl: {name: 'Nederlands', dir: 'ltr', tag: 'nl'},
  bn: {name: 'বাংলা', dir: 'ltr', tag: 'bn-u-nu-latn', ext: 'u-nu-latn', narrowDays: true},
} as const satisfies Record<string, Language>;

export type Lang = keyof typeof LANGUAGES;
export const languageOf = (lang: Lang): Language => LANGUAGES[lang];
export const LANGS = Object.keys(LANGUAGES) as Lang[];
/** The language the texts are written in first; every other falls back to it. */
export const SOURCE: Lang = 'en';

export const isLang = (value: unknown): value is Lang => typeof value === 'string' && Object.hasOwn(LANGUAGES, value);
export const dirOf = (lang: Lang) => LANGUAGES[lang].dir;

/** What the owner set (Booking settings › Languages for clients). */
export interface LanguageSettings {
  clientLanguage?: string;
  /** The others offered; none = one language. */
  clientLanguages?: readonly string[];
}

/** The languages offered, the default first. A code this version doesn't know is left out. */
export function offered(s: LanguageSettings | null | undefined): Lang[] {
  const known = [s?.clientLanguage, ...(s?.clientLanguages ?? [])].filter(isLang);
  return known.length ? [...new Set(known)] : [SOURCE];
}

/** English and nothing else: every page, email and answer is as it was before there were languages. */
export const englishOnly = (langs: readonly Lang[]): boolean => langs.length === 1 && langs[0] === SOURCE;

/** `value` when it is one of the languages offered. */
export const offeredOne = (value: unknown, langs: readonly Lang[]): Lang | null => (isLang(value) && langs.includes(value) ? value : null);

/**
 * The visitor's favourite of the languages offered, from their browser's `Accept-Language`; null = none of them. `es-MX`
 * is Spanish. Anything odd in the header is skipped, never an error.
 */
export function fromHeader(header: string | null | undefined, langs: readonly Lang[]): Lang | null {
  const wanted = (header ?? '')
    .slice(0, 500)
    .split(',')
    .slice(0, 30)
    .flatMap(part => {
      const [tag = '', ...params] = part.trim().toLowerCase().split(';');
      const q = params.map(p => /^\s*q\s*=\s*(\d(?:\.\d{0,3})?)\s*$/.exec(p)?.[1]).find(Boolean);
      const weight = params.length && q === undefined ? 0 : Math.min(1, Number(q ?? 1));
      return /^[a-z]{2,3}(-[a-z0-9]{1,8})*$/.test(tag) && weight > 0 ? [{tag, weight}] : [];
    })
    .sort((a, b) => b.weight - a.weight);
  for (const {tag} of wanted) {
    // The whole tag first (`pt-br`), then the language alone (`es-mx` → `es`), then the same language of another country
    // (`pt-pt`, `pt` → `pt-BR`).
    const [base] = tag.split('-');
    const found = langs.find(l => l.toLowerCase() === tag) ?? langs.find(l => l === base) ?? langs.find(l => l.split('-')[0] === base);
    if (found) return found;
  }
  return null;
}

/** Where the page's own address says a language: read once, then kept in the cookie and taken off the address. */
export const LANG_PARAM = 'lang';
/** The visitor's own choice. Set by the page's script: no answer of the site ever carries `Set-Cookie` for it. */
export const LANG_COOKIE = 'client_language';
/** The language a page is shown in, sent with its requests: for the words of the answer, and kept on the booking. */
export const LANG_HEADER = 'x-client-language';

export const langCookieOf = (cookies: string | null | undefined): string | null => /(?:^|;\s*)client_language=([A-Za-z-]{2,10})(?:;|$)/.exec(cookies ?? '')?.[1] ?? null;

/** Their own choice (the address, then the cookie), else the browser's language, else the owner's default. */
export function chooseLanguage(ask: {param?: string | null; cookies?: string | null; header?: string | null}, langs: readonly Lang[]): Lang {
  // The address may be typed by hand, on another website: `pt`, `ES` and `es-MX` are understood as the browser's are.
  return fromHeader(ask.param, langs) ?? offeredOne(langCookieOf(ask.cookies), langs) ?? fromHeader(ask.header, langs) ?? langs[0] ?? SOURCE;
}
