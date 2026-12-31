import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import {anotherTime, bestEffort, bookAgain, bookingButton, changeLine, confirmationManageToken, formatWhen, hiLine, hostKey, isRecorded, joinPath, laterLink, type Loaded, locationOf, managePath, meetsOnPlatform, siteLink, trySend, whenTag, whereLine, withLine} from './booking-notices';
import {type ClientLanguage, english} from './client-language';
import {enqueueEffects} from './effects';
import {newsLinks} from './news-link';
import {changeKind} from '../lib/booking';
import {titleIn} from '../lib/own-texts';
import {REFUND_HOW} from '../lib/sales';

/**
 * Bookings made in one go (`booking-sets.ts`) are ONE email, whatever happens to several of them at once: confirmed, all
 * that are left cancelled, a whole chain moved. Every booking still has its own row in the outbox; the first one of those
 * a change touched (one statement or transaction: the same `cancelled_at`, `rescheduled_at`) writes the email and marks
 * the others as told, and theirs then find nothing to say. A change to one of them alone is an ordinary notice.
 */

interface Sibling {
  id: number;
  version: number;
  starts_at: Date;
  ends_at: Date;
  title: string;
  texts: Prisma.JsonValue;
  last_notice: string | null;
  needs_refund: boolean;
  /** Its client hears that it is cancelled: what staff chose, else its own service's setting. */
  tells: boolean;
  told: boolean;
}

/** This booking's group for `rule` (on the alias `x`, `b` = this one), in order of time. `told`: it has heard `kind` of its present time. */
const siblings = (db: PrismaClient, b: Loaded['booking'], rule: Prisma.Sql, kinds: string[]) => db.$queryRaw<Sibling[]>`
  SELECT x."id", x."version", x."starts_at", x."ends_at", a."title", a."texts", x."last_notice", x."needs_refund", COALESCE(x."cancel_tell_client", a."notify_cancelled") AS tells,
    COALESCE(x."last_notice" = ANY(SELECT k || ':' || (EXTRACT(EPOCH FROM x."starts_at") * 1000)::bigint FROM unnest(${kinds}::text[]) AS k), false) AS told
  FROM "bookings" b JOIN "bookings" x ON x."series_id" = b."series_id" JOIN "appointments" a ON a."id" = x."appointment_id"
  WHERE b."id" = ${b.id} AND ${rule}
  ORDER BY x."starts_at", x."id" LIMIT 24`;

/** Marks them as told, each only while it is as it was read. */
const mark = (db: PrismaClient, rows: readonly Sibling[], kind: string) => db.$executeRaw`
  UPDATE "bookings" x SET "last_notice" = ${kind} || ':' || (EXTRACT(EPOCH FROM x."starts_at") * 1000)::bigint,
    "confirmation_sent_at" = CASE WHEN ${kind === 'confirmed'} THEN now() ELSE x."confirmation_sent_at" END
  FROM unnest(${rows.map(r => r.id)}::int[], ${rows.map(r => r.version)}::int[]) AS r("id", "version")
  WHERE x."id" = r."id" AND x."version" = r."version"`;

/** `1. Yoga, Monday, November 2, 2026 at 9:30 AM (Europe/London)`: the services' names as tags (an owner typed them). */
function lines(rows: readonly Sibling[], timeZone: string, joins?: readonly string[], language?: ClientLanguage): {text: string[]; tags: Record<string, string>} {
  const titles = [...new Set(rows.map(r => r.title))];
  // What each tag says: to a client, in their language.
  const said = (title: string) => (language ? titleIn(rows.find(r => r.title === title)!, language.lang) : title);
  const tag = (title: string) => (titles.length > 1 ? `{{event_${titles.indexOf(title) + 1}}}, ` : '');
  return {
    text: rows.flatMap((r, i) => [`${i + 1}. ${tag(r.title)}${formatWhen(new Date(r.starts_at), timeZone, language && whenTag(language))}`, ...(joins ? [(language?.t ?? english)('mail.join', {link: joins[i]!})] : [])]),
    tags: titles.length > 1 ? Object.fromEntries(titles.map((title, i) => [`event_${i + 1}`, said(title)])) : {},
  };
}

/** What the email's link is for: changing them only where the client may move and cancel them (`changeLine` says the rest). */
const setLine = ({booking, language}: Loaded, rows: readonly Sibling[]): string =>
  language.t(changeKind(booking.appointment, new Date(rows.at(-1)!.starts_at)) === 'both' ? 'mail.set.link' : 'mail.set.linkOnly');

/** True: this booking's news is (or was) told with the others'. False: it is news of its own, told as any booking's. */
export async function sendSetNotice(db: PrismaClient, loaded: Loaded): Promise<boolean> {
  const b = loaded.booking;
  if (!b.seriesId) return false;
  if (b.status === 'CONFIRMED' && !b.confirmationSentAt) return confirmed(db, loaded);
  if (b.status === 'CANCELLED' && (b.cancelReason === 'invitee' || b.cancelReason === 'host')) return cancelled(db, loaded);
  if (b.status === 'CONFIRMED' && b.rescheduledAt && b.effectsVersion < b.version) return moved(db, loaded);
  return false;
}

async function confirmed(db: PrismaClient, loaded: Loaded): Promise<boolean> {
  const {booking: b, inviteeEmail, inviteeName, hosts, contact, language} = loaded;
  const {t, own} = language;
  const a = b.appointment;
  const rows = await siblings(db, b, Prisma.sql`x."status" = 'CONFIRMED' AND x."confirmation_sent_at" IS NULL AND x."email" IS NOT DISTINCT FROM b."email"`, ['confirmed']);
  if (rows.length < 2) return false;
  if (rows[0]!.id !== b.id) return true;
  const chain = new Set(rows.map(r => r.title)).size > 1;
  const platform = meetsOnPlatform(loaded);
  if (inviteeEmail) {
    // Each visit keeps a link of its own (its join page, its calendar entry); the email's one link shows them all.
    const tokens = await Promise.all(rows.map(r => confirmationManageToken(r.id, r.version)));
    const kept = await db.$executeRaw`
      UPDATE "bookings" x SET "manage_token_hash" = r."hash"
      FROM unnest(${rows.map(r => r.id)}::int[], ${rows.map(r => r.version)}::int[], ${tokens.map(t => t.hash)}::text[]) AS r("id", "version", "hash")
      WHERE x."id" = r."id" AND x."version" = r."version" AND x."status" = 'CONFIRMED' AND x."confirmation_sent_at" IS NULL`;
    if (kept !== rows.length) {
      // One was changed just now: read them all again in the next run.
      await enqueueEffects(db, [b.id]);
      return true;
    }
    const {text, tags} = lines(rows, b.timezone, platform ? tokens.map(t => siteLink(joinPath(t.token))) : undefined, language);
    const token = tokens[0]!.token;
    const sent = await trySend(
      {
        to: inviteeEmail,
        contact,
        language,
        subject: chain ? t('mail.set.confirmed.subject', {count: rows.length}) : t('mail.confirmed.subject', {title: '{{event}}'}),
        key: `booking-${b.id}-set-confirmed-v${b.version}`,
        text: [
          hiLine(loaded, '{{invitee_name}}'),
          '',
          chain ? t('mail.set.confirmed', {count: rows.length}) : t('mail.set.confirmedOf', {count: rows.length, title: '{{event}}'}),
          ...text,
          ...(isRecorded(loaded) ? [t('mail.recorded')] : []),
          '',
          ...withLine(loaded),
          ...(platform ? [] : [whereLine(locationOf(b), {platform}, false, undefined, own)]),
          setLine(loaded, rows),
          changeLine(loaded, new Date(rows.at(-1)!.starts_at)),
        ].join('\n'),
        links: [{label: t('mail.set.calendar'), url: siteLink(`/site-api/visits/${token}/invite.ics`)}, ...(await newsLinks(loaded))],
        path: managePath(token),
        button: bookingButton(loaded, new Date(rows.at(-1)!.starts_at)),
        template: {ref: 'booking-set-confirmed', variables: {invitee_name: inviteeName, event: loaded.title, ...tags}},
      },
      `confirmation of ${rows.length} from ${b.id}`
    );
    if (!sent) return true;
  }
  await mark(db, rows, 'confirmed');
  // Sent again to a corrected address: the hosts heard of them before.
  if (rows.some(r => r.last_notice)) return true;
  const {text, tags} = lines(rows, a.timezone);
  await Promise.all(
    hosts.map((host, i) =>
      host.wants('booked') && bestEffort(
        {
          to: host.email,
          subject: `New bookings: ${chain ? `${rows.length} services` : '{{event}}'}`,
          key: hostKey(`booking-${b.id}-set-new-host`, i, host.id),
          text: [chain ? `{{invitee_name}} booked ${rows.length} services, one after the other.` : `{{invitee_name}} booked {{event}} ${rows.length} times.`, ...text, whereLine(locationOf(b), {platform}, true), '', 'See them in your dashboard.'].join('\n'),
          path: '/dashboard/bookings',
          template: {ref: 'booking-set-new-host', variables: {invitee_name: inviteeName, event: a.title, ...tags}},
        },
        `host notice of ${rows.length} from ${b.id}`
      )
    )
  );
  return true;
}

async function cancelled(db: PrismaClient, loaded: Loaded): Promise<boolean> {
  const {booking: b, inviteeEmail, inviteeName, hosts, contact, language} = loaded;
  const {t, own} = language;
  const a = b.appointment;
  const rows = await siblings(db, b, Prisma.sql`x."status" = 'CANCELLED' AND x."cancelled_at" = b."cancelled_at"`, ['cancelled']);
  if (rows.length < 2) return false;
  const next = rows.find(r => !r.told);
  if (next?.id !== b.id) return true;
  const chain = new Set(rows.map(r => r.title)).size > 1;
  const byHost = b.cancelReason === 'host';
  const reason = b.cancelNote?.trim() || null;
  // Money to give back: every host hears of it, whatever they chose.
  const refund = rows.some(r => r.needs_refund);
  const what = chain ? `${rows.length} bookings` : `${rows.length} bookings for {{event}}`;
  const client = lines(rows, b.timezone, undefined, language);
  const hosting = lines(rows, a.timezone);
  const values = {invitee_name: inviteeName, ...(reason ? {reason} : {})};
  const notices = [
    // Several services in one email: one of them that tells its clients is enough.
    ...(inviteeEmail && rows.some(r => r.tells)
      ? [
          {
            to: inviteeEmail,
            contact,
            language,
            subject: chain ? t('mail.set.cancelled.subject', {count: rows.length}) : t('mail.cancelled.subject', {title: '{{event}}'}),
            key: `booking-${b.id}-set-cancelled-v${b.version}-invitee`,
            text: [
              hiLine(loaded, '{{invitee_name}}'),
              '',
              chain
                ? own(byHost ? 'mail.set.cancelledByHost' : 'mail.set.cancelled', {count: rows.length})
                : own(byHost ? 'mail.set.cancelledByHostOf' : 'mail.set.cancelledOf', {count: rows.length, title: '{{event}}'}),
              ...client.text,
              ...(reason && byHost ? ['', t('mail.reason', {reason: '{{reason}}'})] : []),
              '',
              ...(refund ? [t('mail.refund')] : []),
              t('mail.set.fileCancels'),
              ...anotherTime(a, t),
            ].join('\n'),
            ...bookAgain(a, t),
            template: {ref: 'booking-set-cancelled', variables: {...values, event: loaded.title, ...client.tags}},
          },
        ]
      : []),
    ...hosts.flatMap((host, i) => (!refund && !host.wants('cancelled') ? [] : [{
      to: host.email,
      subject: chain ? `Cancelled: ${rows.length} bookings` : 'Cancelled: {{event}}',
      key: hostKey(`booking-${b.id}-set-cancelled-v${b.version}-host`, i, host.id),
      text: [byHost ? `{{invitee_name}}'s ${what} are cancelled.` : `{{invitee_name}} cancelled their ${what}.`, ...hosting.text, ...(reason ? ['', 'Reason: {{reason}}'] : []), ...(refund ? ['', `A refund is owed. ${REFUND_HOW} Then mark it as refunded in your dashboard.`] : [])].join('\n'),
      path: '/dashboard/bookings',
      template: {ref: 'booking-set-cancelled-host', variables: {...values, event: a.title, ...hosting.tags}},
    }])),
  ];
  await tellAll(db, notices, rows, 'cancelled', b.id);
  return true;
}

async function moved(db: PrismaClient, loaded: Loaded): Promise<boolean> {
  const {booking: b, inviteeEmail, inviteeName, hosts, contact, language} = loaded;
  const {t, own} = language;
  const a = b.appointment;
  const kinds = ['confirmed', 'rescheduled'];
  // Told of this time already: whatever else is new about it is its own.
  if (kinds.some(kind => b.lastNotice === `${kind}:${b.startsAt.getTime()}`)) return false;
  const rows = await siblings(db, b, Prisma.sql`x."status" = 'CONFIRMED' AND x."rescheduled_at" = b."rescheduled_at"`, kinds);
  if (rows.length < 2) return false;
  const next = rows.find(r => !r.told);
  if (next?.id !== b.id) return true;
  const client = lines(rows, b.timezone, undefined, language);
  const hosting = lines(rows, a.timezone);
  // Any one of them opens a page that shows them all.
  const link = inviteeEmail ? await laterLink(loaded) : null;
  const notices = [
    ...(inviteeEmail
      ? [
          {
            to: inviteeEmail,
            contact,
            language,
            subject: t('mail.set.moved.subject', {count: rows.length}),
            key: `booking-${b.id}-set-rescheduled-v${b.version}-invitee`,
            text: [hiLine(loaded, '{{invitee_name}}'), '', t('mail.set.moved', {count: rows.length}), ...client.text, ...(isRecorded(loaded) ? [t('mail.recorded')] : []), '', ...withLine(loaded), t('mail.set.fileMoved'), ...(link ? [setLine(loaded, rows)] : [])].join('\n'),
            path: link?.path,
            button: bookingButton(loaded, new Date(rows.at(-1)!.starts_at)),
            template: {ref: 'booking-set-rescheduled', variables: {invitee_name: inviteeName, event: loaded.title, ...client.tags}},
          },
        ]
      : []),
    ...hosts.flatMap((host, i) => (!host.wants('moved') ? [] : [{
      to: host.email,
      subject: `Rescheduled: ${rows.length} bookings`,
      key: hostKey(`booking-${b.id}-set-rescheduled-v${b.version}-host`, i, host.id),
      text: [`${rows.length} bookings of {{invitee_name}} are now:`, ...hosting.text].join('\n'),
      path: '/dashboard/bookings',
      template: {ref: 'booking-set-rescheduled-host', variables: {invitee_name: inviteeName, event: a.title, ...hosting.tags}},
    }])),
  ];
  await tellAll(db, notices, rows, 'rescheduled', b.id);
  return true;
}

/** The first one must go before they count as told (it is tried again while the platform is busy); the rest as well as they can. */
async function tellAll(db: PrismaClient, notices: Parameters<typeof trySend>[0][], rows: readonly Sibling[], kind: string, id: number): Promise<void> {
  // Nobody wants to hear of it: told all the same, or the next booking of these would try again.
  if (!notices.length) return void (await mark(db, rows, kind));
  if (await trySend(notices[0]!, `${kind} notice of ${rows.length} from ${id}`)) await mark(db, rows, kind);
  await Promise.all(notices.slice(1).map(notice => bestEffort(notice, `${kind} notice of ${rows.length} from ${id}`)));
}
