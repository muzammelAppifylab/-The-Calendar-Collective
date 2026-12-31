/**
 * Small rules of the booking page that the server, the page's script and the dashboard's forms share. Browser-safe and
 * pure: no database, no clock, no DOM.
 */
import {type BookingSettings, type BookingTheme, BOOKING_LIMITS as L, type CalendarWords, type EmailRule, type InviteeQuestion, orList, type PublicAppointment, type QuestionKind, type Utm} from './booking';
import {type Lang, LANGS} from './i18n/languages';
import type {Say} from './i18n/translate';
import {inLanguage, ownText, textsOf} from './own-texts';

/* -------------------------- follow-on questions -------------------------- */

/** Kinds another question can follow on from: an answer picked from a list, or a tick box. */
export const isAskable = (kind: QuestionKind) => kind === 'select' || kind === 'radio' || kind === 'checkboxes' || kind === 'checkbox';

/** The answers a question can have, for the ones that can be followed on from. */
export const answersOf = (q: {kind: QuestionKind; options: readonly string[]}): readonly string[] => (q.kind === 'checkbox' ? ['Yes', 'No'] : isAskable(q.kind) ? q.options : []);

/**
 * Is this question asked? `given`: what each earlier question was answered, by place; null = it wasn't asked itself, so
 * nothing follows on from it.
 */
export function isAsked(q: Pick<InviteeQuestion, 'showIf'>, given: readonly (readonly string[] | null)[]): boolean {
  if (!q.showIf) return true;
  return given[q.showIf.position]?.includes(q.showIf.answer) ?? false;
}

/* ------------------------------ email domains ------------------------------ */

const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** `@Acme.com`, `name@acme.com` or `https://acme.com/` → `acme.com`; null when it isn't a domain. */
export function normalizeDomain(raw: string): string | null {
  const domain = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^.*@/, '')
    .replace(/[/?#].*$/, '')
    .replace(/\.$/, '');
  return DOMAIN_RE.test(domain) ? domain : null;
}

/** Domains typed in one box, on lines or with commas or spaces between them: each once, and the first that isn't one. */
export function parseDomains(text: string): {domains: string[]; bad: string | null} {
  const domains: string[] = [];
  for (const item of text.split(/[\s,;]+/).filter(Boolean)) {
    const domain = normalizeDomain(item);
    if (!domain) return {domains, bad: item};
    if (!domains.includes(domain)) domains.push(domain);
  }
  return {domains, bad: null};
}

/** Why this address may not book, in the client's words; null when it may. A listed domain covers its subdomains. */
export function emailRefusal(rule: EmailRule, domains: readonly string[], email: string | null, t?: Say): string | null {
  if (rule === 'ANY' || !domains.length) return null;
  const host = email?.slice(email.lastIndexOf('@') + 1).toLowerCase() ?? '';
  const listed = domains.some(d => host === d || host.endsWith(`.${d}`));
  if (t) {
    if (rule === 'BLOCK') return listed ? t('err.emailBlocked', {domain: host}) : null;
    return listed ? null : domains.length > 3 ? t('err.emailWork') : t('err.emailOnly', {names: orList(domains.slice(0, 3), t)});
  }
  if (rule === 'BLOCK') return listed ? `Bookings with a ${host} address aren’t taken here. Use another address, like your work email.` : null;
  if (listed) return null;
  const names = domains.slice(0, 3).join(', ');
  return domains.length > 3 ? 'Only some companies’ email addresses can book this. Use your work email.' : `Only email addresses at ${names.replace(/, ([^,]*)$/, ' or $1')} can book this.`;
}

/* ------------------------------ links: tags and prefill ------------------------------ */

export const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'] as const;

/** One line of text as saved: control characters gone, trimmed, at most `max` characters. */
const line = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, max).trim() : '');

/** Campaign tags as sent by a browser: only the known ones, cleaned; null when there are none. Never refused: a bad tag never stops a booking. */
export function cleanUtm(raw: unknown): Utm | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const utm: Utm = {};
  for (const key of UTM_KEYS) {
    const value = line((raw as Record<string, unknown>)[key], L.utmValue);
    if (value) utm[key] = value;
  }
  return Object.keys(utm).length ? utm : null;
}

/** `utm_source=…` of a link → `{source: …}`. */
export const utmOf = (params: URLSearchParams): Utm | null => cleanUtm(Object.fromEntries(UTM_KEYS.map(key => [key, params.get(`utm_${key}`)])));

/** What a link may fill in: `first_name`, `last_name`, `name`, `email`, `phone`, `guests`, and `a1` … `a20`, the questions in order. */
export const PREFILL_KEYS: readonly string[] = ['first_name', 'last_name', 'name', 'email', 'phone', 'guests', ...Array.from({length: L.questions}, (_, i) => `a${i + 1}`)];

/** The parts of a link's query this booking page reads (tags and what to fill in), each at most as long as an answer. */
export function linkValues(params: URLSearchParams): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of [...PREFILL_KEYS, ...UTM_KEYS.map(k => `utm_${k}`)]) {
    const value = params.get(key)?.trim();
    if (value) out[key] = value.slice(0, L.answer);
  }
  return out;
}

/** The first and last name a link gives: its own two, else `name` split at the first space. */
export function prefillName(values: Record<string, string>): {first: string; last: string} {
  const [first = '', ...rest] = (values.name ?? '').split(/\s+/);
  return {first: values.first_name ?? first, last: values.last_name ?? rest.join(' ')};
}

/* ------------------------------ thank-you page ------------------------------ */

export interface AfterBooking {
  service: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  host: string | null;
  firstName: string;
  lastName: string;
  email: string | null;
  utm: Utm | null;
}

/**
 * Where the client goes after booking: the owner's own page, with the booking's details in its address when they asked for
 * them (what the page's address already had stays). Null when there is no such page.
 */
export function afterBookingUrl(page: string | null, withDetails: boolean, b: AfterBooking): string | null {
  if (!page || !withDetails) return page;
  let url: URL;
  try {
    url = new URL(page);
  } catch {
    return page;
  }
  const details: Record<string, string | null | undefined> = {
    service: b.service,
    start: b.startsAt,
    end: b.endsAt,
    timezone: b.timezone,
    host: b.host,
    first_name: b.firstName,
    last_name: b.lastName,
    email: b.email,
    ...Object.fromEntries(UTM_KEYS.map(key => [`utm_${key}`, b.utm?.[key]])),
  };
  for (const [key, value] of Object.entries(details)) if (value) url.searchParams.set(key, value);
  return url.href;
}

/* ------------------------------ calendar entries ------------------------------ */

export const CALENDAR_TAGS = ['{service}', '{client}', '{host}'] as const;

/**
 * A calendar entry's title and text: the owner's words with the tags filled in, else `usual` and no text. `client`: the
 * first name only, or null in a group session, whose entry names nobody.
 */
export function calendarWords(a: {title: string; calendarTitle: string; calendarText: string}, who: {client: string | null; host: string | null}, usual = a.title): {title: string; text: string | null} {
  const values: Record<string, string> = {service: a.title, client: who.client ?? '', host: who.host ?? ''};
  // One pass: a name with a tag in it is never filled in again.
  const fill = (text: string) => text.replace(/\{(service|client|host)\}/g, (_, tag: string) => values[tag]!);
  let title = fill(a.calendarTitle).replace(/\s+/g, ' ').trim();
  // A tag with nobody to name leaves no "with" or dash hanging at either end.
  if ((a.calendarTitle.includes('{client}') && !who.client) || (a.calendarTitle.includes('{host}') && !who.host)) {
    title = title.replace(/^[\s·:|–-]+/, '').replace(/[\s·:|–-]+$/, '').replace(/\s+(?:with|for|and|by)$/i, '');
  }
  return {title: title || usual, text: fill(a.calendarText).trim() || null};
}

/** The same as an answer gives them: with what they are in the languages something of it is written in (`inLanguage`). */
export function calendarView(a: {title: string; calendarTitle: string; calendarText: string; texts?: unknown}, who: {client: string | null; host: string | null}): CalendarWords {
  const words = calendarWords(a, who);
  const {texts} = textsOf(a.texts, ['title', 'calendarTitle', 'calendarText']);
  if (!texts) return words;
  const each = LANGS.filter(lang => Object.values(texts).some(by => by[lang])).map(lang => [lang, calendarWords(inLanguage(a, lang), who)] as const);
  return {...words, ...textsOf({title: Object.fromEntries(each.map(([lang, w]) => [lang, w.title])), text: Object.fromEntries(each.map(([lang, w]) => [lang, w.text ?? '']))})};
}

/* ------------------------------ the owner's own words ------------------------------ */

export type RoleWords = Pick<BookingSettings, 'wordHost' | 'wordGuest' | 'wordEvent'>;
/** With what they are in other languages, and the language they are typed in. */
export type OwnWords = RoleWords & Partial<Pick<BookingSettings, 'texts' | 'corrections' | 'clientLanguage'>>;
/** The owner's three words in one language: the one written for it, else the one they typed. */
export const wordsIn = (own: OwnWords, lang: Lang): RoleWords => ({
  wordHost: ownText(own.texts, 'wordHost', lang) || own.wordHost,
  wordGuest: ownText(own.texts, 'wordGuest', lang) || own.wordGuest,
  wordEvent: ownText(own.texts, 'wordEvent', lang) || own.wordEvent,
});

const IRREGULAR: Record<string, string> = {person: 'people', man: 'men', woman: 'women', child: 'children'};

/** `Coach` → `Coaches`, `Party` → `Parties`, `Person` → `People`. */
export function plural(word: string): string {
  const last = /[^\s-]+$/.exec(word)?.[0] ?? '';
  const irregular = IRREGULAR[last.toLowerCase()];
  if (irregular) return word.slice(0, -last.length) + (last[0] === last[0]!.toUpperCase() ? irregular[0]!.toUpperCase() + irregular.slice(1) : irregular);
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  return /(?:s|x|z|ch|sh)$/i.test(word) ? `${word}es` : `${word}s`;
}

/**
 * Our own sentences in the owner's words: "the host", "your guests", "an appointment" → "the coach", "your visitors",
 * "a session". ONLY for text written in this code: never for a title, a name or anything else a person typed. `several`: the
 * plural of a word that isn't English.
 */
export function sayWith(own: RoleWords | null | undefined, several: (word: string, of: keyof RoleWords) => string = plural): (text: string) => string {
  const words: Record<string, string | null | undefined> = {host: own?.wordHost, guest: own?.wordGuest, appointment: own?.wordEvent};
  const roles: Record<string, keyof RoleWords> = {host: 'wordHost', guest: 'wordGuest', appointment: 'wordEvent'};
  if (!Object.values(words).some(Boolean)) return text => text;
  return text =>
    text.replace(/\b(an? )?(host|guest|appointment)(s?)\b/gi, (all, article: string | undefined, ours: string, many: string) => {
      const word = words[ours.toLowerCase()];
      if (!word) return all;
      const cased = ours[0] === ours[0]!.toUpperCase() ? word[0]!.toUpperCase() + word.slice(1) : /^[A-Z]{2}/.test(word) ? word : word[0]!.toLowerCase() + word.slice(1);
      const a = article ? `${article[0]}${/^[aeiou]/i.test(word) ? 'n' : ''} ` : '';
      return a + (many ? several(cased, roles[ours.toLowerCase()]!) : cased);
    });
}

/** `<html data-theme>` of the booking pages: null follows the visitor's own setting. */
export const themeAttr = (theme: BookingTheme | undefined): 'light' | 'dark' | null => (theme === 'DARK' ? 'dark' : theme === 'AUTO' ? null : 'light');

/** The class that gives a page the owner's main colour (booking.css); none = the site's own. */
export const accentClass = (accent: number | null | undefined): string | undefined => (accent && accent >= 1 && accent <= 6 ? `ms-accent-tag-${accent}` : undefined);

/** `?start=…&duration=…` of a booking page's address, to come back with after joining or signing in; '' = no time in it. */
export function chosenQuery(at: URLSearchParams, viaLink = false): string {
  const start = new Date(at.get('start') ?? at.get('time') ?? '');
  const duration = at.get('duration') ?? '';
  const parts = [viaLink ? 'link' : '', Number.isNaN(start.getTime()) ? '' : `start=${start.toISOString()}`, /^\d{1,4}$/.test(duration) ? `duration=${duration}` : ''].filter(Boolean);
  return parts.length ? `?${parts.join('&')}` : '';
}

/* ------------------------------ what the page's script reads ------------------------------ */

/** The `data-…` of a booking page or embed, read by `booking-flow.ts`. Public facts about the service only. */
export function bookingData(a: PublicAppointment, own: (OwnWords & Partial<Pick<BookingSettings, 'weekStartsOn' | 'contactEmail' | 'contactPhone'>>) | null | undefined): Record<string, string | number | undefined> {
  // Read by a page in English only: in every other language our sentences have a place for them.
  const said = own && wordsIn(own, 'en');
  const words = said && (said.wordHost || said.wordGuest || said.wordEvent) ? JSON.stringify(said) : undefined;
  return {
    'data-slug': a.slug,
    'data-title': a.title,
    'data-host': a.host?.name ?? '',
    'data-capacity': a.capacity,
    'data-window': a.bookingWindowDays,
    'data-weekdays': a.windowWeekdays ? a.timezone : undefined,
    'data-from': a.bookingFrom ?? undefined,
    'data-until': a.bookingUntil ?? undefined,
    'data-zone': a.lockTimezone ? a.timezone : undefined,
    'data-places': a.locations.length,
    'data-guest': a.guestBookingAllowed ? '1' : '0',
    'data-paid': a.free ? '0' : '1',
    'data-member-free': a.members?.free ? '1' : undefined,
    'data-members-only': a.members?.only ? '1' : undefined,
    'data-plans': a.members?.keys.join() || undefined,
    'data-approval': a.approval,
    'data-approval-notice': a.approvalNoticeMin,
    'data-offer-times': a.offerTimes,
    'data-hold': a.holdMin,
    'data-minutes': a.durationMin,
    'data-connect': a.connectNow ? '1' : undefined,
    'data-wait': a.waitMin || undefined,
    'data-layout': a.bookingLayout,
    'data-week-start': own?.weekStartsOn ?? 1,
    'data-contact': own?.contactEmail || own?.contactPhone ? '1' : undefined,
    'data-words': words,
  };
}
