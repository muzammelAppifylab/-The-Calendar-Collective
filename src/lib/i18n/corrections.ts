import {isLang, type Lang} from './languages';
import {type Catalogue, type Entry, fill, type Roles} from './translate';

/**
 * Our translations, corrected by the owner (Booking settings › Languages for clients › Correct a text): the wording of one
 * key in one language. Checked when it is saved, and again when it is read: after an update of the site ours may have
 * another variable, and then ours is used. Browser-safe and pure.
 */
export type Corrections = Readonly<Partial<Record<Lang, Catalogue>>>;

/** What "Correct a text" reads (`GET /site-api/booking-settings/translations/:language`). */
export interface Translations {
  language: Lang;
  /** What `{@host}` and the others stand for. */
  roles: Partial<Roles>;
  /** `yours`: corrected already. */
  items: {key: string; english: Entry; ours: Entry; yours?: Entry}[];
}

export const CORRECTION_LIMITS = {text: 1000, bytes: 60_000} as const;

const ROLES = new Set(['@host', '@guest', '@guests', '@appointment']);
const names = (text: string) => [...text.matchAll(/\{(@?[A-Za-z]+)\}/g)].map(m => m[1]!);
/** One, two and none may be a word ("tomorrow") instead of the number. */
const WORD_FORMS = new Set(['zero', 'one', 'two']);

/** What is wrong with one wording that takes the place of `ours` (`form`: of a plural); null: nothing. */
function wordingProblem(ours: string, text: unknown, form?: string): string | null {
  if (typeof text !== 'string' || !text.trim()) return 'Write the text, or put ours back.';
  if (text.length > CORRECTION_LIMITS.text) return `Use at most ${CORRECTION_LIMITS.text} characters.`;
  if (/[\p{Cc}\p{Co}]/u.test(text)) return 'Use plain text on one line.';
  const wanted = names(ours).filter(n => !n.startsWith('@'));
  const used = names(text);
  const missing = wanted.find(n => !used.includes(n) && !(WORD_FORMS.has(form ?? '') && (n === 'count' || n === 'seats')));
  if (missing) return `{${missing}} is missing. Put it back where it belongs.`;
  const twice = used.find((n, i) => !n.startsWith('@') && used.indexOf(n) !== i && wanted.filter(w => w === n).length < 2);
  if (twice) return `{${twice}} is there twice. Keep one.`;
  const strange = used.find(n => (n.startsWith('@') ? !ROLES.has(n.toLowerCase()) : !wanted.includes(n) && !(form && n === 'count')));
  if (strange) return `{${strange}} means nothing here. Take it out.`;
  if (/[{}]/.test(text.replace(/\{@?[A-Za-z]+\}/g, ''))) return 'Use { and } only around the words that were there.';
  return null;
}

/** What is wrong with a correction of `ours`, and in which plural form; null: nothing. */
export function correctionProblem(ours: Entry, text: unknown): {error: string; form?: string} | null {
  if (typeof ours === 'string') {
    const error = wordingProblem(ours, text);
    return error ? {error} : null;
  }
  const given = (text && typeof text === 'object' && !Array.isArray(text) ? text : {}) as Record<string, unknown>;
  if (Object.keys(given).some(form => !Object.hasOwn(ours, form))) return {error: 'Write the text, or put ours back.'};
  for (const [form, wording] of Object.entries(ours)) {
    const error = wordingProblem(wording, given[form], form);
    if (error) return {error, form};
  }
  return null;
}

/** The corrections of a language that still fit our texts. */
export function correctionsFor(ours: Catalogue, theirs: Catalogue | undefined): Catalogue {
  return Object.fromEntries(Object.entries(theirs ?? {}).filter(([key, text]) => Object.hasOwn(ours, key) && !correctionProblem(ours[key]!, text)));
}

/** As stored (JSON): unknown languages dropped; undefined = none. */
export function correctionsOf(json: unknown): Corrections | undefined {
  const by = Object.entries(json && typeof json === 'object' ? json : {}).filter(([lang, texts]) => isLang(lang) && Object.keys(texts as object).length);
  return by.length ? (Object.fromEntries(by) as Corrections) : undefined;
}

/* ------------------------------ finding one ------------------------------ */

type Item = Translations['items'][number];
/** The wordings of a text, one for each plural form it has. */
export const wordingsOf = (text: Entry): string[] => (typeof text === 'string' ? [text] : Object.values(text));

/** A wording as clients read it, with the words for the roles in it; what is different each time stays as `{date}`. */
export const asRead = (text: string, language: Lang, roles: Partial<Roles>): string => fill(text, {}, language, roles as Roles);

/** The same letters, whatever their accents and size. */
const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * The texts somebody is looking for by the words they saw, or by the English ones: those with every word first; when no text
 * has them all (a name or a date was among them), the ones with the most, at least half.
 */
export function findTexts({items, language, roles}: Translations, search: string): Item[] {
  const words = plain(search).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  if (!words.length) return [];
  const whole = plain(search).trim();
  const found = items.flatMap((item, i) => {
    const read = [...wordingsOf(item.yours ?? item.ours), ...wordingsOf(item.ours)].map(text => plain(asRead(text, language, roles))).join('\n');
    const all = `${read}\n${plain(wordingsOf(item.english).join('\n'))}`;
    const count = words.filter(word => all.includes(word)).length;
    return count * 2 >= words.length && count ? [{item, i, count, exact: all.includes(whole), length: read.length}] : [];
  });
  const most = Math.max(0, ...found.map(f => f.count));
  return found
    .filter(f => most < words.length || f.count === most)
    .sort((x, y) => Number(y.exact) - Number(x.exact) || y.count - x.count || x.length - y.length || x.i - y.i)
    .map(f => f.item);
}
