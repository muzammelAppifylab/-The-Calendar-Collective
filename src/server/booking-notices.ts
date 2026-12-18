import {Prisma} from '../generated/prisma/client';
import {SiteKeyMissing} from '../platform/api';
import {randomBytes, sha256Hex, toBase64Url} from '../platform/auth/encoding';
import {DontRetry, JobRejected, sendJob} from '../platform/background';
import {config} from '../platform/config';
import type {PrismaClient} from '../platform/db';
import {sendEmail} from '../platform/email';
import {googleCalendarUrl} from '../domain/ics';
import {enqueueEffects} from './effects';
import {releaseHosts} from './pool';

/**
 * Booking emails (docs/agent/email.md) and the reminder job (docs/agent/background-jobs.md).
 *
 * Every email after a booking change is sent by the outbox drain (`src/server/effects.ts`), from the
 * booking's state, never from the request: `sendBookingNotices()` looks at the booking and sends what
 * it is owed (confirmation, rescheduled, cancelled, no-show), each guarded by a column
 * (`confirmation_sent_at`, `last_notice` = `<kind>:<startMs>`), so a drain that runs twice sends nothing
 * new. Lists (handlers in `src/server/background.ts`):
 *   booking-reminders  {bookingId, startsAt}  X minutes before the start (invitee, + host); sent by the drain
 *   booking-cleanup    (schedule)             expire unpaid holds, sweep the rate-limit ledger, queue
 *                                             confirmations that never went out again
 *   booking-emails     {bookingId, kind}      OLD jobs still waiting from before the outbox: they queue the
 *                                             booking for the drain (nothing sends this list now)
 *
 * Emails go through the platform's `sendEmail()`, transactional, each with a key built from the booking
 * id, the notice and the start (`booking-77-rescheduled-<ms>-invitee`), so a retry sends nothing new.
 * The manage link's token is made IN the confirmation (only its hash is stored) and leaves the server
 * only in that email; the calendar file (`/site-api/bookings/by-token/<token>/invite.ics`) and the join
 * page (`/b/<token>/join`) use the same token. Later emails can't carry it: they point back to it.
 */

export const NOTICE_KINDS = ['confirmed', 'rescheduled', 'cancelled', 'no-show'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** The invitee's manage page: `/book/manage/<token>/` (token = 43 base64url characters). */
export const managePath = (token: string) => `/book/manage/${token}/`;
export const MANAGE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** The booking's calendar file (always its newest version) and the page that opens its platform meeting. */
export const icsPath = (token: string) => `/site-api/bookings/by-token/${token}/invite.ics`;
export const joinPath = (token: string) => `/b/${token}/join`;

/** A new manage token and the hash that is stored. */
export async function newManageToken(): Promise<{token: string; hash: string}> {
  const token = toBase64Url(randomBytes(32));
  return {token, hash: await sha256Hex(token)};
}

/** Where platform calls go when there is no request (jobs, hooks): `config.siteUrl` wins anyway. */
export const baseUrl = () => config.siteUrl ?? 'http://localhost/';

/* ------------------------------- sending ------------------------------- */

interface Notice {
  to: string;
  subject: string;
  text: string;
  /** More links, listed before the main one: `Label: url` in the text, a link in the html. */
  links?: Array<{label: string; url: string}>;
  /** A site path the email links to (the last line of the text). */
  path?: string;
  /** The email's own id (`email.md`): the booking, the notice, the start, who. Never an address. */
  key: string;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch]!);

/** The text, as paragraphs, the extra links, and the main link as a button: every value escaped, inline styles only. */
function noticeHtml(text: string, links: NonNullable<Notice['links']>, link: string | null): string {
  const paragraphs = text
    .split(/\n{2,}/)
    .map(block => `<p style="margin:0 0 16px;line-height:1.5">${escapeHtml(block).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const extra = links.length
    ? `<p style="margin:0 0 16px;line-height:1.7">${links
        .map(l => `<a href="${escapeHtml(l.url)}" style="color:#111827">${escapeHtml(l.label)}</a>`)
        .join('<br>')}</p>`
    : '';
  const button = link
    ? `<p style="margin:24px 0 0"><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#111827;color:#ffffff;text-decoration:none">Open</a></p>`
    : '';
  return `<div style="font-family:system-ui,-apple-system,sans-serif;font-size:15px;color:#111827">${paragraphs}${extra}${button}</div>`;
}

/** Problems a later try can get past (`email.md` "Problems to handle"); the rest won't change by retrying. */
const RETRY = new Set(['try_later', 'daily_limit']);

/** An absolute link on this site. */
const siteLink = (path: string) => new URL(path, baseUrl()).href;

/**
 * Sends one email. Throws to retry (busy, today's limit), `DontRetry` when a retry can't help (not set
 * up, paused, refused). Without a Site Key (a bare local checkout) it logs and counts as sent.
 */
export async function sendNotice(notice: Notice): Promise<void> {
  const link = notice.path ? siteLink(notice.path) : null;
  const links = notice.links ?? [];
  const text = [notice.text, links.map(l => `${l.label}: ${l.url}`).join('\n'), link].filter(Boolean).join('\n\n');
  let sent: Awaited<ReturnType<typeof sendEmail>>;
  try {
    sent = await sendEmail(baseUrl(), {
      to: notice.to,
      subject: notice.subject.slice(0, 150),
      text,
      html: noticeHtml(notice.text, links, link),
      tags: ['booking'],
      idempotencyKey: notice.key,
    });
  } catch (error) {
    if (error instanceof SiteKeyMissing) {
      console.warn('[bookings] email not sent: no Site Key here');
      return;
    }
    throw error;
  }
  if (sent.ok) return;
  // The problem only: the message can hold an address.
  if (RETRY.has(sent.problem)) throw new Error(`A booking email was not sent yet (${sent.problem}).`);
  throw new DontRetry(`A booking email was not sent (${sent.problem}).`);
}

/**
 * One email, from the drain: true when it went; false (logged) when it can't go and trying again won't
 * help (email not set up, paused, refused), so the booking's other effects still run. Busy or today's
 * limit: throws, and the outbox row is tried again after its back-off.
 */
async function trySend(notice: Notice, what: string): Promise<boolean> {
  try {
    await sendNotice(notice);
    return true;
  } catch (error) {
    if (!(error instanceof DontRetry)) throw error;
    console.warn(`[bookings] ${what}: ${error.message}`);
    return false;
  }
}

/** A second email (the host's, after the invitee's): never holds the booking up. */
async function bestEffort(notice: Notice, what: string): Promise<void> {
  await sendNotice(notice).catch(error => console.warn(`[bookings] ${what}: ${(error as Error).message}`));
}

/** `Monday, November 2, 2026 at 9:30 AM (Europe/London)` */
export function formatWhen(instant: Date, timeZone: string): string {
  let text: string;
  try {
    text = new Intl.DateTimeFormat('en-US', {dateStyle: 'full', timeStyle: 'short', timeZone}).format(instant);
  } catch {
    text = new Intl.DateTimeFormat('en-US', {dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC'}).format(instant);
    timeZone = 'UTC';
  }
  return `${text} (${timeZone})`;
}

/* --------------------------- loading for emails --------------------------- */

export const PLATFORM_MEETING = 'platform_meeting';

const bookingForEmail = {
  id: true,
  appointmentId: true,
  status: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  firstName: true,
  lastName: true,
  email: true,
  userId: true,
  hostId: true,
  version: true,
  effectsVersion: true,
  cancelReason: true,
  confirmationSentAt: true,
  reminderSentAt: true,
  lastNotice: true,
  appointment: {
    select: {
      slug: true,
      title: true,
      durationMin: true,
      locationKind: true,
      locationText: true,
      meetingUrl: true,
      hostId: true,
      timezone: true,
      reminderMin: true,
      notifyCancelled: true,
      notifyNoShow: true,
      hostReminders: true,
    },
  },
  // Who it is booked with: one host, the round-robin host it was given to, or every collective host.
  hosts: {where: {hostId: {gt: 0}}, select: {hostId: true}, orderBy: {hostId: 'asc'}, take: 20},
  // Its platform meeting, if one was made (one row per booking, host and target).
  syncs: {
    where: {target: PLATFORM_MEETING},
    select: {id: true, hostId: true, externalId: true, appliedVersion: true, status: true, attempts: true},
    orderBy: {id: 'asc'},
    take: 1,
  },
} as const;

/**
 * The booking (with its appointment, hosts and platform meeting, one query) and the invitee and hosts
 * (one query). `hosts`: everyone it is booked with (`booking_hosts`; the booking's own host first);
 * `host`: that first one.
 */
export async function loadForEmail(db: PrismaClient, bookingId: number) {
  const booking = await db.booking.findUnique({where: {id: bookingId}, select: bookingForEmail});
  if (!booking) return null;
  const primary = booking.hostId ?? booking.appointment.hostId;
  const hostIds = [...new Set([primary, ...booking.hosts.map(h => h.hostId)].filter((id): id is number => typeof id === 'number' && id > 0))];
  const ids = [...new Set([booking.userId, ...hostIds].filter((id): id is number => typeof id === 'number'))];
  const users = ids.length
    ? await db.user.findMany({where: {id: {in: ids}, status: 'active'}, select: {id: true, email: true, name: true}, take: ids.length})
    : [];
  const byId = new Map(users.map(u => [u.id, u]));
  const invitee = booking.userId ? byId.get(booking.userId) : null;
  const hosts = hostIds.flatMap(id => {
    const u = byId.get(id);
    return u ? [{id, email: u.email, name: u.name}] : [];
  });
  return {
    booking,
    inviteeEmail: booking.email ?? invitee?.email ?? null,
    inviteeName: [booking.firstName, booking.lastName].filter(Boolean).join(' ') || invitee?.name || 'there',
    host: hosts[0] ? {email: hosts[0].email, name: hosts[0].name} : null,
    hosts,
  };
}

/** A host notice's key: the booking's own host keeps the one-host key; another host's ends in its id. */
const hostKey = (key: string, index: number, hostId: number) => (index === 0 ? key : `${key}-h${hostId}`);

export type Loaded = NonNullable<Awaited<ReturnType<typeof loadForEmail>>>;

/** An ONLINE appointment with no link of the host's own meets on the platform (`meetings.md`). */
export const wantsPlatformMeeting = (a: {locationKind: string; meetingUrl: string | null}) => a.locationKind === 'ONLINE' && !a.meetingUrl;

/**
 * The booking meets on the platform: wanted, and not known to be unavailable (no meetings package). The
 * join page finds the meeting when it is clicked, so an email may link to it before the drain made it.
 */
export const meetsOnPlatform = (loaded: Loaded) => wantsPlatformMeeting(loaded.booking.appointment) && loaded.booking.syncs[0]?.status !== 'skipped';

/**
 * Where, or how to join. `platform`: the booking has a platform meeting; `join`: the absolute link to
 * our join page (only the confirmation has the token for it; later emails point back to it).
 */
function whereLine(a: Loaded['booking']['appointment'], meeting: {platform: boolean; join?: string}): string {
  if (a.locationKind === 'IN_PERSON') return a.locationText ? `Where: ${a.locationText}` : 'Where: in person (the host will tell you where).';
  if (a.meetingUrl) return `Join: ${a.meetingUrl}`;
  if (meeting.platform) return meeting.join ? `Join: ${meeting.join}` : 'Join: use the Join link in your confirmation email.';
  return 'Join: online. The host will send the joining link before the start.';
}

/**
 * "Add to calendar" links: the calendar file (only with the token: the confirmation) and Google's add
 * link. No token goes to Google: the details point back to the confirmation email.
 */
function calendarLinks(loaded: Loaded, token: string | null): NonNullable<Notice['links']> {
  const {booking: b} = loaded;
  const a = b.appointment;
  const links: NonNullable<Notice['links']> = [];
  if (token) links.push({label: 'Add to your calendar (Apple, Outlook)', url: siteLink(icsPath(token))});
  links.push({
    label: 'Add to Google Calendar',
    url: googleCalendarUrl({
      title: a.title,
      startAt: b.startsAt,
      endAt: b.endsAt,
      timezone: b.timezone,
      location: a.locationKind === 'IN_PERSON' ? a.locationText : a.meetingUrl,
      details: 'Join, change or cancel this booking from your confirmation email.',
    }),
  });
  return links;
}

/* ------------------------------ the drain's emails ------------------------------ */

/**
 * The emails this booking is owed now, from its state (called by the outbox drain, `effects.ts`):
 *   CONFIRMED, no confirmation yet          the confirmation (+ the host's "New booking")
 *   CONFIRMED, moved since the last notice  "Rescheduled" (+ host)
 *   CANCELLED                               "Cancelled" (+ host), when the appointment says so
 *   NO_SHOW                                 "We missed you", when the appointment says so
 * Each at most once per start (`last_notice`). The invitee's email first: when it must be retried, it
 * throws and nothing is marked; when it can't go (email not set up), it is logged and skipped.
 */
export async function sendBookingNotices(db: PrismaClient, loaded: Loaded): Promise<void> {
  const {booking, inviteeEmail, inviteeName, hosts} = loaded;
  const a = booking.appointment;
  const platform = meetsOnPlatform(loaded);
  const startMs = booking.startsAt.getTime();
  const when = formatWhen(booking.startsAt, booking.timezone);
  const hostWhen = formatWhen(booking.startsAt, a.timezone);

  if (booking.status === 'CONFIRMED' && !booking.confirmationSentAt) {
    if (inviteeEmail) {
      // A fresh manage link: only its hash is kept. A retry makes another (the newest one works).
      const {token, hash} = await newManageToken();
      const {count} = await db.booking.updateMany({
        where: {id: booking.id, status: 'CONFIRMED', confirmationSentAt: null},
        data: {manageTokenHash: hash},
      });
      if (!count) return;
      const sent = await trySend(
        {
          to: inviteeEmail,
          subject: `Confirmed: ${a.title}`,
          // A retry makes a new manage link, so a new email: the key carries a piece of its hash.
          key: `booking-${booking.id}-confirmed-${hash.slice(0, 16)}`,
          text: [
            `Hi ${inviteeName},`,
            '',
            `Your booking is confirmed.`,
            `${a.title} (${a.durationMin} minutes)`,
            `When: ${when}`,
            whereLine(a, {platform, join: siteLink(joinPath(token))}),
            '',
            'Need to cancel or reschedule? Use the link in this email (up to 4 hours before the start).',
          ].join('\n'),
          links: calendarLinks(loaded, token),
          path: managePath(token),
        },
        `confirmation ${booking.id}`
      );
      // Not sent (email not set up yet): the cleanup queues the booking again, with a new link.
      if (!sent) return;
    }
    await db.booking.updateMany({
      where: {id: booking.id, confirmationSentAt: null},
      data: {confirmationSentAt: new Date(), lastNotice: `confirmed:${startMs}`},
    });
    // Each host's lead notice (every host of a collective booking): best effort (the invitee's email is what must go out).
    for (const [i, host] of hosts.entries()) {
      await bestEffort(
        {
          to: host.email,
          subject: `New booking: ${a.title}`,
          key: hostKey(`booking-${booking.id}-new-host`, i, host.id),
          text: [`${inviteeName} booked ${a.title}.`, `When: ${hostWhen}`, '', 'See it in your dashboard.'].join('\n'),
          path: '/dashboard/bookings',
        },
        `host notice ${booking.id}`
      );
    }
    return;
  }

  let kind: Exclude<NoticeKind, 'confirmed'>;
  const notices: Notice[] = [];
  if (booking.status === 'CONFIRMED') {
    // Moved since the invitee was last told (a change the drain hasn't finished, to another start).
    if (booking.effectsVersion >= booking.version) return;
    if (booking.lastNotice === `confirmed:${startMs}` || booking.lastNotice === `rescheduled:${startMs}`) return;
    kind = 'rescheduled';
  } else if (booking.status === 'CANCELLED') {
    // An unpaid hold that ran out, or was walked away from, was never confirmed to anyone: no email.
    if (!a.notifyCancelled) return;
    if (!booking.confirmationSentAt && booking.cancelReason !== 'invitee' && booking.cancelReason !== 'host') return;
    kind = 'cancelled';
  } else if (booking.status === 'NO_SHOW') {
    if (!a.notifyNoShow || !inviteeEmail) return;
    kind = 'no-show';
  } else {
    return;
  }
  const mark = `${kind}:${startMs}`;
  if (booking.lastNotice === mark) return;
  const keyBase = `booking-${booking.id}-${kind}-${startMs}`;
  if (kind === 'cancelled') {
    if (inviteeEmail) {
      notices.push({
        to: inviteeEmail,
        subject: `Cancelled: ${a.title}`,
        key: `${keyBase}-invitee`,
        text: [
          `Hi ${inviteeName},`,
          '',
          `Your booking for ${a.title} on ${when} is cancelled.`,
          'If you added it to your calendar, the calendar file in your confirmation email now cancels it.',
          '',
          'You can book another time any day.',
        ].join('\n'),
        path: `/book/${a.slug}/`,
      });
    }
    for (const [i, host] of hosts.entries()) {
      notices.push({to: host.email, key: hostKey(`${keyBase}-host`, i, host.id), subject: `Cancelled: ${a.title}`, text: `${inviteeName}'s booking for ${a.title} on ${hostWhen} is cancelled.`, path: '/dashboard/bookings'});
    }
  } else if (kind === 'rescheduled') {
    if (inviteeEmail) {
      notices.push({
        to: inviteeEmail,
        subject: `Rescheduled: ${a.title}`,
        key: `${keyBase}-invitee`,
        text: [
          `Hi ${inviteeName},`,
          '',
          `Your booking for ${a.title} is now on ${when}.`,
          whereLine(a, {platform}),
          '',
          'The calendar file in your confirmation email now has the new time. To change it again, use the link in your confirmation email.',
        ].join('\n'),
        links: calendarLinks(loaded, null),
      });
    }
    for (const [i, host] of hosts.entries()) {
      notices.push({to: host.email, key: hostKey(`${keyBase}-host`, i, host.id), subject: `Rescheduled: ${a.title}`, text: `${inviteeName} moved ${a.title} to ${hostWhen}.`, path: '/dashboard/bookings'});
    }
  } else {
    notices.push({
      to: inviteeEmail!,
      subject: `We missed you: ${a.title}`,
      key: `${keyBase}-invitee`,
      text: [`Hi ${inviteeName},`, '', `You were marked as not attending ${a.title} on ${when}.`, '', 'You can book another time any day.'].join('\n'),
      path: `/book/${a.slug}/`,
    });
  }
  if (!notices.length) return;
  // The invitee's first: marked only once it went.
  if (await trySend(notices[0]!, `${kind} notice ${booking.id}`)) {
    await db.booking.update({where: {id: booking.id}, data: {lastNotice: mark}, select: {id: true}});
  }
  for (const notice of notices.slice(1)) await bestEffort(notice, `${kind} notice ${booking.id}`);
}

/* -------------------------------- handlers -------------------------------- */

/**
 * `booking-emails`: jobs sent before the outbox (`{bookingId, kind}`) may still be waiting on the live
 * site. Each queues its booking for the drain, which sends whatever the booking is owed.
 */
export async function runBookingEmail(db: PrismaClient, data: unknown): Promise<void> {
  const {bookingId} = (data ?? {}) as {bookingId?: unknown};
  if (!Number.isSafeInteger(bookingId)) throw new DontRetry('Bad job data.');
  await enqueueEffects(db, [bookingId as number]);
}

/** `booking-reminders`: the reminder before the start, once per start time. */
export async function runBookingReminder(db: PrismaClient, data: unknown): Promise<void> {
  const {bookingId, startsAt} = (data ?? {}) as {bookingId?: unknown; startsAt?: unknown};
  if (!Number.isSafeInteger(bookingId) || typeof startsAt !== 'number') throw new DontRetry('Bad job data.');
  const loaded = await loadForEmail(db, bookingId as number);
  if (!loaded) return;
  const {booking, inviteeEmail, inviteeName, hosts} = loaded;
  // Cancelled, rescheduled since (another reminder is on its way), or already sent.
  if (booking.status !== 'CONFIRMED' || booking.startsAt.getTime() !== startsAt || booking.reminderSentAt) return;
  if (booking.startsAt.getTime() < Date.now()) return;
  const a = booking.appointment;
  const where = whereLine(a, {platform: meetsOnPlatform(loaded)});
  if (inviteeEmail) {
    await sendNotice({
      to: inviteeEmail,
      subject: `Reminder: ${a.title}`,
      key: `booking-${booking.id}-reminder-${booking.startsAt.getTime()}-invitee`,
      text: [`Hi ${inviteeName},`, '', `A reminder of your booking: ${a.title}.`, `When: ${formatWhen(booking.startsAt, booking.timezone)}`, where].join('\n'),
    });
  }
  await db.booking.update({where: {id: booking.id}, data: {reminderSentAt: new Date()}, select: {id: true}});
  for (const [i, host] of (a.hostReminders ? hosts : []).entries()) {
    await bestEffort(
      {
        to: host.email,
        subject: `Reminder: ${a.title} with ${inviteeName}`,
        key: hostKey(`booking-${booking.id}-reminder-${booking.startsAt.getTime()}-host`, i, host.id),
        text: [`${a.title} with ${inviteeName}`, `When: ${formatWhen(booking.startsAt, a.timezone)}`, where].join('\n'),
        path: '/dashboard/bookings',
      },
      `host reminder ${booking.id}`
    );
  }
}

/** `booking-cleanup` (every 15 minutes): bounded batches, safe to repeat. */
export async function runBookingCleanup(db: PrismaClient): Promise<void> {
  const now = new Date();
  // 1. Unpaid holds past their time free their seat (the booking and its interval, in one statement).
  await db.$executeRaw`
    WITH c AS (
      UPDATE "bookings" SET "status" = 'CANCELLED', "cancel_reason" = 'payment_timeout',
        "cancelled_at" = ${now}, "version" = "version" + 1, "updated_at" = ${now}
      WHERE "id" IN (
        SELECT "id" FROM "bookings"
        WHERE "status" = 'PENDING_PAYMENT' AND "hold_expires_at" < ${now}
        ORDER BY "hold_expires_at" LIMIT 200
      )
      RETURNING "id"
    ),
    ${releaseHosts(Prisma.sql`c`)}
    SELECT count(*) FROM h`;
  // 2. The rate-limit ledger keeps a day.
  await db.$executeRaw`
    DELETE FROM "booking_attempts" WHERE "id" IN (
      SELECT "id" FROM "booking_attempts" WHERE "created_at" < ${new Date(now.getTime() - 86_400_000)}
      ORDER BY "created_at" LIMIT 5000
    )`;
  // 3. Confirmations that never went out (email wasn't set up, the drain gave up): queue them again.
  const missed = await db.booking.findMany({
    where: {
      status: 'CONFIRMED',
      confirmationSentAt: null,
      createdAt: {lt: new Date(now.getTime() - 10 * 60_000), gt: new Date(now.getTime() - 3 * 86_400_000)},
      startsAt: {gt: now},
    },
    select: {id: true},
    orderBy: {id: 'asc'},
    take: 20,
  });
  if (missed.length) await enqueueEffects(db, missed.map(row => row.id));
}

/* -------------------------------- reminder -------------------------------- */

const reminderKey = (id: number, startsAt: Date) => `remind-${id}-${startsAt.getTime()}`;

/** A refused add that a later try can get past: the drain throws, and the outbox row tries again. */
const JOB_RETRY = new Set(['E_JOBS_RATE_LIMITED', 'E_JOBS_UNREACHABLE', 'E_TOO_MANY_REQUESTS', 'E_JOBS_BACKLOG', 'E_JOBS_SITE_BACKLOG']);

/**
 * The reminder job for this start (called by the drain for a CONFIRMED booking). Keyed by booking and
 * start, so a drain that runs again adds nothing; a reminder for an old start finds the booking moved
 * and does nothing.
 */
export async function scheduleReminder(requestUrl: string | URL, booking: {id: number; startsAt: Date}, reminderMin: number | null): Promise<void> {
  if (!reminderMin) return;
  const at = new Date(booking.startsAt.getTime() - reminderMin * 60_000);
  if (at.getTime() < Date.now() + 60_000) return; // too close: the confirmation says it all
  try {
    await sendJob(requestUrl, 'booking-reminders', {bookingId: booking.id, startsAt: booking.startsAt.getTime()}, {
      at,
      key: reminderKey(booking.id, booking.startsAt),
      label: `Reminder · booking #${booking.id}`,
    });
  } catch (error) {
    if (error instanceof JobRejected && JOB_RETRY.has(error.code)) {
      throw new Error(`The reminder for booking ${booking.id} was not scheduled yet (${error.code}).`);
    }
    console.warn(`[bookings] reminder ${booking.id}: ${(error as Error).message}`.slice(0, 300));
  }
}
