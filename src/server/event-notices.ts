import {googleCalendarUrl} from '../domain/ics';
import {Prisma} from '../generated/prisma/client';
import {contactLine} from '../lib/booking';
import {codeText, eventWhen, ticketsText} from '../lib/events';
import {DontRetry, sendJob} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import type {sendEmailBatch} from '../platform/email';
import {baseUrl, noticeHtml, sendNotice, siteLink} from './booking-notices';
import {expireHolds, ticketPath} from './events';
import {loadBookingSettings} from './routes/booking-settings';

/**
 * The emails of an event (FEATURE-LIST K16).
 *
 * One person's: "your ticket", "your ticket was cancelled", "you paid too late". The change itself writes which one is due
 * (`event_signups.tell`), a sender claims it, and its key is made from the sign-up: told once, however many senders there are.
 * Asked for by an `event-emails` job; what a job lost goes with the 15-minute cleanup.
 *
 * Everybody's: "it moved", "it is off". A campaign (campaigns.ts) with `event_id`, to who had a ticket when it was sent. It is
 * about something they signed up for, so it is transactional and needs no yes to news. An event never holds two that are
 * still being sent: the newer one stops the older one.
 *
 * What people typed goes in as template values only (docs/agent/email.md).
 */
export const EVENT_LIST = 'event-emails';
const CLAIM_MINUTES = 10;
/** An email nobody could send for this long isn't news any more. */
const GIVE_UP_HOURS = 48;

const whenOf = (e: {startsAt: Date; endsAt: Date; timezone: string}) => `${eventWhen(e.startsAt.toISOString(), e.endsAt.toISOString(), e.timezone)} (${e.timezone})`;
const whereOf = (e: {placeKind: string; placeValue: string}) => (e.placeKind === 'ADDRESS' ? e.placeValue : 'Online. The way in is on your ticket page.');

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
  const variables: Record<string, string> = {name: s.name, title: e.title, when: whenOf(e)};
  const refund = s.cancelReason === 'refunded' ? 'What you paid was sent back.' : s.sales.some(x => x.needsRefund) ? 'What you paid will be refunded.' : '';
  if (s.tell === 'cancelled') {
    await sendNotice({
      to: s.email!,
      contact,
      subject: 'Your ticket was cancelled: {{title}}',
      key: `event-ticket-off-${s.id}${round}`,
      text: ['Hello {{name}},', 'Your ticket for {{title}} on {{when}} was cancelled.', refund, 'If this is a surprise, contact us.'].filter(Boolean).join('\n\n'),
      template: {ref: 'event-ticket-cancelled', variables},
    });
  } else {
    await sendNotice({
      to: s.email!,
      contact,
      subject: 'Your payment comes back: {{title}}',
      key: `event-ticket-refund-${s.id}${round}`,
      text: ['Hello {{name}},', 'Your payment for {{title}} on {{when}} came in too late, so we could not give you a ticket.', 'What you paid will be refunded.'].join('\n\n'),
      template: {ref: 'event-ticket-refund', variables},
    });
  }
}

/** Somebody's ticket, with the link to its page. */
async function sendTicket(db: PrismaClient, s: Due, key: string): Promise<void> {
  const [contact, path] = await Promise.all([loadBookingSettings(db), ticketPath(s.id)]);
  const e = s.event;
  const ref = path?.split('/')[2];
  await sendNotice({
    to: s.email!,
    contact,
    subject: 'Your ticket: {{title}}',
    key,
    text: [
      'Hello {{name}},',
      'You are coming to {{title}}.',
      `When: {{when}}\nWhere: {{where}}\nTicket: {{ticket}}\nCode: {{code}}`,
      e.placeKind === 'ADDRESS' ? 'Show the code at the door. The page below has it as a QR code too.' : 'Open the page below when it starts: the way in is there.',
    ].join('\n\n'),
    links: ref
      ? [
          {label: 'Add to your calendar (Apple, Outlook)', url: siteLink(`/site-api/events/by-link/${ref}/event.ics`)},
          {label: 'Add to Google Calendar', url: googleCalendarUrl({title: e.title, startAt: e.startsAt, endAt: e.endsAt, timezone: e.timezone, location: e.placeKind === 'ADDRESS' ? e.placeValue : null})},
        ]
      : [],
    ...(path ? {path} : {}),
    template: {ref: 'event-ticket', variables: {name: s.name, title: e.title, when: whenOf(e), where: whereOf(e), ticket: `${s.kind.name}, ${ticketsText(s.quantity)}`, code: codeText(s.code)}},
  });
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
}

/* ------------------------------- everybody ------------------------------- */

type Kind = 'moved' | 'cancelled';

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

export interface EventNews {
  content: Omit<Parameters<typeof sendEmailBatch>[1], 'recipients' | 'idempotencyKey'>;
  /** Of a recipient's row: whether they still hear of it when their part goes. */
  may: Prisma.Sql;
  recipients(rows: {email: string | null; first_name: string; signup_id: number | null}[]): Promise<{email: string; variables: Record<string, string>}[]>;
}

/** What a campaign about an event says, as the event is now (`runCampaign`). */
export async function eventNews(db: PrismaClient, eventId: number, notice: string | null): Promise<EventNews | null> {
  const [e, contact] = await Promise.all([db.event.findUnique({where: {id: eventId}}), loadBookingSettings(db)]);
  if (!e) return null;
  const moved = notice === 'moved';
  const body = [
    ...(moved
      ? ['Hello {{name}},', '{{title}} has a new date or place.', 'When: {{when}}\nWhere: {{where}}', 'Your ticket is still good, and its page shows the change. If you can’t come now, contact us.']
      : ['Hello {{name}},', '{{title}} on {{when}} was cancelled. We are sorry.', 'If you paid for your ticket, what you paid will be refunded.']),
    contactLine(contact),
  ]
    .filter(Boolean)
    .join('\n\n');
  const same = (name: string, value: string) => ({name, default: value});
  return {
    content: {
      stream: 'transactional',
      subject: moved ? 'New date or place: {{title}}' : 'Cancelled: {{title}}',
      text: `${body}\n\n{{ticket_url}}`,
      html: noticeHtml(body, [], '{{ticket_url}}', 'Your ticket'),
      ...(contact.contactEmail ? {replyTo: contact.contactEmail} : {}),
      tags: ['event'],
      // The same for everybody: sent once, not with each address (a call holds 1 MB).
      template: {
        ref: `event-${notice}-${eventId}`,
        variables: [same('name', 'there'), same('title', e.title), same('when', whenOf(e)), ...(moved ? [same('where', whereOf(e))] : []), {name: 'ticket_url', url: true, default: siteLink('/')}],
      },
    },
    may: moved ? Prisma.sql`EXISTS (SELECT 1 FROM "event_signups" s WHERE s."id" = "campaign_recipients"."signup_id" AND s."status" = 'CONFIRMED')` : Prisma.sql`true`,
    recipients: rows =>
      Promise.all(
        rows.map(async r => {
          const path = r.signup_id ? await ticketPath(r.signup_id) : null;
          return {email: r.email!, variables: {name: r.first_name, ...(path ? {ticket_url: siteLink(path)} : {})}};
        })
      ),
  };
}
