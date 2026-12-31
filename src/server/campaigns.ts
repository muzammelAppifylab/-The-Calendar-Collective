import {Prisma} from '../generated/prisma/client';
import {STATS_TIMEZONE} from '../lib/analytics';
import type {Audience, AudienceCount} from '../lib/news';
import {SiteKeyMissing} from '../platform/api';
import {sendJob} from '../platform/background';
import type {PrismaClient} from '../platform/db';
import {MAX_EMAIL_BATCH, sendEmailBatch} from '../platform/email';
import {baseUrl, noticeHtml} from './booking-notices';
import type {Handle} from './contact-store';
import {noteEmailSent} from './email-status';
import {filled} from './email-values';
import {type EventNews, eventNews} from './event-notices';

/**
 * One email to many contacts, only to those with a saved yes (docs/agent/email.md › Sending to a list; FEATURE-LIST C45),
 * and the automatic ones (C47).
 *
 * Pressing "Send" fixes who gets it (`campaign_recipients`, numbered from 1) and asks for a `contact-emails` job; the job
 * hands the platform one part of at most 1,000 at a time under the key `news-<id>-part-<n>`. The parts are the numbers, so
 * they never change and a retry sends the same part under the same key: the platform answers it from the first time. Each
 * part's people are read with their yes again, so whoever stopped it, or was erased, since is left out. A part whose people
 * changed after it went is answered `conflict`: it went, and is marked so.
 *
 * One run at a time per campaign: a run claims it by moving `next_at` ahead. A run that dies is picked up by the 15-minute
 * cleanup (`wakeCampaigns`). Busy or today's limit: it waits and goes on by itself. Anything only the owner can fix stops
 * it, and staff press "Send again".
 *
 * The platform adds the unsubscribe link and the postal address, and skips whoever used that link; it doesn't tell us who
 * (a list's answer has no names), so our numbers count them as sent.
 */
export const NEWS_LIST = 'contact-emails';
const CLAIM_MINUTES = 3;
const RUN_BUDGET_MS = 40_000;
/** Tries of a busy service, about a day and a half of them, before staff are asked. */
const MAX_TRIES = 40;
/** Automatic messages go out from this hour (STATS_TIMEZONE). */
const AUTO_HOUR = 9;
const KEEP_ADDRESS_DAYS = 90;

/** Tests swap this. */
export const campaignDeps = {now: () => Date.now()};

/** Not somebody who may not book online (`blocked_clients`, their address or its domain): these emails ask to come and book. */
const welcome = (email: Prisma.Sql) => Prisma.sql`NOT EXISTS (SELECT 1 FROM "blocked_clients" bc WHERE bc."value" IN (${email}, split_part(${email}, '@', 2)))`;
const yesOf = (email: Prisma.Sql) => Prisma.sql`(EXISTS (SELECT 1 FROM "email_consents" y WHERE y."email" = ${email} AND y."kind" = 'news' AND y."stopped_at" IS NULL) AND ${welcome(email)})`;

/** The addresses of an audience, each once (`t(email)`, lower-cased; null for a person without one). `all`: the yeses themselves. */
function audienceSql(audience: Exclude<Audience, {to: 'people'}> | {to: 'people'; handles: Handle[]}): Prisma.Sql {
  if (audience.to === 'all') return Prisma.sql`SELECT y."email" FROM "email_consents" y WHERE y."kind" = 'news' AND y."stopped_at" IS NULL AND ${welcome(Prisma.sql`y."email"`)}`;
  if (audience.to === 'list') {
    return Prisma.sql`SELECT DISTINCT COALESCE(ct."email", lower(u."email")) AS "email"
      FROM "contact_list_members" m JOIN "contacts" ct ON ct."id" = m."contact_id" LEFT JOIN "users" u ON u."id" = ct."user_id" WHERE m."list_id" = ${audience.listId}`;
  }
  const ids = (kind: Handle['kind']) => audience.handles.filter(h => h.kind === kind).map(h => h.id);
  return Prisma.sql`SELECT DISTINCT p."email" FROM (
      SELECT lower(u."email") AS "email" FROM "users" u WHERE u."id" = ANY(${ids('u')}::int[]) AND EXISTS (SELECT 1 FROM "bookings" b WHERE b."user_id" = u."id")
      UNION ALL SELECT b."email" FROM "bookings" b WHERE b."id" = ANY(${ids('g')}::int[]) AND b."user_id" IS NULL
      UNION ALL SELECT COALESCE(ct."email", lower(u."email")) FROM "contacts" ct LEFT JOIN "users" u ON u."id" = ct."user_id" WHERE ct."id" = ANY(${ids('c')}::int[])
    ) p`;
}
export type AudienceInput = Parameters<typeof audienceSql>[0];

export async function countAudience(db: Pick<PrismaClient, '$queryRaw'>, audience: AudienceInput): Promise<AudienceCount> {
  if (audience.to === 'all') {
    const [row] = await db.$queryRaw<{n: number}[]>`SELECT count(*)::int AS n FROM (${audienceSql(audience)}) t`;
    return {yes: row?.n ?? 0, leftOut: null};
  }
  const [row] = await db.$queryRaw<{yes: number; everybody: number}[]>`
    SELECT count(*) FILTER (WHERE ${yesOf(Prisma.sql`t."email"`)})::int AS yes,
      ${audience.to === 'people' ? Prisma.sql`${audience.handles.length}::int` : Prisma.sql`(SELECT count(*)::int FROM "contact_list_members" m WHERE m."list_id" = ${audience.listId})`} AS everybody
    FROM (${audienceSql(audience)}) t`;
  const yes = row?.yes ?? 0;
  return {yes, leftOut: Math.max(0, (row?.everybody ?? 0) - yes)};
}

/** The first word of what staff wrote, else of their newest booking, else of their account; '' when nobody knows. */
const firstNameSql = Prisma.sql`COALESCE(
  (SELECT NULLIF(ct."first_name", '') FROM "contacts" ct WHERE ct."email" = t."email"),
  (SELECT NULLIF(b."first_name", '') FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = t."email" ORDER BY b."id" DESC LIMIT 1),
  (SELECT COALESCE(
      (SELECT NULLIF(ct."first_name", '') FROM "contacts" ct WHERE ct."user_id" = u."id"),
      (SELECT NULLIF(b."first_name", '') FROM "bookings" b WHERE b."user_id" = u."id" ORDER BY b."id" DESC LIMIT 1),
      split_part(u."name", ' ', 1))
    FROM "users" u WHERE u."email" = t."email" LIMIT 1),
  '')`;

type Tx = Pick<PrismaClient, '$executeRaw' | '$queryRaw' | 'campaign'>;

/** Writes down who a campaign goes to: those of `emails` (SQL giving `email`) with a yes. How many. */
async function fixRecipients(tx: Tx, campaignId: number, emails: Prisma.Sql): Promise<number> {
  const n = await tx.$executeRaw`
    INSERT INTO "campaign_recipients" ("campaign_id", "position", "email", "first_name")
    SELECT ${campaignId}, row_number() OVER (ORDER BY t."email"), t."email", left(${firstNameSql}, 80)
    FROM (SELECT DISTINCT e."email" FROM (${emails}) e WHERE e."email" IS NOT NULL AND ${yesOf(Prisma.sql`e."email"`)}) t`;
  await tx.$executeRaw`UPDATE "campaigns" SET "total" = ${n} WHERE "id" = ${campaignId}`;
  return n;
}

/** Saves a campaign and who gets it. `twice`: the same email was sent a moment ago; `nobody`: no yes among them. */
export async function startCampaign(
  db: PrismaClient,
  input: {subject: string; body: string; audience: AudienceInput; userId: number}
): Promise<{id: number; total: number} | 'twice' | 'nobody'> {
  return db.$transaction(
    async tx => {
      // Two presses at once: the second sees the first.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7::int, 2)`;
      const again = await tx.campaign.findFirst({
        where: {subject: input.subject, body: input.body, messageId: null, eventId: null, createdAt: {gt: new Date(Date.now() - 10 * 60_000)}},
        select: {id: true},
      });
      if (again) return 'twice' as const;
      const made = await tx.campaign.create({data: {subject: input.subject, body: input.body, createdById: input.userId}, select: {id: true}});
      const total = await fixRecipients(tx, made.id, audienceSql(input.audience));
      if (!total) {
        await tx.campaign.delete({where: {id: made.id}});
        return 'nobody' as const;
      }
      return {id: made.id, total};
    },
    {timeout: 30_000}
  );
}

/** Asks for a run; a refused ask loses nothing (the cleanup asks again). `again`: staff pressed "Send again", maybe within the minute of the last ask. */
export async function kickCampaign(requestUrl: string | URL, id: number, part = 1, again = false): Promise<void> {
  try {
    await sendJob(requestUrl, NEWS_LIST, {id}, {key: `news-${id}-${part}-${again ? `again-${Date.now()}` : Math.floor(Date.now() / 60_000)}`, label: 'Emails to contacts'});
  } catch (error) {
    console.warn(`[news] run not asked: ${(error as Error).message}`.slice(0, 200));
  }
}

/** Web addresses staff wrote, as links (the text is escaped already). https only; a full stop or a bracket after one isn't part of it. */
const addressLinks = (html: string) =>
  html.replace(/https:\/\/(?:&amp;|[^\s<>&{}])+/g, found => {
    const url = found.replace(/[.,;:!?)\]]+$/, '');
    return `<a href="${url}" style="color:#111827">${url}</a>${found.slice(url.length)}`;
  });

/** The email as every recipient gets it: `{{first_name}}` is the only thing that differs. */
export const newsContent = (subject: string, body: string, ref: string) => ({
  stream: 'marketing' as const,
  subject,
  text: body,
  html: addressLinks(noticeHtml(body, [], null)),
  template: {ref, variables: [{name: 'first_name', default: 'there'}]},
});

type Part = {position: number; email: string | null; first_name: string; signup_id: number | null; locale: string | null; yes: boolean};

/** One `contact-emails` job: parts of one campaign until its time is up, then another job. */
export async function runCampaign(db: PrismaClient, data: unknown): Promise<void> {
  const id = (data as {id?: unknown} | null)?.id;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return;
  const started = Date.now();
  const claimed = await db.$queryRaw<{subject: string; body: string; message_id: number | null; event_id: number | null; event_notice: string | null; tries: number}[]>`
    UPDATE "campaigns" SET "next_at" = now() + make_interval(mins => ${CLAIM_MINUTES})
    WHERE "id" = ${id} AND "status" = 'sending' AND "next_at" <= now()
    RETURNING "subject", "body", "message_id", "event_id", "event_notice", "tries"`;
  const campaign = claimed[0];
  if (!campaign) return;
  // News of an event goes to who has a ticket: no yes to news is needed for it (event-notices.ts).
  const event: EventNews | null = campaign.event_id ? await eventNews(db, campaign.event_id, campaign.event_notice) : null;
  const news = newsContent(campaign.subject, campaign.body, campaign.message_id ? `contact-message-${campaign.message_id}` : `contact-news-${id}`);
  const may = event?.may ?? yesOf(Prisma.sql`"campaign_recipients"."email"`);
  for (;;) {
    const [next] = await db.$queryRaw<{part: number | null}[]>`
      SELECT (min("position") - 1) / ${MAX_EMAIL_BATCH}::int AS part FROM "campaign_recipients" WHERE "campaign_id" = ${id} AND "status" = 'waiting'`;
    if (next?.part === null || next?.part === undefined) {
      await db.$executeRaw`UPDATE "campaigns" SET "status" = 'sent', "problem" = NULL, "finished_at" = now() WHERE "id" = ${id} AND "status" = 'sending'`;
      return;
    }
    const part = Number(next.part);
    if (Date.now() - started > RUN_BUDGET_MS) {
      await db.$executeRaw`UPDATE "campaigns" SET "next_at" = now() WHERE "id" = ${id} AND "status" = 'sending'`;
      return kickCampaign(baseUrl(), id, part + 1);
    }
    // Stopped meanwhile: no further part. Each part holds the claim for as long again.
    const held = await db.$executeRaw`UPDATE "campaigns" SET "next_at" = now() + make_interval(mins => ${CLAIM_MINUTES}) WHERE "id" = ${id} AND "status" = 'sending'`;
    if (!held) return;
    const range = Prisma.sql`"campaign_id" = ${id} AND "position" BETWEEN ${part * MAX_EMAIL_BATCH + 1} AND ${(part + 1) * MAX_EMAIL_BATCH} AND "status" = 'waiting'`;
    const people = await db.$queryRaw<Part[]>`
      SELECT "position", "email", "first_name", "signup_id", (SELECT s."locale" FROM "event_signups" s WHERE s."id" = "campaign_recipients"."signup_id") AS locale, ("email" IS NOT NULL AND ${may}) AS yes
      FROM "campaign_recipients" WHERE ${range} ORDER BY "position"`;
    const to = people.filter(p => p.yes);
    const settle = (status: 'sent' | 'left_out', rows: Part[]) =>
      rows.length ? db.$executeRaw`UPDATE "campaign_recipients" SET "status" = ${status} WHERE "campaign_id" = ${id} AND "position" = ANY(${rows.map(p => p.position)}::int[])` : 0;
    // News of an event is one email for each language its people read, each with a key of its own and settled by itself.
    for (const letter of event ? event.letters(to) : to.length ? [{rows: to, suffix: '', content: news}] : []) {
      let sent: Awaited<ReturnType<typeof sendEmailBatch>> | null = null;
      try {
        sent = await sendEmailBatch(baseUrl(), {
          ...letter.content,
          idempotencyKey: `news-${id}-part-${part + 1}${letter.suffix}`,
          recipients: event ? await event.recipients(letter.rows) : letter.rows.map(p => ({email: p.email!, variables: filled({first_name: p.first_name})})),
        });
      } catch (error) {
        // A bare local checkout, as the other emails: counted as sent.
        if (!(error instanceof SiteKeyMissing)) throw error;
        console.warn('[news] email not sent: no Site Key here');
      }
      if (sent && !sent.ok && sent.problem !== 'conflict') {
        const waits = sent.problem === 'daily_limit' || (sent.problem === 'try_later' && campaign.tries < MAX_TRIES);
        if (!waits) {
          await db.$executeRaw`UPDATE "campaigns" SET "status" = 'stopped', "problem" = ${sent.problem}, "finished_at" = now() WHERE "id" = ${id} AND "status" = 'sending'`;
          return;
        }
        const seconds = Math.min(2 * 86_400, Math.max(60, Math.trunc(sent.retryAfter ?? 300)));
        // `wakeCampaigns` asks for the next run once this passed.
        await db.$executeRaw`
          UPDATE "campaigns" SET "problem" = ${sent.problem}, "next_at" = now() + make_interval(secs => ${seconds}), "tries" = CASE WHEN ${sent.problem} = 'daily_limit' THEN 0 ELSE "tries" + 1 END
          WHERE "id" = ${id} AND "status" = 'sending'`;
        return;
      }
      // The owner may have been told that news doesn't go out (email-status.ts): it does.
      if (sent?.ok && !event) await noteEmailSent(true);
      await settle('sent', letter.rows);
    }
    await settle('left_out', people.filter(p => !p.yes));
    if (campaign.tries) await db.$executeRaw`UPDATE "campaigns" SET "tries" = 0, "problem" = NULL WHERE "id" = ${id}`;
  }
}

/** The 15-minute cleanup's part: campaigns that wait their turn, or whose run died. */
export async function wakeCampaigns(db: PrismaClient): Promise<void> {
  const due = await db.$queryRaw<{id: number}[]>`SELECT "id" FROM "campaigns" WHERE "status" = 'sending' AND "next_at" <= now() ORDER BY "next_at" LIMIT 20`;
  for (const row of due) await kickCampaign(baseUrl(), row.id);
}

/* ------------------------------ automatic ------------------------------ */

/** Who an automatic message is for today: SQL giving `email`. A visit: a booking that took place and wasn't missed. */
function momentSql(m: {moment: string; days: number; fieldId: number | null}, today: string): Prisma.Sql {
  if (m.moment === 'date_field') {
    // Somebody born on 29 February: on the 28th in other years.
    return Prisma.sql`SELECT COALESCE(ct."email", lower(u."email")) AS "email"
      FROM "contact_values" v JOIN "contacts" ct ON ct."id" = v."contact_id" LEFT JOIN "users" u ON u."id" = ct."user_id"
      WHERE v."field_id" = ${m.fieldId} AND (right(v."value", 5) = right(${today}, 5)
        OR (right(${today}, 5) = '02-28' AND right(v."value", 5) = '02-29' AND to_char(${today}::date + 1, 'MM-DD') = '03-01'))`;
  }
  const from = Prisma.sql`((${today}::date - ${m.days}::int)::timestamp AT TIME ZONE ${STATS_TIMEZONE})`;
  const to = Prisma.sql`((${today}::date - ${m.days}::int + 1)::timestamp AT TIME ZONE ${STATS_TIMEZONE})`;
  // Not the last one while there is another after it (also one still to come); not the first while there is one before.
  const other =
    m.moment === 'after_last'
      ? Prisma.sql`x."starts_at" > b."starts_at" AND x."status" IN ('CONFIRMED', 'PENDING_PAYMENT', 'PENDING_APPROVAL') AND x."no_show_at" IS NULL`
      : Prisma.sql`x."starts_at" < b."starts_at" AND x."status" = 'CONFIRMED' AND x."no_show_at" IS NULL`;
  // The same person as a guest and with an account.
  return Prisma.sql`SELECT p."email" FROM (
      SELECT b."starts_at", COALESCE(b."email", lower(u."email")) AS "email" FROM "bookings" b LEFT JOIN "users" u ON u."id" = b."user_id"
      WHERE b."starts_at" >= ${from} AND b."starts_at" < ${to} AND b."status" = 'CONFIRMED' AND b."no_show_at" IS NULL
    ) b CROSS JOIN LATERAL (SELECT b."email") p
    WHERE p."email" IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM "bookings" x WHERE x."user_id" IS NULL AND x."email" = p."email" AND ${other})
      AND NOT EXISTS (SELECT 1 FROM "users" xu JOIN "bookings" x ON x."user_id" = xu."id" WHERE xu."email" = p."email" AND ${other})`;
}

/**
 * Today's automatic messages, from the cleanup once it is `AUTO_HOUR`: one campaign per message and day (unique in the
 * database, so two runs make one). Nobody gets two automatic messages within a week.
 */
export async function startAutoMessages(db: PrismaClient): Promise<number> {
  const now = new Date(campaignDeps.now());
  if (now.getUTCHours() < AUTO_HOUR) return 0;
  const today = now.toISOString().slice(0, 10);
  const day = new Date(`${today}T00:00:00Z`);
  const messages = await db.contactMessage.findMany({where: {active: true, campaigns: {none: {onDay: day}}}, orderBy: {id: 'asc'}, take: 20});
  let made = 0;
  for (const m of messages) {
    const started = await db.$transaction(
      async tx => {
        const [row] = await tx.$queryRaw<{id: number}[]>`
          INSERT INTO "campaigns" ("message_id", "on_day", "subject", "body") VALUES (${m.id}, ${today}::date, ${m.subject}, ${m.body})
          ON CONFLICT ("message_id", "on_day") DO NOTHING RETURNING "id"`;
        if (!row) return null;
        const n = await fixRecipients(
          tx,
          row.id,
          Prisma.sql`SELECT a."email" FROM (${momentSql(m, today)}) a WHERE NOT EXISTS (
            SELECT 1 FROM "campaign_recipients" r JOIN "campaigns" c ON c."id" = r."campaign_id"
            WHERE r."email" = a."email" AND r."status" <> 'left_out' AND c."message_id" IS NOT NULL AND c."created_at" > now() - interval '7 days')`
        );
        // Kept, so the day is not looked at again; the screen doesn't list it.
        if (!n) await tx.$executeRaw`UPDATE "campaigns" SET "status" = 'sent', "finished_at" = now() WHERE "id" = ${row.id}`;
        return n ? row.id : null;
      },
      {timeout: 30_000}
    );
    if (started) {
      made++;
      await kickCampaign(baseUrl(), started);
    }
  }
  return made;
}

/** Addresses go 90 days after an email went; days on which an automatic one had nobody, too. */
export async function purgeCampaigns(db: PrismaClient): Promise<void> {
  const old = Prisma.sql`now() - make_interval(days => ${KEEP_ADDRESS_DAYS})`;
  await db.$executeRaw`UPDATE "campaign_recipients" SET "email" = NULL, "first_name" = ''
    WHERE "email" IS NOT NULL AND "campaign_id" IN (SELECT "id" FROM "campaigns" WHERE "finished_at" < ${old} AND "status" <> 'sending')`;
  await db.$executeRaw`DELETE FROM "campaigns" WHERE "message_id" IS NOT NULL AND "total" = 0 AND "created_at" < ${old}`;
}

