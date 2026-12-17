import {SiteKeyMissing} from '../platform/api';
import {randomBytes, sha256Hex, toBase64Url} from '../platform/auth/encoding';
import {cancelJob, DontRetry, sendJob} from '../platform/background';
import {config} from '../platform/config';
import type {PrismaClient} from '../platform/db';
import {sendEmail} from '../platform/email';

/**
 * Booking emails and the background jobs that send them (docs/agent/background-jobs.md).
 *
 * Lists (handlers in `src/server/background.ts`):
 *   booking-emails     {bookingId, kind}   confirmed | rescheduled | cancelled | no-show
 *   booking-reminders  {bookingId, startsAt}  X minutes before the start (invitee, + host)
 *   booking-cleanup    (schedule)          expire unpaid holds, sweep the rate-limit ledger,
 *                                          re-send confirmations whose job never got out
 *
 * Emails go through the platform's `sendEmail()` (docs/agent/email.md), transactional, each with a
 * key built from the booking id, the notice and the start (`booking-77-reminder-<ms>-invitee`), so a
 * retried job sends nothing new. Job data carries ids only: the manage link's token is made IN the
 * confirmation job (only its hash is stored) and leaves the server only in that email.
 */

export const NOTICE_KINDS = ['confirmed', 'rescheduled', 'cancelled', 'no-show'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** The invitee's manage page: `/book/manage/<token>/` (token = 43 base64url characters). */
export const managePath = (token: string) => `/book/manage/${token}/`;
export const MANAGE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** A new manage token and the hash that is stored. */
export async function newManageToken(): Promise<{token: string; hash: string}> {
  const token = toBase64Url(randomBytes(32));
  return {token, hash: await sha256Hex(token)};
}

/** Where platform calls go when there is no request (jobs, hooks): `config.siteUrl` wins anyway. */
const baseUrl = () => config.siteUrl ?? 'http://localhost/';

/* ------------------------------- sending ------------------------------- */

interface Notice {
  to: string;
  subject: string;
  text: string;
  /** A site path the email links to. */
  path?: string;
  /** The email's own id (`email.md`): the booking, the notice, the start, who. Never an address. */
  key: string;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch]!);

/** The text, as paragraphs, and the link as a button: every value escaped, inline styles only. */
function noticeHtml(text: string, link: string | null): string {
  const paragraphs = text
    .split(/\n{2,}/)
    .map(block => `<p style="margin:0 0 16px;line-height:1.5">${escapeHtml(block).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const button = link
    ? `<p style="margin:24px 0 0"><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#111827;color:#ffffff;text-decoration:none">Open</a></p>`
    : '';
  return `<div style="font-family:system-ui,-apple-system,sans-serif;font-size:15px;color:#111827">${paragraphs}${button}</div>`;
}

/** Problems a later try can get past (`email.md` "Problems to handle"); the rest won't change by retrying. */
const RETRY = new Set(['try_later', 'daily_limit']);

/**
 * Sends one email. Throws to retry (busy, today's limit), `DontRetry` when a retry can't help (not set
 * up, paused, refused). Without a Site Key (a bare local checkout) it logs and counts as sent.
 */
export async function sendNotice(notice: Notice): Promise<void> {
  const link = notice.path ? new URL(notice.path, baseUrl()).href : null;
  const text = link ? `${notice.text}\n\n${link}` : notice.text;
  let sent: Awaited<ReturnType<typeof sendEmail>>;
  try {
    sent = await sendEmail(baseUrl(), {
      to: notice.to,
      subject: notice.subject.slice(0, 150),
      text,
      html: noticeHtml(notice.text, link),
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

const bookingForEmail = {
  id: true,
  status: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  firstName: true,
  lastName: true,
  email: true,
  userId: true,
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
      notifyCancelled: true,
      notifyNoShow: true,
      hostReminders: true,
    },
  },
} as const;

async function loadForEmail(db: PrismaClient, bookingId: number) {
  const booking = await db.booking.findUnique({where: {id: bookingId}, select: bookingForEmail});
  if (!booking) return null;
  const ids = [booking.userId, booking.appointment.hostId].filter((id): id is number => typeof id === 'number');
  const users = ids.length
    ? await db.user.findMany({where: {id: {in: ids}, status: 'active'}, select: {id: true, email: true, name: true}, take: 2})
    : [];
  const byId = new Map(users.map(u => [u.id, u]));
  const invitee = booking.userId ? byId.get(booking.userId) : null;
  const host = booking.appointment.hostId ? byId.get(booking.appointment.hostId) : null;
  return {
    booking,
    inviteeEmail: booking.email ?? invitee?.email ?? null,
    inviteeName: [booking.firstName, booking.lastName].filter(Boolean).join(' ') || invitee?.name || 'there',
    host: host ? {email: host.email, name: host.name} : null,
  };
}

type Loaded = NonNullable<Awaited<ReturnType<typeof loadForEmail>>>;

function whereLine(a: Loaded['booking']['appointment']): string {
  if (a.locationKind === 'IN_PERSON') return a.locationText ? `Where: ${a.locationText}` : 'Where: in person (the host will tell you where).';
  return a.meetingUrl ? `Join: ${a.meetingUrl}` : 'Join: online. The host will send the joining link before the start.';
}

/* -------------------------------- handlers -------------------------------- */

const ACTIVE = new Set(['CONFIRMED']);

/** `booking-emails`: one notice, sent once (columns guard each kind). */
export async function runBookingEmail(db: PrismaClient, data: unknown): Promise<void> {
  const {bookingId, kind} = (data ?? {}) as {bookingId?: unknown; kind?: unknown};
  if (!Number.isSafeInteger(bookingId) || !NOTICE_KINDS.includes(kind as NoticeKind)) throw new DontRetry('Bad job data.');
  const loaded = await loadForEmail(db, bookingId as number);
  if (!loaded) return; // gone: nothing to do
  const {booking, inviteeEmail, inviteeName, host} = loaded;
  const a = booking.appointment;
  const when = formatWhen(booking.startsAt, booking.timezone);
  const hostWhen = formatWhen(booking.startsAt, a.timezone);

  if (kind === 'confirmed') {
    if (!ACTIVE.has(booking.status) || booking.confirmationSentAt) return;
    if (inviteeEmail) {
      // A fresh manage link: only its hash is kept. A retry makes another (the newest one works).
      const {token, hash} = await newManageToken();
      const {count} = await db.booking.updateMany({
        where: {id: booking.id, status: 'CONFIRMED', confirmationSentAt: null},
        data: {manageTokenHash: hash},
      });
      if (!count) return;
      await sendNotice({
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
          whereLine(a),
          '',
          'Need to cancel or reschedule? Use the link in this email (up to 4 hours before the start).',
        ].join('\n'),
        path: managePath(token),
      });
    }
    await db.booking.updateMany({where: {id: booking.id, confirmationSentAt: null}, data: {confirmationSentAt: new Date()}});
    if (host) {
      // The host's lead notice: best effort (the invitee's email is what must go out).
      await sendNotice({
        to: host.email,
        subject: `New booking: ${a.title}`,
        key: `booking-${booking.id}-new-host`,
        text: [`${inviteeName} booked ${a.title}.`, `When: ${hostWhen}`, '', 'See it in your dashboard.'].join('\n'),
        path: '/dashboard/bookings',
      }).catch(error => console.warn(`[bookings] host notice ${booking.id}: ${(error as Error).message}`));
    }
    return;
  }

  // cancelled / rescheduled / no-show: once per kind and start.
  const mark = `${kind}:${booking.startsAt.getTime()}`;
  if (booking.lastNotice === mark) return;
  const keyBase = `booking-${booking.id}-${kind}-${booking.startsAt.getTime()}`;
  const notices: Notice[] = [];
  if (kind === 'cancelled') {
    if (booking.status !== 'CANCELLED' || !a.notifyCancelled) return;
    if (inviteeEmail) {
      notices.push({
        to: inviteeEmail,
        subject: `Cancelled: ${a.title}`,
        key: `${keyBase}-invitee`,
        text: [`Hi ${inviteeName},`, '', `Your booking for ${a.title} on ${when} is cancelled.`, '', 'You can book another time any day.'].join('\n'),
        path: `/book/${a.slug}/`,
      });
    }
    if (host) {
      notices.push({to: host.email, key: `${keyBase}-host`, subject: `Cancelled: ${a.title}`, text: `${inviteeName}'s booking for ${a.title} on ${hostWhen} is cancelled.`, path: '/dashboard/bookings'});
    }
  } else if (kind === 'rescheduled') {
    if (booking.status !== 'CONFIRMED') return;
    if (inviteeEmail) {
      notices.push({
        to: inviteeEmail,
        subject: `Rescheduled: ${a.title}`,
        key: `${keyBase}-invitee`,
        text: [
          `Hi ${inviteeName},`,
          '',
          `Your booking for ${a.title} is now on ${when}.`,
          whereLine(a),
          '',
          'To change it again, use the link in your confirmation email.',
        ].join('\n'),
      });
    }
    if (host) {
      notices.push({to: host.email, key: `${keyBase}-host`, subject: `Rescheduled: ${a.title}`, text: `${inviteeName} moved ${a.title} to ${hostWhen}.`, path: '/dashboard/bookings'});
    }
  } else if (kind === 'no-show') {
    if (booking.status !== 'NO_SHOW' || !a.notifyNoShow || !inviteeEmail) return;
    notices.push({
      to: inviteeEmail,
      subject: `We missed you: ${a.title}`,
      key: `${keyBase}-invitee`,
      text: [`Hi ${inviteeName},`, '', `You were marked as not attending ${a.title} on ${when}.`, '', 'You can book another time any day.'].join('\n'),
      path: `/book/${a.slug}/`,
    });
  }
  if (!notices.length) return;
  // The invitee's first: when it fails, nothing is marked and the job tries again.
  await sendNotice(notices[0]!);
  await db.booking.update({where: {id: booking.id}, data: {lastNotice: mark}, select: {id: true}});
  for (const notice of notices.slice(1)) {
    await sendNotice(notice).catch(error => console.warn(`[bookings] ${kind} notice ${booking.id}: ${(error as Error).message}`));
  }
}

/** `booking-reminders`: the reminder before the start, once per start time. */
export async function runBookingReminder(db: PrismaClient, data: unknown): Promise<void> {
  const {bookingId, startsAt} = (data ?? {}) as {bookingId?: unknown; startsAt?: unknown};
  if (!Number.isSafeInteger(bookingId) || typeof startsAt !== 'number') throw new DontRetry('Bad job data.');
  const loaded = await loadForEmail(db, bookingId as number);
  if (!loaded) return;
  const {booking, inviteeEmail, inviteeName, host} = loaded;
  // Cancelled, rescheduled since (another reminder is on its way), or already sent.
  if (booking.status !== 'CONFIRMED' || booking.startsAt.getTime() !== startsAt || booking.reminderSentAt) return;
  if (booking.startsAt.getTime() < Date.now()) return;
  const a = booking.appointment;
  if (inviteeEmail) {
    await sendNotice({
      to: inviteeEmail,
      subject: `Reminder: ${a.title}`,
      key: `booking-${booking.id}-reminder-${booking.startsAt.getTime()}-invitee`,
      text: [`Hi ${inviteeName},`, '', `A reminder of your booking: ${a.title}.`, `When: ${formatWhen(booking.startsAt, booking.timezone)}`, whereLine(a)].join('\n'),
    });
  }
  await db.booking.update({where: {id: booking.id}, data: {reminderSentAt: new Date()}, select: {id: true}});
  if (host && a.hostReminders) {
    await sendNotice({
      to: host.email,
      subject: `Reminder: ${a.title} with ${inviteeName}`,
      key: `booking-${booking.id}-reminder-${booking.startsAt.getTime()}-host`,
      text: [`${a.title} with ${inviteeName}`, `When: ${formatWhen(booking.startsAt, a.timezone)}`, whereLine(a)].join('\n'),
      path: '/dashboard/bookings',
    }).catch(error => console.warn(`[bookings] host reminder ${booking.id}: ${(error as Error).message}`));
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
    )
    UPDATE "booking_hosts" SET "active" = false WHERE "booking_id" IN (SELECT "id" FROM c)`;
  // 2. The rate-limit ledger keeps a day.
  await db.$executeRaw`
    DELETE FROM "booking_attempts" WHERE "id" IN (
      SELECT "id" FROM "booking_attempts" WHERE "created_at" < ${new Date(now.getTime() - 86_400_000)}
      ORDER BY "created_at" LIMIT 5000
    )`;
  // 3. Confirmations whose job never got out (the platform was down, a send was refused).
  const missed = await db.booking.findMany({
    where: {
      status: 'CONFIRMED',
      confirmationSentAt: null,
      createdAt: {lt: new Date(now.getTime() - 10 * 60_000), gt: new Date(now.getTime() - 3 * 86_400_000)},
      startsAt: {gt: now},
    },
    select: {id: true},
    orderBy: {id: 'asc'},
    take: 5,
  });
  for (const row of missed) {
    await sendJob(baseUrl(), 'booking-emails', {bookingId: row.id, kind: 'confirmed'}, {key: `confirmed-${row.id}-retry`, label: `Booking #${row.id} confirmation (again)`}).catch(
      error => console.warn(`[bookings] re-send ${row.id}: ${(error as Error).message}`)
    );
  }
}

/* -------------------------------- senders -------------------------------- */
// Called by routes and payment hooks AFTER the database write. Never throw: the booking stands
// either way, and the cleanup job re-sends a confirmation that did not get out.

const reminderKey = (id: number, startsAt: Date) => `remind-${id}-${startsAt.getTime()}`;

async function quietly(what: string, send: () => Promise<unknown>) {
  try {
    await send();
  } catch (error) {
    console.warn(`[bookings] ${what}: ${(error as Error).message}`.slice(0, 300));
  }
}

async function scheduleReminder(requestUrl: string, booking: {id: number; startsAt: Date}, reminderMin: number | null) {
  if (!reminderMin) return;
  const at = new Date(booking.startsAt.getTime() - reminderMin * 60_000);
  if (at.getTime() < Date.now() + 60_000) return; // too close: the confirmation says it all
  await quietly('reminder', () =>
    sendJob(requestUrl, 'booking-reminders', {bookingId: booking.id, startsAt: booking.startsAt.getTime()}, {
      at,
      key: reminderKey(booking.id, booking.startsAt),
      label: `Reminder · booking #${booking.id}`,
    })
  );
}

/** A booking became CONFIRMED (free booking, or paid). */
export async function afterConfirmed(requestUrl: string | null, booking: {id: number; startsAt: Date}, reminderMin: number | null) {
  const url = requestUrl ?? baseUrl();
  await quietly('confirmation', () =>
    sendJob(url, 'booking-emails', {bookingId: booking.id, kind: 'confirmed'}, {key: `confirmed-${booking.id}`, label: `Booking #${booking.id} confirmation`})
  );
  await scheduleReminder(url, booking, reminderMin);
}

/** A booking was cancelled (by the invitee or the host). */
export async function afterCancelled(requestUrl: string, booking: {id: number; startsAt: Date}) {
  await quietly('cancel reminder', () => cancelJob(requestUrl, {list: 'booking-reminders', key: reminderKey(booking.id, booking.startsAt)}));
  await quietly('cancel notice', () =>
    sendJob(requestUrl, 'booking-emails', {bookingId: booking.id, kind: 'cancelled'}, {key: `cancelled-${booking.id}`, label: `Booking #${booking.id} cancelled`})
  );
}

/** A booking moved from `oldStart` to `booking.startsAt`. */
export async function afterRescheduled(requestUrl: string, booking: {id: number; startsAt: Date}, oldStart: Date, reminderMin: number | null) {
  await quietly('cancel reminder', () => cancelJob(requestUrl, {list: 'booking-reminders', key: reminderKey(booking.id, oldStart)}));
  await scheduleReminder(requestUrl, booking, reminderMin);
  await quietly('reschedule notice', () =>
    sendJob(requestUrl, 'booking-emails', {bookingId: booking.id, kind: 'rescheduled'}, {
      key: `rescheduled-${booking.id}-${booking.startsAt.getTime()}`,
      label: `Booking #${booking.id} rescheduled`,
    })
  );
}

/** The host marked a booking as a no-show. */
export async function afterNoShow(requestUrl: string, booking: {id: number}) {
  await quietly('no-show notice', () =>
    sendJob(requestUrl, 'booking-emails', {bookingId: booking.id, kind: 'no-show'}, {key: `no-show-${booking.id}`, label: `Booking #${booking.id} no-show`})
  );
}
