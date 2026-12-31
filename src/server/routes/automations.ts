import type {Context} from 'hono';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {
  answersIn,
  AUTOMATION_LIMITS as L,
  type AutomationRule,
  bringsBack,
  type Condition,
  parseConditions,
  RECIPIENTS,
  type Recipient,
  type RuleRuns,
  templateProblem,
  TIMED_TRIGGERS,
  TRIGGERS,
  type Trigger,
} from '../../lib/automations';
import {withoutTags} from '../../lib/activity';
import type {BuiltInSwitches} from '../../lib/built-in-emails';
import {type ContactAction, parseContactAction} from '../../lib/contact-actions';
import type {Prisma} from '../../generated/prisma/client';
import type {Lang} from '../../lib/i18n/languages';
import {bytesOf, englishName, mergeTexts, OWN_TEXTS_BYTES, type OwnTexts, parseTexts, RULE_TEXTS, textsOf, TOO_MUCH} from '../../lib/own-texts';
import {audit} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import type {PrismaClient} from '../../platform/db';
import {previewEmail} from '../../platform/email';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {refuseDemo} from '../demo-guard';
import {kickEffects} from '../effects';
import {myAddress} from '../owner-address';
import {actionProblem, mayChangeContacts} from '../contact-actions';
import {PERMISSIONS} from '../permissions';
import {type Reach, reachOf, readReachOf, servicesOfWho} from '../reach';
import {requireReadOr} from '../read-access';
import {type DraftEmail, NO_ADDRESS, noKey, NOT_CONNECTED, sampleEmail, sendTestEmail} from '../test-email';
import {loadBookingSettings} from './booking-settings';
import {overLimit, tooMany} from './bookings';

/**
 * Automations: a booking's emails by rule (docs/CALENDLY-PARITY-DESIGN.md step 2.2; docs/API.md has every
 * request and answer). The rules live in `notification_rules`; the drain sends them
 * (`src/server/automations.ts`). Part of an appointment's setup, so the appointment permissions:
 *   `site:appointment:manage`      every rule: the global ones (every appointment) and any appointment's
 *   `site:appointment:manage_own`  the rules of appointments they host (never the global ones)
 *   `site:setup:read`              the GET only: every rule, read-only
 * Anything else is a 404, never a 403: no oracle.
 *
 *   GET    /site-api/automations?appointmentId=    one scope's rules in order (absent: the global ones)
 *   POST   /site-api/automations                   {appointmentId, trigger, offsetMin, recipient, subject, body, active?}
 *   PATCH  /site-api/automations/:id               any of {offsetMin, recipient, subject, body, active}
 *   DELETE /site-api/automations/:id
 *   PUT    /site-api/automations/order             {appointmentId, ids}: the scope's rules in their new order
 *   POST   /site-api/automations/preview           {subject, body, recipient, texts?, language?, askAttending?, askRating?, conditions?}:
 *                                                  as a reader gets it, sample values
 *   POST   /site-api/automations/test              the same body: that email to my own address, marked [Test]
 *   GET    /site-api/automations/built-in          for how many services the two built-in emails with a switch are on
 *   PUT    /site-api/automations/built-in          {cancelled?, noShow?}: on or off for every service (`manage` only)
 * Every one also takes `addressId` (recipient `address`: a confirmed fixed address; holders of `manage` only), `conditions`
 * ("only if", at most 3) and `answerFallback` (written where a question of the service has no answer).
 * `action` instead of a recipient and a text: the rule changes the client's contact and sends nothing
 * (src/lib/contact-actions.ts). Making, changing or deleting one also needs the right to change those contacts
 * (`site:booking:manage`, or `_own` for a service they host): 403 without it.
 * A rule's trigger and appointment are fixed once made (make another instead): its pending notices are
 * timed from them. A new offset moves its pending notices; switching it off cancels them, and on again brings back the timed ones still to come.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});

const idOf = (value: unknown) => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

interface RuleInput {
  appointmentId?: number | null;
  trigger?: Trigger;
  offsetMin?: number;
  recipient?: Recipient;
  askAttending?: boolean;
  addressId?: number | null;
  /** Checked once the rule's appointment is known (`parseConditions`). */
  conditions?: unknown;
  answerFallback?: string;
  subject?: string;
  body?: string;
  /** The three texts in other languages: each one sent replaces it in all of them. */
  texts?: OwnTexts;
  /** Changes the contact instead of sending. */
  action?: ContactAction;
  active?: boolean;
}

/** What only a message has. */
const MESSAGE_KEYS = ['recipient', 'addressId', 'subject', 'body', 'texts', 'answerFallback', 'askAttending'] as const;
const NO_MESSAGE = 'This automation changes the contact. It sends nothing.';
const FIXED = 'A message and a change to the contact can’t become each other. Make a new one instead.';

const textField = (at: {field: string; lang: Lang | null}) => (at.lang ? `texts.${at.field}.${at.lang}` : 'texts');

/** Checks a create (`partial = false`) or an edit (`partial = true`) field by field. Pure. */
export function parseRule(raw: unknown, partial: boolean): {input: RuleInput; fields: Fields} {
  const v = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const input: RuleInput = {};
  const fields: Fields = {};
  const has = (key: string) => v[key] !== undefined;
  // `null`, as a message has it, is the same as leaving it out.
  const acts = v.action !== undefined && v.action !== null;
  const need = (key: string) => has(key) || (!partial && !(acts && (MESSAGE_KEYS as readonly string[]).includes(key)));
  if (acts) {
    const parsed = parseContactAction(v.action);
    if ('fields' in parsed) Object.assign(fields, parsed.fields);
    else input.action = parsed.action;
    if (MESSAGE_KEYS.some(has)) fields.action = NO_MESSAGE;
  }

  if (partial) {
    if (has('trigger')) fields.trigger = 'The trigger can’t change. Make a new email instead.';
    if (has('appointmentId')) fields.appointmentId = 'The appointment can’t change. Make a new email instead.';
  } else {
    if (v.appointmentId === null || v.appointmentId === undefined) input.appointmentId = null;
    else if (idOf(v.appointmentId) && typeof v.appointmentId === 'number') input.appointmentId = v.appointmentId;
    else fields.appointmentId = 'Choose an appointment, or every appointment.';
    if (TRIGGERS.includes(v.trigger as Trigger)) input.trigger = v.trigger as Trigger;
    else fields.trigger = 'Choose when it is sent.';
  }
  if (need('offsetMin')) {
    const n = v.offsetMin ?? 0;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < L.offsetMin.min || n > L.offsetMin.max) {
      fields.offsetMin = `Give 0 to ${L.offsetMin.max} minutes (30 days).`;
    } else input.offsetMin = n;
  }
  if (need('recipient')) {
    const r = v.recipient ?? 'guest';
    if (RECIPIENTS.includes(r as Recipient)) input.recipient = r as Recipient;
    else fields.recipient = 'Choose who gets it.';
    // A fixed address goes with its recipient, so one never stays behind the other.
    if (r === 'address') {
      if (typeof v.addressId === 'number' && idOf(v.addressId)) input.addressId = v.addressId;
      else fields.addressId = 'Choose an address.';
    } else input.addressId = null;
  }
  if (has('conditions')) input.conditions = v.conditions;
  if (has('answerFallback')) {
    const text = typeof v.answerFallback === 'string' ? v.answerFallback.trim().replace(/\s+/g, ' ') : null;
    if (text === null || text.length > L.answerFallback || /\{\{|\}\}/.test(text)) fields.answerFallback = `At most ${L.answerFallback} characters, without {{ or }}.`;
    else input.answerFallback = text;
  }
  for (const [key, max, empty] of [
    ['subject', L.subject, 'Write a subject.'],
    ['body', L.body, 'Write the email.'],
  ] as const) {
    if (!need(key)) continue;
    const raw = typeof v[key] === 'string' ? (v[key] as string).replace(/\r\n?/g, '\n') : '';
    const text = key === 'subject' ? raw.replace(/\s+/g, ' ').trim() : raw.trim();
    if (!text) fields[key] = empty;
    else if (text.length > max) fields[key] = `At most ${max} characters.`;
    else {
      // Answers are checked against the service's questions once it is known (`contentProblem`).
      const wrong = templateProblem(text, new Set(answersIn(text)));
      if (wrong) fields[key] = wrong;
      else input[key] = text;
    }
  }
  if (has('texts')) {
    // Their variables as those of the subject and the body: a service's questions once it is known.
    const check = (text: string) => templateProblem(text, new Set(answersIn(text)));
    const parsed = parseTexts(v.texts, {subject: {max: L.subject, check}, body: {max: L.body, long: true, check}, answerFallback: {max: L.answerFallback, check: text => (/\{\{|\}\}/.test(text) ? 'Leave out {{ and }}.' : null)}});
    if ('error' in parsed) fields[textField(parsed)] = parsed.error;
    else if (bytesOf(parsed.texts) > OWN_TEXTS_BYTES) fields.texts = TOO_MUCH;
    else input.texts = parsed.texts;
  }
  if (has('askAttending')) {
    if (typeof v.askAttending !== 'boolean') fields.askAttending = 'Choose on or off.';
    else input.askAttending = v.askAttending;
  }
  if (has('active')) {
    if (typeof v.active !== 'boolean') fields.active = 'Choose on or off.';
    else input.active = v.active;
  } else if (!partial) input.active = true;
  return {input, fields};
}

/** The offset a trigger allows (`at_start`: none; `before_start`: from 5 minutes). */
function offsetProblem(trigger: Trigger, offsetMin: number): string | null {
  if (trigger === 'at_start' && offsetMin !== 0) return 'An email when it starts has no offset.';
  if (trigger === 'before_start' && offsetMin < L.beforeStartMin) return `Send it at least ${L.beforeStartMin} minutes before the start.`;
  return null;
}

/** Only a client's email before the start can ask whether they are coming. */
const ASK_ONLY = 'Only an email to the client before the start can ask this.';
const asksWrongly = (ask: boolean | undefined, trigger: Trigger, recipient: Recipient) => ask === true && (trigger !== 'before_start' || recipient !== 'guest');

/** What only the database knows: whose questions, services, hosts and address these are. Null: all fine. */
async function contentProblem(
  c: Context,
  db: PrismaClient,
  appointmentId: number | null,
  scope: {all: boolean; me: number},
  rule: {subject: string; body: string; texts?: OwnTexts; recipient: Recipient; addressId?: number | null; conditions: Condition[]}
): Promise<Fields | null> {
  const said = RULE_TEXTS.flatMap(field => (Object.entries(rule.texts?.[field] ?? {}) as [Lang, string][]).map(([lang, text]) => ({field, lang, text})));
  const asked = [rule.subject, rule.body, ...said.map(x => x.text)].flatMap(answersIn);
  const questionIds = [...new Set([...asked, ...rule.conditions.flatMap(x => (x.kind === 'answer' ? [x.questionId] : []))])];
  const serviceIds = rule.conditions.flatMap(x => (x.kind === 'service' ? x.ids : []));
  const hostIds = rule.conditions.flatMap(x => (x.kind === 'host' ? x.ids : []));
  const [questions, services, hosts, address] = await Promise.all([
    questionIds.length && appointmentId !== null ? db.inviteeQuestion.findMany({where: {appointmentId, id: {in: questionIds}}, select: {id: true}, take: questionIds.length}) : [],
    serviceIds.length ? db.appointment.count({where: {id: {in: serviceIds}}}) : 0,
    hostIds.length ? db.user.count({where: {id: {in: hostIds}, status: 'active'}}) : 0,
    rule.recipient === 'address' && scope.all && rule.addressId ? db.noticeAddress.findUnique({where: {id: rule.addressId}, select: {confirmedAt: true}}) : null,
  ]);
  const known = new Set(questions.map(q => q.id));
  for (const key of ['subject', 'body'] as const) {
    const wrong = templateProblem(rule[key], known);
    if (wrong) return {[key]: wrong};
  }
  for (const x of said) {
    const wrong = templateProblem(x.text, known);
    if (wrong) return {[textField(x)]: `${englishName(x.lang)}: ${wrong}`};
  }
  if (rule.conditions.some(x => x.kind === 'answer' && !known.has(x.questionId))) return {conditions: 'Choose a question of this appointment.'};
  if (services !== serviceIds.length) return {conditions: 'One of the appointments is gone. Choose again.'};
  if (hosts !== hostIds.length) return {conditions: 'One of the hosts is gone. Choose again.'};
  if (rule.recipient === 'address') {
    // Clients' details leave the site for somebody without an account: whoever manages every service decides that.
    if (!scope.all) return {recipient: 'Only somebody who manages every appointment can send to a shared address.'};
    if (!address) return {addressId: 'Choose an address.'};
    if (!address.confirmedAt) return {addressId: 'This address has not confirmed yet.'};
  }
  return null;
}

const ruleBody = (partial: boolean) =>
  validator('json', (value, c) => {
    const {input, fields} = parseRule(value, partial);
    if (Object.keys(fields).length) return c.json(invalid(fields), 422);
    return input;
  });

const ruleSelect = {
  id: true,
  appointmentId: true,
  trigger: true,
  offsetMin: true,
  recipient: true,
  subject: true,
  body: true,
  active: true,
  askAttending: true,
  askRating: true,
  addressId: true,
  conditions: true,
  answerFallback: true,
  texts: true,
  action: true,
  position: true,
  updatedAt: true,
} satisfies Prisma.NotificationRuleSelect;

type RuleRow = Prisma.NotificationRuleGetPayload<{select: typeof ruleSelect}>;

const toRule = (row: RuleRow): AutomationRule => ({
  id: row.id,
  appointmentId: row.appointmentId,
  trigger: row.trigger as Trigger,
  offsetMin: row.offsetMin,
  recipient: row.recipient as Recipient,
  subject: row.subject,
  body: row.body,
  active: row.active,
  askAttending: row.askAttending,
  askRating: row.askRating,
  addressId: row.addressId,
  conditions: row.conditions as unknown as Condition[],
  answerFallback: row.answerFallback,
  ...textsOf(row.texts),
  ...(row.action ? {action: row.action as unknown as ContactAction} : {}),
  position: row.position,
  updatedAt: row.updatedAt.toISOString(),
});

/** Every rule (`manage`; on the GET, `reading`, `site:setup:read` too) or only those of appointments the viewer, or their team (`reach.ts`), hosts (`manage_own`). */
const scopeOf = (c: Context, reading = false): Promise<Reach> =>
  reading ? readReachOf(c, PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE) : reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE);

/** A rule's WHERE for this viewer: `_own` holders reach only rules of appointments they host. */
const ruleWhere = (id: number, scope: Reach): Prisma.NotificationRuleWhereInput => (scope.all ? {id} : {id, appointment: servicesOfWho(scope)});

/**
 * May the viewer manage this scope (null = every appointment)? The global rules need `manage`; an
 * appointment must exist and, for `_own`, be theirs. One indexed read at most.
 */
async function scopeAllowed(db: PrismaClient, appointmentId: number | null, scope: Reach): Promise<boolean> {
  if (appointmentId === null) return scope.all;
  const found = await db.appointment.findFirst({where: {id: appointmentId, ...servicesOfWho(scope)}, select: {id: true}});
  return Boolean(found);
}

const NO_RUNS: RuleRuns = {lastAt: null, of: 0, skipped: 0};
/** What became of the newest runs of the rules that change contacts (kept 30 days). ONE statement, 100 runs a rule at most. */
async function runsOf(db: Pick<PrismaClient, '$queryRaw'>, ids: number[]): Promise<Map<number, RuleRuns>> {
  if (!ids.length) return new Map();
  const rows = await db.$queryRaw<{id: number; last_at: Date | null; of: number; skipped: number}[]>`
    SELECT r."id", n.last_at, n."of", n.skipped FROM unnest(${ids}::int[]) AS r("id") CROSS JOIN LATERAL (
      SELECT max(x."acted_at") AS last_at, count(*)::int AS "of", (count(*) FILTER (WHERE x."status" <> 'sent'))::int AS skipped
      FROM (SELECT "acted_at", "status" FROM "booking_notices" WHERE "rule_id" = r."id" AND "status" IN ('sent', 'skipped', 'failed') ORDER BY "due_at" DESC LIMIT 100) x
    ) n`;
  return new Map(rows.map(r => [r.id, {lastAt: r.last_at?.toISOString() ?? null, of: r.of, skipped: r.skipped}]));
}

const capOf = (appointmentId: number | null) => (appointmentId === null ? L.globalRules : L.perAppointment);
const notFound = (c: Context) => c.json(problem('not_found', 'No such email.'), 404);
/** For the activity: that it changes contacts, not sends. */
const changes = (action: Prisma.JsonValue | undefined) => (action ? {meta: {action: (action as unknown as ContactAction).kind}} : {});
const noContacts = (c: Context) => c.json(problem('forbidden', 'You can’t change these contacts, so not the automations that do.'), 403);

const scopeQuery = validator('query', (value, c) => {
  const raw = value.appointmentId;
  if (raw === undefined || raw === '') return {appointmentId: null as number | null};
  const id = idOf(raw);
  return id ? {appointmentId: id as number | null} : c.json(problem('not_found', 'No such appointment.'), 404);
});

const orderBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const appointmentId = v.appointmentId === null || v.appointmentId === undefined ? null : idOf(v.appointmentId);
  const ids = Array.isArray(v.ids) ? v.ids.map(idOf) : [];
  if (appointmentId === undefined) return c.json(invalid({appointmentId: 'Choose an appointment, or every appointment.'}), 422);
  if (!ids.length || ids.length > L.globalRules || ids.some(id => id === undefined) || new Set(ids).size !== ids.length) {
    return c.json(invalid({ids: 'Send every automation of this list once, in the new order.'}), 422);
  }
  return {appointmentId, ids: ids as number[]};
});

const builtInBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const {cancelled, noShow} = v;
  const fields: Fields = {};
  if (cancelled !== undefined && typeof cancelled !== 'boolean') fields.cancelled = 'Choose on or off.';
  if (noShow !== undefined && typeof noShow !== 'boolean') fields.noShow = 'Choose on or off.';
  if (cancelled === undefined && noShow === undefined) fields.cancelled = 'Choose on or off.';
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : {cancelled: cancelled as boolean | undefined, noShow: noShow as boolean | undefined};
});

/** For how many services each is on (a meeting with one person is no service of its own). ONE statement. */
async function builtInOf(db: Pick<PrismaClient, '$queryRaw'>): Promise<BuiltInSwitches> {
  const [row] = await db.$queryRaw<{services: number; cancelled: number; no_show: number}[]>`
    SELECT count(*)::int AS "services", (count(*) FILTER (WHERE "notify_cancelled"))::int AS "cancelled", (count(*) FILTER (WHERE "notify_no_show"))::int AS "no_show"
    FROM "appointments" WHERE NOT "one_off"`;
  return {services: row?.services ?? 0, cancelled: row?.cancelled ?? 0, noShow: row?.no_show ?? 0};
}

const previewBody = validator('json', (value, c) => {
  // Seen only, so the address needn't be chosen yet.
  const {input, fields} = parseRule({...(value as object), trigger: 'booked', addressId: 1}, false);
  const wanted: Fields = {};
  for (const key of Object.keys(fields)) if (['subject', 'body', 'recipient'].includes(key) || key.startsWith('texts')) wanted[key] = fields[key]!;
  if (Object.keys(wanted).length) return c.json(invalid(wanted), 422);
  const v = value as Record<string, unknown>;
  const kinds = (Array.isArray(v.conditions) ? v.conditions.slice(0, L.conditions) : []).map(x => ({kind: String((x as {kind?: unknown} | null)?.kind)}));
  return {
    subject: input.subject!,
    body: input.body!,
    recipient: input.recipient!,
    answerFallback: input.answerFallback ?? '',
    texts: input.texts,
    language: typeof v.language === 'string' ? v.language : undefined,
    askAttending: v.askAttending === true,
    askRating: v.askRating === true,
    news: bringsBack({recipient: input.recipient!, conditions: kinds}),
  } satisfies DraftEmail;
});

export const automationRoutes = new Hono()
  .get('/', scopeQuery, withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {appointmentId} = c.req.valid('query');
    const scope = await scopeOf(c, true);
    if (!(await scopeAllowed(c.var.db, appointmentId, scope))) return c.json(problem('not_found', 'No such appointment.'), 404);
    // Bounded by the cap (one page). Index: (appointment_id, position).
    const rows = await c.var.db.notificationRule.findMany({
      where: {appointmentId},
      select: ruleSelect,
      orderBy: [{position: 'asc'}, {id: 'asc'}],
      take: capOf(appointmentId),
    });
    c.header('Cache-Control', 'private, no-store');
    const runs = await runsOf(c.var.db, rows.filter(r => r.action).map(r => r.id));
    return c.json({items: rows.map(r => ({...toRule(r), ...(r.action ? {runs: runs.get(r.id) ?? NO_RUNS} : {})}))});
  })

  .get('/built-in', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE), withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(await builtInOf(c.var.db));
  })

  .put('/built-in', builtInBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE), withDb, async c => {
    const {cancelled, noShow} = c.req.valid('json');
    const db = c.var.db;
    // A template and its hosts' copies change together, so nothing in a copy differs from what its template locks.
    await db.$executeRaw`
      UPDATE "appointments" SET "notify_cancelled" = COALESCE(${cancelled ?? null}::boolean, "notify_cancelled"), "notify_no_show" = COALESCE(${noShow ?? null}::boolean, "notify_no_show"), "updated_at" = now()
      WHERE "notify_cancelled" <> COALESCE(${cancelled ?? null}::boolean, "notify_cancelled") OR "notify_no_show" <> COALESCE(${noShow ?? null}::boolean, "notify_no_show")`;
    for (const [email, on] of [['cancelled', cancelled], ['no_show', noShow]] as const) {
      if (on !== undefined) await audit(db, {actorUserId: c.var.viewer.id, action: on ? 'built_in_email_on' : 'built_in_email_off', target: ['built_in_email', email]});
    }
    return c.json(await builtInOf(db));
  })

  .post('/preview', previewBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const answer = await previewEmail(c.req.url, sampleEmail(c.req.valid('json'), 'automation-preview', await loadBookingSettings(c.var.db))).catch(noKey);
    if (!answer) return c.json(problem('not_connected', NOT_CONNECTED), 503);
    if (!answer.ok) {
      // The platform's own words never reach the screen; the field rules above caught what we can.
      const busy = answer.problem === 'try_later';
      return c.json(problem(busy ? 'try_later' : 'preview_failed', busy ? 'The preview is busy. Try again in a minute.' : 'This email can’t be previewed. Check its text.'), busy ? 503 : 422);
    }
    return c.json({preview: {subject: answer.preview.subject, text: answer.preview.text}});
  })

  // The same email, sent: only ever to the address of whoever asks.
  .post('/test', previewBody, withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const me = c.var.viewer.id!;
    const to = await myAddress(c.var.db, c.var.viewer);
    if (!to) return c.json(problem('no_address', NO_ADDRESS), 409);
    // A key of its own: tests never use up what this account may write to clients.
    if (await overLimit(c, c.var.db, {kind: 'message', key: `test:${me}`})) return tooMany(c);
    const sent = await sendTestEmail(me, to, c.req.valid('json'), await loadBookingSettings(c.var.db));
    c.header('Cache-Control', 'private, no-store');
    return sent.ok ? c.json({to, test: sent.test}) : c.json(problem('not_sent', sent.message), sent.status);
  })

  .post('/', ruleBody(false), withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const scope = await scopeOf(c);
    const appointmentId = input.appointmentId ?? null;
    const wrongOffset = offsetProblem(input.trigger!, input.offsetMin!);
    if (wrongOffset) return c.json(invalid({offsetMin: wrongOffset}), 422);
    if (asksWrongly(input.askAttending, input.trigger!, input.recipient!)) return c.json(invalid({askAttending: ASK_ONLY}), 422);
    const parsed = parseConditions(input.conditions ?? [], appointmentId !== null);
    if ('error' in parsed) return c.json(invalid({conditions: parsed.error}), 422);
    const [allowed, existing] = await Promise.all([
      scopeAllowed(db, appointmentId, scope),
      db.notificationRule.findMany({where: {appointmentId}, select: {position: true}, orderBy: {position: 'desc'}, take: capOf(appointmentId)}),
    ]);
    if (!allowed) return c.json(problem('not_found', 'No such appointment.'), 404);
    const {action} = input;
    if (action && !(await mayChangeContacts(c, db, appointmentId))) return noContacts(c);
    // One that changes the contact has no words and nobody to send to.
    const {subject, body, recipient} = action ? {subject: '', body: '', recipient: 'host' as const} : {subject: input.subject!, body: input.body!, recipient: input.recipient!};
    const wrong = (action && (await actionProblem(db, action))) || (await contentProblem(c, db, appointmentId, scope, {subject, body, texts: input.texts, recipient, addressId: input.addressId, conditions: parsed.conditions}));
    if (wrong) return c.json(invalid(wrong), 422);
    if (existing.length >= capOf(appointmentId)) {
      const where = appointmentId === null ? 'for every appointment' : 'per appointment';
      return c.json(problem('too_many_automations', `At most ${capOf(appointmentId)} emails of your own ${where}. Delete one first.`), 409);
    }
    const row = await db.notificationRule.create({
      data: {
        appointmentId,
        trigger: input.trigger!,
        offsetMin: input.offsetMin!,
        recipient,
        subject,
        body,
        ...(action ? {action: action as unknown as Prisma.InputJsonValue} : {}),
        active: input.active ?? true,
        askAttending: input.askAttending ?? false,
        addressId: input.addressId ?? null,
        conditions: parsed.conditions as unknown as Prisma.InputJsonValue,
        answerFallback: input.answerFallback ?? '',
        ...(input.texts ? {texts: mergeTexts({}, input.texts)} : {}),
        showsContact: await can(c, PERMISSIONS.BOOKING_EMAILS),
        position: Math.min((existing[0]?.position ?? -1) + 1, L.position.max),
      },
      select: ruleSelect,
    });
    await audit(db, {actorUserId: scope.me, action: 'automation_created', target: ['automation', row.id], meta: {appointmentId, trigger: row.trigger, ...(action ? {action: action.kind} : {})}});
    return c.json({rule: toRule(row)}, 201);
  })

  .put('/order', orderBody, withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const {appointmentId, ids} = c.req.valid('json');
    const db = c.var.db;
    const scope = await scopeOf(c);
    if (!(await scopeAllowed(db, appointmentId, scope))) return c.json(problem('not_found', 'No such appointment.'), 404);
    const rows = await db.notificationRule.findMany({where: {appointmentId}, select: {id: true}, take: capOf(appointmentId) + 1});
    const known = new Set(rows.map(r => r.id));
    if (rows.length !== ids.length || ids.some(id => !known.has(id))) {
      return c.json(problem('conflict', 'The list changed meanwhile. Reload it and try again.'), 409);
    }
    // One statement: each rule its new place.
    await db.$executeRaw`
      UPDATE "notification_rules" r SET "position" = u."p", "updated_at" = now()
      FROM unnest(${ids}::int[], ${ids.map((_, i) => i)}::int[]) AS u("id", "p")
      WHERE r."id" = u."id" AND r."appointment_id" IS NOT DISTINCT FROM ${appointmentId}::int`;
    const items = await db.notificationRule.findMany({where: {appointmentId}, select: ruleSelect, orderBy: [{position: 'asc'}, {id: 'asc'}], take: capOf(appointmentId)});
    return c.json({items: items.map(toRule)});
  })

  .patch('/:id', ruleBody(true), withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const input = c.req.valid('json');
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const scope = await scopeOf(c);
    const found = id ? await db.notificationRule.findFirst({where: ruleWhere(id, scope), select: {id: true, appointmentId: true, trigger: true, offsetMin: true, active: true, recipient: true, addressId: true, subject: true, body: true, texts: true, conditions: true, askRating: true, action: true}}) : null;
    if (!found) return notFound(c);
    if (input.action && !found.action) return c.json(invalid({action: FIXED}), 422);
    if (found.action) {
      if (!(await mayChangeContacts(c, db, found.appointmentId))) return noContacts(c);
      if (MESSAGE_KEYS.some(key => input[key] !== undefined)) return c.json(invalid({action: NO_MESSAGE}), 422);
      const wrong = input.action && (await actionProblem(db, input.action));
      if (wrong) return c.json(invalid(wrong), 422);
    }
    // The rating email: its words and its moment are staff's, who gets it and whether it runs at all are not.
    if (found.askRating && input.recipient !== undefined && input.recipient !== 'guest') return c.json(invalid({recipient: 'This email asks the client how it was: it goes to the client.'}), 422);
    if (found.askRating && input.active && !(await loadBookingSettings(db)).ratingsEnabled) return c.json(problem('ratings_off', 'Turn on ratings in Booking settings first.'), 409);
    const trigger = found.trigger as Trigger;
    if (input.offsetMin !== undefined) {
      const wrongOffset = offsetProblem(trigger, input.offsetMin);
      if (wrongOffset) return c.json(invalid({offsetMin: wrongOffset}), 422);
    }
    if (asksWrongly(input.askAttending, trigger, input.recipient ?? (found.recipient as Recipient))) return c.json(invalid({askAttending: ASK_ONLY}), 422);
    // Only what is sent is checked: switching one off or on never trips over a question deleted since.
    const parsed = input.conditions === undefined ? null : parseConditions(input.conditions, found.appointmentId !== null);
    if (parsed && 'error' in parsed) return c.json(invalid({conditions: parsed.error}), 422);
    const rewritten = input.subject !== undefined || input.body !== undefined || input.recipient !== undefined || parsed !== null || input.texts !== undefined;
    if (rewritten) {
      const wrong = await contentProblem(c, db, found.appointmentId, scope, {
        subject: input.subject ?? found.subject,
        body: input.body ?? found.body,
        texts: input.texts,
        recipient: input.recipient ?? (found.recipient as Recipient),
        addressId: input.recipient ? input.addressId : found.addressId,
        conditions: parsed ? parsed.conditions : (found.conditions as unknown as Condition[]),
      });
      if (wrong) return c.json(invalid(wrong), 422);
    }
    const texts = input.texts && mergeTexts(found.texts, input.texts);
    if (texts && bytesOf(texts) > OWN_TEXTS_BYTES) return c.json(invalid({texts: TOO_MUCH}), 422);
    const showsContact = rewritten ? await can(c, PERMISSIONS.BOOKING_EMAILS) : undefined;
    const shift = input.offsetMin !== undefined ? input.offsetMin - found.offsetMin : 0;
    const off = input.active === false && found.active;
    const row = await db.notificationRule.update({
      where: {id: found.id},
      data: {
        ...(input.offsetMin !== undefined ? {offsetMin: input.offsetMin} : {}),
        ...(input.recipient ? {recipient: input.recipient, addressId: input.addressId ?? null} : {}),
        ...(parsed ? {conditions: parsed.conditions as unknown as Prisma.InputJsonValue} : {}),
        ...(input.answerFallback !== undefined ? {answerFallback: input.answerFallback} : {}),
        ...(showsContact !== undefined ? {showsContact} : {}),
        ...(input.subject ? {subject: input.subject} : {}),
        ...(input.body ? {body: input.body} : {}),
        ...(texts ? {texts} : {}),
        ...(input.action ? {action: input.action as unknown as Prisma.InputJsonValue} : {}),
        ...(input.active !== undefined ? {active: input.active} : {}),
        ...(input.askAttending !== undefined ? {askAttending: input.askAttending} : {}),
      },
      select: ruleSelect,
    });
    // Its pending notices follow (one statement, index on rule_id): switched off, cancelled; a new
    // offset, moved by the difference (earlier for "before it starts", later for the rest).
    if (off) {
      await db.$executeRaw`UPDATE "booking_notices" SET "status" = 'cancelled', "claimed_at" = NULL WHERE "rule_id" = ${found.id} AND "status" = 'pending'`;
    } else if (input.active && !found.active && TIMED_TRIGGERS.has(trigger)) {
      // On again: what was planned from the visit's own time comes back, unless that moment is over.
      await db.$executeRaw`
        UPDATE "booking_notices" n SET "status" = 'pending', "due_at" = d."due", "attempts" = 0, "claimed_at" = NULL
        FROM (
          SELECT b."id", b."starts_at", CASE ${trigger}::text
            WHEN 'before_start' THEN b."starts_at" - make_interval(mins => ${row.offsetMin}::int)
            WHEN 'ended' THEN b."ends_at" + make_interval(mins => ${row.offsetMin}::int)
            ELSE b."starts_at" END AS "due"
          FROM "booking_notices" x JOIN "bookings" b ON b."id" = x."booking_id" WHERE x."rule_id" = ${found.id} AND x."status" = 'cancelled' AND b."status" = 'CONFIRMED'
        ) d
        WHERE n."rule_id" = ${found.id} AND n."booking_id" = d."id" AND n."status" = 'cancelled' AND n."armed_for" = d."starts_at" AND d."due" > now() + interval '1 minute'`;
      background(c, kickEffects(c.req.url));
    } else if (shift && row.active) {
      const minutes = trigger === 'before_start' ? -shift : shift;
      await db.$executeRaw`
        UPDATE "booking_notices" SET "due_at" = "due_at" + make_interval(mins => ${minutes}::int)
        WHERE "rule_id" = ${found.id} AND "status" = 'pending'`;
      // Some may be due sooner than the next run.
      background(c, kickEffects(c.req.url));
    }
    if (input.active !== undefined && input.active !== found.active) {
      await audit(db, {actorUserId: scope.me, action: input.active ? 'automation_on' : 'automation_off', target: ['automation', found.id], ...changes(found.action)});
    }
    return c.json({rule: toRule(row)});
  })

  .delete('/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const scope = await scopeOf(c);
    const found = id ? await db.notificationRule.findFirst({where: ruleWhere(id, scope), select: {appointmentId: true, askRating: true, action: true, subject: true}}) : null;
    if (found?.action && !(await mayChangeContacts(c, db, found.appointmentId))) return noContacts(c);
    if (found?.askRating && (await loadBookingSettings(db)).ratingsEnabled) return c.json(problem('ratings_on', 'This email asks clients to rate their appointment. Turn off ratings in Booking settings instead.'), 409);
    // Its notices go with it (cascade, index on rule_id): nothing more is sent for it.
    const {count} = id ? await db.notificationRule.deleteMany({where: ruleWhere(id, scope)}) : {count: 0};
    if (!count) return notFound(c);
    await audit(db, {actorUserId: scope.me, action: 'automation_deleted', target: ['automation', id!], meta: {...changes(found?.action).meta, ...(found?.subject ? {name: withoutTags(found.subject)} : {})}});
    return c.json({ok: true});
  });
