import {Prisma} from '../generated/prisma/client';
import {SiteKeyMissing} from '../platform/api';
import {randomBytes, sha256Hex, toBase64Url} from '../platform/auth/encoding';
import {DontRetry} from '../platform/background';
import {config} from '../platform/config';
import type {PrismaClient} from '../platform/db';
import {sendEmail} from '../platform/email';
import {googleCalendarUrl} from '../domain/ics';
import {BOOKING_LIMITS, type BookingSettings, changeKind, changeWindowText, contactLine, entryNote, joinsOnline} from '../lib/booking';
import {calendarWords} from '../lib/booking-page';
import {dirOf, type Lang, SOURCE} from '../lib/i18n/languages';
import {inLanguage, titleIn} from '../lib/own-texts';
import {dueOf, moneyLine} from './booking-money';
import {formatMoney} from '../lib/format';
import type {NoticeTopic} from '../lib/notice-choices';
import {RATING_LIMITS} from '../lib/ratings';
import {REFUND_HOW} from '../lib/sales';
import {cancelledQuietly, tellsOfCancel} from './cancel-quietly';
import {bookingLanguage, type ClientLanguage, english} from './client-language';
import {enqueueEffects, enqueueFrom} from './effects';
import {noteEmailProblem, noteEmailSent} from './email-status';
import {filled} from './email-values';
import {tellEmptySearches} from './empty-searches';
import {calendarKey} from './google-calendar';
import {bookingLocationOf, calendarLocation, clientLocationSelect, isPlatformMeeting, locationsOf, type StoredLocation, whereLine, withPin} from './locations';
import {linkUsesBack} from './link-uses';
import {wantsNotice} from './notice-choices';
import {newsLinks} from './news-link';
import {hostNameFor, joinNames, withOwnerAddress} from './owner-address';
import {slotIsBack, visitsBack} from './packages';
import {releaseHosts} from './pool';
import {tellLowRatings} from './ratings';
import {sendSetNotice} from './set-notices';
import {loadBookingSettings} from './routes/booking-settings';
import {purgeWebhookDeliveries} from './webhooks/deliver';
import {purgeTexts} from './texts';
import {paysAfterYes, toBePaid} from './to-be-paid';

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
 *   booking-cleanup    (schedule)             expire unpaid holds and requests nobody answered, sweep the rate-limit ledger, queue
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
 * only in emails to that client; the calendar file (`/site-api/bookings/by-token/<token>/invite.ics`) and the join
 * page (`/b/<token>/join`) use the same token. Later emails carry the same link, found again by its hash
 * (`keptLink`); one that can't be found is pointed back to.
 *
 * Guests (step 2.5, `booking_guests`) are NEVER emailed: their addresses were typed by the visitor for
 * someone else, on a form anyone can open (`docs/agent/email.md` › Who you may email). Each guest gets a
 * token of their OWN (only its hash kept, `booking_guests.token_hash`, the same on every retry) for the
 * calendar file and the join page, never the manage link; the invitee's confirmation lists each guest with
 * their links, for the invitee to forward. Guests get no automations (`automations.ts`: a rule's `guest`
 * recipient is the invitee).
 * The cancel reason (`cancel_note`) goes to the hosts in their cancelled email, and to the invitee when a
 * host cancelled; those emails are templates whose every value (`{{reason}}`, names, title, time) the
 * platform fills in and escapes.
 * A client's emails are in the language their booking was made in (`bookings.locale`, client-language.ts), else the owner's
 * default; the hosts' stay English. Each language of a template has a ref of its own.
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
  return signedToken(`${bookingId}:${version}`);
}

/** A guest's own token for this confirmation (calendar file and join only), the same on every retry. */
export const guestConfirmationToken = (bookingId: number, version: number, position: number) => signedToken(`${bookingId}:${version}:guest:${position}`);

/** A token only this site can make for `message`, the same every time (random without the site's secret). */
export async function signedToken(message: string): Promise<{token: string; hash: string}> {
  const secret = config.jwtSecret;
  if (!secret) return newManageToken();
  const subtle = crypto.subtle;
  const sign = async (key: BufferSource, message: string) => {
    const k = await subtle.importKey('raw', key, {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
    return new Uint8Array(await subtle.sign('HMAC', k, new TextEncoder().encode(message)));
  };
  // A key of its own, so a manage token never reveals or reuses the JWT key.
  const derived = await sign(new TextEncoder().encode(secret), 'calendar-collective/booking-manage-token/v1');
  const token = toBase64Url(await sign(derived, message));
  return {token, hash: await sha256Hex(token)};
}

/** Where platform calls go when there is no request (jobs, hooks): `config.siteUrl` wins anyway. */
export const baseUrl = () => config.siteUrl ?? 'http://localhost/';

/* ------------------------------- sending ------------------------------- */

export type Contact = Pick<BookingSettings, 'contactEmail' | 'contactPhone'> & {
  /** Where a reply goes instead of `contactEmail`: the service's own address. */
  replyTo?: string | null;
};
/** Where a client's reply goes; null: the sender's own reply address (the platform's). */
const replyOf = (contact: Contact | undefined) => contact?.replyTo ?? contact?.contactEmail ?? null;

interface Notice {
  to: string;
  subject: string;
  text: string;
  /** More links, listed before the main one: `Label: url` in the text, a link in the html. */
  links?: Array<{label: string; url: string}>;
  /** A site path the email links to (the last line of the text). */
  path?: string;
  /** What its button says; none = a host's, about their booking or their list (`hostButton`). */
  button?: string;
  /** The email's own id (`email.md`): the booking, the notice, the start, who. Never an address. */
  key: string;
  /** Emails to a client: how to reach the business (Booking settings), the last line, and where a reply goes. */
  contact?: Contact;
  /**
   * A template email: `subject` and `text` hold `{{name}}` tags and NOTHING else typed by a person; these
   * are the values, filled in and escaped by the platform (`email.md` "Each person's own values").
   */
  template?: {ref: string; variables: Record<string, string>};
  /** The language a client's email is in; none = English (a host's). */
  language?: ClientLanguage;
}

/** A host's button when the email names none: one booking, or the list. */
export const SEE_BOOKING = 'See the booking';
const hostButton = (path: string | undefined) => (path?.startsWith('/dashboard/bookings') && !path.includes('?') ? 'See your bookings' : SEE_BOOKING);

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch]!);

/**
 * The text, as paragraphs, the extra links, and the main link as a button: every value escaped, inline styles only. `lang`:
 * what the text is written in, which may not be what its reader chose (`reader`: the button's), when the owner wrote it.
 */
export function noticeHtml(text: string, links: NonNullable<Notice['links']>, link: string | null, label = SEE_BOOKING, lang = SOURCE, reader = lang): string {
  // Nothing about languages in an English email to somebody who reads English.
  const plain = lang === SOURCE && reader === SOURCE;
  const said = (l: typeof lang) => ` lang="${l}" dir="${dirOf(l)}"`;
  const paragraphs = text
    .split(/\n{2,}/)
    // `{{message}}`: what a person wrote, filled in by the platform; its line breaks are kept.
    .map(block => `<p${!plain && block.includes('{{message}}') ? ' dir="auto"' : ''} style="margin:0 0 16px;line-height:1.5${block.includes('{{message}}') ? ';white-space:pre-line' : ''}">${escapeHtml(block).replace(/\n/g, '<br>')}</p>`)
    .join('');
  const extra = links.length
    ? `<p style="margin:0 0 16px;line-height:1.7">${links
        .map(l => `<a href="${escapeHtml(l.url)}" style="color:#111827">${escapeHtml(l.label)}</a>`)
        .join('<br>')}</p>`
    : '';
  const button = link
    ? `<p style="margin:24px 0 0"><a href="${escapeHtml(link)}"${lang === reader ? '' : said(reader)} style="display:inline-block;padding:10px 18px;border-radius:8px;background:#111827;color:#ffffff;text-decoration:none">${escapeHtml(label)}</a></p>`
    : '';
  return `<div${plain ? '' : said(lang)} style="font-family:system-ui,-apple-system,sans-serif;font-size:15px;color:#111827;overflow-wrap:anywhere;word-break:break-word">${paragraphs}${extra}${button}</div>`;
}

/** In the html `{{booking_url}}` is a link with words (its variable is declared `url: true`); the plain text keeps the address. */
export const bookLinkHtml = (html: string, t: ClientLanguage['t']): string =>
  html.replace(/\{\{\s*booking_url\s*\}\}/g, () => `<a href="{{booking_url}}" style="color:#111827">${escapeHtml(t('manage.bookAgain'))}</a>`);

/** In the html the address of a "Join:" or "Open in maps:" line is a link: those lines are ours, no other address in a text is. https only; escaped already. */
export const lineLinksHtml = (html: string, t: ClientLanguage['t']): string =>
  (['mail.join', 'mail.map'] as const).reduce((out, key) => {
    const label = escapeHtml(t(key, {link: 'https://x.test'}).split('https://')[0]!).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return out.replace(new RegExp(`(>${label})(https://[^\\s<]+)(?=<)`, 'g'), (_, before: string, url: string) => `${before}<a href="${url}" style="color:#111827">${url}</a>`);
  }, html);

/** Problems a later try can get past (`email.md` "Problems to handle"); the rest won't change by retrying. */
export const RETRY = new Set(['try_later', 'daily_limit']);

/** An absolute link on this site. */
export const siteLink = (path: string) => new URL(path, baseUrl()).href;

/** Where a host's email about ONE booking leads: its details, open on the Bookings screen. */
export const bookingPath = (id: number) => `/dashboard/bookings?booking=${id}`;

/**
 * Sends one email. Throws to retry (busy, today's limit), `DontRetry` when a retry can't help (not set
 * up, paused, refused). Without a Site Key (a bare local checkout) it logs and counts as sent.
 */
export async function sendNotice(notice: Notice): Promise<void> {
  // The site owner hosts and hasn't given an address yet (owner-address.ts): nobody to send it to.
  if (!notice.to) return;
  const link = notice.path ? siteLink(notice.path) : null;
  const links = notice.links ?? [];
  const body = [notice.text, notice.contact && contactLine(notice.contact, notice.language?.t)].filter(Boolean).join('\n\n');
  const text = [body, links.map(l => `${l.label}: ${l.url}`).join('\n'), link].filter(Boolean).join('\n\n');
  let sent: Awaited<ReturnType<typeof sendEmail>>;
  try {
    sent = await sendEmail(baseUrl(), {
      to: notice.to,
      subject: notice.subject.slice(0, 150),
      text,
      html: lineLinksHtml(noticeHtml(body, links, link, notice.button ?? hostButton(notice.path), notice.language?.lang), notice.language?.t ?? english),
      ...(replyOf(notice.contact) ? {replyTo: replyOf(notice.contact)!} : {}),
      ...(notice.template
        ? {template: {ref: `${notice.template.ref}${notice.language && notice.language.lang !== SOURCE ? `-${notice.language.lang}` : ''}`, variables: Object.keys(notice.template.variables).map(name => ({name}))}, variables: filled(notice.template.variables)}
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
  if (sent.ok) return void (await noteEmailSent());
  // The owner hears of a problem only they can fix (the dashboard's notice).
  await noteEmailProblem(sent.problem);
  // The problem only: the message can hold an address.
  // This key went out already, and its words changed between two tries (a title, a language): it was sent.
  if (sent.problem === 'conflict') return console.warn('[bookings] this email was sent before, in other words');
  if (RETRY.has(sent.problem)) throw new Error(`A booking email was not sent yet (${sent.problem}).`);
  throw new DontRetry(`A booking email was not sent (${sent.problem}).`);
}

/**
 * One email, from the drain: true when it went; false (logged) when it can't go and trying again won't
 * help (email not set up, paused, refused), so the booking's other effects still run. Busy or today's
 * limit: throws, and the outbox row is tried again after its back-off.
 */
export async function trySend(notice: Notice, what: string): Promise<boolean> {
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
export async function bestEffort(notice: Notice, what: string): Promise<void> {
  await sendNotice(notice).catch(error => console.warn(`[bookings] ${what}: ${(error as Error).message}`));
}

/** `Monday, November 2, 2026 at 9:30 AM (Europe/London)`; `tag`: as a client's language says it (`whenTag`). */
export function formatWhen(instant: Date, timeZone: string, tag = 'en-US'): string {
  let text: string;
  try {
    text = new Intl.DateTimeFormat(tag, {dateStyle: 'full', timeStyle: 'short', timeZone}).format(instant);
  } catch {
    text = new Intl.DateTimeFormat(tag, {dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC'}).format(instant);
    timeZone = 'UTC';
  }
  return `${text} (${timeZone})`;
}

/** English emails always wrote their dates the American way, and still do. */
export const whenTag = ({lang, t}: Pick<ClientLanguage, 'lang' | 't'>): string => (lang === SOURCE ? 'en-US' : t.tag);

/* --------------------------- loading for emails --------------------------- */

export const PLATFORM_MEETING = 'platform_meeting';

const bookingForEmail = {
  id: true,
  appointmentId: true,
  status: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  locale: true,
  firstName: true,
  lastName: true,
  email: true,
  userId: true,
  hostId: true,
  version: true,
  effectsVersion: true,
  cancelReason: true,
  cancelNote: true,
  cancelTellClient: true,
  cancelledAt: true,
  noShowAt: true,
  rescheduledAt: true,
  seriesId: true,
  seriesPosition: true,
  confirmationSentAt: true,
  lastNotice: true,
  manageTokenHash: true,
  newsWording: true,
  holdExpiresAt: true,
  needsRefund: true,
  checkoutId: true,
  dueMinor: true,
  duePaidAt: true,
  clientPackageId: true,
  membershipUseId: true,
  dueCurrency: true,
  handedFromHostId: true,
  placeChanged: true,
  approvedAt: true,
  payAskedAt: true,
  priceKey: true,
  guestsChanged: true,
  erasedAt: true,
  createdById: true,
  locationKind: true,
  locationValue: true,
  appointment: {
    select: {
      slug: true,
      title: true,
      texts: true,
      ...clientLocationSelect,
      hostId: true,
      timezone: true,
      notifyCancelled: true,
      notifyNoShow: true,
      cancelCutoffMin: true,
      allowCancel: true,
      allowMove: true,
      oneOff: true,
      waitMin: true,
      capacity: true,
      calendarTitle: true,
      calendarText: true,
      replyTo: true,
    },
  },
  // Who it is booked with: one host, the round-robin host it was given to, or every collective host.
  hosts: {where: {hostId: {gt: 0}}, select: {hostId: true}, orderBy: {hostId: 'asc'}, take: 20},
  // A request: the times the client offered, in order (none: only its own).
  offers: {select: {startsAt: true}, orderBy: {position: 'asc'}, take: BOOKING_LIMITS.offerTimes.max},
  // The guests the invitee added (step 2.5), in order.
  guests: {select: {position: true, email: true}, orderBy: {position: 'asc'}, take: 10},
  // Its platform meeting, if one was made (one row per booking, host and target).
  syncs: {
    where: {target: PLATFORM_MEETING},
    select: {id: true, hostId: true, externalId: true, recordingFor: true, recordingByHand: true, appliedVersion: true, status: true, attempts: true},
    orderBy: {id: 'asc'},
    take: 1,
  },
} as const;

/**
 * The booking (with its appointment, hosts and platform meeting, one query) and the invitee and hosts
 * (one query). `hosts`: everyone it is booked with (`booking_hosts`; the booking's own host first);
 * `host`: that first one. `handedOver`: it changed hands and nobody was told yet; `previousHost`: who had
 * it (null when they are still one of its hosts, or their account is no longer active).
 */
export async function loadForEmail(db: PrismaClient, bookingId: number) {
  const [booking, settings] = await Promise.all([db.booking.findUnique({where: {id: bookingId}, select: bookingForEmail}), loadBookingSettings(db)]);
  if (!booking) return null;
  const primary = booking.hostId ?? booking.appointment.hostId;
  const hostIds = [...new Set([primary, ...booking.hosts.map(h => h.hostId)].filter((id): id is number => typeof id === 'number' && id > 0))];
  const handedOver = booking.handedFromHostId !== null && booking.handedFromHostId !== booking.hostId;
  const previousId = handedOver && !hostIds.includes(booking.handedFromHostId!) ? booking.handedFromHostId : null;
  const ids = [...new Set([booking.userId, previousId, ...hostIds].filter((id): id is number => typeof id === 'number'))];
  const [users, calendars, wants] = ids.length
    ? await Promise.all([
        db.user.findMany({where: {id: {in: ids}, status: 'active'}, select: {id: true, email: true, name: true}, take: ids.length}),
        // Whose bookings are written to their Google calendar already (calendar-sync.ts): no "add to calendar" for them.
        hostIds.length ? db.connectedCalendar.findMany({where: {hostId: {in: hostIds}, addsBookings: true, canWrite: true, problem: null}, select: {hostId: true}, take: hostIds.length}) : [],
        wantsNotice(db, [previousId, ...hostIds].filter((id): id is number => id !== null)),
      ])
    : [[], [], () => true];
  const byId = new Map((await withOwnerAddress(db, users)).map(u => [u.id, u]));
  const synced = new Set(calendarKey().state === 'ready' ? calendars.map(c => c.hostId) : []);
  const invitee = booking.userId ? byId.get(booking.userId) : null;
  const hosts = hostIds.flatMap(id => {
    const u = byId.get(id);
    // `wants`: what they chose to hear of (Your account › Emails).
    return u ? [{id, email: u.email, name: u.name, synced: synced.has(id), wants: (topic: NoticeTopic) => wants(id, topic)}] : [];
  });
  const previous = previousId ? byId.get(previousId) : undefined;
  const language = bookingLanguage(booking.locale, settings);
  const name = [booking.firstName, booking.lastName].filter(Boolean).join(' ') || invitee?.name || null;
  const contact: Contact = {contactEmail: settings.contactEmail, contactPhone: settings.contactPhone, replyTo: booking.appointment.replyTo};
  return {
    booking,
    contact,
    /** What the client reads: `t`, and `own` for our own sentences in the owner's words (never for what a person typed). */
    language,
    /** The service's title, for the client; the hosts read `booking.appointment.title`. */
    title: titleIn(booking.appointment, language.lang),
    /** They ticked news, and their address is still to say so itself (news-link.ts). */
    news: settings.newsEnabled && booking.newsWording !== null,
    /** The client's name is known: greeted by it. */
    named: name !== null,
    handedOver,
    previousHost: previous ? {id: previous.id, email: previous.email, name: previous.name, wants: (topic: NoticeTopic) => wants(previous.id, topic)} : null,
    inviteeEmail: booking.email ?? (invitee?.email || null),
    inviteeName: name ?? 'there',
    host: hosts[0] ? {email: hosts[0].email, name: hosts[0].name} : null,
    hosts,
  };
}

/** `With: Ana and Ben`: who the client meets (nothing while the owner hasn't given their name). */
export const withLine = ({hosts, language: {t}}: Pick<Loaded, 'hosts' | 'language'>): string[] => {
  const names = joinNames(hosts.flatMap(h => hostNameFor(h.name) ?? []), t);
  return names ? [t('mail.with', {names})] : [];
};

/** `Hi Ana,`; `name`: the tag, in a template. */
export const hiLine = ({named, language: {t}}: Pick<Loaded, 'named' | 'language'>, name: string): string => (named ? t('mail.hi', {name}) : t('mail.hiThere'));

/** A host notice's key: the booking's own host keeps the one-host key; another host's ends in its id. */
export const hostKey = (key: string, index: number, hostId: number) => (index === 0 ? key : `${key}-h${hostId}`);

export type Loaded = NonNullable<Awaited<ReturnType<typeof loadForEmail>>>;

/** Where the loaded booking meets: the location it chose (or, booked before step 2.4, its appointment's first), with its address's pin. */
export const locationOf = (b: Loaded['booking']): StoredLocation => withPin(bookingLocationOf(b, b.appointment), locationsOf(b.appointment));

/** The booking's own length in minutes. */
export const minutesOf = (b: {startsAt: Date; endsAt: Date}) => Math.round((b.endsAt.getTime() - b.startsAt.getTime()) / 60_000);

/**
 * The booking meets on the platform: it chose a platform meeting, and meetings are not known to be
 * unavailable (no meetings package). The join page finds the meeting when it is clicked, so an email may
 * link to it before the drain made it.
 */
export const meetsOnPlatform = (loaded: Loaded) => isPlatformMeeting(locationOf(loaded.booking)) && loaded.booking.syncs[0]?.status !== 'skipped';

/** Its room is recorded: said next to every way in. */
export const isRecorded = (loaded: Loaded) => meetsOnPlatform(loaded) && loaded.booking.syncs[0]?.status === 'active' && loaded.booking.syncs[0].recordingFor !== null;

/** The owner's own title and text for this booking's calendar entries, or `usual` and no text. A group's names nobody. `lang`: for the client's own. */
export const wordsOf = (loaded: Pick<Loaded, 'booking' | 'hosts'>, usual?: string, lang?: Lang) => {
  const {booking: b, hosts} = loaded;
  return calendarWords(lang ? inLanguage(b.appointment, lang) : b.appointment, {client: b.appointment.capacity > 1 ? null : b.firstName || null, host: joinNames(hosts.flatMap(h => hostNameFor(h.name) ?? [])) || null}, usual);
};

/** The owner's text first, then ours. */
const entryDetails = (text: string | null, ours: string) => (text ? `${text}\n\n${ours}` : ours);

/**
 * "Add to calendar" links: the calendar file (only with the token: the confirmation) and Google's add
 * link. No token goes to Google: the details point back to the confirmation email.
 */
function calendarLinks(loaded: Loaded, token: string | null): NonNullable<Notice['links']> {
  const {booking: b} = loaded;
  const {t, own} = loaded.language;
  const words = wordsOf(loaded, undefined, loaded.language.lang);
  const where = locationOf(b);
  const links: NonNullable<Notice['links']> = [];
  if (token) links.push({label: t('mail.calendar'), url: siteLink(icsPath(token))});
  links.push({
    label: t('outcome.google'),
    url: googleCalendarUrl({
      title: words.title,
      startAt: b.startsAt,
      endAt: b.endsAt,
      timezone: b.timezone,
      location: where.kind === 'PLATFORM_MEETING' ? null : calendarLocation(where, null, undefined, own),
      details: entryDetails(words.text, entryNote(b.appointment, t, joinsOnline(where.kind), b.startsAt)),
    }),
  });
  return links;
}

/** The hosts' own "add to calendar" link; none for a host whose Google calendar gets the booking by itself. */
function hostLinks(loaded: Loaded, host: {synced: boolean}, label = 'Add to Google Calendar'): NonNullable<Notice['links']> {
  if (host.synced) return [];
  const {booking: b, inviteeName} = loaded;
  const where = locationOf(b);
  const words = wordsOf(loaded, `${b.appointment.title}: ${inviteeName}`);
  return [
    {
      label,
      url: googleCalendarUrl({
        title: words.title,
        startAt: b.startsAt,
        endAt: b.endsAt,
        timezone: b.appointment.timezone,
        // Never the client's own number (it would be in the link).
        location: where.kind === 'PLATFORM_MEETING' ? null : where.kind === 'PHONE_INVITEE' ? 'Phone call: you call the client' : calendarLocation(where, null),
        details: entryDetails(words.text, `See this booking in your dashboard: ${siteLink(bookingPath(b.id))}`),
      }),
    },
  ];
}

/**
 * Each guest's own token for this confirmation (only the hashes kept, ONE statement), and the lines the
 * invitee's confirmation lists them with: guests are never emailed (`email.md`), the invitee forwards them.
 */
async function guestLines(db: PrismaClient, loaded: Loaded): Promise<string[]> {
  const {booking} = loaded;
  if (!booking.guests.length) return [];
  const platform = meetsOnPlatform(loaded);
  const tokens = await Promise.all(booking.guests.map(g => guestConfirmationToken(booking.id, booking.version, g.position)));
  await db.$executeRaw`
    UPDATE "booking_guests" g SET "token_hash" = u."hash"
    FROM unnest(${booking.guests.map(g => g.position)}::int[], ${tokens.map(t => t.hash)}::text[]) AS u("position", "hash")
    WHERE g."booking_id" = ${booking.id} AND g."position" = u."position"`;
  return [
    '',
    loaded.language.own('mail.guests'),
    // They never saw the booking page.
    ...(isRecorded(loaded) ? [loaded.language.t('mail.recorded')] : []),
    ...booking.guests.map((guest, i) => {
      const {token} = tokens[i]!;
      const {t} = loaded.language;
      const file = siteLink(icsPath(token));
      return platform ? t('mail.guestJoin', {email: guest.email, file, link: siteLink(joinPath(token))}) : t('mail.guest', {email: guest.email, file});
    }),
  ];
}

/* ------------------------------ the drain's emails ------------------------------ */

/** Noted with `booking_made` when staff gave somebody on the waiting list a time: their confirmation says so. */
export const FROM_LIST = {waiting: true};
const madeFromList = async (db: PrismaClient, id: number) =>
  ((await db.auditEvent.findFirst({where: {targetType: 'booking', targetId: String(id), action: 'booking_made'}, select: {meta: true}}))?.meta as {waiting?: boolean} | null | undefined)?.waiting === true;

/**
 * The emails this booking is owed now, from its state (called by the outbox drain, `effects.ts`):
 *   PENDING_APPROVAL                        "Request sent" (+ the hosts' "New request")
 *   PENDING_PAYMENT, its host approved it   "Approved: pay to confirm" (an unpaid booking of any other kind: nothing)
 *   CANCELLED, approved and never paid      "Not booked": the client, and the hosts who hear of requests
 *   CONFIRMED, no confirmation yet          the confirmation (+ the host's "New booking")
 *   CONFIRMED, moved since the last notice  "Rescheduled" (+ host)
 *   CONFIRMED, handed to another host       "Your host has changed" (+ the new host, + the one before)
 *   CONFIRMED, its place changed            "New address" / number / joining link (+ hosts)
 *   CONFIRMED, was told "We missed you"     "Our mistake": the no-show was undone
 *   CANCELLED                               "Cancelled": the hosts always, the client when the appointment says so
 *   CANCELLED, a request nobody said yes to  the client: "declined" or "not answered"; the hosts: taken back, or not answered
 *   NO_SHOW                                 "We missed you", when the appointment says so
 * Each at most once per start (`last_notice`). The invitee's email first: when it must be retried, it
 * throws and nothing is marked; when it can't go (email not set up), it is logged and skipped.
 */
export async function sendBookingNotices(db: PrismaClient, loaded: Loaded): Promise<void> {
  const {booking, inviteeEmail, inviteeName, hosts, contact, language} = loaded;
  const {t, own} = language;
  const a = booking.appointment;
  const where = locationOf(booking);
  const platform = meetsOnPlatform(loaded);
  const startMs = booking.startsAt.getTime();
  const when = formatWhen(booking.startsAt, booking.timezone, whenTag(language));
  const hostWhen = formatWhen(booking.startsAt, a.timezone);
  const {handedOver, previousHost} = loaded;

  if (booking.status === 'PENDING_APPROVAL') return sendRequestSent(db, loaded, {when, hostWhen});
  if (toBePaid(booking)) return sendPayRequest(db, loaded);
  if (booking.status === 'CANCELLED' && booking.cancelReason === 'payment_timeout' && booking.payAskedAt) return sendNotPaid(db, loaded, {when, hostWhen});
  if (booking.status === 'CANCELLED' && isRequestEnd(booking.cancelReason)) return sendRequestEnded(db, loaded, booking.cancelReason, {when, hostWhen});

  // Made with others in one go: one email for all of them.
  if (await sendSetNotice(db, loaded)) return;
  // Over before the email could go (it waited for today's limit): that it is booked, moved or somewhere else is no news now.
  if (booking.status === 'CONFIRMED' && booking.endsAt.getTime() <= Date.now() && booking.lastNotice !== `no-show:${startMs}`) return;

  if (booking.status === 'CONFIRMED' && !booking.confirmationSentAt) {
    const money = await moneyLine(db, booking);
    if (inviteeEmail) {
      const listed = Boolean(booking.createdById) && (await madeFromList(db, booking.id));
      // The manage link: only its hash is kept. A retry makes the SAME one (same email key: sent once). An approved request
      // keeps the link its client has already (gone when staff corrected the address: that link went to somebody else).
      const requested = await requestToken(booking.id);
      const kept = booking.manageTokenHash === requested.hash ? requested : booking.payAskedAt ? await keptLink(booking) : null;
      const {token, hash} = kept ?? (await confirmationManageToken(booking.id, booking.version));
      const {count} = await db.booking.updateMany({
        // Still this address: staff may correct it while this runs, and the right one then gets its own link.
        where: {id: booking.id, status: 'CONFIRMED', confirmationSentAt: null, email: booking.email},
        data: {manageTokenHash: hash},
      });
      if (!count) return;
      const guests = await guestLines(db, loaded);
      const sent = await trySend(
        {
          to: inviteeEmail,
          contact,
          language,
          subject: t('mail.confirmed.subject', {title: loaded.title}),
          // Fixed by the booking and its version: a retry is the same email, sent once.
          key: `booking-${booking.id}-confirmed-v${booking.version}`,
          text: [
            hiLine(loaded, inviteeName),
            '',
            t('mail.confirmed'),
            ...(listed ? [t('mail.confirmed.list')] : []),
            t('mail.what', {title: loaded.title, count: minutesOf(booking)}),
            t('mail.when', {when}),
            ...withLine(loaded),
            whereLine(where, {platform, join: siteLink(joinPath(token)), recorded: isRecorded(loaded)}, false, undefined, own),
            ...(money ? [money(t)] : []),
            '',
            changeLine(loaded),
            ...guests,
          ].join('\n'),
          links: [...calendarLinks(loaded, token), ...(await newsLinks(loaded))],
          path: managePath(token),
          button: bookingButton(loaded),
        },
        `confirmation ${booking.id}`
      );
      // Not sent (email not set up yet): the cleanup queues the booking again, with a new link.
      if (!sent) return;
    }
    const {count: marked} = await db.booking.updateMany({
      where: {id: booking.id, confirmationSentAt: null, email: booking.email},
      data: {confirmationSentAt: new Date(), lastNotice: `confirmed:${startMs}`},
    });
    // The address was corrected while this one was going out: the next run confirms to the right one.
    if (!marked) return;
    // Sent again to a corrected address: the hosts heard of this booking before. Only what changed since is news.
    const told = /^(?:confirmed|rescheduled):(\d+)$/.exec(booking.lastNotice ?? '');
    if (told) {
      const news = [
        ...(Number(told[1]) === startMs
          ? handedOver && hosts[0]
            ? [handedToYou(loaded, hostWhen)]
            : booking.placeChanged > 1
              ? placeNotices(loaded, hostWhen)
              : []
          : movedNotices(loaded, hostWhen)),
        ...(handedOver && previousHost ? [handedAway(loaded, previousHost)] : []),
      ];
      await Promise.all(news.map(notice => bestEffort(notice, `host notice ${booking.id}`)));
      if (handedOver || booking.placeChanged) await settleChanges(db, booking);
      return;
    }
    // Each host's lead notice (every host of a collective booking): best effort (the invitee's email is what must go out).
    await Promise.all(
      hosts.map((host, i) =>
        host.wants('booked') && bestEffort(
          {
            to: host.email,
            subject: `New booking: ${a.title}`,
            key: hostKey(`booking-${booking.id}-new-host`, i, host.id),
            text: [
              booking.createdById ? `${a.title} (${minutesOf(booking)} minutes) was booked for ${inviteeName} by your team.` : `${inviteeName} booked ${a.title} (${minutesOf(booking)} minutes).`,
              `When: ${hostWhen}`,
              whereLine(where, {platform}, true),
              ...(money ? [money(english, true)] : []),
              '',
              'See it in your dashboard.',
            ].join('\n'),
            links: hostLinks(loaded, host),
            path: bookingPath(booking.id),
          },
          `host notice ${booking.id}`
        )
      )
    );
    // Handed over, or given another place, before anyone heard of it: the emails above say what it is now.
    if (handedOver || booking.placeChanged) await settleChanges(db, booking);
    return;
  }

  let kind: Exclude<NoticeKind, 'confirmed'>;
  const notices: Notice[] = [];
  if (booking.status === 'CONFIRMED') {
    // They were told they missed it, and staff put that right.
    if (booking.lastNotice === `no-show:${startMs}`) {
      await sendNoShowUndone(db, loaded, when);
      return;
    }
    // Moved since the invitee was last told (a change the drain hasn't finished, to another start).
    if (booking.effectsVersion >= booking.version) return;
    if (booking.lastNotice === `confirmed:${startMs}` || booking.lastNotice === `rescheduled:${startMs}`) {
      if (handedOver) await sendHandover(db, loaded, {when, hostWhen});
      else if (booking.placeChanged) await sendPlaceChanged(db, loaded, {when, hostWhen});
      return;
    }
    kind = 'rescheduled';
  } else if (booking.status === 'CANCELLED' && booking.cancelReason === 'paid_slot_taken') {
    // Paid after the hold ran out and the time was gone: money arrived, so the invitee and the hosts are
    // told whatever `notifyCancelled` says (orders-and-stock.md: never ignore money that arrived).
    await sendRefundOwed(db, loaded, {when, hostWhen, startMs});
    return;
  } else if (booking.status === 'CANCELLED') {
    // An unpaid hold that ran out, or was walked away from, was never confirmed to anyone: no email.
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
  // A no-show can be undone and marked again: that is a new email, not the first one sent twice.
  const keyBase = `booking-${booking.id}-${kind}-${startMs}${kind === 'no-show' ? `-v${booking.version}` : ''}`;
  // Guests are never emailed (`email.md`): the invitee tells them; their calendar files follow the booking.
  const tellGuests = booking.guests.length ? ['', own('mail.tellGuestsFile')] : [];
  if (kind === 'cancelled') {
    // The reason typed when cancelling: the hosts read it, and the invitee when a host cancelled. Those
    // emails are templates: the text holds only tags, and the platform fills in and escapes every value.
    const reason = booking.cancelNote?.trim() || null;
    const byHost = booking.cancelReason === 'host';
    // Paid for: the client is told their money comes back, the hosts that somebody must send it.
    const refund = booking.needsRefund ? [t('mail.refund')] : (await slotIsBack(db, booking)) ? [t('mail.slotBack')] : [];
    const refundOwed = booking.needsRefund ? ['', `It was paid for, so a refund is owed. ${REFUND_HOW} Then mark it as refunded in your dashboard.`] : [];
    // `notifyCancelled`, or what staff chose, is about the client: the hosts always hear that a time is free again.
    if (inviteeEmail && tellsOfCancel(booking)) {
      notices.push(
        reason && byHost
          ? {
              to: inviteeEmail,
              contact,
              language,
              subject: t('mail.cancelled.subject', {title: '{{event}}'}),
              key: `${keyBase}-invitee`,
              text: [
                hiLine(loaded, '{{invitee_name}}'),
                '',
                own('mail.cancelledByHost', {title: '{{event}}', when: '{{when}}'}),
                t('mail.reason', {reason: '{{reason}}'}),
                ...refund,
                t('mail.fileCancels'),
                ...tellGuests,
                ...anotherTime(a, t),
              ].join('\n'),
              ...bookAgain(a, t),
              template: {ref: 'booking-cancelled', variables: {invitee_name: inviteeName, event: loaded.title, when, reason}},
            }
          : {
              to: inviteeEmail,
              contact,
              language,
              subject: t('mail.cancelled.subject', {title: loaded.title}),
              key: `${keyBase}-invitee`,
              text: [
                hiLine(loaded, inviteeName),
                '',
                t('mail.cancelled', {title: loaded.title, when}),
                ...refund,
                t('mail.fileCancels'),
                ...tellGuests,
                ...anotherTime(a, t),
              ].join('\n'),
              ...bookAgain(a, t),
            }
      );
    }
    // Handed over just before: the host who had it hasn't heard, and still expects it.
    for (const [i, host] of [...hosts, ...(previousHost ? [previousHost] : [])].entries()) {
      // A refund that is owed is told whatever they chose.
      if (!booking.needsRefund && !host.wants('cancelled')) continue;
      notices.push({
        to: host.email,
        key: hostKey(`${keyBase}-host`, i, host.id),
        subject: 'Cancelled: {{event}}',
        text: [
          byHost ? "{{invitee_name}}'s booking for {{event}} on {{when}} is cancelled." : '{{invitee_name}} cancelled their booking for {{event}} on {{when}}.',
          ...(reason ? ['', 'Reason: {{reason}}'] : []),
          ...refundOwed,
        ].join('\n'),
        // The host who had it can't open it any more: the list.
        path: i < hosts.length ? bookingPath(booking.id) : '/dashboard/bookings',
        template: {ref: 'booking-cancelled-host', variables: {invitee_name: inviteeName, event: a.title, when: hostWhen, ...(reason ? {reason} : {})}},
      });
    }
  } else if (kind === 'rescheduled') {
    if (inviteeEmail) {
      const link = await laterLink(loaded);
      notices.push({
        to: inviteeEmail,
        contact,
        language,
        subject: t('mail.moved.subject', {title: loaded.title}),
        key: `${keyBase}-invitee`,
        text: [
          hiLine(loaded, inviteeName),
          '',
          t('mail.moved', {title: loaded.title, when}),
          ...(handedOver && hosts[0] && hostNameFor(hosts[0].name) ? [own('mail.hostNow', {name: hosts[0].name})] : withLine(loaded)),
          whereLine(where, {platform, join: link?.join, recorded: isRecorded(loaded)}, false, undefined, own),
          '',
          ...(link ? [t('mail.fileMoved'), changeLine(loaded)] : [t(a.allowMove ? 'mail.fileMovedChange' : 'mail.fileMoved')]),
          ...tellGuests,
        ].join('\n'),
        links: calendarLinks(loaded, link?.token ?? null),
        path: link?.path,
        button: bookingButton(loaded),
      });
    }
    notices.push(...movedNotices(loaded, hostWhen));
    if (handedOver && previousHost) notices.push(handedAway(loaded, previousHost));
  } else {
    notices.push({
      to: inviteeEmail!,
      contact,
      language,
      subject: t('mail.missed.subject', {title: loaded.title}),
      key: `${keyBase}-invitee`,
      text: [hiLine(loaded, inviteeName), '', t('mail.missed', {title: loaded.title, when}), ...(a.oneOff ? [] : ['', t('mail.missed.again')])].join('\n'),
      ...bookAgain(a, t),
    });
  }
  if (!notices.length) return;
  // The invitee's first: marked only once it went.
  if (await trySend(notices[0]!, `${kind} notice ${booking.id}`)) {
    await db.booking.update({where: {id: booking.id}, data: {lastNotice: mark}, select: {id: true}});
  }
  // The rest side by side (a booking's few guests and hosts), each best effort.
  await Promise.all(notices.slice(1).map(notice => bestEffort(notice, `${kind} notice ${booking.id}`)));
  if (kind === 'rescheduled' && (handedOver || booking.placeChanged)) await settleChanges(db, booking);
}

/* ------------------------------ requests ------------------------------ */

/** The manage link of a request: the same from "Request sent" to the confirmation, so the first email keeps working. */
export const requestToken = (bookingId: number) => signedToken(`${bookingId}:request`);

/** How a request ended without a booking. */
type RequestEnd = 'declined' | 'withdrawn' | 'not_answered';
/** A request that never became a booking. */
export const isRequestEnd = (reason: string | null): reason is RequestEnd => reason === 'declined' || reason === 'withdrawn' || reason === 'not_answered';
/** Never confirmed: a request that ended, or a time nobody paid for. Its client isn't told the host's number, link or hidden address. */
export const neverBooked = (b: {status: string; cancelReason: string | null}): boolean =>
  b.status === 'PENDING_PAYMENT' || b.status === 'PENDING_APPROVAL' || (b.status === 'CANCELLED' && (isRequestEnd(b.cancelReason) || b.cancelReason === 'payment_timeout' || b.cancelReason === 'payment_failed' || b.cancelReason === 'paid_slot_taken'));

/** `When: …`, or the several times the client offered, one a line. */
const timesLines = (booking: Loaded['booking'], timeZone: string, offered: string, language?: ClientLanguage): string[] => {
  const say = (at: Date) => formatWhen(at, timeZone, language && whenTag(language));
  return booking.offers.length > 1 ? [offered, ...booking.offers.map(o => `- ${say(o.startsAt)}`)] : [(language?.t ?? english)('mail.when', {when: say(booking.startsAt)})];
};

/** A request came in: the client hears it isn't booked yet (with their link), the hosts that they have to answer. Once. */
async function sendRequestSent(db: PrismaClient, loaded: Loaded, at: {when: string; hostWhen: string}): Promise<void> {
  const {booking, inviteeEmail, inviteeName, hosts, contact, handedOver, language} = loaded;
  const {t, own} = language;
  const a = booking.appointment;
  const told = booking.lastNotice?.startsWith('requested:') ?? false;
  if (!told) {
    if (inviteeEmail) {
      const {token, hash} = await requestToken(booking.id);
      const {count} = await db.booking.updateMany({where: {id: booking.id, status: 'PENDING_APPROVAL'}, data: {manageTokenHash: hash}});
      if (!count) return;
      await trySend(
        {
          to: inviteeEmail,
          contact,
          language,
          subject: t('mail.requested.subject', {title: loaded.title}),
          key: `booking-${booking.id}-requested-invitee`,
          text: [
            hiLine(loaded, inviteeName),
            '',
            own('mail.requested'),
            ...(paysAfterYes(booking) ? [t('mail.requestedPay')] : []),
            t('mail.what', {title: loaded.title, count: minutesOf(booking)}),
            ...timesLines(booking, booking.timezone, t('mail.offered'), language),
            ...withLine(loaded),
            '',
            t('mail.takeBack'),
          ].join('\n'),
          path: managePath(token),
          button: t('mail.open.request'),
        },
        `request ${booking.id}`
      );
    }
    const {count} = await db.booking.updateMany({where: {id: booking.id, status: 'PENDING_APPROVAL'}, data: {lastNotice: `requested:${booking.startsAt.getTime()}`}});
    // Answered or taken back while that went out: the hosts have nothing left to answer.
    if (!count) return;
  }
  // The service changed hands meanwhile: its new host has to answer now.
  if (told && !handedOver) return;
  const answerBy = booking.holdExpiresAt ? formatWhen(booking.holdExpiresAt, a.timezone) : null;
  await Promise.all(
    hosts.map(host =>
      host.wants('request') && bestEffort(
        {
          to: host.email,
          subject: `New request: ${a.title}`,
          key: `booking-${booking.id}-requested-h${host.id}`,
          text: [
            `${inviteeName} asks for ${a.title} (${minutesOf(booking)} minutes).`,
            ...timesLines(booking, a.timezone, 'Times they offered:'),
            whereLine(locationOf(booking), {platform: meetsOnPlatform(loaded)}, true),
            '',
            `Approve or decline it in your dashboard.${answerBy ? ` Without an answer it is refused by itself on ${answerBy}.` : ''}`,
          ].join('\n'),
          path: bookingPath(booking.id),
        },
        `request ${booking.id}`
      )
    )
  );
  if (handedOver) await settleChanges(db, booking);
}

/**
 * Requests that will soon be refused by themselves: their hosts are reminded once, a day before that, or halfway when
 * there is less time than two days. Not for one with under two hours to answer: its first email is that fresh.
 */
async function remindOfRequests(db: PrismaClient, now: Date): Promise<void> {
  const due = Prisma.sql`"status" = 'PENDING_APPROVAL' AND "request_reminded_at" IS NULL AND "erased_at" IS NULL AND "hold_expires_at" > ${now}
    AND "hold_expires_at" - "created_at" >= interval '2 hours'
    AND "hold_expires_at" - LEAST(interval '24 hours', ("hold_expires_at" - "created_at") / 2) <= ${now}`;
  // Marked first: two runs at once never send two, and one that fails isn't tried again.
  const rows = await db.$queryRaw<{id: number}[]>`
    UPDATE "bookings" SET "request_reminded_at" = ${now}
    WHERE "id" IN (SELECT "id" FROM "bookings" WHERE ${due} ORDER BY "hold_expires_at" LIMIT 50 FOR UPDATE SKIP LOCKED) AND ${due}
    RETURNING "id"`;
  for (const {id} of rows) {
    const loaded = await loadForEmail(db, id);
    if (!loaded || loaded.booking.status !== 'PENDING_APPROVAL' || !loaded.booking.holdExpiresAt) continue;
    const {booking, inviteeName, hosts} = loaded;
    const a = booking.appointment;
    await Promise.all(
      hosts.map(
        host =>
          host.wants('request') &&
          bestEffort(
            {
              to: host.email,
              subject: `Still waiting for your answer: ${a.title}`,
              key: `booking-${id}-request-reminder-h${host.id}`,
              text: [
                `${inviteeName} asked for ${a.title} (${minutesOf(booking)} minutes) and has no answer yet.`,
                ...timesLines(booking, a.timezone, 'Times they offered:'),
                '',
                `Without an answer it is refused by itself on ${formatWhen(booking.holdExpiresAt!, a.timezone)}.`,
              ].join('\n'),
              path: bookingPath(booking.id),
            },
            `request reminder ${id}`
          )
      )
    );
  }
}

/** What a client with an approved booking reads: that it is still to be paid, by when, and what it costs (when that can be read). */
async function payNotice(db: PrismaClient, loaded: Loaded, token: string, reminder: boolean): Promise<Pick<Notice, 'subject' | 'text' | 'path' | 'button' | 'contact' | 'language'>> {
  const {booking, inviteeName, contact, language} = loaded;
  const {t, own} = language;
  const due = booking.priceKey ? await dueOf(db, baseUrl(), booking.priceKey) : null;
  return {
    contact,
    language,
    subject: t(reminder ? 'mail.payRemind.subject' : 'mail.toPay.subject', {title: loaded.title}),
    text: [
      hiLine(loaded, inviteeName),
      '',
      own(reminder ? 'mail.payRemind' : 'mail.toPay'),
      t('mail.payBy', {when: formatWhen(booking.holdExpiresAt!, booking.timezone, whenTag(language))}),
      '',
      t('mail.what', {title: loaded.title, count: minutesOf(booking)}),
      t('mail.when', {when: formatWhen(booking.startsAt, booking.timezone, whenTag(language))}),
      ...withLine(loaded),
      ...(due ? [t('mail.payPrice', {amount: formatMoney(due.minor, due.currency, t.tag)})] : []),
      '',
      t('mail.takeBack'),
    ].join('\n'),
    path: managePath(token),
    button: t('mail.open.pay'),
  };
}

/** Still theirs to pay: asked again of the row itself before each email about it. */
const stillToPay = (id: number) => ({id, status: 'PENDING_PAYMENT', payAskedAt: {not: null}, holdExpiresAt: {gt: new Date()}});

/**
 * Approved bookings whose time to pay is running out: their client is reminded once, a day before it ends, or halfway when they
 * have less than two days. Not when they had under an hour: that email is fresh enough. Asked to pay again (more time, another
 * address), they are reminded of that one.
 */
async function remindToPay(db: PrismaClient, now: Date): Promise<void> {
  const due = Prisma.sql`"status" = 'PENDING_PAYMENT' AND "pay_asked_at" IS NOT NULL AND "pay_reminded_at" IS NULL AND "erased_at" IS NULL AND "hold_expires_at" > ${now}
    AND "last_notice" LIKE 'pay:%' AND "hold_expires_at" - "pay_asked_at" >= interval '1 hour'
    AND "hold_expires_at" - LEAST(interval '24 hours', ("hold_expires_at" - "pay_asked_at") / 2) <= ${now}`;
  // Marked first, as the hosts' reminder.
  const rows = await db.$queryRaw<{id: number}[]>`
    UPDATE "bookings" SET "pay_reminded_at" = ${now}
    WHERE "id" IN (SELECT "id" FROM "bookings" WHERE ${due} ORDER BY "hold_expires_at" LIMIT 50 FOR UPDATE SKIP LOCKED) AND ${due}
    RETURNING "id"`;
  for (const {id} of rows) {
    const loaded = await loadForEmail(db, id);
    if (!loaded?.inviteeEmail || !toBePaid(loaded.booking) || !loaded.booking.holdExpiresAt) continue;
    const token = await manageLinkToken(db, loaded.booking);
    if (!token) continue;
    await bestEffort({to: loaded.inviteeEmail, key: `booking-${id}-pay-reminder-v${loaded.booking.version}`, ...(await payNotice(db, loaded, token, true))}, `pay reminder ${id}`);
  }
}

/** The host said yes and it is to be paid online: the client gets the link to pay (their manage link), once for each time they are asked. */
async function sendPayRequest(db: PrismaClient, loaded: Loaded): Promise<void> {
  const {booking, inviteeEmail} = loaded;
  const mark = `pay:${booking.startsAt.getTime()}`;
  if (booking.lastNotice === mark || !booking.holdExpiresAt || booking.holdExpiresAt <= new Date()) return;
  // The same link as in "Request sent". A new one when there is none: that email never went, or it went to a wrong address.
  const {token, hash} = (await keptLink(booking)) ?? (await confirmationManageToken(booking.id, booking.version));
  // Still this address and this deadline: changed meanwhile, the next run tells the right one.
  const still = {...stillToPay(booking.id), email: booking.email, version: booking.version};
  const {count} = await db.booking.updateMany({where: still, data: {manageTokenHash: hash}});
  if (!count) return;
  if (inviteeEmail) await trySend({to: inviteeEmail, key: `booking-${booking.id}-pay-v${booking.version}`, ...(await payNotice(db, loaded, token, false))}, `pay request ${booking.id}`);
  await db.booking.updateMany({where: still, data: {lastNotice: mark}});
}

/** Approved, and never paid: its time is free again. The client is told, and the hosts who hear of requests. Once. */
async function sendNotPaid(db: PrismaClient, loaded: Loaded, at: {when: string; hostWhen: string}): Promise<void> {
  const {booking, inviteeEmail, inviteeName, hosts, contact, language} = loaded;
  const {t, own} = language;
  const a = booking.appointment;
  const mark = `not_paid:${booking.startsAt.getTime()}`;
  if (booking.lastNotice === mark) return;
  if (inviteeEmail) {
    await trySend(
      {
        to: inviteeEmail,
        contact,
        language,
        subject: t('mail.notBooked.subject', {title: loaded.title}),
        key: `booking-${booking.id}-not-paid-invitee`,
        text: [hiLine(loaded, inviteeName), '', own('mail.notPaid', {title: loaded.title, when: at.when}), '', t(a.oneOff ? 'mail.notBooked' : 'mail.notBookedAgain')].join('\n'),
        ...bookAgain(a, t),
      },
      `not paid ${booking.id}`
    );
  }
  const {count} = await db.booking.updateMany({where: {id: booking.id, status: 'CANCELLED'}, data: {lastNotice: mark}});
  if (!count) return;
  await Promise.all(
    hosts.map(
      host =>
        host.wants('request') &&
        bestEffort(
          {
            to: host.email,
            subject: `Not paid in time: ${a.title}`,
            key: `booking-${booking.id}-not-paid-h${host.id}`,
            text: `You approved ${inviteeName}'s request for ${a.title} on ${at.hostWhen}, but they didn't pay in time. The time is free again.${inviteeEmail ? ' They were told.' : ''}`,
            path: bookingPath(booking.id),
          },
          `not paid ${booking.id}`
        )
    )
  );
}

/** A request that didn't become a booking: whoever didn't do it is told, once. */
async function sendRequestEnded(db: PrismaClient, loaded: Loaded, end: RequestEnd, at: {when: string; hostWhen: string}): Promise<void> {
  const {booking, inviteeEmail, inviteeName, hosts, contact, language} = loaded;
  const {t, own} = language;
  const a = booking.appointment;
  const startMs = booking.startsAt.getTime();
  const mark = `${end}:${startMs}`;
  if (booking.lastNotice === mark) return;
  /** The hosts heard of it (one taken back at once may never have reached them). */
  const hostsKnow = /^(requested|pay):/.test(booking.lastNotice ?? '');
  const keyBase = `booking-${booking.id}-${end}`;
  const many = booking.offers.length > 1;
  if (inviteeEmail && end !== 'withdrawn' && !cancelledQuietly(booking)) {
    const reason = end === 'declined' ? booking.cancelNote?.trim() || null : null;
    // A template: what the host typed, and the names, are values the platform fills in and escapes.
    await trySend(
      {
        to: inviteeEmail,
        contact,
        language,
        subject: t('mail.notBooked.subject', {title: '{{event}}'}),
        key: `${keyBase}-invitee`,
        text: [
          hiLine(loaded, '{{invitee_name}}'),
          '',
          many
            ? own(end === 'declined' ? 'mail.declinedMany' : 'mail.unansweredMany', {title: '{{event}}'})
            : own(end === 'declined' ? 'mail.declined' : 'mail.unanswered', {title: '{{event}}', when: '{{when}}'}),
          ...(reason ? [t('mail.reason', {reason: '{{reason}}'})] : []),
          '',
          t(a.oneOff ? 'mail.notBooked' : 'mail.notBookedAgain'),
        ].join('\n'),
        ...bookAgain(a, t),
        template: {ref: `booking-${end}${reason ? '-reason' : ''}`, variables: {invitee_name: inviteeName, event: loaded.title, ...(many ? {} : {when: at.when}), ...(reason ? {reason} : {})}},
      },
      `${end} notice ${booking.id}`
    );
  }
  await db.booking.updateMany({where: {id: booking.id, status: 'CANCELLED'}, data: {lastNotice: mark}});
  if (end === 'declined' || !hostsKnow) return;
  await Promise.all(
    hosts.map(host =>
      host.wants('request') && bestEffort(
        {
          to: host.email,
          subject: end === 'withdrawn' ? `Request taken back: ${a.title}` : `Request not answered: ${a.title}`,
          key: `${keyBase}-h${host.id}`,
          text:
            end === 'withdrawn'
              ? `${inviteeName} took back their request for ${a.title}${many ? '' : ` on ${at.hostWhen}`}. You don't need to do anything.`
              : `Nobody answered ${inviteeName}'s request for ${a.title}${many ? '' : ` on ${at.hostWhen}`} in time, so it was refused by itself. They were told.`,
          path: bookingPath(booking.id),
        },
        `${end} notice ${booking.id}`
      )
    )
  );
}

/** The emails about a change of host are keyed by the booking's version: each change is told once. */
const handoverKey = (b: Loaded['booking'], who: string) => `booking-${b.id}-handover-v${b.version}-${who}`;

/** To each host: the booking is at another time (one who takes it over at the same time hears that instead). */
function movedNotices(loaded: Loaded, hostWhen: string): Notice[] {
  const {booking, inviteeName, hosts, handedOver} = loaded;
  const a = booking.appointment;
  const text = `${a.title} with ${inviteeName} is now on ${hostWhen}.\n${whereLine(locationOf(booking), {platform: meetsOnPlatform(loaded)}, true)}`;
  return hosts.flatMap((host, i) =>
    handedOver && i === 0
      ? handedToYou(loaded, hostWhen)
      : !host.wants('moved')
      ? []
      : {to: host.email, key: hostKey(`booking-${booking.id}-rescheduled-${booking.startsAt.getTime()}-host`, i, host.id), subject: `Rescheduled: ${a.title}`, text, links: hostLinks(loaded, host, 'Add the new time to Google Calendar'), path: bookingPath(booking.id)}
  );
}

/** To the host who takes a booking over. */
function handedToYou(loaded: Loaded, hostWhen: string): Notice {
  const {booking, inviteeName, hosts, previousHost} = loaded;
  const a = booking.appointment;
  return {
    to: hosts[0]!.email,
    subject: `Now yours: ${a.title}`,
    key: handoverKey(booking, 'host'),
    text: [
      `${a.title} (${minutesOf(booking)} minutes) with ${inviteeName} is now yours${previousHost && hostNameFor(previousHost.name) ? `. It was with ${previousHost.name}` : ''}.`,
      `When: ${hostWhen}`,
      whereLine(locationOf(booking), {platform: meetsOnPlatform(loaded)}, true),
      '',
      'See it in your dashboard.',
    ].join('\n'),
    links: hostLinks(loaded, hosts[0]!),
    path: bookingPath(booking.id),
  };
}

/** To the host who had it: it is off their calendar. */
function handedAway(loaded: Loaded, previous: NonNullable<Loaded['previousHost']>): Notice {
  const {booking, inviteeName, hosts} = loaded;
  const a = booking.appointment;
  return {
    to: previous.email,
    subject: `No longer yours: ${a.title}`,
    key: handoverKey(booking, 'previous'),
    text: `${a.title} with ${inviteeName} is now with ${hostNameFor(hosts[0]?.name) ?? 'another host'}. You don't need to do anything.`,
    // It isn't theirs to open any more: the list.
    path: '/dashboard/bookings',
  };
}

/** Handed to another host at the same time: the invitee first (it is tried again when busy), then both hosts. */
async function sendHandover(db: PrismaClient, loaded: Loaded, at: {when: string; hostWhen: string}): Promise<void> {
  const {booking, inviteeEmail, inviteeName, hosts, previousHost, language} = loaded;
  const {t, own} = language;
  const a = booking.appointment;
  const host = hosts[0];
  const change = changeKind(a, booking.startsAt);
  if (inviteeEmail && host) {
    const link = await laterLink(loaded);
    await trySend(
      {
        to: inviteeEmail,
        contact: loaded.contact,
        language,
        subject: own('mail.handover.subject', {title: loaded.title}),
        key: handoverKey(booking, 'invitee'),
        text: [
          hiLine(loaded, inviteeName),
          '',
          t('mail.handover', {title: loaded.title, when: at.when, name: hostNameFor(host.name) ?? own('mail.anotherHost')}),
          whereLine(locationOf(booking), {platform: meetsOnPlatform(loaded), join: link?.join, recorded: isRecorded(loaded)}, false, undefined, own),
          ...(link ? ['', changeLine(loaded)] : change ? ['', t(`mail.toChange.${change}`)] : []),
        ].join('\n'),
        path: link?.path,
        button: bookingButton(loaded),
      },
      `handover notice ${booking.id}`
    );
  }
  const told = [...(host ? [handedToYou(loaded, at.hostWhen)] : []), ...(previousHost ? [handedAway(loaded, previousHost)] : [])];
  await Promise.all(told.map(notice => bestEffort(notice, `handover notice ${booking.id}`)));
  await settleChanges(db, booking);
}

/** Everyone was told of the change of host or place; one made meanwhile (a newer version) keeps its own. */
async function settleChanges(db: PrismaClient, booking: Loaded['booking']): Promise<void> {
  await db.booking.updateMany({where: {id: booking.id, version: booking.version}, data: {handedFromHostId: null, placeChanged: 0}});
}

/** Under a confirmation: what its link lets them change, and until when. Never a promise the service doesn't keep. `startsAt`: of a set, its last one. */
export const changeLine = (loaded: Loaded, startsAt = loaded.booking.startsAt): string => {
  const a = loaded.booking.appointment;
  const {t, own} = loaded.language;
  const what = changeKind(a, startsAt);
  return what ? t(`mail.change.${what}`, {window: changeWindowText(a.cancelCutoffMin ?? BOOKING_LIMITS.changeCutoffMin, t)}) : own('mail.change.host');
};

/** The button of an email that opens the booking: what can be done there. `startsAt`: of a set, its last one. */
export const bookingButton = ({booking, language: {t}}: Pick<Loaded, 'booking' | 'language'>, startsAt = booking.startsAt): string =>
  t(changeKind(booking.appointment, startsAt) === 'both' ? 'mail.open.change' : 'mail.open.booking');

/** Back to the service's page, and the line that says so: not after a one-off meeting, whose page is only its link's. */
export const bookAgain = (a: {oneOff: boolean; slug: string}, t: ClientLanguage['t']): {path?: string; button?: string} => (a.oneOff ? {} : {path: `/book/${a.slug}/`, button: t('manage.bookAgain')});
export const anotherTime = (a: {oneOff: boolean}, t: ClientLanguage['t']): string[] => (a.oneOff ? [] : ['', t('mail.again')]);

/** Which of the texts about a changed place it takes. */
const placeKind = (location: StoredLocation) => (location.kind === 'IN_PERSON' ? 'address' : location.kind === 'PHONE_HOST' ? 'number' : 'link');
/** What a changed place is called in a host's email. */
const placeWord = (location: StoredLocation) => (location.kind === 'IN_PERSON' ? 'address' : location.kind === 'PHONE_HOST' ? 'number to call' : 'joining link');

/** To each host: the booking has another address, number or link. */
function placeNotices(loaded: Loaded, hostWhen: string): Notice[] {
  const {booking, inviteeName, hosts} = loaded;
  const a = booking.appointment;
  const where = locationOf(booking);
  return hosts.map(host => ({
    to: host.email,
    key: `booking-${booking.id}-place-v${booking.version}-h${host.id}`,
    subject: `New ${placeWord(where)}: ${a.title}`,
    text: [`${a.title} with ${inviteeName} on ${hostWhen} has a new ${placeWord(where)}. The time is the same.`, whereLine(where, {platform: meetsOnPlatform(loaded)}, true)].join('\n'),
    path: bookingPath(booking.id),
  }));
}

/** Another address, number or link at the same time: the client first (it is tried again when busy), then the hosts. */
async function sendPlaceChanged(db: PrismaClient, loaded: Loaded, at: {when: string; hostWhen: string}): Promise<void> {
  const {booking, inviteeEmail, inviteeName, language} = loaded;
  const {t, own} = language;
  const a = booking.appointment;
  const where = locationOf(booking);
  const kind = placeKind(where);
  const change = changeKind(a, booking.startsAt);
  if (inviteeEmail) {
    const link = await laterLink(loaded);
    await trySend(
      {
        to: inviteeEmail,
        contact: loaded.contact,
        language,
        subject: t(`mail.${kind}.subject`, {title: loaded.title}),
        key: `booking-${booking.id}-place-v${booking.version}-invitee`,
        text: [
          hiLine(loaded, inviteeName),
          '',
          t(`mail.${kind}`, {title: loaded.title, when: at.when}),
          whereLine(where, {platform: meetsOnPlatform(loaded), join: link?.join, recorded: isRecorded(loaded)}, false, undefined, own),
          '',
          ...(link ? [t('mail.filePlace'), changeLine(loaded)] : [t(change ? `mail.filePlace.${change}` : 'mail.filePlace')]),
          ...(booking.guests.length ? ['', own('mail.tellGuests')] : []),
        ].join('\n'),
        path: link?.path,
        button: bookingButton(loaded),
      },
      `place notice ${booking.id}`
    );
  }
  // Changed on the service for all its bookings (1): the hosts are not sent an email for each.
  if (booking.placeChanged > 1) await Promise.all(placeNotices(loaded, at.hostWhen).map(notice => bestEffort(notice, `place notice ${booking.id}`)));
  await settleChanges(db, booking);
}

/** The client was told they missed it, and that was a mistake. Once: it marks the booking as confirmed again. */
async function sendNoShowUndone(db: PrismaClient, loaded: Loaded, when: string): Promise<void> {
  const {booking, inviteeEmail, inviteeName, language} = loaded;
  const {t} = language;
  const a = booking.appointment;
  if (inviteeEmail) {
    await trySend(
      {
        to: inviteeEmail,
        contact: loaded.contact,
        language,
        subject: t('mail.mistake.subject', {title: loaded.title}),
        key: `booking-${booking.id}-attended-v${booking.version}`,
        text: [hiLine(loaded, inviteeName), '', t('mail.mistake', {title: loaded.title, when})].join('\n'),
      },
      `no-show correction ${booking.id}`
    );
  }
  await db.booking.updateMany({where: {id: booking.id, status: 'CONFIRMED'}, data: {lastNotice: `confirmed:${booking.startsAt.getTime()}`}});
}

/**
 * A host (or staff) writes to the client of one booking. They never see the address: a reply goes to the business's
 * contact address, when there is one. What they wrote is a value the platform fills in and escapes, and is not kept.
 */
export async function sendClientMessage(db: PrismaClient, bookingId: number, from: string | null | undefined, message: string): Promise<'sent' | 'no_email' | 'not_sent'> {
  const loaded = await loadForEmail(db, bookingId);
  if (!loaded?.inviteeEmail) return 'no_email';
  const {booking, contact, language} = loaded;
  const {t, own} = language;
  try {
    await sendNotice({
      to: loaded.inviteeEmail,
      contact,
      language,
      subject: t('mail.about.subject', {title: '{{event}}'}),
      // Pressed twice in a minute: one email.
      key: `booking-${booking.id}-message-${(await sha256Hex(message)).slice(0, 16)}-${Math.floor(Date.now() / 60_000)}`,
      text: [hiLine(loaded, '{{invitee_name}}'), t('mail.wrote', {name: '{{host}}', title: '{{event}}', when: '{{when}}'}), '{{message}}', ...(replyOf(contact) ? [t('mail.reply')] : [])].join('\n\n'),
      template: {
        ref: 'booking-message',
        variables: {
          invitee_name: loaded.inviteeName,
          host: hostNameFor(from) ?? own('mail.yourHost'),
          event: loaded.title,
          when: formatWhen(booking.startsAt, booking.timezone, whenTag(language)),
          message,
        },
      },
    });
    return 'sent';
  } catch (error) {
    console.warn(`[bookings] message ${booking.id}: ${(error as Error).message}`);
    return 'not_sent';
  }
}

/**
 * Staff ask the client to choose a new time (`bookings.move_asked_at`): the booking stands until they do, and their own link
 * opens on the times. `message`: what staff typed, a value the platform fills in and escapes.
 */
export async function sendMoveAsk(db: PrismaClient, bookingId: number, from: string | null | undefined, message: string | null): Promise<'sent' | 'no_email' | 'not_sent'> {
  const [loaded, stored] = await Promise.all([loadForEmail(db, bookingId), db.booking.findUnique({where: {id: bookingId}, select: {manageTokenHash: true}})]);
  if (!loaded?.inviteeEmail) return 'no_email';
  const {booking, contact, language} = loaded;
  const {t, own} = language;
  const token = await manageLinkToken(db, {id: booking.id, version: booking.version, manageTokenHash: stored?.manageTokenHash ?? null});
  if (!token) return 'not_sent';
  try {
    await sendNotice({
      to: loaded.inviteeEmail,
      contact,
      language,
      subject: t('mail.askMove.subject', {title: '{{event}}'}),
      // Pressed twice in a minute: one email.
      key: `booking-${booking.id}-ask-move-${booking.startsAt.getTime()}-${(await sha256Hex(message ?? '')).slice(0, 16)}-${Math.floor(Date.now() / 60_000)}`,
      text: [
        hiLine(loaded, '{{invitee_name}}'),
        t('mail.askMove', {name: '{{host}}', title: '{{event}}', when: '{{when}}'}),
        ...(message ? ['{{message}}'] : []),
        t('mail.askMoveNote'),
      ].join('\n\n'),
      path: managePath(token),
      button: bookingButton(loaded),
      template: {
        ref: message ? 'booking-ask-move-message' : 'booking-ask-move',
        variables: {
          invitee_name: loaded.inviteeName,
          host: hostNameFor(from) ?? own('mail.yourHost'),
          event: loaded.title,
          when: formatWhen(booking.startsAt, booking.timezone, whenTag(language)),
          ...(message ? {message} : {}),
        },
      },
    });
    return 'sent';
  } catch (error) {
    console.warn(`[bookings] ask to move ${booking.id}: ${(error as Error).message}`);
    return 'not_sent';
  }
}

/**
 * A paid booking that couldn't be confirmed (`paid_slot_taken`, `needs_refund`): the invitee learns the
 * time was taken and that the payment will be refunded; each host learns a refund is owed. Once: the
 * invitee's email marks `refund:<start>`, and every email's key is fixed by the booking.
 */
async function sendRefundOwed(db: PrismaClient, loaded: Loaded, at: {when: string; hostWhen: string; startMs: number}): Promise<void> {
  const {booking, inviteeEmail, inviteeName, hosts, language} = loaded;
  const {t} = language;
  const a = booking.appointment;
  const mark = `refund:${at.startMs}`;
  if (booking.lastNotice === mark) return;
  // Paid once it had begun: nobody else took the time.
  const begun = at.startMs <= Date.now();
  const keyBase = `booking-${booking.id}-refund-owed${begun ? '-begun' : ''}`;
  if (inviteeEmail) {
    // Busy or today's limit throws (the outbox tries again); refused for good is logged and the hosts still hear.
    await trySend(
      {
        to: inviteeEmail,
        contact: loaded.contact,
        language,
        subject: t('mail.notBooked.subject', {title: loaded.title}),
        key: `${keyBase}-invitee`,
        text: [
          hiLine(loaded, inviteeName),
          '',
          t(begun ? 'mail.paidBegun' : 'mail.paidLate', {title: loaded.title, when: at.when}),
          t('mail.paidLateNote'),
          ...anotherTime(a, t),
        ].join('\n'),
        ...bookAgain(a, t),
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
            `${inviteeName} paid for ${a.title} on ${at.hostWhen} ${begun ? 'after it was due to start' : 'after their hold ran out, and the time was taken by then'}.`,
            `The booking is cancelled, and a refund is owed. ${REFUND_HOW}`,
          ].join('\n'),
          path: bookingPath(booking.id),
        },
        `refund notice ${booking.id}`
      )
    )
  );
}

/* ------------------------- the link, sent again ------------------------- */

/** The versions a booking's confirmation may have been sent at, newest first: more than any booking is changed. */
const LINK_TRIES = 30;

/** The link a booking's client has already, found again by its hash; null when there is none, or it can't be. */
export async function keptLink(booking: {id: number; version: number; manageTokenHash: string | null}): Promise<{token: string; hash: string} | null> {
  if (!booking.manageTokenHash) return null;
  const requested = await requestToken(booking.id);
  if (requested.hash === booking.manageTokenHash) return requested;
  for (let v = booking.version; v >= 1 && v > booking.version - LINK_TRIES; v--) {
    const made = await confirmationManageToken(booking.id, v);
    if (made.hash === booking.manageTokenHash) return made;
  }
  return null;
}

/** For a later email to the client (moved, another host or place): the link they have already. Null: the email points back to their confirmation. */
export async function laterLink({booking}: Pick<Loaded, 'booking'>): Promise<{token: string; path: string; join: string} | null> {
  const kept = await keptLink(booking);
  return kept && {token: kept.token, path: managePath(kept.token), join: siteLink(joinPath(kept.token))};
}

/**
 * The manage token of a confirmation that already went, so the link in it keeps working: only its hash is
 * stored, but it is made from the booking and the version it was confirmed at, so it is found again by trying
 * the versions. One that can't be found (the site's secret changed, a local run) is replaced: the new link
 * works, the old one stops. Null when the booking changed meanwhile.
 */
export async function manageLinkToken(db: PrismaClient, booking: {id: number; version: number; manageTokenHash: string | null}): Promise<string | null> {
  const kept = await keptLink(booking);
  if (kept) return kept.token;
  const {token, hash} = await confirmationManageToken(booking.id, booking.version);
  const {count} = await db.booking.updateMany({where: {id: booking.id, OR: [{status: 'CONFIRMED'}, stillToPay(booking.id)], manageTokenHash: booking.manageTokenHash}, data: {manageTokenHash: hash}});
  return count ? token : null;
}

/** Staff send a client their link again. The confirmation itself, when it never went. */
export async function resendLink(db: PrismaClient, bookingId: number): Promise<'sent' | 'queued' | 'no_email' | 'not_sent'> {
  const [loaded, stored] = await Promise.all([loadForEmail(db, bookingId), db.booking.findUnique({where: {id: bookingId}, select: {manageTokenHash: true}})]);
  if (!loaded?.inviteeEmail) return 'no_email';
  const {booking, inviteeName, language} = loaded;
  const {t, own} = language;
  const a = booking.appointment;
  // Approved, and to be paid: the link to pay.
  const unpaid = toBePaid(booking);
  if (unpaid ? !booking.lastNotice?.startsWith('pay:') : !booking.confirmationSentAt) {
    await enqueueEffects(db, [bookingId]);
    return 'queued';
  }
  const token = await manageLinkToken(db, {id: booking.id, version: booking.version, manageTokenHash: stored?.manageTokenHash ?? null});
  if (!token) return 'not_sent';
  try {
    if (unpaid) {
      await sendNotice({to: loaded.inviteeEmail, key: `booking-${booking.id}-pay-link-${Math.floor(Date.now() / 60_000)}`, ...(await payNotice(db, loaded, token, false))});
      return 'sent';
    }
    await sendNotice({
      to: loaded.inviteeEmail,
      contact: loaded.contact,
      language,
      subject: t('mail.again.subject', {title: loaded.title}),
      // Pressed twice in a minute: one email.
      key: `booking-${booking.id}-link-${Math.floor(Date.now() / 60_000)}`,
      text: [
        hiLine(loaded, inviteeName),
        '',
        t('mail.linkAgain'),
        t('mail.what', {title: loaded.title, count: minutesOf(booking)}),
        t('mail.when', {when: formatWhen(booking.startsAt, booking.timezone, whenTag(language))}),
        ...withLine(loaded),
        whereLine(locationOf(booking), {platform: meetsOnPlatform(loaded), join: siteLink(joinPath(token)), recorded: isRecorded(loaded)}, false, undefined, own),
        '',
        changeLine(loaded),
      ].join('\n'),
      links: calendarLinks(loaded, token),
      path: managePath(token),
      button: bookingButton(loaded),
    });
    return 'sent';
  } catch (error) {
    console.warn(`[bookings] link ${booking.id}: ${(error as Error).message}`);
    return 'not_sent';
  }
}

/**
 * A client asked for their links: ONE email to that address with each of its upcoming bookings (10 at most) and its last
 * visits with a recording to watch (5 at most, 90 days back), none when it has none.
 */
export async function sendMyLinks(db: PrismaClient, email: string): Promise<void> {
  const account = await db.user.findFirst({where: {email, status: 'active'}, select: {id: true}});
  const theirs = {OR: [{email}, ...(account ? [{userId: account.id, email: null}] : [])]};
  const select = {id: true, version: true, manageTokenHash: true, startsAt: true, timezone: true, locale: true, seriesId: true, appointment: {select: {title: true, texts: true}}} as const;
  const [rows, recorded, settings] = await Promise.all([
    db.booking.findMany({
      where: {
        AND: [
          {OR: [{status: 'CONFIRMED', endsAt: {gt: new Date()}, confirmationSentAt: {not: null}}, {status: 'PENDING_APPROVAL', holdExpiresAt: {gt: new Date()}, manageTokenHash: {not: null}}, {status: 'PENDING_PAYMENT', payAskedAt: {not: null}, holdExpiresAt: {gt: new Date()}, manageTokenHash: {not: null}}]},
          theirs,
        ],
      },
      select,
      orderBy: [{startsAt: 'asc'}, {id: 'asc'}],
      take: 60,
    }),
    db.booking.findMany({
      where: {
        ...theirs,
        status: 'CONFIRMED',
        erasedAt: null,
        endsAt: {lte: new Date(), gt: new Date(Date.now() - 90 * 86_400_000)},
        syncs: {some: {target: PLATFORM_MEETING, status: 'active', recordingFor: 'CLIENT', recordingState: 'saved'}},
      },
      select,
      orderBy: [{startsAt: 'desc'}, {id: 'desc'}],
      take: 5,
    }),
    loadBookingSettings(db),
  ]);
  // One email: in the language of the next of them.
  const language = bookingLanguage((rows[0] ?? recorded[0])?.locale, settings);
  const {t} = language;
  const links: NonNullable<Notice['links']> = [];
  // Booked in one go: the next one's link shows them all.
  const each = rows.filter((row, i) => !row.seriesId || rows.findIndex(r => r.seriesId === row.seriesId) === i).slice(0, 10);
  for (const row of each) {
    const token = await manageLinkToken(db, row);
    if (token) links.push({label: `${titleIn(row.appointment, language.lang)}, ${formatWhen(row.startsAt, row.timezone, whenTag(language))}`, url: siteLink(managePath(token))});
  }
  for (const row of recorded) {
    const token = await manageLinkToken(db, row);
    if (token) links.push({label: `${t('record.watch')}: ${titleIn(row.appointment, language.lang)}, ${formatWhen(row.startsAt, row.timezone, whenTag(language))}`, url: siteLink(`/b/${token}/watch`)});
  }
  if (!links.length) return;
  await bestEffort(
    {
      to: email,
      contact: settings,
      language,
      subject: t('mail.find.subject', {count: links.length}),
      key: `booking-${(rows[0] ?? recorded[0])!.id}-find-${Math.floor(Date.now() / 60_000)}`,
      text: [t('mail.hello'), '', t('mail.find', {count: links.length}), '', t('mail.ignore')].join('\n'),
      links,
    },
    'find links'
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
      RETURNING "id", "version", "pay_asked_at"
    ),
    ${releaseHosts(Prisma.sql`c`)},
    -- A hold made through a single-use link gives the link its use back.
    ${linkUsesBack(Prisma.sql`c`)},
    -- One its host had approved: its client is told that the time to pay is over.
    fx AS (${enqueueFrom(Prisma.sql`(SELECT "id", "version" FROM c WHERE "pay_asked_at" IS NOT NULL)`)})
    SELECT count(*) FROM h`;
  // 1b. Requests nobody answered by the time they would start: refused, their time free, their client told.
  await db.$executeRaw`
    WITH c AS (
      UPDATE "bookings" SET "status" = 'CANCELLED', "cancel_reason" = 'not_answered',
        "cancelled_at" = ${now}, "hold_expires_at" = NULL, "version" = "version" + 1, "updated_at" = ${now}
      WHERE "id" IN (
        SELECT "id" FROM "bookings"
        WHERE "status" = 'PENDING_APPROVAL' AND "hold_expires_at" < ${now}
        ORDER BY "hold_expires_at" LIMIT 200
      )
        -- Again on the row itself: one approved meanwhile stays confirmed.
        AND "status" = 'PENDING_APPROVAL' AND "hold_expires_at" < ${now}
      RETURNING "id", "version"
    ),
    ${releaseHosts(Prisma.sql`c`)},
    ${linkUsesBack(Prisma.sql`c`)},
    ${visitsBack(Prisma.sql`c`, true)},
    fx AS (${enqueueFrom(Prisma.sql`c`)})
    SELECT count(*) FROM h`;
  // 1b2. The ones still in time to answer.
  await remindOfRequests(db, now);
  // 1b3. And the clients who still have time to pay for theirs.
  await remindToPay(db, now);
  // 1c. Times kept for a form nobody finished: they stopped counting when they ran out.
  await db.$executeRaw`DELETE FROM "slot_holds" WHERE "expires_at" < ${new Date(now.getTime() - 3_600_000)}`;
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
  //    Ones already waiting in the outbox are left to their back-off (never started over, never in the way of
  //    the rest), so a few that keep failing can't hold the others back. Partial index
  //    `bookings_unconfirmed_created_at_idx` (created_at): a handful of rows, not every confirmed booking.
  const missed = await db.$queryRaw<{id: number}[]>`
    SELECT b."id" FROM "bookings" b
    WHERE b."status" = 'CONFIRMED' AND b."confirmation_sent_at" IS NULL AND b."starts_at" > ${now}
      AND b."created_at" < ${new Date(now.getTime() - 10 * 60_000)}
      -- Booked when it was made, or when its host said yes.
      AND (b."created_at" > ${new Date(now.getTime() - 3 * 86_400_000)} OR b."approved_at" > ${new Date(now.getTime() - 3 * 86_400_000)})
      AND COALESCE(b."approved_at", b."created_at") < ${new Date(now.getTime() - 10 * 60_000)}
      AND COALESCE(b."approved_at", b."created_at") > CASE WHEN b."effects_version" >= b."version" THEN ${new Date(now.getTime() - 3 * 86_400_000)}::timestamptz
                                ELSE ${new Date(now.getTime() - 23 * 3_600_000)}::timestamptz END
      AND NOT EXISTS (SELECT 1 FROM "booking_fx_queue" q WHERE q."booking_id" = b."id")
    ORDER BY b."created_at" LIMIT 100`;
  if (missed.length) await enqueueEffects(db, missed.map(row => row.id));
  // 4. Automation notices that are done (sent, cancelled, skipped, failed) go 30 days after they were
  //    due (for a sent one: about when it was sent), 5,000 at a time (partial index `booking_notices_due_done_idx`). That a
  //    client was asked how a visit was is known for as long as they are not asked again,
  //    and that a contact was changed for a year, so a booking that is moved late never changes it twice.
  await db.$executeRaw`
    DELETE FROM "booking_notices" WHERE "id" IN (
      SELECT "id" FROM "booking_notices" WHERE "status" <> 'pending' AND "due_at" < ${new Date(now.getTime() - 30 * 86_400_000)}
        AND ("status" <> 'sent' OR "due_at" < ${new Date(now.getTime() - (RATING_LIMITS.askAgainDays + 1) * 86_400_000)}
          OR "rule_id" NOT IN (SELECT "id" FROM "notification_rules" WHERE "ask_rating"))
        AND ("acted_at" IS NULL OR "due_at" < ${new Date(now.getTime() - 365 * 86_400_000)})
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
  //    So do text reminders.
  await purgeTexts(db, now);
  // 7. Calendar and meeting sync rows go 90 days after their booking ended (docs/CALENDLY-PARITY-DESIGN.md),
  //    5,000 at a time: read in booking order on `booking_syncs_booking_id_host_id_target_key`, each booking by its
  //    primary key. The oldest bookings come first and their rows go, so a run reads little past what it deletes.
  await db.$executeRaw`
    DELETE FROM "booking_syncs" WHERE "id" IN (
      SELECT s."id" FROM "booking_syncs" s JOIN "bookings" b ON b."id" = s."booking_id"
      WHERE b."ends_at" < ${new Date(now.getTime() - 90 * 86_400_000)}
        -- A saved recording is still watched from its booking.
        AND s."recording_state" IS DISTINCT FROM 'saved'
      ORDER BY s."booking_id" LIMIT 5000
    )`;
  // 8. The calendars of an account that is gone (their links too), what they blocked, and its limits over several services (a
  //    handful of rows; accounts are the platform's to delete, so nothing cascades).
  await db.$executeRaw`
    WITH c AS (DELETE FROM "connected_calendars" c WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = c."host_id") RETURNING "host_id"),
    old AS (DELETE FROM "host_calendars" c WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = c."host_id")),
    g AS (DELETE FROM "limit_groups" g WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = g."host_id"))
    DELETE FROM "busy_blocks" WHERE "kind" = 2 AND "host_id" IN (SELECT "host_id" FROM c)`;
  //    Their API keys too: they stopped working with the account (every use joins an active one).
  await db.$executeRaw`DELETE FROM "api_keys" k WHERE NOT EXISTS (SELECT 1 FROM "users" u WHERE u."id" = k."user_id")`;
  // 9. A host's interval of a booking that is no longer on (cancelled, a released hold) goes 13 months after it
  //    ended (the design keeps `booking_hosts` 13 months), 5,000 at a time (partial index
  //    `booking_hosts_blocked_to_inactive_idx`). Active ones stay: they say who a booking is with.
  await db.$executeRaw`
    DELETE FROM "booking_hosts" WHERE ("booking_id", "host_id") IN (
      SELECT "booking_id", "host_id" FROM "booking_hosts"
      WHERE NOT "active" AND "blocked_to" < ${new Date(now.getTime() - 395 * 86_400_000)}
      ORDER BY "blocked_to" LIMIT 5000
    )`;
  // 10. Services visitors found no free time for: the site is told, when it asked to be.
  await tellEmptySearches(db, now);
  // 11. Low ratings the hosts could not be told of at the time.
  await tellLowRatings(db);
}
