import type {Context} from 'hono';
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {ANSWER_NUMBER_RE, type BookingAnswer, isRotating, SLUG_RE} from '../../lib/booking';
import {answersOf} from '../../lib/booking-page';
import {NOBODY, type Nobody} from '../../lib/host-tags';
import {type Condition, type HistoryRow, opsFor, ROUTING_LIMITS as L, type RoutingChoices, type RoutingInput, type RoutingNumbers, type RoutingQuestion, type RoutingRule, type RoutingSummary, TO_KINDS, type ToKind} from '../../lib/routing';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {CSV_BOM, csvRow} from '../csv';
import {refuseDemo} from '../demo-guard';
import {hostPeople} from '../host-people';
import {isPaused} from '../paused';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {BOOKED, detailOf, formSelect, shownAnswer, toForm, tryForm} from '../routing';
import {isCalendarDate} from '../slots';
import {parseAppointment, safeHttpsUrl, slugify} from './appointments';
import {parseAnswers} from './bookings';

/**
 * Forms that send people to the right place, for staff (docs/API.md; visitors: routes/start.ts):
 *
 *   GET    /site-api/routing                 every form, with its numbers
 *   GET    /site-api/routing/choices         what a rule can send to
 *   GET    /site-api/routing/:id
 *   POST   /site-api/routing                 a whole form (`RoutingInput`)
 *   PUT    /site-api/routing/:id             the same, with the `version` it was read at: a second save at once is told
 *   DELETE /site-api/routing/:id             its history goes with it; bookings stay
 *   POST   /site-api/routing/:id/try         {answers: {place: answer}}: which rule wins and who is left; nothing is kept
 *   GET    /site-api/routing/:id/numbers     answered and booked, per rule
 *   GET    /site-api/routing/:id/history     ?rule=&booked=&before=: 90 days, newest first, 50 at a time
 *   GET    /site-api/routing/:id/history.csv the same, as a file (at most 5,000 rows)
 *
 * Making forms is for `site:appointment:manage`: a form can send to any service. The history holds what clients wrote: it needs
 * `site:booking:read`, the file `site:booking:export` too; whole addresses and numbers `site:booking:emails`.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the form.'), fields});
const notFound = (c: Context) => c.json(problem('not_found', 'No such form.'), 404);
const objectOf = (raw: unknown) => (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
const idOf = (value: unknown) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 && n < 2 ** 31 ? n : undefined;
};
const isUnique = (error: unknown) => (error as {code?: unknown} | null)?.code === 'P2002';
const TAKEN = {slug: 'That address is taken. Choose another.'};

/** One condition, checked against its question; a string = why not. Pure. */
export function parseCondition(raw: unknown, questions: readonly RoutingQuestion[]): Condition | string {
  const v = objectOf(raw);
  const q = typeof v.question === 'number' ? questions[v.question] : undefined;
  if (!q) return 'Choose a question.';
  const op = opsFor(q.kind).find(o => o === v.op);
  if (!op) return `Choose how to compare “${q.label}”.`;
  const list = Array.isArray(v.values) ? v.values : [];
  const values = [...new Set(list.filter((x): x is string => typeof x === 'string').map(x => x.trim()).filter(Boolean))];
  if (!values.length || values.length !== list.length || values.length > (op === 'one_of' ? L.oneOf : 1)) return op === 'one_of' ? `Give 1 to ${L.oneOf} different answers for “${q.label}”.` : `Give one answer for “${q.label}”.`;
  if (values.some(x => x.length > L.value)) return `Use at most ${L.value} characters for an answer.`;
  const offered = answersOf(q);
  if (offered.length && values.some(x => !offered.includes(x))) return `Choose one of the answers of “${q.label}”.`;
  if (q.kind === 'number' && values.some(x => !ANSWER_NUMBER_RE.test(x))) return `Give a number for “${q.label}”.`;
  if (q.kind === 'date' && values.some(x => !isCalendarDate(x))) return `Give a date like 2026-03-14 for “${q.label}”.`;
  return {question: v.question as number, op, values};
}

/** One rule, checked; `last`: "otherwise", which has no conditions. A string = why not. Pure. */
export function parseRule(raw: unknown, questions: readonly RoutingQuestion[], last: boolean): RoutingRule | string {
  const v = objectOf(raw);
  const name = typeof v.name === 'string' ? v.name.trim() : '';
  if (name.length > L.ruleName) return `Use at most ${L.ruleName} characters for a rule’s name.`;
  const list = last ? [] : v.conditions;
  if (!Array.isArray(list) || (!last && (!list.length || list.length > L.conditions))) return `Give each rule 1 to ${L.conditions} conditions.`;
  const conditions: Condition[] = [];
  for (const item of list) {
    const c = parseCondition(item, questions);
    if (typeof c === 'string') return c;
    conditions.push(c);
  }
  const to = TO_KINDS.find(k => k === v.to);
  if (!to) return 'Choose where each rule leads.';
  const place = to === 'SERVICE' || to === 'HOST' || to === 'GROUP';
  const toId = place && typeof v.toId === 'number' ? (idOf(v.toId) ?? null) : null;
  if (place && !toId) return to === 'SERVICE' ? 'Choose an appointment.' : to === 'HOST' ? 'Choose a host.' : 'Choose a team.';
  let toText = place || typeof v.toText !== 'string' ? '' : v.toText.trim();
  if (to === 'LINK') {
    const url = toText.length <= L.url ? safeHttpsUrl(toText) : null;
    if (!url || url.length > L.url) return 'Give a link that starts with https://.';
    toText = url;
  }
  if (to === 'MESSAGE' && (!toText || toText.length > L.text)) return `Write a message of 1 to ${L.text} characters.`;
  const asked = to === 'SERVICE' && v.tags !== undefined ? v.tags : [];
  if (!Array.isArray(asked) || asked.length > L.tags || asked.some(t => typeof t !== 'number' || !idOf(t))) return `Choose at most ${L.tags} skills or languages.`;
  const tags = [...new Set(asked as number[])];
  const nobody: Nobody = tags.length && (NOBODY as readonly unknown[]).includes(v.nobody) ? (v.nobody as Nobody) : 'ANYONE';
  const nobodyText = nobody === 'MESSAGE' && typeof v.nobodyText === 'string' ? v.nobodyText.trim() : '';
  if (nobody === 'MESSAGE' && (!nobodyText || nobodyText.length > L.nobodyText)) return `Write what people read when nobody has it, in 1 to ${L.nobodyText} characters.`;
  const id = typeof v.id === 'number' ? idOf(v.id) : undefined;
  return {...(id ? {id} : {}), name, matchAll: v.matchAll !== false, conditions, to, toId, toText, tags, nobody, nobodyText};
}

/** A whole form, field by field. The questions follow the rules of a service's own. Pure. */
export function parseForm(raw: unknown): {input: RoutingInput; fields: Fields} {
  const v = objectOf(raw);
  const fields: Fields = {};
  const title = typeof v.title === 'string' ? v.title.trim() : '';
  if (!title || title.length > L.title) fields.title = `A title needs 1 to ${L.title} characters.`;
  const slug = typeof v.slug === 'string' ? v.slug.trim().toLowerCase() : '';
  if (slug && (!SLUG_RE.test(slug) || slug.length < L.slug.min || slug.length > L.slug.max || slug === 'carry')) fields.slug = `Use ${L.slug.min} to ${L.slug.max} lower-case letters, digits and dashes, like get-started.`;
  const intro = typeof v.intro === 'string' ? v.intro.trim() : '';
  if (intro.length > L.intro) fields.intro = `Use at most ${L.intro} characters.`;
  if (v.live !== undefined && typeof v.live !== 'boolean') fields.live = 'Choose live or draft.';
  const asked = parseAppointment({questions: v.questions ?? []}, true);
  const questions = (asked.input.questions ?? []).map(({id: _id, ...q}) => q);
  if (asked.fields.questions) fields.questions = asked.fields.questions;
  else if (questions.length > L.questions) fields.questions = `Add at most ${L.questions} questions.`;
  else if (!questions.length && v.live === true) fields.questions = 'Add a question before it goes live.';
  const rules: RoutingRule[] = [];
  const list = v.rules ?? [];
  if (!Array.isArray(list) || list.length > L.rules) fields.rules = `Add at most ${L.rules} rules.`;
  else if (!fields.questions) {
    for (const [i, item] of list.entries()) {
      const r = parseRule(item, questions, false);
      if (typeof r === 'string') {
        fields[`rules.${i}`] = r;
        break;
      }
      rules.push(r);
    }
  }
  const last = parseRule(v.last, questions, true);
  if (typeof last === 'string') fields.last = last;
  return {input: {title, slug, intro, live: v.live === true, questions, rules, last: typeof last === 'string' ? ({} as RoutingRule) : last}, fields};
}

const formBody = validator('json', (value, c) => {
  const {input, fields} = parseForm(value);
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  const version = objectOf(value).version;
  return {input, version: typeof version === 'number' && Number.isSafeInteger(version) ? version : 0};
});

const historyQuery = validator('query', (value, c) => {
  const rule = value.rule === 'last' || value.rule === undefined || value.rule === '' ? (value.rule ?? '') : idOf(value.rule);
  const before = value.before === undefined || value.before === '' ? '' : /^\d{1,18}$/.test(String(value.before)) ? String(value.before) : undefined;
  if (rule === undefined || before === undefined) return c.json(invalid({rule: 'Choose a rule from the list.'}), 422);
  return {rule: rule as number | 'last' | '', booked: value.booked === 'yes' ? ('yes' as const) : value.booked === 'no' ? ('no' as const) : null, before};
});

const size = bodyLimit({maxSize: 60 * 1024, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)});
const read = [withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE), withDb] as const;
const manage = [withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE), withDb] as const;
const write = [withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE), withDb] as const;
/** What clients wrote. */
const history = [withViewer, requireAuth, requirePermission(PERMISSIONS.APPOINTMENT_MANAGE), requirePermission(PERMISSIONS.BOOKING_READ), withDb] as const;

const readForm = async (db: Pick<PrismaClient, 'routingForm'>, id: number) => {
  const row = await db.routingForm.findUnique({where: {id}, select: formSelect});
  return row && toForm(row);
};

/** Everything the rules lead to or ask for is there; else why not, by rule. ONE statement. */
async function missingOf(tx: Prisma.TransactionClient, rules: readonly RoutingRule[]): Promise<Fields | null> {
  const ids = (to: ToKind) => [...new Set(rules.flatMap(r => (r.to === to && r.toId ? [r.toId] : [])))];
  const tags = [...new Set(rules.flatMap(r => r.tags))];
  const [found] = await tx.$queryRaw<{services: number[] | null; robins: number[] | null; hosts: number[] | null; teams: number[] | null; tags: number[] | null}[]>`
    SELECT
      ARRAY(SELECT "id" FROM "appointments" WHERE "id" = ANY(${ids('SERVICE')}::int[]) AND NOT "is_template" AND NOT "one_off") AS "services",
      ARRAY(SELECT "id" FROM "appointments" WHERE "id" = ANY(${ids('SERVICE')}::int[]) AND "assignment" IN ('ROUND_ROBIN', 'FIXED_ROTATING')) AS "robins",
      ARRAY(SELECT "id" FROM "users" WHERE "id" = ANY(${ids('HOST')}::int[]) AND "status" = 'active') AS "hosts",
      ARRAY(SELECT "id" FROM "host_groups" WHERE "id" = ANY(${ids('GROUP')}::int[])) AS "teams",
      ARRAY(SELECT "id" FROM "host_tags" WHERE "id" = ANY(${tags}::int[])) AS "tags"`;
  const have = {SERVICE: found?.services ?? [], HOST: found?.hosts ?? [], GROUP: found?.teams ?? []};
  for (const [i, r] of rules.entries()) {
    const key = i === rules.length - 1 ? 'last' : `rules.${i}`;
    if ((r.to === 'SERVICE' || r.to === 'HOST' || r.to === 'GROUP') && !have[r.to].includes(r.toId!)) return {[key]: 'What it leads to is gone. Choose another.'};
    if (r.tags.some(t => !(found?.tags ?? []).includes(t))) return {[key]: 'A skill or language is gone from the list. Choose again.'};
    if (r.tags.length && !(found?.robins ?? []).includes(r.toId!)) return {[key]: 'Skills and languages only choose among the hosts of a round robin.'};
  }
  return null;
}

/** The questions and the rules as sent, "otherwise" last. A question keeps its id by its place, a rule by its own. */
async function writeParts(tx: Prisma.TransactionClient, formId: number, input: RoutingInput): Promise<void> {
  const questions = input.questions.map((q, position) => ({position, label: q.label, kind: q.kind, required: q.required, choices: q.options, at: q.showIf?.position ?? null, answer: q.showIf?.answer ?? null}));
  await tx.$executeRaw`DELETE FROM "routing_questions" WHERE "form_id" = ${formId} AND "position" >= ${questions.length}`;
  await tx.$executeRaw`
    INSERT INTO "routing_questions" ("form_id", "position", "label", "kind", "required", "choices", "show_if_position", "show_if_answer")
    SELECT ${formId}, q."position", q."label", q."kind", q."required", q."choices", q."at", q."answer"
    FROM jsonb_to_recordset(${JSON.stringify(questions)}::jsonb) AS q("position" int, "label" text, "kind" text, "required" boolean, "choices" jsonb, "at" int, "answer" text)
    ON CONFLICT ("form_id", "position") DO UPDATE SET "label" = EXCLUDED."label", "kind" = EXCLUDED."kind", "required" = EXCLUDED."required",
      "choices" = EXCLUDED."choices", "show_if_position" = EXCLUDED."show_if_position", "show_if_answer" = EXCLUDED."show_if_answer"`;
  const own = new Set((await tx.routingRule.findMany({where: {formId}, select: {id: true}, take: L.rules + 1})).map(r => r.id));
  const used = new Set<number>();
  const rules = [...input.rules, input.last].map((r, position, all) => {
    // Only a rule of this form, and each once: anything else is a new one.
    const id = r.id && own.has(r.id) && !used.has(r.id) ? r.id : null;
    if (id) used.add(id);
    return {
      id, position, name: r.name, is_last: position === all.length - 1, match_all: r.matchAll, conditions: r.conditions, to_kind: r.to,
      service: r.to === 'SERVICE' ? r.toId : null, host: r.to === 'HOST' ? r.toId : null, team: r.to === 'GROUP' ? r.toId : null,
      url: r.to === 'LINK' ? r.toText : null, text: r.to === 'MESSAGE' ? r.toText : null, nobody: r.nobody, nobody_text: r.nobodyText,
    };
  });
  const rows = Prisma.sql`jsonb_to_recordset(${JSON.stringify(rules)}::jsonb) AS r("id" int, "position" int, "name" text, "is_last" boolean, "match_all" boolean, "conditions" jsonb, "to_kind" text,
    "service" int, "host" int, "team" int, "url" text, "text" text, "nobody" text, "nobody_text" text)`;
  await tx.routingRule.deleteMany({where: {formId, id: {notIn: [...used]}}});
  // One "otherwise" a form: the old one steps back before another takes its place.
  await tx.$executeRaw`UPDATE "routing_rules" SET "is_last" = false WHERE "form_id" = ${formId} AND "is_last"`;
  await tx.$executeRaw`
    UPDATE "routing_rules" x SET "position" = r."position", "name" = r."name", "is_last" = r."is_last", "match_all" = r."match_all", "conditions" = r."conditions", "to_kind" = r."to_kind",
      "to_appointment_id" = r."service", "to_host_id" = r."host", "to_group_id" = r."team", "to_url" = r."url", "to_text" = r."text", "nobody" = r."nobody", "nobody_text" = r."nobody_text"
    FROM ${rows} WHERE x."id" = r."id" AND x."form_id" = ${formId}`;
  await tx.$executeRaw`
    INSERT INTO "routing_rules" ("form_id", "position", "name", "is_last", "match_all", "conditions", "to_kind", "to_appointment_id", "to_host_id", "to_group_id", "to_url", "to_text", "nobody", "nobody_text")
    SELECT ${formId}, r."position", r."name", r."is_last", r."match_all", r."conditions", r."to_kind", r."service", r."host", r."team", r."url", r."text", r."nobody", r."nobody_text"
    FROM ${rows} WHERE r."id" IS NULL`;
  const tags = [...input.rules, input.last].flatMap((r, position) => r.tags.map(tag => ({position, tag})));
  await tx.$executeRaw`DELETE FROM "routing_rule_tags" WHERE "rule_id" IN (SELECT "id" FROM "routing_rules" WHERE "form_id" = ${formId})`;
  if (tags.length) {
    await tx.$executeRaw`
      INSERT INTO "routing_rule_tags" ("rule_id", "tag_id")
      SELECT x."id", t."tag" FROM jsonb_to_recordset(${JSON.stringify(tags)}::jsonb) AS t("position" int, "tag" int)
      JOIN "routing_rules" x ON x."form_id" = ${formId} AND x."position" = t."position"`;
  }
}

type EntryRow = {id: bigint; created_at: Date; answers: BookingAnswer[]; email: string | null; rule_name: string; to_kind: ToKind; to_label: string; booking_id: number | null};

/** The history of one form, newest first; the booking only once it is one. */
const entries = (db: PrismaClient, formId: number, q: {rule: number | 'last' | ''; booked: 'yes' | 'no' | null; before: string}, take: number) => db.$queryRaw<EntryRow[]>`
  SELECT e."id", e."created_at", e."answers", e."email", e."rule_name", e."to_kind", e."to_label", CASE WHEN ${BOOKED} THEN e."booking_id" END AS "booking_id"
  FROM "routing_entries" e
  WHERE e."form_id" = ${formId} AND e."created_at" > now() - make_interval(days => ${L.historyDays})
    ${q.before ? Prisma.sql`AND e."id" < ${q.before}::bigint` : Prisma.empty}
    ${q.rule === 'last' ? Prisma.sql`AND e."rule_id" IN (SELECT "id" FROM "routing_rules" WHERE "form_id" = ${formId} AND "is_last")` : q.rule ? Prisma.sql`AND e."rule_id" = ${q.rule}` : Prisma.empty}
    ${q.booked === 'yes' ? Prisma.sql`AND ${BOOKED}` : q.booked === 'no' ? Prisma.sql`AND NOT ${BOOKED}` : Prisma.empty}
  ORDER BY e."id" DESC LIMIT ${take}`;

const answersOfRow = (row: EntryRow, full: boolean) => (Array.isArray(row.answers) ? row.answers : []).map(a => shownAnswer(a, full));

export const routingRoutes = new Hono()
  .get('/', ...read, async c => {
    // At most `L.forms` rows, so one page. The numbers: one pass over the entries the site keeps (90 days).
    const items = await c.var.db.$queryRaw<RoutingSummary[]>`
      SELECT f."id", f."title", f."slug", f."status" = 'LIVE' AS "live",
        (SELECT count(*) FROM "routing_questions" q WHERE q."form_id" = f."id")::int AS "questions",
        (SELECT count(*) FROM "routing_rules" r WHERE r."form_id" = f."id" AND NOT r."is_last")::int AS "rules",
        COALESCE(n."answered", 0) AS "answered", COALESCE(n."booked", 0) AS "booked"
      FROM "routing_forms" f LEFT JOIN (
        SELECT e."form_id", count(*)::int AS "answered", (count(*) FILTER (WHERE ${BOOKED}))::int AS "booked" FROM "routing_entries" e GROUP BY e."form_id"
      ) n ON n."form_id" = f."id"
      ORDER BY lower(f."title"), f."id" LIMIT ${L.forms}`;
    c.header('Cache-Control', 'private, no-store');
    return c.json({items});
  })

  .get('/choices', ...read, async c => {
    const db = c.var.db;
    const [services, hosts, pages, teams, tags] = await Promise.all([
      db.appointment.findMany({where: {isTemplate: false, oneOff: false}, select: {id: true, title: true, status: true, assignment: true, paused: true, pausedUntil: true}, orderBy: [{title: 'asc'}, {id: 'asc'}], take: 500}),
      hostPeople(db),
      db.hostProfile.findMany({where: {pageOn: true, slug: {not: null}}, select: {userId: true}, take: 1000}),
      db.hostGroup.findMany({select: {id: true, name: true, pageOn: true}, orderBy: {name: 'asc'}, take: 50}),
      db.hostTag.findMany({select: {id: true, kind: true, name: true}, orderBy: [{kind: 'asc'}, {name: 'asc'}], take: 200}),
    ]);
    const open = new Set(pages.map(p => p.userId));
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      services: services.map(s => ({id: s.id, title: s.title, live: s.status === 'LIVE', paused: isPaused(s), roundRobin: isRotating(s.assignment)})),
      hosts: hosts.map(h => ({id: h.id, name: h.name, pageOn: open.has(h.id)})),
      teams,
      tags,
    } satisfies RoutingChoices);
  })

  .get('/:id', ...read, async c => {
    const id = idOf(c.req.param('id'));
    const form = id ? await readForm(c.var.db, id) : null;
    c.header('Cache-Control', 'private, no-store');
    return form ? c.json({form: detailOf(form)}) : notFound(c);
  })

  .post('/', size, formBody, ...write, async c => {
    const {input} = c.req.valid('json');
    const db = c.var.db;
    const base = input.slug || slugify(input.title).slice(0, 50).replace(/-+$/, '');
    let slug = base.length < L.slug.min || base === 'carry' ? `form-${base}`.replace(/-+$/, '') : base;
    let made: number | 'full' | Fields | undefined;
    for (let attempt = 0; made === undefined; attempt++) {
      try {
        made = await db.$transaction(async tx => {
          // Two at once can't pass the most a site keeps.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('routing_forms'), 0)`;
          if ((await tx.routingForm.count()) >= L.forms) return 'full' as const;
          const missing = await missingOf(tx, [...input.rules, input.last]);
          if (missing) return missing;
          const form = await tx.routingForm.create({data: {title: input.title, slug, intro: input.intro, status: input.live ? 'LIVE' : 'DRAFT'}, select: {id: true}});
          await writeParts(tx, form.id, input);
          return form.id;
        });
      } catch (error) {
        if (!isUnique(error)) throw error;
        // A chosen address is the person's to change; a made one gets a suffix, once.
        if (input.slug || attempt) return c.json(invalid(TAKEN), 409);
        slug = `${slug}-${crypto.randomUUID().slice(0, 6)}`;
      }
    }
    if (made === 'full') return c.json(problem('too_many_forms', `A site has at most ${L.forms} forms. Delete one first.`), 409);
    if (typeof made === 'object') return c.json(invalid(made), 422);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'routing_form_created', target: ['routing_form', made], meta: {live: input.live, rules: input.rules.length}});
    return c.json({form: detailOf((await readForm(db, made))!)}, 201);
  })

  .put('/:id', size, formBody, ...write, async c => {
    const {input, version} = c.req.valid('json');
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    if (!id) return notFound(c);
    let done: 'gone' | 'changed' | Fields | null;
    try {
      done = await db.$transaction(async tx => {
        const [row] = await tx.$queryRaw<{version: number}[]>`SELECT "version" FROM "routing_forms" WHERE "id" = ${id} FOR UPDATE`;
        if (!row) return 'gone' as const;
        if (row.version !== version) return 'changed' as const;
        const missing = await missingOf(tx, [...input.rules, input.last]);
        if (missing) return missing;
        await tx.routingForm.update({
          where: {id},
          data: {title: input.title, ...(input.slug ? {slug: input.slug} : {}), intro: input.intro, status: input.live ? 'LIVE' : 'DRAFT', version: {increment: 1}},
          select: {id: true},
        });
        await writeParts(tx, id, input);
        return null;
      });
    } catch (error) {
      if (isUnique(error)) return c.json(invalid(TAKEN), 409);
      throw error;
    }
    if (done === 'gone') return notFound(c);
    if (done === 'changed') return c.json(problem('changed', 'Somebody else just changed this form. Reload the page to see it, then change it again.'), 409);
    if (done) return c.json(invalid(done), 422);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'routing_form_changed', target: ['routing_form', id], meta: {live: input.live, rules: input.rules.length}});
    const form = await readForm(db, id);
    return form ? c.json({form: detailOf(form)}) : notFound(c);
  })

  .delete('/:id', ...write, async c => {
    const id = idOf(c.req.param('id'));
    const {count} = id ? await c.var.db.routingForm.deleteMany({where: {id}}) : {count: 0};
    if (!count) return notFound(c);
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'routing_form_deleted', target: ['routing_form', id!]});
    return c.json({ok: true});
  })

  .post('/:id/try', size, validator('json', value => ({answers: objectOf(objectOf(value).answers)})), ...manage, async c => {
    const id = idOf(c.req.param('id'));
    const form = id ? await readForm(c.var.db, id) : null;
    if (!form) return notFound(c);
    // The editor knows its questions by their place: so do the answers here, and the errors.
    const given = c.req.valid('json').answers;
    const {answers, fields} = parseAnswers(form.questions, Object.fromEntries(form.questions.map((q, i) => [q.id, given[String(i)]])));
    if (Object.keys(fields).length) return c.json(invalid(Object.fromEntries(form.questions.flatMap((q, i) => (fields[`answers.${q.id}`] ? [[`answers.${i}`, fields[`answers.${q.id}`]!]] : [])))), 422);
    c.header('Cache-Control', 'private, no-store');
    return c.json({result: await tryForm(c.var.db, form, answers)});
  })

  .get('/:id/numbers', ...history, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    if (!id || !(await db.routingForm.findUnique({where: {id}, select: {id: true}}))) return notFound(c);
    const rows = await db.$queryRaw<{rule_id: number | null; name: string | null; is_last: boolean | null; answered: number; booked: number}[]>`
      SELECT COALESCE(r."id", n."rule_id") AS "rule_id", r."name", r."is_last", COALESCE(n."answered", 0) AS "answered", COALESCE(n."booked", 0) AS "booked"
      FROM (SELECT "id", "name", "is_last", "position" FROM "routing_rules" WHERE "form_id" = ${id}) r
      FULL JOIN (
        SELECT e."rule_id", count(*)::int AS "answered", (count(*) FILTER (WHERE ${BOOKED}))::int AS "booked"
        FROM "routing_entries" e WHERE e."form_id" = ${id} AND e."created_at" > now() - make_interval(days => ${L.historyDays}) GROUP BY e."rule_id"
      ) n ON n."rule_id" = r."id"
      ORDER BY r."is_last" NULLS LAST, r."position"`;
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      rules: rows.map(r => ({ruleId: r.rule_id, name: r.rule_id === null ? 'Rules that are gone' : r.is_last ? 'Otherwise' : (r.name ?? ''), answered: r.answered, booked: r.booked})),
    } satisfies RoutingNumbers);
  })

  .get('/:id/history', historyQuery, ...history, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    if (!id || !(await db.routingForm.findUnique({where: {id}, select: {id: true}}))) return notFound(c);
    const [rows, full] = await Promise.all([entries(db, id, c.req.valid('query'), L.historyPage + 1), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    const page = rows.slice(0, L.historyPage);
    c.header('Cache-Control', 'private, no-store');
    return c.json({
      items: page.map(
        (r): HistoryRow => ({
          id: String(r.id),
          at: new Date(r.created_at).toISOString(),
          answers: answersOfRow(r, full),
          email: r.email && (full ? r.email : shownAnswer({questionId: 0, label: '', kind: 'email', value: r.email}, false).value),
          rule: r.rule_name,
          to: r.to_kind,
          label: r.to_label,
          bookingId: r.booking_id,
        })
      ),
      nextBefore: rows.length > page.length ? String(page.at(-1)!.id) : null,
    });
  })

  .get('/:id/history.csv', historyQuery, ...history, refuseDemo, requirePermission(PERMISSIONS.BOOKING_EXPORT), async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const form = id ? await readForm(db, id) : null;
    if (!form) return notFound(c);
    const [rows, full] = await Promise.all([entries(db, form.id, {...c.req.valid('query'), before: ''}, L.csvRows), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    // A column for each question there is now; what was asked before is in the last one.
    const labels = [...new Set(form.questions.map(q => q.label))];
    let csv = CSV_BOM + csvRow(['When (UTC)', ...labels, 'Other answers', 'Rule', 'Sent to', 'Booked', 'Booking']);
    for (const r of rows) {
      const answers = answersOfRow(r, full);
      csv += csvRow([
        new Date(r.created_at),
        ...labels.map(l => answers.find(a => a.label === l)?.value ?? ''),
        answers.filter(a => !labels.includes(a.label)).map(a => `${a.label}: ${a.value}`).join('; '),
        r.rule_name || 'Otherwise',
        r.to_label,
        r.booking_id ? 'Yes' : 'No',
        r.booking_id,
      ]);
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'routing_history_exported', target: ['routing_form', form.id], meta: {rows: rows.length}});
    c.header('Cache-Control', 'private, no-store');
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="${form.slug}-answers.csv"`);
    return c.body(csv);
  });
