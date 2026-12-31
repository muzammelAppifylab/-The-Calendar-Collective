import {googleCalendarUrl} from '../domain/ics';
import {Prisma} from '../generated/prisma/client';
import {contactLine} from '../lib/booking';
import {codeText, eventWhen} from '../lib/events';
import {SOURCE} from '../lib/i18n/languages';
import type {Say} from '../lib/i18n/translate';
import {DontRetry, sendJob} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import type {sendEmailBatch} from '../platform/email';
import {baseUrl, noticeHtml, sendNotice, siteLink} from './booking-notices';
import {kickCampaign} from './campaigns';
import {bookingLanguage, type ClientLanguage} from './client-language';
import {filled} from './email-values';
import {expireHolds, lockEvent, ticketPath} from './events';
import {loadBookingSettings} from './routes/booking-settings';

/**
 * The emails of an event (FEATURE-LIST K16).
 *
 * One person's: "your ticket", "your ticket was cancelled", "you paid too late". The change itself writes which one is due
 * (`event_signups.tell`), a sender claims it, and its key is made from the sign-up: told once, however many senders there are.
 * Asked for by an `event-emails` job; what a job lost goes with the 15-minute cleanup.
 *
 * Everybody's: "it moved", "it is off", "it is tomorrow" (one reminder, `events.remind`). A campaign (campaigns.ts) with `event_id`, to who had a ticket when it was sent. It is
 * about something they signed up for, so it is transactional and needs no yes to news. An event never holds two that are
 * still being sent: the newer one stops the older one.
 *
 * Each is told in the language they signed up in (`event_signups.locale`); without one, in the site's default.
 *
 * What people typed goes in as template values only (docs/agent/email.md).
 */
export const EVENT_LIST = 'event-emails';
const CLAIM_MINUTES = 10;
/** An email nobody could send for this long isn't news any more. */
const GIVE_UP_HOURS = 48;

const whenOf = (e: {startsAt: Date; endsAt: Date; timezone: string}, t: Say) => t('when.zone', {when: eventWhen(e.startsAt.toISOString(), e.endsAt.toISOString(), e.timezone, t), zone: e.timezone});
const whereOf = (e: {placeKind: string; placeValue: string}, t: Say) => (e.placeKind === 'ADDRESS' ? e.placeValue : t('mail.ticket.online'));
/** What the platform fills in: nothing a person typed is in the text itself. */
const TAGS = {title: '{{title}}', when: '{{when}}'};

/** Asks for this person's email to go; a refused ask loses nothing (the cleanup asks again). */
export async function kickTicketEmails(id: number): Promise<void> {
  try {
    await sendJob(baseUrl(), EVENT_LIST, {id}, {key: `event-ticket-${id}-${crypto.randomUUID().slice(0, 8)}`, label: 'Event ticket email'});
  } catch (error) {
    console.warn(`[events] email not asked for: ${(error as Error).message}`.slice(0, 200));
  }
}

/** One `event-emails` job. */
export async function runTicketEmails(db: PrismaClient, data: unknown): Promise<void> {
  const id = (data as {id?: unknown} | null)?.id;
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) await sendTicketEmails(db, id);
}

const include = {
  event: true,
  kind: {select: {name: true}},
  sales: {where: {status: {in: ['PAID', 'REFUNDED']}}, select: {status: true, needsRefund: true}},
} satisfies Prisma.EventSignupInclude;
type Due = Prisma.EventSignupGetPayload<{include: typeof include}>;

/**
 * The emails that are due: one sign-up's, or the oldest 50. One's own job waits for whoever has the row in this moment (the
 * same payment told twice), or the email would wait for the next cleanup.
 */
export async function sendTicketEmails(db: PrismaClient, id: number | null = null): Promise<void> {
  const claimed = await db.$queryRaw<{id: number; tell: string}[]>`
    UPDATE "event_signups" SET "tell_at" = now() + make_interval(mins => ${CLAIM_MINUTES})
    WHERE "id" IN (
      SELECT "id" FROM "event_signups" WHERE "tell" IS NOT NULL AND "tell_at" <= now() AND ${id ? Prisma.sql`"id" = ${id}` : Prisma.sql`true`}
      ORDER BY "tell_at" LIMIT 50 FOR UPDATE ${id ? Prisma.empty : Prisma.sql`SKIP LOCKED`})
    RETURNING "id", "tell"`;
  if (!claimed.length) return;
  const rows = await db.eventSignup.findMany({where: {id: {in: claimed.map(r => r.id)}}, include, orderBy: {id: 'asc'}});
  for (const row of rows) {
    // Called off in this moment: that email is the one to send.
    if (!row.tell || row.tell !== claimed.find(r => r.id === row.id)?.tell) continue;
    const old = Date.now() - row.updatedAt.getTime() > GIVE_UP_HOURS * 3_600_000;
    try {
      if (row.email && !old) await sendOne(db, row);
    } catch (error) {
      console.warn(`[events] email of sign-up ${row.id}: ${(error as Error).message}`.slice(0, 300));
      // Busy, or today's limit: claimed again once this claim ran out.
      if (!(error instanceof DontRetry)) continue;
    }
    // Raw, so `updated_at` keeps saying when the ticket itself changed.
    await db.$executeRaw`UPDATE "event_signups" SET "tell" = NULL, "tell_at" = NULL WHERE "id" = ${row.id} AND "tell" = ${row.tell}`;
  }
}

async function sendOne(db: PrismaClient, s: Due): Promise<void> {
  // Refunded, then paid for again: what happens to the ticket from then on is news, with a key of its own.
  const back = s.sales.filter(x => x.status === 'REFUNDED').length;
  const round = back ? `-${back}` : '';
  if (s.tell === 'confirmed') return sendTicket(db, s, `event-ticket-${s.id}${round}`);
  const contact = await loadBookingSettings(db);
  const e = s.event;
  const language = bookingLanguage(s.locale, contact);
  const {t} = language;
  const variables: Record<string, string> = {name: s.name, title: e.title, when: whenOf(e, t)};
  const refund = s.cancelReason === 'refunded' ? t('mail.ticket.refunded') : s.sales.some(x => x.needsRefund) ? t('mail.ticket.refund') : '';
  if (s.tell === 'cancelled') {
    await sendNotice({
      to: s.email!,
      contact,
      language,
      subject: t('mail.ticket.off.subject', TAGS),
      key: `event-ticket-off-${s.id}${round}`,
      text: [t('mail.dear', {name: '{{name}}'}), t('mail.ticket.off', TAGS), refund, t('mail.ticket.surprise')].filter(Boolean).join('\n\n'),
      template: {ref: 'event-ticket-cancelled', variables},
    });
  } else {
    await sendNotice({
      to: s.email!,
      contact,
      language,
      subject: t('mail.ticket.late.subject', TAGS),
      key: `event-ticket-refund-${s.id}${round}`,
      text: [t('mail.dear', {name: '{{name}}'}), t('mail.ticket.late', TAGS), t('mail.ticket.refund')].join('\n\n'),
      template: {ref: 'event-ticket-refund', variables},
    });
  }
}

/** Somebody's ticket, with the link to its page. */
async function sendTicket(db: PrismaClient, s: Due, key: string): Promise<void> {
  const [contact, path] = await Promise.all([loadBookingSettings(db), ticketPath(s.id)]);
  const e = s.event;
  const ref = path?.split('/')[2];
  const language = bookingLanguage(s.locale, contact);
  const {t} = language;
  await sendNotice({
    to: s.email!,
    contact,
    language,
    subject: t('mail.ticket.subject', TAGS),
    key,
    text: [
      t('mail.dear', {name: '{{name}}'}),
      t('mail.ticket', TAGS),
      [t('mail.when', TAGS), t('mail.where', {place: '{{where}}'}), t('mail.ticket.kind', {ticket: '{{ticket}}'}), t('mail.ticket.code', {code: '{{code}}'})].join('\n'),
      t(e.placeKind === 'ADDRESS' ? 'mail.ticket.door' : 'mail.ticket.enter'),
    ].join('\n\n'),
    links: ref
      ? [
          {label: t('mail.calendar'), url: siteLink(`/site-api/events/by-link/${ref}/event.ics`)},
          {label: t('outcome.google'), url: googleCalendarUrl({title: e.title, startAt: e.startsAt, endAt: e.endsAt, timezone: e.timezone, location: e.placeKind === 'ADDRESS' ? e.placeValue : null})},
        ]
      : [],
    ...(path ? {path} : {}),
    template: {ref: 'event-ticket', variables: {name: s.name, title: e.title, when: whenOf(e, t), where: whereOf(e, t), ticket: t('mail.ticket.count', {kind: s.kind.name, count: s.quantity}), code: codeText(s.code)}},
  });
}

/** Signed up again with an address that has its tickets (`check` in routes/events.ts): they go to that address once more. */
export async function sendTicketsTo(db: PrismaClient, eventId: number, kindId: number, email: string): Promise<void> {
  const rows = await db.eventSignup.findMany({where: {eventId, kindId, email, status: 'CONFIRMED'}, select: {id: true}, orderBy: {id: 'asc'}, take: 10});
  for (const {id} of rows) await sendTicketAgain(db, id);
}

/** Staff send somebody their ticket again (they lost the link). Pressed twice in a minute: one email. False: it didn't go. */
export async function sendTicketAgain(db: PrismaClient, id: number): Promise<boolean> {
  const s = await db.eventSignup.findUnique({where: {id}, include});
  if (!s?.email || s.status !== 'CONFIRMED') return false;
  try {
    await sendTicket(db, s, `event-ticket-${id}-again-${Math.floor(Date.now() / 60_000)}`);
  } catch (error) {
    console.warn(`[events] ticket ${id} again: ${(error as Error).message}`.slice(0, 300));
    return false;
  }
  // The first one was still due: this was it.
  await db.$executeRaw`UPDATE "event_signups" SET "tell" = NULL, "tell_at" = NULL WHERE "id" = ${id} AND "tell" = 'confirmed'`;
  return true;
}

/** The 15-minute cleanup's part: seats nobody paid for, and emails a job lost. */
export async function eventCleanup(db: PrismaClient): Promise<void> {
  await expireHolds(db);
  await sendTicketEmails(db);
  await remindEvents(db);
}

/**
 * One reminder a day before (`events.remind`), to who has a ticket then. Marked in the same transaction as it is written down,
 * so two runs send it once. An event made less than a day ahead has none: everybody just got their ticket.
 */
export async function remindEvents(db: PrismaClient): Promise<void> {
  const due = await db.$queryRaw<{id: number}[]>`
    SELECT "id" FROM "events" WHERE "status" = 'LIVE' AND "remind" AND "reminded_at" IS NULL AND "ends_at" > now()
      AND "starts_at" > now() + interval '1 hour' AND "starts_at" <= now() + interval '1 day' AND "created_at" < "starts_at" - interval '1 day'
    ORDER BY "starts_at" LIMIT 20`;
  for (const {id} of due) {
    const campaign = await db.$transaction(async tx => {
      if (!(await lockEvent(tx, id))) return null;
      const e = await tx.event.findFirst({where: {id, status: 'LIVE', remindedAt: null}, select: {id: true, title: true, createdById: true}});
      if (!e) return null;
      // An email about a new time is still going out: it says the same.
      const busy = await tx.campaign.findFirst({where: {eventId: id, status: 'sending'}, select: {id: true}});
      await tx.event.update({where: {id}, data: {remindedAt: new Date()}, select: {id: true}});
      return busy ? null : startNotice(tx, e, 'reminder', e.createdById);
    });
    if (campaign) await kickCampaign(baseUrl(), campaign);
  }
}

/* ------------------------------- everybody ------------------------------- */

type Kind = 'moved' | 'cancelled' | 'reminder';

/**
 * Writes down that everybody with a ticket is told, and who they are, in the caller's transaction (behind the event's lock, and
 * before a cancelled event's tickets are taken back). One email a person, for their newest ticket. Null: nobody has one.
 */
export async function startNotice(tx: Prisma.TransactionClient, event: {id: number; title: string}, kind: Kind, userId: number): Promise<number | null> {
  await tx.campaign.updateMany({where: {eventId: event.id, status: 'sending'}, data: {status: 'stopped', problem: null, finishedAt: new Date()}});
  const made = await tx.campaign.create({data: {eventId: event.id, eventNotice: kind, subject: event.title, body: '', createdById: userId}, select: {id: true}});
  const total = await tx.$executeRaw`
    INSERT INTO "campaign_recipients" ("campaign_id", "position", "email", "first_name", "signup_id")
    SELECT ${made.id}, row_number() OVER (ORDER BY p."id"), p."email", p."name", p."id"
    FROM (SELECT DISTINCT ON ("email") "id", "email", "name" FROM "event_signups"
      WHERE "event_id" = ${event.id} AND "status" = 'CONFIRMED' AND "email" IS NOT NULL ORDER BY "email", "id" DESC) p`;
  if (!total) {
    await tx.campaign.delete({where: {id: made.id}});
    return null;
  }
  await tx.campaign.update({where: {id: made.id}, data: {total}, select: {id: true}});
  return made.id;
}

type Reader = {email: string | null; first_name: string; signup_id: number | null; locale: string | null};
export interface EventNews {
  /** Of a recipient's row: whether they still hear of it when their part goes. */
  may: Prisma.Sql;
  /** One email for each language these people signed up in. `suffix`: for its key, '' for English. */
  letters<R extends Reader>(rows: R[]): {rows: R[]; suffix: string; content: Omit<Parameters<typeof sendEmailBatch>[1], 'recipients' | 'idempotencyKey'>}[];
  recipients(rows: Reader[]): Promise<{email: string; variables: Record<string, string>}[]>;
}

/** What a campaign about an event says, as the event is now (`runCampaign`). */
export async function eventNews(db: PrismaClient, eventId: number, notice: string | null): Promise<EventNews | null> {
  const [e, contact] = await Promise.all([db.event.findUnique({where: {id: eventId}}), loadBookingSettings(db)]);
  if (!e) return null;
  const reminder = notice === 'reminder';
  // Both say when and where it is, only to who still comes.
  const moved = notice === 'moved' || reminder;
  const same = (name: string, value: string) => ({name, default: value});
  const letter = ({t, lang}: ClientLanguage) => {
    const body = [
      t('mail.dear', {name: '{{name}}'}),
      ...(moved
        ? [t(reminder ? 'mail.event.soon' : 'mail.event.moved', TAGS), [t('mail.when', TAGS), t('mail.where', {place: '{{where}}'})].join('\n'), ...(reminder ? [] : [t('mail.event.good')])]
        : [t('mail.event.off', TAGS), t('mail.event.refund')]),
      contactLine(contact, t),
    ]
      .filter(Boolean)
      .join('\n\n');
    const suffix = lang === SOURCE ? '' : `-${lang}`;
    return {
      suffix,
      content: {
        stream: 'transactional' as const,
        subject: t(reminder ? 'mail.event.soon.subject' : moved ? 'mail.event.moved.subject' : 'mail.event.off.subject', TAGS),
        text: `${body}\n\n{{ticket_url}}`,
        html: noticeHtml(body, [], '{{ticket_url}}', t('mail.ticket.page'), lang),
        ...(contact.contactEmail ? {replyTo: contact.contactEmail} : {}),
        tags: ['event'],
        // The same for everybody who reads it: sent once, not with each address (a call holds 1 MB).
        template: {
          ref: `event-${notice}-${eventId}${suffix}`,
          variables: [same('name', 'there'), same('title', e.title), same('when', whenOf(e, t)), ...(moved ? [same('where', whereOf(e, t))] : []), {name: 'ticket_url', url: true, default: siteLink('/')}],
        },
      },
    };
  };
  return {
    letters: rows => {
      const by = Map.groupBy(rows, r => bookingLanguage(r.locale, contact).lang);
      return [...by.values()].map(group => ({rows: group, ...letter(bookingLanguage(group[0]!.locale, contact))}));
    },
    // A reminder that had to wait (the day's emails were used up) is not sent once the event has started.
    may:
      reminder && e.startsAt <= new Date()
        ? Prisma.sql`false`
        : moved
          ? Prisma.sql`EXISTS (SELECT 1 FROM "event_signups" s WHERE s."id" = "campaign_recipients"."signup_id" AND s."status" = 'CONFIRMED')`
          : Prisma.sql`true`,
    recipients: rows =>
      Promise.all(
        rows.map(async r => {
          const path = r.signup_id ? await ticketPath(r.signup_id) : null;
          return {email: r.email!, variables: filled({name: r.first_name, ...(path ? {ticket_url: siteLink(path)} : {})})};
        })
      ),
  };
}
