import {Prisma} from '../generated/prisma/client';
import {LANG_PARAM, SOURCE} from '../lib/i18n/languages';
import {SiteKeyMissing} from '../platform/api';
import type {PrismaClient} from '../platform/db';
import {sendEmail} from '../platform/email';
import {baseUrl, noticeHtml, RETRY, siteLink} from './booking-notices';
import {bookingLanguage, type ClientLanguage} from './client-language';
import {sayYes, stopYes} from './consents';
import {loadBookingSettings} from './routes/booking-settings';
import {refHolds, refId, signedRef} from './signed-ref';
import {titleIn} from '../lib/own-texts';

/**
 * "Email me once if I don't finish booking" (`platform_settings.unfinished_enabled`, off by default; FEATURE-LIST C36). It
 * brings somebody back, so it is marketing: only after a tick of its own on the form, one email, `unfinished_hours` later,
 * and only if they haven't booked since.
 *
 * The form is open to anyone, so an address typed into it gets nothing unless it is known to be its owner's
 * (docs/agent/email.md, who you may email): a signed-in person's own, or one that has booked here before, whose bookings
 * went to it. Nothing at all is kept about any other; the page isn't told which it was.
 *
 * The link's `#again=<id>.<token>` stays in the browser (a fragment is never sent), and gives the names and the address
 * back to whoever got the email.
 */
const KEEP_DAYS = 14;
const PER_RUN = 50;
const AT_ONCE = 5;
const refMessage = (id: number, email: string) => `unfinished:${id}:${email}`;

export interface UnfinishedInput {
  slug: string;
  email: string;
  firstName: string;
  lastName: string;
  /** Unticked again: forget it. */
  on: boolean;
  /** The language of the page; null = the default. */
  locale?: string | null;
}

/** `account`: the signed-in person's id; their address is theirs. */
export async function noteUnfinished(db: PrismaClient, input: UnfinishedInput, account: number | null): Promise<void> {
  const {email} = input;
  if (!input.on) {
    await db.$executeRaw`DELETE FROM "unfinished_bookings" u USING "appointments" a WHERE a."id" = u."appointment_id" AND a."slug" = ${input.slug} AND u."email" = ${email}`;
    return;
  }
  const known =
    account !== null
      ? Prisma.sql`true`
      : Prisma.sql`EXISTS (SELECT 1 FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = ${email} AND b."confirmation_sent_at" IS NOT NULL)`;
  // Ticked again for the same service: the time starts over, and one that was emailed about it isn't again.
  const [row] = await db.$queryRaw<{id: number}[]>`
    INSERT INTO "unfinished_bookings" AS u ("appointment_id", "email", "first_name", "last_name", "due_at", "locale")
    SELECT a."id", ${email}, ${input.firstName}, ${input.lastName}, now() + make_interval(hours => p."unfinished_hours"::int), ${input.locale ?? null}
    FROM "appointments" a JOIN "platform_settings" p ON p."id" = 1 AND p."unfinished_enabled"
    WHERE a."slug" = ${input.slug} AND a."status" = 'LIVE' AND NOT a."one_off" AND ${known}
    ON CONFLICT ("appointment_id", "email") DO UPDATE SET "first_name" = excluded."first_name", "last_name" = excluded."last_name", "due_at" = excluded."due_at", "locale" = excluded."locale"
    WHERE u."sent_at" IS NULL
    RETURNING u."id"`;
  // The sentence they ticked, in the words they read.
  if (row) await sayYes(db, {email, kind: 'unfinished', wording: bookingLanguage(input.locale, await loadBookingSettings(db)).t('unfinished.offer'), source: 'booking'});
}

type Due = {id: number; email: string; first_name: string; slug: string; title: string; texts: unknown; locale: string | null};

/** The 15-minute cleanup's part: who booked meanwhile is dropped, the rest are emailed once, old rows go. */
export async function sendUnfinished(db: PrismaClient): Promise<number> {
  await db.$executeRaw`
    DELETE FROM "unfinished_bookings" u WHERE u."created_at" < now() - make_interval(days => ${KEEP_DAYS})
      OR (u."sent_at" IS NULL AND (
        EXISTS (SELECT 1 FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = u."email" AND b."appointment_id" = u."appointment_id" AND b."created_at" >= u."created_at")
        OR EXISTS (SELECT 1 FROM "users" x JOIN "bookings" b ON b."user_id" = x."id" WHERE x."email" = u."email" AND b."appointment_id" = u."appointment_id" AND b."created_at" >= u."created_at")))`;
  // Off again, or the service is closed: nothing is sent. The email's key is the row's, so a second run sends nothing new.
  const due = await db.$queryRaw<Due[]>`
    SELECT u."id", u."email", u."first_name", u."locale", a."slug", a."title", a."texts" FROM "unfinished_bookings" u
    JOIN "appointments" a ON a."id" = u."appointment_id" AND a."status" = 'LIVE'
    JOIN "platform_settings" p ON p."id" = 1 AND p."unfinished_enabled"
    WHERE u."sent_at" IS NULL AND u."due_at" <= now() AND u."due_at" > now() - interval '20 hours'
      AND EXISTS (SELECT 1 FROM "email_consents" y WHERE y."email" = u."email" AND y."kind" = 'unfinished' AND y."stopped_at" IS NULL)
    ORDER BY u."due_at" LIMIT ${PER_RUN}`;
  const done: number[] = [];
  const settings = due.length ? await loadBookingSettings(db) : null;
  for (let i = 0; i < due.length; i += AT_ONCE) {
    const answers = await Promise.all(due.slice(i, i + AT_ONCE).map(async row => ((await sendOne(db, row, bookingLanguage(row.locale, settings))) ? [row.id] : [])));
    done.push(...answers.flat());
  }
  if (done.length) await db.unfinishedBooking.updateMany({where: {id: {in: done}}, data: {sentAt: new Date()}});
  return done.length;
}

/** False: try it again in the next run. */
async function sendOne(db: PrismaClient, row: Due, {lang, t}: ClientLanguage): Promise<boolean> {
  const ref = await signedRef(row.id, refMessage(row.id, row.email));
  const link = siteLink(`/book/${encodeURIComponent(row.slug)}/${row.locale ? `?${LANG_PARAM}=${row.locale}` : ''}${ref ? `#again=${ref}` : ''}`);
  const service = '{{service}}';
  // English has a word for somebody without a name (`default`); another language has a sentence of its own.
  const nameless = lang !== SOURCE && !row.first_name;
  const text = [nameless ? t('mail.hiThere') : t('mail.hi', {name: '{{first_name}}'}), t('mail.unfinished', {title: service}), t('mail.unfinished.once')].join('\n\n');
  try {
    const sent = await sendEmail(baseUrl(), {
      to: row.email,
      stream: 'marketing',
      subject: t('mail.unfinished.subject', {title: service}),
      text: `${text}\n\n{{link}}`,
      html: noticeHtml(text, [], 'https://link.invalid/', t('mail.unfinished.open'), lang).replace('https://link.invalid/', '{{link}}'),
      template: {ref: `unfinished-booking${lang === SOURCE ? '' : `-${lang}`}${nameless ? '-nameless' : ''}`, variables: [{name: 'first_name', default: 'there'}, {name: 'service'}, {name: 'link', required: true, url: true}]},
      variables: {first_name: row.first_name, service: titleIn(row, lang), link},
      tags: ['booking'],
      idempotencyKey: `unfinished-${row.id}`,
    });
    // They used an unsubscribe link: their yeses end here too.
    if (sent.ok && sent.messages.some(m => m.reason === 'suppressed_unsubscribe')) await stopYes(db, row.email);
    if (!sent.ok) console.warn(`[news] unfinished booking ${row.id} not emailed: ${sent.problem}`);
    return sent.ok || !RETRY.has(sent.problem);
  } catch (error) {
    if (error instanceof SiteKeyMissing) return true;
    console.warn(`[news] unfinished booking ${row.id}: ${(error as Error).message}`.slice(0, 200));
    return false;
  }
}

/** What the link fills in again, or null. */
export async function readUnfinished(db: PrismaClient, ref: string): Promise<{name: string; email: string} | null> {
  const id = refId(ref);
  if (!id) return null;
  const row = await db.unfinishedBooking.findUnique({where: {id}, select: {id: true, email: true, firstName: true, lastName: true}});
  const ok = await refHolds(ref, refMessage(id, row?.email ?? ''));
  return row && ok ? {name: [row.firstName, row.lastName].filter(Boolean).join(' '), email: row.email} : null;
}
