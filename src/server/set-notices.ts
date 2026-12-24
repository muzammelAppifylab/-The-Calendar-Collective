import {Prisma} from '../generated/prisma/client';
import type {PrismaClient} from '../platform/db';
import {bestEffort, changeLine, confirmationManageToken, formatWhen, hostKey, joinPath, type Loaded, locationOf, managePath, meetsOnPlatform, siteLink, trySend, whereLine, withLine} from './booking-notices';
import {enqueueEffects} from './effects';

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
  last_notice: string | null;
  told: boolean;
}

/** This booking's group for `rule` (on the alias `x`, `b` = this one), in order of time. `told`: it has heard `kind` of its present time. */
const siblings = (db: PrismaClient, b: Loaded['booking'], rule: Prisma.Sql, kinds: string[]) => db.$queryRaw<Sibling[]>`
  SELECT x."id", x."version", x."starts_at", x."ends_at", a."title", x."last_notice",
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
function lines(rows: readonly Sibling[], timeZone: string, joins?: readonly string[]): {text: string[]; tags: Record<string, string>} {
  const titles = [...new Set(rows.map(r => r.title))];
  const tag = (title: string) => (titles.length > 1 ? `{{event_${titles.indexOf(title) + 1}}}, ` : '');
  return {
    text: rows.flatMap((r, i) => [`${i + 1}. ${tag(r.title)}${formatWhen(new Date(r.starts_at), timeZone)}`, ...(joins ? [`Join: ${joins[i]}`] : [])]),
    tags: titles.length > 1 ? Object.fromEntries(titles.map((title, i) => [`event_${i + 1}`, title])) : {},
  };
}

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
  const {booking: b, inviteeEmail, inviteeName, hosts, contact} = loaded;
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
    const {text, tags} = lines(rows, b.timezone, platform ? tokens.map(t => siteLink(joinPath(t.token))) : undefined);
    const token = tokens[0]!.token;
    const sent = await trySend(
      {
        to: inviteeEmail,
        contact,
        subject: chain ? `Confirmed: your ${rows.length} bookings` : 'Confirmed: {{event}}',
        key: `booking-${b.id}-set-confirmed-v${b.version}`,
        text: [
          'Hi {{invitee_name}},',
          '',
          chain ? `Your ${rows.length} bookings are confirmed.` : `Your ${rows.length} bookings for {{event}} are confirmed.`,
          ...text,
          '',
          ...withLine(loaded),
          ...(platform ? [] : [whereLine(locationOf(b), {platform}, false, loaded.say)]),
          'The link in this email shows them all: change one, or cancel all that are left.',
          changeLine(loaded),
        ].join('\n'),
        links: [{label: 'Add them all to your calendar (Apple, Outlook)', url: siteLink(`/site-api/visits/${token}/invite.ics`)}],
        path: managePath(token),
        template: {ref: 'booking-set-confirmed', variables: {invitee_name: inviteeName, event: a.title, ...tags}},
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
      bestEffort(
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
  const {booking: b, inviteeEmail, inviteeName, hosts, contact} = loaded;
  const a = b.appointment;
  const rows = await siblings(db, b, Prisma.sql`x."status" = 'CANCELLED' AND x."cancelled_at" = b."cancelled_at"`, ['cancelled']);
  if (rows.length < 2) return false;
  const next = rows.find(r => !r.told);
  if (next?.id !== b.id) return true;
  const chain = new Set(rows.map(r => r.title)).size > 1;
  const byHost = b.cancelReason === 'host';
  const reason = b.cancelNote?.trim() || null;
  const what = chain ? `${rows.length} bookings` : `${rows.length} bookings for {{event}}`;
  const client = lines(rows, b.timezone);
  const variables = {invitee_name: inviteeName, event: a.title, ...(reason ? {reason} : {}), ...client.tags};
  const notices = [
    ...(inviteeEmail && a.notifyCancelled
      ? [
          {
            to: inviteeEmail,
            contact,
            subject: chain ? `Cancelled: ${rows.length} bookings` : 'Cancelled: {{event}}',
            key: `booking-${b.id}-set-cancelled-v${b.version}-invitee`,
            text: [
              'Hi {{invitee_name}},',
              '',
              byHost ? loaded.say(`Your ${what} are cancelled by the host.`) : `Your ${what} are cancelled.`,
              ...client.text,
              ...(reason && byHost ? ['', 'Their reason: {{reason}}'] : []),
              '',
              'If you added them to your calendar, the calendar file in your confirmation email now cancels them.',
            ].join('\n'),
            template: {ref: 'booking-set-cancelled', variables},
          },
        ]
      : []),
    ...hosts.map((host, i) => ({
      to: host.email,
      subject: chain ? `Cancelled: ${rows.length} bookings` : 'Cancelled: {{event}}',
      key: hostKey(`booking-${b.id}-set-cancelled-v${b.version}-host`, i, host.id),
      text: [byHost ? `{{invitee_name}}'s ${what} are cancelled.` : `{{invitee_name}} cancelled their ${what}.`, ...lines(rows, a.timezone).text, ...(reason ? ['', 'Reason: {{reason}}'] : [])].join('\n'),
      path: '/dashboard/bookings',
      template: {ref: 'booking-set-cancelled-host', variables},
    })),
  ];
  await tellAll(db, notices, rows, 'cancelled', b.id);
  return true;
}

async function moved(db: PrismaClient, loaded: Loaded): Promise<boolean> {
  const {booking: b, inviteeEmail, inviteeName, hosts, contact} = loaded;
  const a = b.appointment;
  const kinds = ['confirmed', 'rescheduled'];
  // Told of this time already: whatever else is new about it is its own.
  if (kinds.some(kind => b.lastNotice === `${kind}:${b.startsAt.getTime()}`)) return false;
  const rows = await siblings(db, b, Prisma.sql`x."status" = 'CONFIRMED' AND x."rescheduled_at" = b."rescheduled_at"`, kinds);
  if (rows.length < 2) return false;
  const next = rows.find(r => !r.told);
  if (next?.id !== b.id) return true;
  const client = lines(rows, b.timezone);
  const variables = {invitee_name: inviteeName, event: a.title, ...client.tags};
  const notices = [
    ...(inviteeEmail
      ? [
          {
            to: inviteeEmail,
            contact,
            subject: `Rescheduled: ${rows.length} bookings`,
            key: `booking-${b.id}-set-rescheduled-v${b.version}-invitee`,
            text: ['Hi {{invitee_name}},', '', `Your ${rows.length} bookings are now:`, ...client.text, '', ...withLine(loaded), 'The calendar file in your confirmation email now has the new times.'].join('\n'),
            template: {ref: 'booking-set-rescheduled', variables},
          },
        ]
      : []),
    ...hosts.map((host, i) => ({
      to: host.email,
      subject: `Rescheduled: ${rows.length} bookings`,
      key: hostKey(`booking-${b.id}-set-rescheduled-v${b.version}-host`, i, host.id),
      text: [`${rows.length} bookings of {{invitee_name}} are now:`, ...lines(rows, a.timezone).text].join('\n'),
      path: '/dashboard/bookings',
      template: {ref: 'booking-set-rescheduled-host', variables},
    })),
  ];
  await tellAll(db, notices, rows, 'rescheduled', b.id);
  return true;
}

/** The first one must go before they count as told (it is tried again while the platform is busy); the rest as well as they can. */
async function tellAll(db: PrismaClient, notices: Parameters<typeof trySend>[0][], rows: readonly Sibling[], kind: string, id: number): Promise<void> {
  if (!notices.length) return;
  if (await trySend(notices[0]!, `${kind} notice of ${rows.length} from ${id}`)) await mark(db, rows, kind);
  await Promise.all(notices.slice(1).map(notice => bestEffort(notice, `${kind} notice of ${rows.length} from ${id}`)));
}
