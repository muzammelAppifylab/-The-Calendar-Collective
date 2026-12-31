import {Hono} from 'hono';

import {answerTag, AUTOMATION_LIMITS, type Condition} from '../../lib/automations';
import {BOOKING_LIMITS as L, type DuplicatedAppointment, NOT_COPIED, type NotCopied} from '../../lib/booking';
import {slugify} from '../../lib/slug';
import type {Prisma} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {idempotencyKeyOf, IdempotencyConflict, idempotent} from '../../platform/idempotency';
import {can} from '../can';
import {mayChangeContacts} from '../contact-actions';
import {bookableHosts, CANT_HOST} from '../host-people';
import {PERMISSIONS} from '../permissions';
import {type Reach, reachesHost, reachOf, servicesOfWho} from '../reach';
import {isSlugTaken} from './appointments';

/**
 * "Duplicate": a draft copy of a service, with everything that defines it.
 *
 *   POST /site-api/appointments/manage/:id/duplicate   + Idempotency-Key → 201 {id, slug, title, emailsLeftOut, notCopied}
 *
 * Its columns are copied by leaving out what is the original's own (`omit` below), so a new setting is copied without a
 * change here. A new list (a table of its own) has to be added to `parts`. Never copied: bookings and what clients left,
 * links, coupons, polls, the picture (one service's only), whose turn it is, and the link to a template. Its title in other
 * languages neither: that is the original's name. What the original has that the copy lacks is named (`notCopied`).
 *
 * Whoever may make a service like it may copy it: its host and the hosts of its pool have to be in the viewer's reach.
 */
const COPY = ' (copy)';

type Tx = Prisma.TransactionClient;

/** Why no copy was made: thrown inside the transaction, so nothing of it stays. */
class Refused extends Error {
  constructor(
    readonly code: string,
    readonly words: string,
    readonly status: 403 | 404 | 409
  ) {
    super(code);
  }
}

/** A stored row to write again: a null is left to the column's default (a JSON column takes no plain null). */
type Filled<T> = {[K in keyof T]: Exclude<T[K], null> extends Prisma.JsonValue ? (Prisma.JsonValue extends Exclude<T[K], null> ? Prisma.InputJsonValue : Exclude<T[K], null>) : Exclude<T[K], null>};
const filled = <T extends object>(row: T) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as Filled<T>;

/** `Intro call (copy)`, the title cut to fit, never through a character. */
export const copyTitle = (title: string) =>
  title
    .slice(0, L.title - COPY.length)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd() + COPY;

/** The answers a text names (`{{answer_12}}`), as the copy's own questions; one it doesn't know stays as it is. Pure. */
export const copyAnswers = (text: string, ids: ReadonlyMap<number, number>) =>
  text.replace(/\{\{\s*answer_([1-9]\d{0,9})\s*\}\}/g, (tag, id: string) => (ids.has(Number(id)) ? `{{${answerTag(ids.get(Number(id))!)}}}` : tag));

/** The same in every string of a rule's texts in other languages. */
const copyTexts = (value: Prisma.JsonValue, ids: ReadonlyMap<number, number>): Prisma.InputJsonValue =>
  typeof value === 'string'
    ? copyAnswers(value, ids)
    : value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, copyTexts(inner ?? '', ids)]))
      : (value as Prisma.InputJsonValue);

const copyConditions = (conditions: Prisma.JsonValue, ids: ReadonlyMap<number, number>, service: {from: number; to: number}) =>
  (conditions as unknown as Condition[]).map(x =>
    x.kind === 'answer' ? {...x, questionId: ids.get(x.questionId) ?? x.questionId} : x.kind === 'service' ? {...x, ids: x.ids.map(id => (id === service.from ? service.to : id))} : x
  ) as unknown as Prisma.InputJsonValue;

/** Every list a service is made of. Its child rows are bounded where they are saved. */
const parts = {
  weeklyHours: {omit: {id: true, appointmentId: true, scheduleId: true, createdAt: true, updatedAt: true}, orderBy: {id: 'asc'}},
  dateOverrides: {omit: {id: true, appointmentId: true, scheduleId: true, createdAt: true, updatedAt: true}, orderBy: {id: 'asc'}},
  extraHours: {omit: {id: true, appointmentId: true, createdAt: true}, orderBy: {id: 'asc'}},
  questions: {omit: {appointmentId: true, sourceId: true, createdAt: true, updatedAt: true}, orderBy: [{position: 'asc'}, {id: 'asc'}]},
  prices: {omit: {appointmentId: true, createdAt: true}},
  lengthPrices: {omit: {appointmentId: true}},
  locations: {omit: {appointmentId: true}},
  // Nobody's turn yet: the counts start over.
  pool: {omit: {appointmentId: true, rrCount: true, lastAssignedAt: true, countsSince: true}},
  combos: {omit: {appointmentId: true}},
  automations: {where: {askRating: false}, omit: {id: true, appointmentId: true, createdAt: true, updatedAt: true}, orderBy: [{position: 'asc'}, {id: 'asc'}]},
} satisfies Prisma.AppointmentInclude;

interface Made {
  id: number;
  slug: string;
  title: string;
  emailsLeftOut: number;
  notCopied: NotCopied[];
}

/** What points at the original and not at its copy: the owner is told, and adds what they want. */
async function leftBehind(tx: Tx, id: number): Promise<NotCopied[]> {
  const [has] = await tx.$queryRaw<Record<NotCopied, boolean>[]>`
    SELECT EXISTS (SELECT 1 FROM "appointments" WHERE "id" = ${id} AND "banner_file_id" IS NOT NULL) AS "picture",
      EXISTS (SELECT 1 FROM "coupons" WHERE "appointment_id" = ${id} AND "closed_at" IS NULL AND ("expires_at" IS NULL OR "expires_at" > now())) AS "coupons",
      EXISTS (SELECT 1 FROM "package_services" WHERE "appointment_id" = ${id}) AS "packages",
      EXISTS (SELECT 1 FROM "notification_rules" WHERE "appointment_id" IS NULL
        AND "conditions" @> jsonb_build_array(jsonb_build_object('kind', 'service', 'ids', jsonb_build_array(${id}::int)))) AS "emails",
      EXISTS (SELECT 1 FROM "calendar_skips" WHERE "appointment_id" = ${id}) AS "calendars",
      EXISTS (SELECT 1 FROM "limit_group_services" WHERE "appointment_id" = ${id}) AS "limits"`;
  return NOT_COPIED.filter(part => has?.[part]);
}

async function duplicate(tx: Tx, id: number, reach: Reach, seesContact: boolean, contacts: boolean, plainSlug: boolean): Promise<Made> {
  const where = {id, ...servicesOfWho(reach)};
  // An edit of it holds this lock while it writes, so a copy never has half of one. A booking is not held up by it.
  await tx.$queryRaw`SELECT "id" FROM "appointments" WHERE "id" = ${id} FOR SHARE`;
  const found = await tx.appointment.findFirst({
    where,
    omit: {slug: true, status: true, paused: true, pausedText: true, pausedUntil: true, bannerFileId: true, bannerUrl: true, createdBy: true, createdAt: true, updatedAt: true},
    include: {...parts, poll: {select: {id: true}}},
  });
  if (!found) throw new Refused('not_found', 'No such appointment.', 404);
  const {id: from, isTemplate, templateId: _t, oneOff, poll, groupId, matchQuestionId, weeklyHours, dateOverrides, extraHours, questions, prices, lengthPrices, locations, pool, combos, automations, ...columns} = found;
  if (isTemplate) throw new Refused('not_allowed', 'A template can’t be duplicated. Make a new one in Templates.', 409);
  if (oneOff || poll) throw new Refused('not_allowed', 'This was made for one meeting, so it can’t be duplicated. Make a new one instead.', 409);

  // As for a new service: only for a host the viewer looks after, with hosts they may choose, all of whom can host.
  const people = [...new Set([...(found.hostId === null ? [] : [found.hostId]), ...pool.map(p => p.userId)])];
  if (!reach.all && (found.hostId === null || !people.every(user => reachesHost(reach, user)))) {
    throw new Refused('forbidden', 'It has hosts you can’t make services for, so you can’t duplicate it. Ask an admin to.', 403);
  }
  const others = people.filter(user => user !== reach.me);
  if (others.length && (await bookableHosts(tx, others)).length !== others.length) {
    throw new Refused('host_inactive', `One of its hosts can’t host now. ${CANT_HOST} Choose another host first, then duplicate it.`, 409);
  }

  const title = copyTitle(found.title);
  // Not its own title in other languages, nor what was said while it was paused: the copy isn't.
  const {title: _said, pausedText: _paused, ...texts} = (columns.texts ?? {}) as Prisma.JsonObject;
  const plain = slugify(title);
  const free = plainSlug && !(await tx.appointment.findUnique({where: {slug: plain}, select: {id: true}}));
  const made = await tx.appointment.create({
    data: {
      ...filled(columns),
      title,
      texts,
      slug: free ? plain : `${plain}-${crypto.randomUUID().slice(0, 6)}`,
      status: 'DRAFT',
      // Only an admin of a team puts a service in it: without that, the copy is the host's own.
      groupId: groupId !== null && (reach.all || reach.groups.includes(groupId)) ? groupId : null,
      createdBy: reach.me,
      weeklyHours: {create: weeklyHours.map(filled)},
      dateOverrides: {create: dateOverrides.map(filled)},
      extraHours: {create: extraHours.map(filled)},
      prices: {create: prices.map(filled)},
      lengthPrices: {create: lengthPrices.map(filled)},
      locations: {create: locations.map(filled)},
      pool: {create: pool.map(filled)},
      combos: {create: combos.map(filled)},
    },
    select: {id: true, slug: true},
  });

  // The questions on their own: which new one is which old one. (`showIfPosition` is a place in the list, so it holds.)
  const rows = questions.length ? await tx.inviteeQuestion.createManyAndReturn({data: questions.map(({id: _id, ...q}) => ({...filled(q), appointmentId: made.id})), select: {id: true}}) : [];
  // One INSERT numbers its rows in the order given.
  const news = rows.map(r => r.id).sort((a, b) => a - b);
  const ids = new Map(questions.map((q, i) => [q.id, news[i]!]));
  if (matchQuestionId !== null && ids.has(matchQuestionId)) {
    await tx.appointment.update({where: {id: made.id}, data: {matchQuestionId: ids.get(matchQuestionId)!}, select: {id: true}});
  }

  // An email to a fixed address takes clients' details off the site: only who manages every service sets one up. One that
  // changes contacts: only who may change them.
  const kept = automations.filter(rule => (reach.all || rule.recipient !== 'address') && (!rule.action || contacts));
  const rules = kept.map(rule => ({
    ...filled(rule),
    appointmentId: made.id,
    subject: copyAnswers(rule.subject, ids),
    body: copyAnswers(rule.body, ids),
    texts: copyTexts(rule.texts, ids),
    conditions: copyConditions(rule.conditions, ids, {from, to: made.id}),
    showsContact: rule.showsContact && seesContact,
  }));
  // A question's number can be a digit longer than the old one's.
  if (rules.some(rule => rule.subject.length > AUTOMATION_LIMITS.subject || rule.body.length > AUTOMATION_LIMITS.body)) {
    throw new Refused('too_long', 'One of its emails has no room left. Make that email a little shorter, then duplicate the service.', 409);
  }
  if (rules.length) await tx.notificationRule.createMany({data: rules});
  return {...made, title, emailsLeftOut: automations.length - kept.length, notCopied: await leftBehind(tx, from)};
}

export const duplicateRoutes = new Hono().post(
  '/manage/:id/duplicate',
  withViewer,
  requireAuth,
  requirePermission(PERMISSIONS.APPOINTMENT_MANAGE, {orOwn: true}),
  withDb,
  async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const raw = c.req.param('id');
    const id = /^[1-9]\d{0,9}$/.test(raw) && Number(raw) <= 2_147_483_647 ? Number(raw) : null;
    if (!id) return c.json(problem('not_found', 'No such appointment.'), 404);
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each copy.'), 400);
    const [reach, seesContact, contacts] = await Promise.all([reachOf(c, PERMISSIONS.APPOINTMENT_MANAGE), can(c, PERMISSIONS.BOOKING_EMAILS), mayChangeContacts(c, db, id)]);
    // The same key again (a double click, a retry) answers with the copy already made.
    const make = (plainSlug: boolean) => idempotent(db, {scope: `appointment-duplicate:${me}`, key, request: {id}}, tx => duplicate(tx, id, reach, seesContact, contacts, plainSlug));
    try {
      // Somebody took the plain address in between: once more, with one of its own.
      const done = await make(true).catch(error => (isSlugTaken(error) ? make(false) : Promise.reject(error)));
      if (!done.replayed) await audit(db, {actorUserId: me, action: 'appointment_created', target: ['appointment', done.value.id], meta: {copyOf: id}});
      c.header('Cache-Control', 'private, no-store');
      const answer: DuplicatedAppointment = done.value;
      return c.json(answer, 201);
    } catch (error) {
      if (error instanceof Refused) return c.json(problem(error.code, error.words), error.status);
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for a different service.'), 409);
      throw error;
    }
  }
);
