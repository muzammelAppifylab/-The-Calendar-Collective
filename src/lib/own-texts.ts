import {isLang, type Lang, LANGS, type LanguageSettings, offered} from './i18n/languages';
import {plainText} from './rich-text';

/**
 * What the owner wrote for clients in the other languages they offer (docs/LANGUAGES.md): it sits beside what they typed, in
 * the `texts` of the same row. A text that isn't written is what they typed. Browser-safe and pure.
 *
 * Reading: `inLanguage(thing, lang)`, for anything read with its `texts`.
 */

/** `{title: {es: 'Consulta'}}`: the field, the language, the text. A choice of a question is the field `choiceKey(choice)`. */
export type OwnTexts = Readonly<Record<string, Readonly<Partial<Record<Lang, string>>>>>;

/** The text of a field in this language; '' = not written. `texts`: as an answer or a row has them. */
export const ownText = (texts: unknown, field: string, lang: Lang): string => (texts && Object.hasOwn(texts, field) ? ((texts as OwnTexts)[field]![lang] ?? '') : '');

/** The same thing, with every field of it that is written in this language said in it; the rest as typed. */
export function inLanguage<T extends object>(thing: T & {texts?: unknown}, lang: Lang): T {
  const said = Object.keys(thing.texts ?? {}).flatMap(field => {
    const text = field in thing ? ownText(thing.texts, field, lang) : '';
    return text ? [[field, text]] : [];
  });
  return said.length ? {...thing, ...Object.fromEntries(said)} : thing;
}

/**
 * The field of a choice. The choice itself is stored and sent as it was typed, whatever language it is shown in: staff,
 * exports, "only if" and matching hosts all read that one.
 */
export const choiceKey = (choice: string) => `=${choice}`;
export const choiceText = (question: {texts?: unknown}, choice: string, lang: Lang): string => ownText(question.texts, choiceKey(choice), lang) || choice;

/** Only a title: for a sentence with it. */
export const titleIn = (thing: {title: string; texts?: unknown}, lang: Lang): string => ownText(thing.texts, 'title', lang) || thing.title;

/** A booking as its client reads it: its service, its calendar entry and its own fields. */
export function bookingIn<T extends {appointment: object; calendar?: object}>(booking: T, lang: Lang): T {
  return {...inLanguage(booking, lang), appointment: inLanguage(booking.appointment, lang), ...(booking.calendar ? {calendar: inLanguage(booking.calendar, lang)} : {})};
}

/** A service with its questions and the services that can be added to it. A question's choices: `choiceText`. */
export function serviceIn<T extends {texts?: OwnTexts; questions?: object[]; combos?: object[]}>(service: T, lang: Lang): T {
  return {
    ...inLanguage(service, lang),
    ...(service.questions ? {questions: service.questions.map(q => inLanguage(q, lang))} : {}),
    ...(service.combos ? {combos: service.combos.map(x => inLanguage(x, lang))} : {}),
  };
}

/** `{texts}` with only these fields, or nothing at all: what an answer adds where something is written. */
export function textsOf(texts: unknown, fields?: readonly string[]): {texts?: OwnTexts} {
  const all = (texts && typeof texts === 'object' && !Array.isArray(texts) ? texts : {}) as OwnTexts;
  const kept = Object.entries(all).filter(([field, by]) => (!fields || fields.includes(field)) && Object.values(by).some(Boolean));
  return kept.length ? {texts: Object.fromEntries(kept)} : {};
}

/** What a list of services tells of one, as much of its description as the list shows, as plain words. */
export function listTexts(texts: unknown, length = 200): {texts?: OwnTexts} {
  const kept = textsOf(texts, ['title', 'description']).texts;
  if (!kept) return {};
  return {texts: {...kept, ...(kept.description ? {description: Object.fromEntries(Object.entries(kept.description).map(([lang, text]) => [lang, plainText(text, length)]))} : {})}};
}

/** "Spanish", "Brazilian Portuguese": for the dashboard. */
export const englishName = (lang: Lang): string => new Intl.DisplayNames('en', {type: 'language'}).of(lang) ?? lang;

/** The languages somebody writes for, besides the one they type in; and that one too when it was another before and has texts. */
export function otherLanguages(settings: LanguageSettings | null | undefined, texts: readonly (OwnTexts | undefined)[] = []): Lang[] {
  const [main, ...others] = offered(settings);
  return others.length && texts.some(t => Object.values(t ?? {}).some(by => by[main!])) ? [...others, main!] : others;
}

/* ------------------------------ saving ------------------------------ */

/**
 * A question's texts after its list of choices was edited: a choice that was put in other words, in its own place, keeps what
 * is written for it. (One that is gone loses it when the service is saved.)
 */
export function keepChoices(texts: OwnTexts | undefined, before: readonly string[], after: readonly string[]): OwnTexts | undefined {
  if (!texts || before.length !== after.length) return texts;
  const next = {...texts};
  before.forEach((choice, i) => {
    const now = after[i]!;
    const written = texts[choiceKey(choice)];
    if (choice === now || !written || after.includes(choice)) return;
    delete next[choiceKey(choice)];
    next[choiceKey(now)] = written;
  });
  return next;
}

/** What of a service can be written in other languages. Locked in a host's copy with the field itself (src/lib/managed.ts). */
export const SERVICE_TEXTS = ['title', 'description', 'policyText', 'pausedText', 'calendarTitle', 'calendarText', 'matchText'] as const;
/** What of an automation. */
export const RULE_TEXTS = ['subject', 'body', 'answerFallback'] as const;

/** The most one service (with its questions), one automation or the settings keep: bytes, all languages together. */
export const OWN_TEXTS_BYTES = 40_000;
export const TOO_MUCH = 'These texts are too long together. Shorten some of them.';
export const bytesOf = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value ?? {})).length;

export interface FieldRule {
  max: number;
  /** Several lines are kept. */
  long?: boolean;
  /** What else must be true of it: what is wrong, or null. */
  check?: (text: string) => string | null;
}

/**
 * The texts as they are stored, or what is wrong with them. Each field sent replaces that field in every language; an empty
 * text is taken out. Unknown fields and languages are refused.
 */
export function parseTexts(raw: unknown, rules: Readonly<Record<string, FieldRule>>): {texts: OwnTexts} | {error: string; field: string; lang: Lang | null} {
  const wrong = (error: string, field = '', lang: Lang | null = null) => ({error, field, lang});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return wrong('Send the texts by field and language.');
  const texts: Record<string, Partial<Record<Lang, string>>> = {};
  for (const [field, by] of Object.entries(raw)) {
    const rule = Object.hasOwn(rules, field) ? rules[field] : undefined;
    if (!rule || !by || typeof by !== 'object' || Array.isArray(by)) return wrong('Send the texts by field and language.');
    texts[field] = {};
    for (const [lang, value] of Object.entries(by)) {
      if (!isLang(lang) || typeof value !== 'string') return wrong('Choose from the languages in the list.', field);
      const text = rule.long ? value.replace(/\r\n?/g, '\n').trim() : value.replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const problem = text.length > rule.max ? `Use at most ${rule.max} characters.` : (rule.check?.(text) ?? null);
      if (problem) return wrong(`${englishName(lang)}: ${problem}`, field, lang);
      texts[field][lang] = text;
    }
  }
  return {texts};
}

/** What is stored, with the fields sent. Empty ones are gone. */
export const mergeTexts = (stored: unknown, sent: OwnTexts): OwnTexts => textsOf({...(textsOf(stored).texts ?? {}), ...sent}).texts ?? {};

/** The same texts, whatever order they were written in. */
export const sameTexts = (a: unknown, b: unknown): boolean => flat(a) === flat(b);
const flat = (texts: unknown) =>
  JSON.stringify(
    Object.entries(textsOf(texts).texts ?? {})
      .sort(([x], [y]) => (x < y ? -1 : 1))
      .map(([field, by]) => [field, ...LANGS.map(lang => by[lang] ?? '')])
  );
