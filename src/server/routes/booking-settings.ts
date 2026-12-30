import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {AUTOMATION_LIMITS} from '../../lib/automations';
import {BOOKING_LIMITS as L, BOOKING_THEMES, type BookingSettings, type BookingTheme, normalizePhone, type OwnerSettings} from '../../lib/booking';
import {type Extra, EXTRAS, isExtra} from '../../lib/extras';
import {CORRECTION_LIMITS, correctionProblem, correctionsFor, correctionsOf, type Translations} from '../../lib/i18n/corrections';
import {isLang, type Lang, LANGS, SOURCE} from '../../lib/i18n/languages';
import type {Entry} from '../../lib/i18n/translate';
import {NEWS_LIMITS} from '../../lib/news';
import {bytesOf, type FieldRule, mergeTexts, parseTexts, textsOf} from '../../lib/own-texts';
import type {Prisma} from '../../generated/prisma/client';
import {audit, normalizeEmail} from '../../platform/auth';
import {cache} from '../../platform/cache';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {meetingUsage} from '../../platform/meetings';
import {ourTexts, rolesOf} from '../client-language';
import {OWNER_EMAIL_PROBLEMS} from '../email-status';
import {PERMISSIONS} from '../permissions';
import {setRatingEmail} from '../ratings';
import {requireReadOr} from '../read-access';
import {videoRoom} from '../recordings';

/**
 * Site-wide booking settings (one row in `platform_settings`).
 *
 *   GET /site-api/booking-settings     public: {settings: {guestBookingEnabled, guestPayEnabled, contactEmail, contactPhone, privacyUrl,
 *                                       bookingTheme, bookingAccent, wordHost, wordGuest, wordEvent, weekStartsOn, ratingsEnabled, ratingsPublic,
 *                                       newsEnabled, newsText, unfinishedEnabled, unfinishedHours, and once clients may read
 *                                       another language than English: clientLanguage, clientLanguages, and what is written
 *                                       in them: texts (the words, newsText), corrections; smsEnabled while text reminders are on}}
 *   PUT /site-api/booking-settings     `site:booking:settings`: any of them, `ownerEmail` and `tellNoTimes` (one left out stays as it is)
 *   GET /site-api/booking-settings/owner   `site:booking:settings`: {ownerEmail, tellNoTimes}: where the site owner's booking emails go, and
 *                                       whether they hear of visitors who find no free time (src/server/empty-searches.ts)
 *   GET /site-api/booking-settings/email   `site:booking:settings` or `site:setup:read`: {problem: {code, message, since} | null}
 *                                       why booking emails can't go out (src/server/email-status.ts)
 *   GET /site-api/booking-settings/extras   whoever is signed in: {on: ['events', …]}, the bigger tools the dashboard shows (src/lib/extras.ts)
 *   PUT /site-api/booking-settings/extras   `site:booking:settings`: {name, on}: one of them
 *   GET /site-api/booking-settings/meetings   the same readers: {available: boolean | null}, platform meetings
 *   GET /site-api/booking-settings/video      who edits a service: {room: 'ok' | 'full' | 'off' | null}, whether a recording could be saved
 *   GET /site-api/booking-settings/translations/:language   the same readers: our texts in it, and the owner's corrections
 *   PUT /site-api/booking-settings/translations   `site:booking:settings`: {language, key, text}: one of them corrected (null = ours again)
 *
 * Read on every booking and public appointment read, so it is cached (cleared on save).
 */

/** `v11`: with the main colour. */
const SETTINGS_KEY = 'booking:settings:v11';
const WEEK = 7 * 86_400;
const DEFAULTS: BookingSettings = {
  guestBookingEnabled: true,
  guestPayEnabled: false,
  contactEmail: null,
  contactPhone: null,
  privacyUrl: null,
  bookingTheme: 'LIGHT',
  bookingAccent: null,
  wordHost: null,
  wordGuest: null,
  wordEvent: null,
  weekStartsOn: 1,
  ratingsEnabled: false,
  ratingsPublic: false,
  newsEnabled: false,
  newsText: '',
  unfinishedEnabled: false,
  unfinishedHours: 24,
};
const select = {
  guestBookingEnabled: true,
  guestPayEnabled: true,
  contactEmail: true,
  contactPhone: true,
  privacyUrl: true,
  bookingTheme: true,
  bookingAccent: true,
  wordHost: true,
  wordGuest: true,
  wordEvent: true,
  weekStartsOn: true,
  ratingsEnabled: true,
  ratingsPublic: true,
  newsEnabled: true,
  newsText: true,
  unfinishedEnabled: true,
  unfinishedHours: true,
  smsEnabled: true,
  clientLanguage: true,
  clientLanguages: true,
  texts: true,
  corrections: true,
} as const;

type SettingsRow = Omit<BookingSettings, 'bookingTheme' | 'smsEnabled' | 'clientLanguage' | 'clientLanguages' | 'texts' | 'corrections'> & {bookingTheme: string; smsEnabled: boolean; clientLanguage: string; clientLanguages: unknown; texts: unknown; corrections: unknown};

/** A row as the site reads it (`booking_theme` is checked by the database). English alone: nothing about languages. */
function settingsOf({smsEnabled, clientLanguage, clientLanguages, texts, corrections, ...row}: SettingsRow): BookingSettings {
  const others = Array.isArray(clientLanguages) ? clientLanguages.filter(isLang) : [];
  const corrected = correctionsOf(corrections);
  return {
    ...row,
    bookingTheme: row.bookingTheme as BookingTheme,
    ...(smsEnabled ? {smsEnabled} : {}),
    ...(clientLanguage === SOURCE && !others.length ? {} : {clientLanguage, clientLanguages: others, ...textsOf(texts), ...(corrected ? {corrections: corrected} : {})}),
  };
}

/** One or a few words people read in our sentences: letters, spaces, hyphens and apostrophes. */
const WORD_RE = /^\p{L}[\p{L}\p{M}'’ -]*$/u;
const wordCheck = (text: string) => (WORD_RE.test(text) ? null : 'Use a word of letters.');
/** What of the settings can be written in other languages. */
const TEXT_RULES = {
  wordHost: {max: L.word, check: wordCheck},
  wordGuest: {max: L.word, check: wordCheck},
  wordEvent: {max: L.word, check: wordCheck},
  newsText: {max: NEWS_LIMITS.wording},
} satisfies Record<string, FieldRule>;

/** The settings every visitor sees; the row is created by the migration (defaults if missing). */
export async function loadBookingSettings(db: PrismaClient): Promise<BookingSettings> {
  return cache.getOrSet(SETTINGS_KEY, WEEK, async () => {
    const row = await db.platformSetting.findUnique({where: {id: 1}, select});
    return row ? settingsOf(row) : DEFAULTS;
  });
}

/** After a change made elsewhere (text-reminders.ts). */
export const clearBookingSettings = () => cache.del(SETTINGS_KEY);

/** An https page, as it is stored; null when it isn't one. */
export function httpsUrl(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > L.url) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && !url.username && !url.password && url.href.length <= L.url ? url.href : null;
  } catch {
    return null;
  }
}

/** Any of the settings, each checked. The contact details are public: every visitor may read them. */
const settingsBody = validator('json', (value, c) => {
  const v = (value ?? {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const input: Partial<BookingSettings & OwnerSettings> = {};
  if (v.tellNoTimes !== undefined) {
    if (typeof v.tellNoTimes === 'boolean') input.tellNoTimes = v.tellNoTimes;
    else fields.tellNoTimes = 'Choose yes or no.';
  }
  for (const key of ['ratingsEnabled', 'ratingsPublic'] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] === 'boolean') input[key] = v[key];
    else fields[key] = 'Choose yes or no.';
  }
  for (const key of ['newsEnabled', 'unfinishedEnabled'] as const) {
    if (v[key] === undefined) continue;
    if (typeof v[key] === 'boolean') input[key] = v[key];
    else fields[key] = 'Choose on or off.';
  }
  if (v.newsText !== undefined) {
    const words = typeof v.newsText === 'string' ? v.newsText.trim().replace(/\s+/g, ' ') : null;
    if (words !== null && words.length <= NEWS_LIMITS.wording) input.newsText = words;
    else fields.newsText = `Use at most ${NEWS_LIMITS.wording} characters.`;
  }
  if (v.unfinishedHours !== undefined) {
    const {min, max} = NEWS_LIMITS.unfinishedHours;
    if (typeof v.unfinishedHours === 'number' && Number.isInteger(v.unfinishedHours) && v.unfinishedHours >= min && v.unfinishedHours <= max) input.unfinishedHours = v.unfinishedHours;
    else fields.unfinishedHours = `Give ${min} to ${max} hours.`;
  }
  if (v.guestBookingEnabled !== undefined) {
    if (typeof v.guestBookingEnabled === 'boolean') input.guestBookingEnabled = v.guestBookingEnabled;
    else fields.guestBookingEnabled = 'Choose whether guests may book without an account.';
  }
  if (v.guestPayEnabled !== undefined) {
    if (typeof v.guestPayEnabled === 'boolean') input.guestPayEnabled = v.guestPayEnabled;
    else fields.guestPayEnabled = 'Choose whether people may pay without an account.';
  }
  const blank = (x: unknown) => x === null || (typeof x === 'string' && !x.trim());
  if (v.contactEmail !== undefined) {
    const email = blank(v.contactEmail) ? null : normalizeEmail(v.contactEmail);
    if (email || blank(v.contactEmail)) input.contactEmail = email;
    else fields.contactEmail = 'Enter an email address like name@example.com, or leave it empty.';
  }
  if (v.ownerEmail !== undefined) {
    const email = blank(v.ownerEmail) ? null : normalizeEmail(v.ownerEmail);
    if (email || blank(v.ownerEmail)) input.ownerEmail = email;
    else fields.ownerEmail = 'Enter an email address like name@example.com, or leave it empty.';
  }
  if (v.privacyUrl !== undefined) {
    const url = blank(v.privacyUrl) ? null : httpsUrl(v.privacyUrl);
    if (url || blank(v.privacyUrl)) input.privacyUrl = url;
    else fields.privacyUrl = 'Enter a link that starts with https://, or leave it empty.';
  }
  if (v.contactPhone !== undefined) {
    const phone = blank(v.contactPhone) ? null : normalizePhone(v.contactPhone);
    if (phone || blank(v.contactPhone)) input.contactPhone = phone;
    else fields.contactPhone = 'Enter a phone number with its country code, like +44 20 7946 0000, or leave it empty.';
  }
  if (v.bookingTheme !== undefined) {
    if ((BOOKING_THEMES as readonly unknown[]).includes(v.bookingTheme)) input.bookingTheme = v.bookingTheme as BookingTheme;
    else fields.bookingTheme = 'Choose light, dark or automatic.';
  }
  if (v.bookingAccent !== undefined) {
    if (v.bookingAccent === null || (typeof v.bookingAccent === 'number' && Number.isInteger(v.bookingAccent) && v.bookingAccent >= 1 && v.bookingAccent <= 6)) input.bookingAccent = v.bookingAccent;
    else fields.bookingAccent = 'Choose a colour from the list.';
  }
  if (v.weekStartsOn !== undefined) {
    if (typeof v.weekStartsOn === 'number' && Number.isInteger(v.weekStartsOn) && v.weekStartsOn >= 0 && v.weekStartsOn <= 6) input.weekStartsOn = v.weekStartsOn;
    else fields.weekStartsOn = 'Choose a day of the week.';
  }
  if (v.clientLanguage !== undefined) {
    if (isLang(v.clientLanguage)) input.clientLanguage = v.clientLanguage;
    else fields.clientLanguage = 'Choose one of the languages in the list.';
  }
  if (v.clientLanguages !== undefined) {
    const list = Array.isArray(v.clientLanguages) && v.clientLanguages.length <= LANGS.length && v.clientLanguages.every(isLang) ? v.clientLanguages : null;
    // Sent without the default: it is offered anyway, and leaves the list when the default becomes another one.
    if (!list) fields.clientLanguages = 'Choose from the languages in the list.';
    else if (new Set(list).size !== list.length) fields.clientLanguages = 'Choose each language once.';
    else if (v.clientLanguage === undefined) fields.clientLanguage = 'Choose the default language too.';
    else input.clientLanguages = LANGS.filter(l => list.includes(l) && l !== v.clientLanguage);
  }
  for (const key of ['wordHost', 'wordGuest', 'wordEvent'] as const) {
    if (v[key] === undefined) continue;
    const word = typeof v[key] === 'string' ? v[key].trim().replace(/\s+/g, ' ') : '';
    if (blank(v[key])) input[key] = null;
    else if (WORD_RE.test(word) && word.length <= L.word) input[key] = word;
    else fields[key] = `Use a word of letters, at most ${L.word} characters.`;
  }
  if (v.texts !== undefined) {
    const parsed = parseTexts(v.texts, TEXT_RULES);
    if ('error' in parsed) fields[parsed.lang ? `texts.${parsed.field}.${parsed.lang}` : 'texts'] = parsed.error;
    else input.texts = parsed.texts;
  }
  if (!Object.keys(fields).length && !Object.keys(input).length) fields.guestBookingEnabled = 'Choose whether guests may book without an account.';
  const first = Object.values(fields)[0];
  return first ? c.json({...problem('invalid_input', first), fields}, 422) : input;
});

/** The two columns that are changed a part at a time, with the row locked until the transaction ends. */
async function lockedSettings(tx: Prisma.TransactionClient): Promise<{texts: Prisma.JsonValue; corrections: Prisma.JsonValue} | null> {
  const [row] = await tx.$queryRaw<{texts: Prisma.JsonValue; corrections: Prisma.JsonValue}[]>`SELECT "texts", "corrections" FROM "platform_settings" WHERE "id" = 1 FOR UPDATE`;
  return row ?? null;
}

/** A language our texts are translated into: English is what the others are made from, and isn't one. */
const translated = (value: unknown): Lang | null => (isLang(value) && value !== SOURCE ? value : null);

const correctionBody = validator('json', (value, c) => {
  const v = (value ?? {}) as Record<string, unknown>;
  const language = translated(v.language);
  const ours = language && typeof v.key === 'string' && Object.hasOwn(ourTexts(language).all, v.key) ? ourTexts(language).all[v.key]! : null;
  if (!language || !ours) return c.json(problem('not_found', 'No such text.'), 404);
  if (v.text === null) return {language, key: v.key as string, text: null};
  const text = typeof v.text === 'string' ? tidy(v.text) : v.text && typeof v.text === 'object' ? Object.fromEntries(Object.entries(v.text).map(([form, x]) => [form, typeof x === 'string' ? tidy(x) : ''])) : '';
  const wrong = correctionProblem(ours, text);
  if (wrong) return c.json({...problem('invalid_input', wrong.error), fields: {[wrong.form ? `text.${wrong.form}` : 'text']: wrong.error}}, 422);
  return {language, key: v.key as string, text: text as Entry};
});
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

const extrasOn = (row: {extras: string[]} | null | undefined): {on: Extra[]} => ({on: EXTRAS.filter(x => row?.extras.includes(x))});
const extraBody = validator('json', (value, c) => {
  const v = (value ?? {}) as Record<string, unknown>;
  if (!isExtra(v.name) || typeof v.on !== 'boolean') return c.json(problem('invalid_input', 'Choose one of the tools, on or off.'), 422);
  return {name: v.name, on: v.on};
});

export const bookingSettingsRoutes = new Hono()
  .get('/', withDb, async c => {
    const settings = await loadBookingSettings(c.var.db);
    return c.json({settings});
  })

  .get('/email', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const row = await c.var.db.platformSetting.findUnique({where: {id: 1}, select: {emailProblem: true, emailProblemAt: true}});
    const code = row?.emailProblem ?? null;
    const message = code ? OWNER_EMAIL_PROBLEMS[code] : undefined;
    return c.json({problem: code && message ? {code, message, since: row?.emailProblemAt?.toISOString() ?? null} : null});
  })

  // Never in the public answer: an address its owner gave for their own emails.
  .get('/owner', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const row = await c.var.db.platformSetting.findUnique({where: {id: 1}, select: {ownerEmail: true, tellNoTimes: true}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({ownerEmail: row?.ownerEmail ?? null, tellNoTimes: row?.tellNoTimes ?? true} satisfies OwnerSettings);
  })

  // Which screens to show: nothing private, but nothing a client needs either.
  .get('/extras', withViewer, requireAuth, withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(extrasOn(await c.var.db.platformSetting.findUnique({where: {id: 1}, select: {extras: true}})));
  })

  // One at a time, in one statement: two people turning on two of them at once lose neither.
  .put('/extras', extraBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const {name, on} = c.req.valid('json');
    const [row] = await c.var.db.$queryRaw<{extras: string[]}[]>`
      INSERT INTO "platform_settings" AS p ("id", "extras", "updated_at") VALUES (1, CASE WHEN ${on} THEN ARRAY[${name}::text] ELSE '{}'::text[] END, now())
      ON CONFLICT ("id") DO UPDATE SET "extras" = array_remove(p."extras", ${name}::text) || CASE WHEN ${on} THEN ARRAY[${name}::text] ELSE '{}'::text[] END, "updated_at" = now()
      RETURNING "extras"`;
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'booking_settings_changed', target: ['booking_settings', '1'], meta: {changed: ['extras'], [name]: on}});
    return c.json(extrasOn(row));
  })

  // Whether online meetings on the platform can start: asked by the setup guide once a live service uses them.
  .get('/meetings', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.BOOKING_SETTINGS), async c => {
    const usage = await meetingUsage(c.req.url).catch(() => null);
    c.header('Cache-Control', 'private, no-store');
    // Null: no Site Key here, or the platform didn't answer. Unknown is never shown as "not set up".
    // `available` alone is true without a package too: `blocked` says what is missing (src/platform/meetings.ts).
    return c.json({available: usage?.ok ? usage.data.available && !usage.data.blocked : null});
  })

  // Whether a recording could be saved as a video now (cached for 5 minutes, never the hours themselves): said in a service's
  // form beside "Record the meeting". Null: unknown, and nothing is said.
  .get('/video', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({room: await videoRoom(c.req.url)});
  })

  // Our texts in one language, with the English they come from: read when "Correct a text" is opened.
  .get('/translations/:language', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const language = translated(c.req.param('language'));
    if (!language) return c.json(problem('not_found', 'We have no translations in this language.'), 404);
    const settings = await loadBookingSettings(c.var.db);
    const ours = ourTexts(language).all;
    const theirs = correctionsFor(ours, settings.corrections?.[language]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      language,
      roles: rolesOf(language, settings) ?? {},
      items: Object.entries(ours).map(([key, text]) => ({key, english: ourTexts(SOURCE).all[key]!, ours: text, ...(theirs[key] ? {yours: theirs[key]} : {})})),
    } satisfies Translations);
  })

  // One text corrected; `text: null` puts ours back.
  .put('/translations', correctionBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const {language, key, text} = c.req.valid('json');
    const done = await c.var.db.$transaction(async tx => {
      await tx.platformSetting.createMany({data: [{id: 1}], skipDuplicates: true});
      const all = {...(correctionsOf((await lockedSettings(tx))?.corrections) ?? {})};
      const {[key]: _was, ...rest} = all[language] ?? {};
      all[language] = text === null ? rest : {...rest, [key]: text};
      if (bytesOf(all) > CORRECTION_LIMITS.bytes) return false;
      await tx.platformSetting.update({where: {id: 1}, data: {corrections: correctionsOf(all) ?? {}}, select: {id: true}});
      return true;
    });
    if (!done) return c.json(problem('too_many_corrections', 'There are too many corrections. Put some of ours back first.'), 409);
    await cache.del(SETTINGS_KEY);
    // Which text, never what it says.
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'translation_changed', target: ['booking_settings', '1'], meta: {language, key, back: text === null}});
    return c.json({ok: true});
  })

  .put('/', settingsBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const input = c.req.valid('json');
    const {texts, corrections: _never, ...rest} = input;
    const save = (tx: Pick<PrismaClient, 'platformSetting'>, more: {texts?: Prisma.InputJsonValue} = {}) =>
      tx.platformSetting.upsert({where: {id: 1}, create: {id: 1, ...rest, ...more}, update: {...rest, ...more}, select});
    let row: Awaited<ReturnType<typeof save>> | null;
    if (input.ratingsEnabled === undefined && !texts) row = await save(c.var.db);
    else {
      // The switch and its email change together, or not at all; the texts sent join the ones that are there.
      const on = input.ratingsEnabled;
      row = await c.var.db.$transaction(async tx => {
        if (on !== undefined && !(await setRatingEmail(tx, on, AUTOMATION_LIMITS.globalRules))) return null;
        return save(tx, texts ? {texts: mergeTexts((await lockedSettings(tx))?.texts, texts)} : {});
      });
    }
    if (!row) {
      const fields = {ratingsEnabled: `There are ${AUTOMATION_LIMITS.globalRules} emails of your own for every appointment already. Delete one first: this email is one more.`};
      return c.json({...problem('invalid_input', fields.ratingsEnabled), fields}, 422);
    }
    const settings = settingsOf(row);
    await cache.del(SETTINGS_KEY);
    await audit(c.var.db, {
      actorUserId: c.var.viewer.id,
      action: 'booking_settings_changed',
      target: ['booking_settings', '1'],
      // Which ones, never the details themselves.
      meta: {changed: Object.keys(input), ...(input.guestBookingEnabled === undefined ? {} : {guestBookingEnabled: input.guestBookingEnabled})},
    });
    return c.json({settings});
  });
