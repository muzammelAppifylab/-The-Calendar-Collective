import {Prisma} from '../generated/prisma/client';
import {SiteKeyMissing} from '../platform/api';
import {randomBytes, sha256Hex, toBase64Url} from '../platform/auth/encoding';
import {DontRetry} from '../platform/background';
import {config} from '../platform/config';
import type {PrismaClient} from '../platform/db';
import {sendEmail} from '../platform/email';
import {googleCalendarUrl} from '../domain/ics';
import {BOOKING_LIMITS, changeWindowText} from '../lib/booking';
import {enqueueEffects} from './effects';
import {appointmentLocationSelect, bookingLocationOf, calendarLocation, isPlatformMeeting, type StoredLocation, whereLine} from './locations';
import {linkUsesBack} from './link-uses';
import {releaseHosts} from './pool';
import {purgeWebhookDeliveries} from './webhooks/deliver';

export {whereLine};

/**
 * Booking emails (docs/agent/email.md); reminders and other emails by rule are automations
 * (`src/server/automations.ts`, step 2.2).
 *
 * Every email after a booking change is sent by the outbox drain (`src/server/effects.ts`), from the
 * booking's state, never from the request: `sendBookingNotices()` looks at the booking and sends what
 * it is owed (confirmation, rescheduled, cancelled, no-show), each guarded by a column
 * (`confirmation_sent_at`, `last_notice` = `<kind>:<startMs>`), so a drain that runs twice sends nothing
 * new. Lists (handlers in `src/server/background.ts`):
 *   booking-cleanup    (schedule)             expire unpaid holds, sweep the rate-limit ledger, queue
 *                                             confirmations that never went out again, purge single-use
 *                                             links 30 days after they expire, purge done
 *                                             automation notices and webhook deliveries after 30 days,
 *                                             calendar/meeting sync rows 90 days after their booking
 *                                             ended, inactive host intervals after 13 months
 *   booking-reminders  {bookingId, startsAt}  RETIRED (step 2.2): old jobs still waiting arm their
 *                                             booking's notices (`runRetiredReminder`); nothing sends it
 *   booking-emails     {bookingId, kind}      OLD jobs still waiting from before the outbox: they queue the
 *                                             booking for the drain (nothing sends this list now)
 *
 * Emails go through the platform's `sendEmail()`, transactional, each with a key built from the booking
 * id, the notice and the start (`booking-77-rescheduled-<ms>-invitee`), so a retry sends nothing new.
 * The manage link's token is made IN the confirmation (only its hash is stored) and leaves the server
 * only in that email; the calendar file (`/site-api/bookings/by-token/<token>/invite.ics`) and the join
 * page (`/b/<token>/join`) use the same token. Later emails can't carry it: they point back to it.
 *
 * Guests (step 2.5, `booking_guests`): each gets the invitee's confirmation, rescheduled and cancelled
 * emails in their own words, keyed per guest (`booking-77-guest-2-…`), after the invitee's and as best
 * effort (a guest's failed send never holds the booking up). Their confirmation carries a token of their
 * OWN (only its hash kept, `booking_guests.token_hash`) for the calendar file and the join page: never the
 * manage link, so a guest can't cancel or move the booking. Guests get no automations (`automations.ts`:
 * a rule's `guest` recipient is the invitee), no no-show email and never the cancel reason: as Calendly,
 * only the booking's own notices go to them.
 * The cancel reason (`cancel_note`) goes to the hosts in their cancelled email, and to the invitee when a
 * host cancelled; those emails are templates whose every value (`{{reason}}`, names, title, time) the
 * platform fills in and escapes.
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

/**
 * The invitee's manage token for this booking's confirmation, the SAME on every retry of it: an HMAC of
 * the booking and its version under a key derived from the site's secret. A retry then sends the same
 * email key (the platform sends it once) and never breaks the link in an email that already went. A new
 * version (confirmed again after a cancel) gets a new token. No secret (a local run): a random one.
 */
export async function confirmationManageToken(bookingId: number, version: number): Promise<{token: string; hash: string}> {
  const secret = config.jwtSecret;
  if (!secret) return newManageToken();
  const subtle = crypto.subtle;
  const sign = async (key: BufferSource, message: string) => {
    const k = await subtle.importKey('raw', key, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    return new Uint8Array(await subtle.sign('HMAC', k, new TextEncoder().encode(message)));
  };
  // A key of its own, so a manage token never reveals or reuses the JWT key.
  const derived = await sign(new TextEncoder().encode(secret), 'calendar-collective/booking-manage-token/v1');
  const token = toBase64Url(await sign(derived, `${bookingId}:${version}`));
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
  /**
   * A template email: `subject` and `text` hold `{{name}}` tags and NOTHING else typed by a person; these
   * are the values, filled in and escaped by the platform (`email.md` "Each person's own values").
   */
  template?: {ref: string; variables: Record<string, string>};
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch]!);

/** The text, as paragraphs, the extra links, and the main link as a button: every value escaped, inline styles only. */
export function noticeHtml(text: string, links: NonNullable<Notice['links']>, link: string | null): string {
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
export const RETRY = new Set(['try_later', 'daily_limit']);

/** An absolute link on this site. */
export const siteLink = (path: string) => new URL(path, baseUrl()).href;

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
      ...(notice.template
        ? {template: {ref: notice.template.ref, variables: Object.keys(notice.template.variables).map(name => ({name}))}, variables: notice.template.variables}
        : {}),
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
  cancelNote: true,
  cancelledAt: true,
  noShowAt: true,
  confirmationSentAt: true,
  lastNotice: true,
  locationKind: true,
  locationValue: true,
  appointment: {
    select: {
      slug: true,
      title: true,
      ...appointmentLocationSelect,
      hostId: true,
      timezone: true,
      notifyCancelled: true,
      notifyNoShow: true,
      cancelCutoffMin: true,
    },
  },
  // Who it is booked with: one host, the round-robin host it was given to, or every collective host.
  hosts: {where: {hostId: {gt: 0}}, select: {hostId: true}, orderBy: {hostId: 'asc'}, take: 20},
  // The guests the invitee added (step 2.5), in order.
  guests: {select: {position: true, email: true}, orderBy: {position: 'asc'}, take: 10},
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

/** Where the loaded booking meets: the location it chose (or, booked before step 2.4, its appointment's first). */
export const locationOf = (b: Loaded['booking']): StoredLocation => bookingLocationOf(b, b.appointment);

/** The booking's own length in minutes. */
export const minutesOf = (b: {startsAt: Date; endsAt: Date}) => Math.round((b.endsAt.getTime() - b.startsAt.getTime()) / 60_000);

/**
 * The booking meets on the platform: it chose a platform meeting, and meetings are not known to be
 * unavailable (no meetings package). The join page finds the meeting when it is clicked, so an email may
 * link to it before the drain made it.
 */
export const meetsOnPlatform = (loaded: Loaded) => isPlatformMeeting(locationOf(loaded.booking)) && loaded.booking.syncs[0]?.status !== 'skipped';

/**
 * "Add to calendar" links: the calendar file (only with the token: the confirmation) and Google's add
 * link. No token goes to Google: the details point back to the confirmation email.
 */
function calendarLinks(loaded: Loaded, token: string | null, guest = false): NonNullable<Notice['links']> {
  const {booking: b} = loaded;
  const a = b.appointment;
  const where = locationOf(b);
  const links: NonNullable<Notice['links']> = [];
  if (token) links.push({label: 'Add to your calendar (Apple, Outlook)', url: siteLink(icsPath(token))});
  links.push({
    label: 'Add to Google Calendar',
    url: googleCalendarUrl({
      title: a.title,
      startAt: b.startsAt,
      endAt: b.endsAt,
      timezone: b.timezone,
      location: where.kind === 'PLATFORM_MEETING' ? null : calendarLocation(where, null),
      details: guest ? 'Join from your invitation email.' : 'Join, change or cancel this booking from your confirmation email.',
    }),
  });
  return links;
}

/** Where it meets, as a guest reads it: the invitee's own number is never theirs to see. */
function guestWhereLine(where: StoredLocation, inviteeName: string, meeting: {platform: boolean; join?: string}): string {
  if (where.kind === 'PHONE_INVITEE') return `Phone: the host calls ${inviteeName}.`;
  return whereLine(where, meeting);
}

/** A guest's email key: `booking-77-guest-2-<what>`. Never the address. */
const guestKey = (bookingId: number, position: number, what: string) => `booking-${bookingId}-guest-${position}-${what}`;

/**
 * Each guest's invitation (after the invitee's confirmation went): a token of their own per guest (only
 * the hashes kept, ONE statement), then one email each, best effort.
 */
async function inviteGuests(db: PrismaClient, loaded: Loaded): Promise<void> {
  const {booking, inviteeName} = loaded;
  if (!booking.guests.length) return;
  const a = booking.appointment;
  const where = locationOf(booking);
  const platform = meetsOnPlatform(loaded);
  const tokens = await Promise.all(booking.guests.map(() => newManageToken()));
  await db.$executeRaw`
    UPDATE "booking_guests" g SET "token_hash" = u."hash"
    FROM unnest(${booking.guests.map(g => g.position)}::int[], ${tokens.map(t => t.hash)}::text[]) AS u("position", "hash")
    WHERE g."booking_id" = ${booking.id} AND g."position" = u."position"`;
  // Side by side: a booking has a handful of guests at most (BOOKING_LIMITS).
  await Promise.all(
    booking.guests.map((guest, i) => {
      const {token, hash} = tokens[i]!;
      return bestEffort(
        {
          to: guest.email,
          subject: `Invitation: ${a.title}`,
          key: guestKey(booking.id, guest.position, `confirmed-${hash.slice(0, 16)}`),
          text: [
            'Hello,',
            '',
            `${inviteeName} added you as a guest to ${a.title} (${minutesOf(booking)} minutes).`,
            `When: ${formatWhen(booking.startsAt, booking.timezone)}`,
            guestWhereLine(where, inviteeName, {platform, join: siteLink(joinPath(token))}),
            '',
            `Only ${inviteeName} can cancel or reschedule it; you will hear from us if it changes.`,
          ].join('\n'),
          links: calendarLinks(loaded, token, true),
        },
        `guest invitation ${booking.id}`
      );
    })
  );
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
  const where = locationOf(booking);
  const platform = meetsOnPlatform(loaded);
  const startMs = booking.startsAt.getTime();
  const when = formatWhen(booking.startsAt, booking.timezone);
  const hostWhen = formatWhen(booking.startsAt, a.timezone);

  if (booking.status === 'CONFIRMED' && !booking.confirmationSentAt) {
    if (inviteeEmail) {
      // The manage link: only its hash is kept. A retry makes the SAME one (same email key: sent once).
      const {token, hash} = await confirmationManageToken(booking.id, booking.version);
      const {count} = await db.booking.updateMany({
        where: {id: booking.id, status: 'CONFIRMED', confirmationSentAt: null},
        data: {manageTokenHash: hash},
      });
      if (!count) return;
      const sent = await trySend(
        {
          to: inviteeEmail,
          subject: `Confirmed: ${a.title}`,
          // Fixed by the booking and its version: a retry is the same email, sent once.
          key: `booking-${booking.id}-confirmed-v${booking.version}`,
          text: [
            `Hi ${inviteeName},`,
            '',
            `Your booking is confirmed.`,
            `${a.title} (${minutesOf(booking)} minutes)`,
            `When: ${when}`,
            whereLine(where, {platform, join: siteLink(joinPath(token))}),
            '',
            `Need to cancel or reschedule? Use the link in this email (${changeWindowText(a.cancelCutoffMin ?? BOOKING_LIMITS.changeCutoffMin)}).`,
          ].join('\n'),
          links: calendarLinks(loaded, token),
          path: managePath(token),
        },
        `confirmation ${booking.id}`
      );
      // Not sent (email not set up yet): the cleanup queues the booking again, with a new link.
      if (!sent) return;
    }
    const {count: first} = await db.booking.updateMany({
      where: {id: booking.id, confirmationSentAt: null},
      data: {confirmationSentAt: new Date(), lastNotice: `confirmed:${startMs}`},
    });
    // Its guests, once (the run that marked the confirmation).
    if (first) await inviteGuests(db, loaded);
    // Each host's lead notice (every host of a collective booking): best effort (the invitee's email is what must go out).
    await Promise.all(
      hosts.map((host, i) =>
        bestEffort(
          {
            to: host.email,
            subject: `New booking: ${a.title}`,
            key: hostKey(`booking-${booking.id}-new-host`, i, host.id),
            text: [`${inviteeName} booked ${a.title} (${minutesOf(booking)} minutes).`, `When: ${hostWhen}`, whereLine(where, {platform}, true), '', 'See it in your dashboard.'].join('\n'),
            path: '/dashboard/bookings',
          },
          `host notice ${booking.id}`
        )
      )
    );
    return;
  }

  let kind: Exclude<NoticeKind, 'confirmed'>;
  const notices: Notice[] = [];
  if (booking.status === 'CONFIRMED') {
    // Moved since the invitee was last told (a change the drain hasn't finished, to another start).
    if (booking.effectsVersion >= booking.version) return;
    if (booking.lastNotice === `confirmed:${startMs}` || booking.lastNotice === `rescheduled:${startMs}`) return;
    kind = 'rescheduled';
  } else if (booking.status === 'CANCELLED' && booking.cancelReason === 'paid_slot_taken') {
    // Paid after the hold ran out and the time was gone: money arrived, so the invitee and the hosts are
    // told whatever `notifyCancelled` says (orders-and-stock.md: never ignore money that arrived).
    await sendRefundOwed(db, loaded, {when, hostWhen, startMs});
    return;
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
    // The reason typed when cancelling: the hosts read it, and the invitee when a host cancelled. Those
    // emails are templates: the text holds only tags, and the platform fills in and escapes every value.
    const reason = booking.cancelNote?.trim() || null;
    const byHost = booking.cancelReason === 'host';
    if (inviteeEmail) {
      notices.push(
        reason && byHost
          ? {
              to: inviteeEmail,
              subject: 'Cancelled: {{event}}',
              key: `${keyBase}-invitee`,
              text: [
                'Hi {{invitee_name}},',
                '',
                'Your booking for {{event}} on {{when}} is cancelled by the host.',
                'Their reason: {{reason}}',
                'If you added it to your calendar, the calendar file in your confirmation email now cancels it.',
                '',
                'You can book another time any day.',
              ].join('\n'),
              path: `/book/${a.slug}/`,
              template: {ref: 'booking-cancelled', variables: {invitee_name: inviteeName, event: a.title, when, reason}},
            }
          : {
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
            }
      );
    }
    for (const guest of booking.guests) {
      notices.push({
        to: guest.email,
        subject: `Cancelled: ${a.title}`,
        key: guestKey(booking.id, guest.position, `cancelled-${startMs}`),
        text: ['Hello,', '', `${a.title} with ${inviteeName} on ${when} is cancelled.`, 'If you added it to your calendar, the calendar file in your invitation now cancels it.'].join('\n'),
      });
    }
    for (const [i, host] of hosts.entries()) {
      notices.push({
        to: host.email,
        key: hostKey(`${keyBase}-host`, i, host.id),
        subject: 'Cancelled: {{event}}',
        text: [
          byHost ? "{{invitee_name}}'s booking for {{event}} on {{when}} is cancelled." : '{{invitee_name}} cancelled their booking for {{event}} on {{when}}.',
          ...(reason ? ['', 'Reason: {{reason}}'] : []),
        ].join('\n'),
        path: '/dashboard/bookings',
        template: {ref: 'booking-cancelled-host', variables: {invitee_name: inviteeName, event: a.title, when: hostWhen, ...(reason ? {reason} : {})}},
      });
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
          whereLine(where, {platform}),
          '',
          'The calendar file in your confirmation email now has the new time. To change it again, use the link in your confirmation email.',
        ].join('\n'),
        links: calendarLinks(loaded, null),
      });
    }
    for (const guest of booking.guests) {
      notices.push({
        to: guest.email,
        subject: `Rescheduled: ${a.title}`,
        key: guestKey(booking.id, guest.position, `rescheduled-${startMs}`),
        text: [
          'Hello,',
          '',
          `${a.title} with ${inviteeName} is now on ${when}.`,
          guestWhereLine(where, inviteeName, {platform}),
          '',
          'The calendar file in your invitation now has the new time.',
        ].join('\n'),
        links: calendarLinks(loaded, null, true),
      });
    }
    for (const [i, host] of hosts.entries()) {
      notices.push({to: host.email, key: hostKey(`${keyBase}-host`, i, host.id), subject: `Rescheduled: ${a.title}`, text: `${inviteeName} moved ${a.title} to ${hostWhen}.\n${whereLine(where, {platform}, true)}`, path: '/dashboard/bookings'});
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
  // The rest side by side (a booking's few guests and hosts), each best effort.
  await Promise.all(notices.slice(1).map(notice => bestEffort(notice, `${kind} notice ${booking.id}`)));
}

/**
 * A paid booking that couldn't be confirmed (`paid_slot_taken`, `needs_refund`): the invitee learns the
 * time was taken and that the payment will be refunded; each host learns a refund is owed. Once: the
 * invitee's email marks `refund:<start>`, and every email's key is fixed by the booking.
 */
async function sendRefundOwed(db: PrismaClient, loaded: Loaded, at: {when: string; hostWhen: string; startMs: number}): Promise<void> {
  const {booking, inviteeEmail, inviteeName, hosts} = loaded;
  const a = booking.appointment;
  const mark = `refund:${at.startMs}`;
  if (booking.lastNotice === mark) return;
  const keyBase = `booking-${booking.id}-refund-owed`;
  if (inviteeEmail) {
    // Busy or today's limit throws (the outbox tries again); refused for good is logged and the hosts still hear.
    await trySend(
      {
        to: inviteeEmail,
        subject: `Not booked: ${a.title}`,
        key: `${keyBase}-invitee`,
        text: [
          `Hi ${inviteeName},`,
          '',
          `Your payment for ${a.title} on ${at.when} arrived after your hold on that time ran out, and someone else had booked it by then.`,
          'So it is not booked, and your payment will be refunded.',
          '',
          'You can book another time any day.',
        ].join('\n'),
        path: `/book/${a.slug}/`,
      },
      `refund notice ${booking.id}`
    );
  }
  await db.booking.update({where: {id: booking.id}, data: {lastNotice: mark}, select: {id: true}});
  await Promise.all(
    hosts.map((host, i) =>
      bestEffort(
        {
          to: host.email,
          subject: `Refund owed: ${a.title}`,
          key: hostKey(`${keyBase}-host`, i, host.id),
          text: [
            `${inviteeName} paid for ${a.title} on ${at.hostWhen} after their hold ran out, and the time was taken by then.`,
            'The booking is cancelled. Refund the payment in your payment provider.',
          ].join('\n'),
          path: '/dashboard/bookings',
        },
        `refund notice ${booking.id}`
      )
    )
  );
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
        -- Again on the row itself: a payment confirmed meanwhile (its row re-read once its lock is free)
        -- must stay confirmed. The subquery's answer alone is from before that payment.
        AND "status" = 'PENDING_PAYMENT' AND "hold_expires_at" < ${now}
      RETURNING "id"
    ),
    ${releaseHosts(Prisma.sql`c`)},
    -- A hold made through a single-use link gives the link its use back.
    ${linkUsesBack(Prisma.sql`c`)}
    SELECT count(*) FROM h`;
  // 2. The rate-limit ledger keeps a day. Up to 50,000 rows a run (200,000 an hour at one run per 15 minutes),
  //    so it keeps up with the booking routes at their busiest, in ONE statement on `booking_attempts_created_at_idx`.
  //    Only rows a day old are touched, and nothing else locks them: no booking waits on it.
  await db.$executeRaw`
    DELETE FROM "booking_attempts" WHERE "id" IN (
      SELECT "id" FROM "booking_attempts" WHERE "created_at" < ${new Date(now.getTime() - 86_400_000)}
      ORDER BY "created_at" LIMIT 50000
    )`;
  // 3. Confirmations that never went out (email wasn't set up, the drain gave up): queue them again. A run
  //    that FINISHED without sending (`effects_version` reached: email not set up) never sent it: any time in
  //    3 days. One that did NOT finish may have sent it and lost the write after: only within 23 hours, while
  //    the platform still answers the same email key with "already sent" (24 hours), never a second email.
  const missed = await db.$queryRaw<{id: number}[]>`
    SELECT "id" FROM "bookings"
    WHERE "status" = 'CONFIRMED' AND "confirmation_sent_at" IS NULL AND "starts_at" > ${now}
      AND "created_at" < ${new Date(now.getTime() - 10 * 60_000)}
      AND "created_at" > CASE WHEN "effects_version" >= "version" THEN ${new Date(now.getTime() - 3 * 86_400_000)}::timestamptz
                              ELSE ${new Date(now.getTime() - 23 * 3_600_000)}::timestamptz END
    ORDER BY "id" LIMIT 20`;
  if (missed.length) await enqueueEffects(db, missed.map(row => row.id));
  // 4. Automation notices that are done (sent, cancelled, skipped, failed) go 30 days after they were
  //    due (for a sent one: about when it was sent), 5,000 at a time (partial index `booking_notices_due_done_idx`).
  await db.$executeRaw`
    DELETE FROM "booking_notices" WHERE "id" IN (
      SELECT "id" FROM "booking_notices" WHERE "status" <> 'pending' AND "due_at" < ${new Date(now.getTime() - 30 * 86_400_000)}
      ORDER BY "due_at" LIMIT 5000
    )`;
  // 5. Single-use links go 30 days after they expired (used up or not), 5,000 at a time (index `one_off_links_expires_at_idx`).
  await db.$executeRaw`
    DELETE FROM "one_off_links" WHERE "id" IN (
      SELECT "id" FROM "one_off_links" WHERE "expires_at" < ${new Date(now.getTime() - 30 * 86_400_000)}
      ORDER BY "expires_at" LIMIT 5000
    )`;
  // 6. Webhook deliveries go 30 days after they were made (delivered or not), 5,000 at a time (step 2.6).
  await purgeWebhookDeliveries(db, now);
  // 7. Calendar and meeting sync rows go 90 days after their booking ended (docs/CALENDLY-PARITY-DESIGN.md),
  //    5,000 at a time: read in booking order on `booking_syncs_booking_id_host_id_target_key`, each booking by its
  //    primary key. The oldest bookings come first and their rows go, so a run reads little past what it deletes.
  await db.$executeRaw`
    DELETE FROM "booking_syncs" WHERE "id" IN (
      SELECT s."id" FROM "booking_syncs" s JOIN "bookings" b ON b."id" = s."booking_id"
      WHERE b."ends_at" < ${new Date(now.getTime() - 90 * 86_400_000)}
      ORDER BY s."booking_id" LIMIT 5000
    )`;
  // 8. A host's interval of a booking that is no longer on (cancelled, a released hold) goes 13 months after it
  //    ended (the design keeps `booking_hosts` 13 months), 5,000 at a time (partial index
  //    `booking_hosts_blocked_to_inactive_idx`). Active ones stay: they say who a booking is with.
  await db.$executeRaw`
    DELETE FROM "booking_hosts" WHERE ("booking_id", "host_id") IN (
      SELECT "booking_id", "host_id" FROM "booking_hosts"
      WHERE NOT "active" AND "blocked_to" < ${new Date(now.getTime() - 395 * 86_400_000)}
      ORDER BY "blocked_to" LIMIT 5000
    )`;
}
