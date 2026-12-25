import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {type Audience, type AutoMessage, type CampaignItem, type CampaignStatus, MOMENTS, type Moment, NEWS_LIMITS as L, newsProblem, newsTextProblem} from '../../lib/news';
import {audit} from '../../platform/auth';
import {SiteKeyMissing} from '../../platform/api';
import {background} from '../../platform/auth/kit';
import {sha256Hex} from '../../platform/auth/encoding';
import {previewEmail, sendEmail} from '../../platform/email';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {baseUrl} from '../booking-notices';
import {type AudienceInput, countAudience, kickCampaign, newsContent, startCampaign} from '../campaigns';
import {filled} from '../email-values';
import {stopYes} from '../consents';
import {handleOf} from '../contact-queries';
import {contactScope, findPerson, type Handle} from '../contact-store';
import {refuseDemo} from '../demo-guard';
import {withOwnerAddress} from '../owner-address';
import {PERMISSIONS} from '../permissions';

/**
 * Emails › News (src/server/campaigns.ts): one email to many contacts, and the automatic ones. Only people with a saved
 * yes ever get them. For staff who manage every booking AND may see addresses.
 *
 *   GET    /site-api/contacts/emails                    {yes, messages}
 *   GET    /site-api/contacts/emails/sent?cursor=       what was sent, newest first (25)
 *   POST   /site-api/contacts/emails/audience           {audience}: {yes, leftOut}
 *   POST   /site-api/contacts/emails/preview            {subject, body}: as Maria would get it
 *   POST   /site-api/contacts/emails/test               {subject, body}: to my own address
 *   POST   /site-api/contacts/emails                    {subject, body, audience}: 201 {id, total}
 *   POST   /site-api/contacts/emails/:id/stop           what is left is not sent
 *   POST   /site-api/contacts/emails/:id/again          one that stopped on a problem goes on
 *   POST   /site-api/contacts/emails/messages           an automatic one (off to begin with)
 *   PATCH  /site-api/contacts/emails/messages/:id       any of its parts, `active`
 *   DELETE /site-api/contacts/emails/messages/:id
 *   GET    /site-api/contacts/:id/news                  {yes, since, stopped}
 *   DELETE /site-api/contacts/:id/news                  they asked to get no more (nobody but themselves can say yes)
 */
type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0]!), fields});
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= 2_147_483_647;
const record = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** The subject and the text, checked. */
function parseText(v: Record<string, unknown>, fields: Fields): {subject: string; body: string} {
  const subject = typeof v.subject === 'string' ? v.subject.trim().replace(/\s+/g, ' ') : '';
  const body = typeof v.body === 'string' ? v.body.replace(/\r\n?/g, '\n').trim() : '';
  if (!subject) fields.subject = 'Write a subject.';
  else if (subject.length > L.subject) fields.subject = `Use at most ${L.subject} characters.`;
  else fields.subject = newsTextProblem(subject) ?? '';
  if (!body) fields.body = 'Write your email.';
  else if (body.length > L.body) fields.body = `Use at most ${L.body.toLocaleString('en')} characters.`;
  else fields.body = newsTextProblem(body) ?? '';
  for (const key of ['subject', 'body']) if (!fields[key]) delete fields[key];
  return {subject, body};
}

function parseAudience(value: unknown): AudienceInput | null {
  const v = record(value) as Partial<Record<keyof (Audience & {listId: number; ids: string[]}), unknown>>;
  if (v.to === 'all') return {to: 'all'};
  if (v.to === 'list') return isId(v.listId) ? {to: 'list', listId: v.listId} : null;
  if (v.to !== 'people' || !Array.isArray(v.ids) || !v.ids.length || v.ids.length > L.people) return null;
  const handles = [...new Set(v.ids)].map(id => (typeof id === 'string' ? handleOf(id) : null));
  return handles.every((h): h is Handle => h !== null) ? {to: 'people', handles} : null;
}

const textBody = validator('json', (value, c) => {
  const fields: Fields = {};
  const text = parseText(record(value), fields);
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : text;
});
const audienceBody = validator('json', (value, c) => {
  const audience = parseAudience(record(value).audience);
  return audience ? {audience} : c.json(invalid({audience: 'Choose who gets it.'}), 422);
});
const sendBody = validator('json', (value, c) => {
  const fields: Fields = {};
  const v = record(value);
  const text = parseText(v, fields);
  const audience = parseAudience(v.audience);
  if (!audience) fields.audience = 'Choose who gets it.';
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : {...text, audience: audience!};
});

const messageBody = validator('json', (value, c) => {
  const v = record(value);
  if (Object.keys(v).length === 1 && typeof v.active === 'boolean') return {active: v.active, rest: null};
  const fields: Fields = {};
  const text = parseText(v, fields);
  const moment = (MOMENTS as readonly unknown[]).includes(v.moment) ? (v.moment as Moment) : null;
  if (!moment) fields.moment = 'Choose when it is sent.';
  const onDate = moment === 'date_field';
  const days = onDate ? 0 : v.days;
  if (!onDate && !(typeof days === 'number' && Number.isInteger(days) && days >= L.days.min && days <= L.days.max)) fields.days = `Give ${L.days.min} to ${L.days.max} days.`;
  if (onDate && !isId(v.fieldId)) fields.fieldId = 'Choose a date field.';
  if (v.active !== undefined && typeof v.active !== 'boolean') fields.active = 'Choose on or off.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {active: v.active === true, rest: {...text, moment: moment!, days: days as number, fieldId: onDate ? (v.fieldId as number) : null}};
});

const idOf = (value: string | undefined) => (/^[1-9]\d{0,9}$/.test(value ?? '') && Number(value) <= 2_147_483_647 ? Number(value) : null);
const manage = requirePermission(PERMISSIONS.BOOKING_MANAGE);
const emails = requirePermission(PERMISSIONS.BOOKING_EMAILS);
const NO_FIELD = {fieldId: 'Choose one of the date fields you keep about contacts.'};

export const contactEmailRoutes = new Hono()
  .get('/emails', withViewer, requireAuth, manage, emails, withDb, async c => {
    const db = c.var.db;
    const [count, rows] = await Promise.all([
      countAudience(db, {to: 'all'}),
      db.$queryRaw<(Omit<AutoMessage, 'fieldId' | 'field'> & {field_id: number | null; field: string | null})[]>`
        SELECT m."id", m."moment", m."days", m."field_id", f."name" AS field, m."subject", m."body", m."active",
          (SELECT count(*)::int FROM "campaigns" c JOIN "campaign_recipients" r ON r."campaign_id" = c."id" WHERE c."message_id" = m."id" AND r."status" = 'sent' AND c."created_at" > now() - interval '90 days') AS sent
        FROM "contact_messages" m LEFT JOIN "contact_fields" f ON f."id" = m."field_id" ORDER BY m."id" LIMIT ${L.messages}`,
    ]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({yes: count.yes, messages: rows.map(({field_id, ...m}): AutoMessage => ({...m, fieldId: field_id}))});
  })

  .get('/emails/sent', withViewer, requireAuth, manage, emails, withDb, async c => {
    const before = c.req.query('cursor') === undefined ? null : idOf(c.req.query('cursor'));
    if (before === null && c.req.query('cursor') !== undefined) return c.json(invalid({cursor: 'Start from the first page again.'}), 422);
    const rows = await c.var.db.$queryRaw<
      {id: number; subject: string; body: string; on_day: Date | null; status: string; problem: string | null; total: number; created_at: Date; finished_at: Date | null; by_name: string | null; sent: number; left_out: number}[]
    >`
      SELECT p.*, u."name" AS by_name, n.sent, n.left_out FROM (
        SELECT "id", "subject", "body", "on_day", "status", "problem", "total", "created_by_id", "created_at", "finished_at" FROM "campaigns"
        WHERE "total" > 0 AND "event_id" IS NULL AND "id" < ${before ?? 2_147_483_647} ORDER BY "id" DESC LIMIT ${L.page + 1}
      ) p LEFT JOIN "users" u ON u."id" = p."created_by_id"
      CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE r."status" = 'sent')::int AS sent, count(*) FILTER (WHERE r."status" = 'left_out')::int AS left_out
        FROM "campaign_recipients" r WHERE r."campaign_id" = p."id"
      ) n ORDER BY p."id" DESC`;
    const items = rows.slice(0, L.page).map(
      (r): CampaignItem => ({
        id: r.id,
        subject: r.subject,
        body: r.body,
        automatic: r.on_day !== null,
        status: r.status as CampaignStatus,
        problem: r.status === 'sent' ? null : newsProblem(r.problem),
        total: r.total,
        sent: r.sent,
        leftOut: r.left_out,
        by: r.by_name,
        createdAt: r.created_at.toISOString(),
        finishedAt: r.finished_at?.toISOString() ?? null,
      })
    );
    c.header('Cache-Control', 'private, no-store');
    return c.json({items, nextCursor: rows.length > L.page ? String(items.at(-1)!.id) : null});
  })

  .post('/emails/audience', audienceBody, withViewer, requireAuth, manage, emails, withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(await countAudience(c.var.db, c.req.valid('json').audience));
  })

  .post('/emails/preview', textBody, withViewer, requireAuth, manage, emails, async c => {
    const {subject, body} = c.req.valid('json');
    const {stream: _, ...content} = newsContent(subject, body, 'contact-news-preview');
    const answer = await previewEmail(c.req.url, {...content, variables: {first_name: 'Maria'}});
    if (!answer.ok) {
      const busy = answer.problem === 'try_later';
      return c.json(problem(busy ? 'try_later' : 'preview_failed', busy ? 'The preview is busy. Try again in a minute.' : 'This email can’t be previewed. Check its text.'), busy ? 503 : 422);
    }
    return c.json({preview: {subject: answer.preview.subject, text: answer.preview.text ?? ''}});
  })

  // To the address of whoever asks, which their account confirmed; the site owner's is the one in Booking settings.
  .post('/emails/test', textBody, withViewer, requireAuth, refuseDemo, manage, emails, withDb, async c => {
    const {subject, body} = c.req.valid('json');
    const me = c.var.viewer;
    const [mine] = await withOwnerAddress(c.var.db, [{email: me.email ?? ''}]);
    if (!mine?.email) return c.json(problem('no_address', 'Add the owner’s email in Booking settings first: your account has none here.'), 409);
    try {
      const sent = await sendEmail(baseUrl(), {
        ...newsContent(subject, body, 'contact-news-test'),
        to: mine.email,
        variables: filled({first_name: (me.name ?? '').split(' ')[0] ?? ''}),
        // The same text asked for twice is one email.
        idempotencyKey: `news-test-${me.id}-${(await sha256Hex(`${subject}\n${body}`)).slice(0, 24)}`,
      });
      if (!sent.ok) return c.json(problem('not_sent', newsProblem(sent.problem)!), sent.problem === 'try_later' ? 503 : 409);
      if (sent.messages.some(m => m.status === 'suppressed')) return c.json(problem('not_sent', 'Your own address unsubscribed from these emails, or can’t be reached.'), 409);
    } catch (error) {
      if (error instanceof SiteKeyMissing) return c.json(problem('not_sent', 'Email isn’t connected here.'), 503);
      throw error;
    }
    return c.json({to: mine.email});
  })

  .post('/emails', sendBody, withViewer, requireAuth, refuseDemo, manage, emails, withDb, async c => {
    const input = c.req.valid('json');
    const made = await startCampaign(c.var.db, {...input, userId: c.var.viewer.id!});
    if (made === 'twice') return c.json(problem('sent_already', 'You sent this same email a moment ago. It is in the list below.'), 409);
    if (made === 'nobody') return c.json(problem('nobody', 'Nobody among them said yes to news emails, so there is nobody to send it to.'), 409);
    background(c, kickCampaign(c.req.url, made.id));
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'contacts_emailed', target: ['campaign', String(made.id)], meta: {people: made.total}});
    return c.json(made, 201);
  })

  .post('/emails/:id/stop', withViewer, requireAuth, refuseDemo, manage, emails, withDb, async c => {
    const id = idOf(c.req.param('id'));
    const done = id ? await c.var.db.campaign.updateMany({where: {id, eventId: null, status: 'sending'}, data: {status: 'stopped', problem: null, finishedAt: new Date()}}) : null;
    if (!done?.count) return c.json(problem('not_sending', 'This email isn’t being sent any more.'), 409);
    return c.json({ok: true});
  })

  .post('/emails/:id/again', withViewer, requireAuth, refuseDemo, manage, emails, withDb, async c => {
    const id = idOf(c.req.param('id'));
    // Its parts keep their keys: nobody gets it twice.
    const done = id
      ? await c.var.db.campaign.updateMany({where: {id, eventId: null, status: 'stopped', recipients: {some: {status: 'waiting'}}}, data: {status: 'sending', problem: null, finishedAt: null, tries: 0, nextAt: new Date()}})
      : null;
    if (!done?.count) return c.json(problem('nothing_left', 'There is nothing left to send of this email.'), 409);
    background(c, kickCampaign(c.req.url, id!));
    return c.json({ok: true});
  })

  .post('/emails/messages', messageBody, withViewer, requireAuth, refuseDemo, manage, emails, withDb, async c => {
    const {active, rest} = c.req.valid('json');
    if (!rest) return c.json(invalid({subject: 'Write a subject.'}), 422);
    const db = c.var.db;
    if (rest.fieldId && !(await db.contactField.findFirst({where: {id: rest.fieldId, kind: 'date'}, select: {id: true}}))) return c.json(invalid(NO_FIELD), 422);
    const row = await db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(7::int, 3)`;
      return (await tx.contactMessage.count()) >= L.messages ? null : tx.contactMessage.create({data: {...rest, active}, select: {id: true}});
    });
    if (!row) return c.json(problem('too_many', `At most ${L.messages} automatic emails. Delete one first.`), 409);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'contact_message_saved', target: ['contact_message', String(row.id)], meta: {active}});
    return c.json({id: row.id}, 201);
  })

  .patch('/emails/messages/:id', messageBody, withViewer, requireAuth, refuseDemo, manage, emails, withDb, async c => {
    const id = idOf(c.req.param('id'));
    const {active, rest} = c.req.valid('json');
    const db = c.var.db;
    if (rest?.fieldId && !(await db.contactField.findFirst({where: {id: rest.fieldId, kind: 'date'}, select: {id: true}}))) return c.json(invalid(NO_FIELD), 422);
    const done = id ? await db.contactMessage.updateMany({where: {id}, data: {...rest, active}}) : null;
    if (!done?.count) return c.json(problem('not_found', 'No such automatic email.'), 404);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'contact_message_saved', target: ['contact_message', String(id)], meta: {active}});
    return c.json({ok: true});
  })

  .delete('/emails/messages/:id', withViewer, requireAuth, refuseDemo, manage, emails, withDb, async c => {
    const id = idOf(c.req.param('id'));
    const done = id ? await c.var.db.contactMessage.deleteMany({where: {id}}) : null;
    if (!done?.count) return c.json(problem('not_found', 'No such automatic email.'), 404);
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'contact_message_deleted', target: ['contact_message', String(id)]});
    return c.json({ok: true});
  })

  .get('/:id/news', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const handle = handleOf(c.req.param('id'));
    const person = handle ? await findPerson(c.var.db, handle, await contactScope(c, PERMISSIONS.BOOKING_READ)) : null;
    if (!person) return c.json(problem('not_found', 'No such contact.'), 404);
    const row = person.email ? await c.var.db.emailConsent.findUnique({where: {email_kind: {email: person.email.toLowerCase(), kind: 'news'}}, select: {saidAt: true, stoppedAt: true}}) : null;
    c.header('Cache-Control', 'private, no-store');
    return c.json({yes: Boolean(row && !row.stoppedAt), since: row && !row.stoppedAt ? row.saidAt.toISOString() : null, stopped: row?.stoppedAt?.toISOString() ?? null});
  })

  .delete('/:id/news', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, async c => {
    const handle = handleOf(c.req.param('id'));
    const person = handle ? await findPerson(c.var.db, handle, await contactScope(c, PERMISSIONS.BOOKING_MANAGE)) : null;
    if (!person) return c.json(problem('not_found', 'No such contact.'), 404);
    if (person.email && (await stopYes(c.var.db, person.email))) await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'contact_news_stopped', meta: {}});
    return c.json({ok: true});
  });
