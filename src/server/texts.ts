import type {BookingSettings} from '../lib/booking';
import {titleIn} from '../lib/own-texts';
import type {TextKey, TextsState} from '../lib/text-reminders';
import {config} from '../platform/config';
import type {PrismaClient} from '../platform/db';
import {baseUrl, formatWhen, whenTag} from './booking-notices';
import {bookingLanguage} from './client-language';
import {loadBookingSettings} from './routes/booking-settings';

/**
 * Text reminders (docs/API.md "Text reminders"): a client who ticked "Text me a reminder" gets a text beside each email
 * reminder, through the owner's own Twilio account. Nothing more to set: the email reminder's rule decides when, and whether
 * (`workNotice` in automations.ts calls `queueText` when it is that reminder's turn).
 *
 * A row in `booking_texts` per booking, rule and start, sent in the same `booking-effects` run right after the emails
 * (`drainTexts`). Never twice: Twilio has no key that makes a repeat safe, so a row is `sending` before Twilio is asked, and
 * only a clear "not now" (429, 503) puts it back. After no answer it isn't tried again: one text too few, never one too many.
 *
 * STOP is Twilio's: it answers STOP (and UNSUBSCRIBE, CANCEL…) itself on ordinary and toll-free numbers, and refuses every later
 * text to that number (error 21610) until they answer START.
 *
 * The keys are the owner's, on the app's Secrets page (docs/agent/security.md › Calling other services): never stored, shown or
 * logged here. Nor is a number: Twilio's own error sentences can hold one, so only the code of an error is kept.
 */

export const TWILIO_KEYS = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM'] as const satisfies readonly TextKey[];
const LOOKS: Record<TextKey, RegExp> = {
  TWILIO_ACCOUNT_SID: /^AC[0-9a-f]{32}$/,
  TWILIO_AUTH_TOKEN: /^[0-9a-f]{32}$/i,
  // A number people can answer STOP to, or a Twilio "messaging service" of them. (A name can't be answered.)
  TWILIO_FROM: /^(?:\+[1-9]\d{6,14}|MG[0-9a-f]{32})$/,
};

/** Texts at once, and rows taken per statement: what a run that is cut off leaves `sending` is never more than these. */
const BATCH = 4;
/** Tries per row, how long a run may spend on them, and how long Twilio may take. */
const MAX_ATTEMPTS = 5;
export const TEXT_BUDGET_MS = 10_000;
export const TEXT_TIMEOUT_MS = 10_000;

/** Tests answer as Twilio here. */
export const textDeps = {fetch: (url: string, init: RequestInit): Promise<Response> => fetch(url, init)};

const secret = (name: TextKey) => config.ownerSecret(name)?.trim() || null;

/** Each key: there, missing, or something else than Twilio gives. Never a value. */
export const textKeys = (): {name: TextKey; state: TextsState}[] =>
  TWILIO_KEYS.map(name => {
    const value = secret(name);
    return {name, state: !value ? 'missing' : LOOKS[name].test(value) ? 'ready' : 'invalid'};
  });
export const textsReady = () => textKeys().every(k => k.state === 'ready');

/** Whether clients can be asked for a number now. */
export const textsOn = (settings: Pick<BookingSettings, 'smsEnabled'>) => settings.smsEnabled === true && textsReady();

/** Whether this service's clients get a reminder email at all: without one there is no text, so the tick isn't shown. */
export async function remindsClients(db: PrismaClient, appointmentId: number): Promise<boolean> {
  const rule = await db.notificationRule.findFirst({where: {active: true, trigger: 'before_start', recipient: 'guest', OR: [{appointmentId: null}, {appointmentId}]}, select: {id: true}});
  return rule !== null;
}

/** The text that goes with this reminder, once per rule and start. */
export async function queueText(db: Pick<PrismaClient, '$executeRaw'>, bookingId: number, ruleId: number, startsAt: Date): Promise<void> {
  await db.$executeRaw`
    INSERT INTO "booking_texts" ("booking_id", "rule_id", "armed_for") VALUES (${bookingId}, ${ruleId}, ${startsAt})
    ON CONFLICT ("booking_id", "rule_id", "armed_for") DO NOTHING`;
}

type Sent = {status: 'sent' | 'failed' | 'again'; error: string | null};

/** One text. Never throws; the error is a code. */
async function send(to: string, body: string): Promise<Sent> {
  const [sid, token, from] = TWILIO_KEYS.map(secret);
  if (!textsReady()) return {status: 'failed', error: 'no_keys'};
  try {
    const res = await textDeps.fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(TEXT_TIMEOUT_MS),
      headers: {authorization: `Basic ${btoa(`${sid}:${token}`)}`, 'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({To: to, ...(from!.startsWith('MG') ? {MessagingServiceSid: from!} : {From: from!}), Body: body}).toString(),
    });
    if (res.status >= 200 && res.status < 300) {
      await res.body?.cancel().catch(() => {});
      return {status: 'sent', error: null};
    }
    const answer = (await res.json().catch(() => null)) as {code?: unknown} | null;
    const code = typeof answer?.code === 'number' && Number.isInteger(answer.code) ? String(answer.code).slice(0, 10) : `http_${res.status}`;
    // Twilio said it did not take it, only that it can't right now.
    return {status: res.status === 429 || res.status === 503 ? 'again' : 'failed', error: code};
  } catch (error) {
    // It may have been taken: not sent again.
    const name = (error as {name?: string} | null)?.name;
    return {status: 'failed', error: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network'};
  }
}

export interface TextDrainResult {
  sent: number;
  /** Settled without a text: too late, cancelled, refused. */
  settled: number;
  retrying: number;
  more: boolean;
}

interface Claimed {
  id: bigint;
  status: string;
  attempts: number;
  phone: string | null;
  starts_at: Date;
  timezone: string;
  locale: string | null;
  title: string;
  texts: unknown;
}

/**
 * Takes due rows. One whose booking is still on, at that time and still to come is `sending` from here; the rest is `skipped`
 * (cancelled, moved, erased, begun, or texts were turned off).
 */
const claim = (db: PrismaClient, on: boolean) => db.$queryRaw<Claimed[]>`
  UPDATE "booking_texts" t SET "attempts" = t."attempts" + 1,
    "status" = CASE WHEN ${on} AND b."status" = 'CONFIRMED' AND b."starts_at" = t."armed_for" AND b."starts_at" > now() AND b."text_phone" IS NOT NULL AND b."erased_at" IS NULL THEN 'sending' ELSE 'skipped' END
  FROM "bookings" b JOIN "appointments" a ON a."id" = b."appointment_id"
  WHERE b."id" = t."booking_id" AND t."id" IN (
    SELECT "id" FROM "booking_texts" WHERE "status" = 'pending' AND "next_at" <= now()
    ORDER BY "next_at" LIMIT ${BATCH} FOR UPDATE SKIP LOCKED
  )
  RETURNING t."id", t."status", t."attempts", b."text_phone" AS "phone", b."starts_at", b."timezone", b."locale", a."title", a."texts"`;

/** Sends due texts until none are due or `budgetMs` is spent. */
export async function drainTexts(db: PrismaClient, opts: {budgetMs?: number; now?: () => number} = {}): Promise<TextDrainResult> {
  const now = opts.now ?? Date.now;
  const until = now() + (opts.budgetMs ?? TEXT_BUDGET_MS);
  const out: TextDrainResult = {sent: 0, settled: 0, retrying: 0, more: false};
  // Off, or without keys, and nothing waiting (nearly every site): one short read, nothing written.
  if (!(await db.bookingText.findFirst({where: {status: 'pending', nextAt: {lte: new Date()}}, select: {id: true}}))) return out;
  const settings = await loadBookingSettings(db);
  const on = textsOn(settings);
  const site = new URL(baseUrl()).host;
  for (;;) {
    if (now() >= until) return {...out, more: true};
    const rows = await claim(db, on);
    const due = rows.filter(r => r.status === 'sending');
    out.settled += rows.length - due.length;
    const sendOne = async (r: Claimed) => {
      const language = bookingLanguage(r.locale, settings);
      const body = language.t('sms.reminder', {site, title: titleIn(r, language.lang), when: formatWhen(new Date(r.starts_at), r.timezone, whenTag(language))});
      const done = await send(r.phone!, body);
      const again = done.status === 'again' && Number(r.attempts) < MAX_ATTEMPTS;
      const status = again ? 'pending' : done.status === 'sent' ? 'sent' : 'failed';
      // Back-off as the emails': 2, 5, 15, 60 minutes.
      await db.$executeRaw`
        UPDATE "booking_texts" SET "status" = ${status}, "error" = ${done.error},
          "next_at" = now() + make_interval(mins => CASE "attempts" WHEN 1 THEN 2 WHEN 2 THEN 5 WHEN 3 THEN 15 ELSE 60 END)
        WHERE "id" = ${r.id} AND "status" = 'sending'`;
      if (status === 'sent') out.sent++;
      else if (again) out.retrying++;
      else {
        out.settled++;
        console.warn(`[texts] reminder ${r.id} was not sent (${done.error})`);
      }
    };
    await Promise.all(due.map(sendOne));
    if (rows.length < BATCH) return out;
  }
}

/** Texts go 30 days after they were made, 5,000 at a time (called by the bookings cleanup). */
export async function purgeTexts(db: Pick<PrismaClient, '$executeRaw'>, now: Date): Promise<void> {
  await db.$executeRaw`
    DELETE FROM "booking_texts" WHERE "id" IN (
      SELECT "id" FROM "booking_texts" WHERE "created_at" < ${new Date(now.getTime() - 30 * 86_400_000)} ORDER BY "created_at" LIMIT 5000
    )`;
}
