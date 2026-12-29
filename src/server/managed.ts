import {Prisma} from '../generated/prisma/client';
import {lockedKeys, locksOf, MANAGED_LIMITS, type ManagedPart, PART_IDS, PART_KEYS} from '../lib/managed';
import {SERVICE_TEXTS} from '../lib/own-texts';
import {slugify} from '../lib/slug';
import type {PrismaClient} from '../platform/db';

/**
 * Managed services (C50): a template is a service that is never bookable (`is_template`: a draft with no host) and each host
 * it is for has a copy of their own (`template_id`). A locked part (src/lib/managed.ts) is written to every copy with ONE
 * statement a table, in the transaction that changed it, so copies are never half changed.
 *
 * Row locks, always in this order: the team (`host_groups`), the template, its copies by id. A host's own edit locks their
 * copy, then reads the locks again (`managedNow`), so an edit under way when a part is locked is refused, not kept.
 */
type Tx = Prisma.TransactionClient;
type Input = {[key: string]: unknown};

/** The columns of each part; the rest of a part (locations, prices, hours, questions) is `pushParts`'s. Names of ours. */
const COLUMNS: Record<ManagedPart, readonly string[]> = {
  title: ['title', 'tag'],
  length: ['duration_min', 'duration_options', 'capacity'],
  price: ['pay_where'],
  questions: ['allow_guests'],
  places: ['hide_address', 'record_meeting', 'recording_for', 'room_people'],
  hours: ['schedule_id', 'timezone'],
  times: ['slot_step_min', 'buffer_before_min', 'buffer_after_min', 'booking_window_days', 'window_weekdays', 'booking_from', 'booking_until', 'min_notice_min', 'start_times', 'lock_timezone'],
  limits: ['max_per_day', 'max_per_week', 'max_per_month', 'max_per_year', 'max_minutes_per_day', 'max_minutes_per_week', 'max_minutes_per_month'],
  rules: ['allow_repeat', 'max_upcoming', 'email_rule', 'email_domains', 'require_account', 'member_plans', 'members_only', 'member_free', 'member_visits', 'approval', 'approval_notice_min', 'approve_then_pay', 'pay_within_hours', 'offer_times', 'hold_min', 'wait_min', 'connect_now', 'series_max'],
  changes: ['allow_cancel', 'allow_move', 'move_past_days', 'cancel_cutoff_min', 'policy_text'],
  texts: ['description', 'calendar_title', 'calendar_text', 'confirmation_redirect_url', 'redirect_details', 'notify_cancelled', 'notify_no_show', 'booking_layout', 'visibility', 'reply_to'],
};
const list = (names: readonly string[], of: (name: string) => string) => Prisma.raw(names.map(of).join(', '));

/** What the service in an edit is, as read with it. */
export const managedSelect = {isTemplate: true, templateId: true, template: {select: {title: true, managed: {select: {locks: true}}}}} satisfies Prisma.AppointmentSelect;
export type ManagedRow = {isTemplate: boolean; templateId: number | null; template: {title: string; managed: {locks: Prisma.JsonValue} | null} | null};
export const copyOf = (row: ManagedRow) => (row.template ? {template: row.template.title, locks: locksOf(row.template.managed?.locks)} : null);

const SET_BY_ADMIN = 'Your admin set this for everybody, so it can’t change here.';

/**
 * Why this edit can't be made to a template or a host's copy: a field and the reason. {} for every other service. Pure.
 * A template has no host, no team of hosts and no link to a schedule, and never goes live; a copy stays its host's.
 */
export function managedProblems(row: ManagedRow, input: Input, now: {hostId: number | null; groupId: number | null}): Record<string, string> {
  const fields: Record<string, string> = {};
  const sent = (key: string) => input[key] !== undefined;
  if (row.isTemplate) {
    if (input.status === 'LIVE') fields.status = 'A template takes no bookings. The hosts’ own copies do.';
    if (input.paused === true) fields.paused = 'A template takes no bookings. Pause a host’s copy instead.';
    if (sent('hostId')) fields.hostId = 'A template has no host. Choose who gets a copy in Templates.';
    if (sent('groupId') && input.groupId !== now.groupId) fields.groupId = 'Choose the team in Templates.';
    if (input.scheduleId) fields.scheduleId = 'A template has its own hours. A host’s copy uses the host’s.';
    if (Array.isArray(input.combos) && input.combos.length) fields.combos = 'Each host chooses this on their own copy.';
    if (input.bannerFileId) fields.bannerFileId = 'A template has no picture. Each host adds their own.';
  } else if (row.templateId) {
    if (sent('hostId') && input.hostId !== now.hostId) fields.hostId = 'This is a host’s copy of a template. Choose who has one in Templates.';
    if (sent('groupId') && input.groupId !== now.groupId) fields.groupId = 'It belongs to the template’s team.';
    const locked = lockedKeys(copyOf(row)?.locks ?? []);
    for (const key of Object.keys(input)) if (sent(key) && locked.has(key)) fields[key] = SET_BY_ADMIN;
    // What a locked field says in other languages is locked with it.
    if (Object.keys(input.texts ?? {}).some(field => locked.has(field))) fields.texts = SET_BY_ADMIN;
  }
  if ((row.isTemplate || row.templateId) && sent('assignment') && input.assignment !== 'SINGLE') fields.assignment = 'Each host has a copy of their own, so it is one host a booking.';
  return fields;
}

/** The locks as they are now, under the copy's row lock. */
export async function managedNow(tx: Tx, id: number): Promise<ManagedRow | null> {
  return tx.appointment.findUnique({where: {id}, select: managedSelect});
}

/** The rows of a template's copies, locked in order; their addresses, for the caches. */
export const lockCopies = (tx: Tx, templateId: number) =>
  tx.$queryRaw<{id: number; slug: string; host_id: number}[]>`
    SELECT "id", "slug", "host_id" FROM "appointments" WHERE "template_id" = ${templateId} ORDER BY "id" LIMIT ${MANAGED_LIMITS.hosts + 1} FOR NO KEY UPDATE`;

/**
 * Writes `parts` of a template to these copies (locked by the caller). Nothing else about them changes. A copy's question
 * keeps its id while the template's is there (`source_id`): the answers people gave refer to it.
 */
export async function pushParts(tx: Tx, templateId: number, copies: readonly number[], parts: readonly ManagedPart[]): Promise<void> {
  if (!copies.length || !parts.length) return;
  const ids = Prisma.sql`${[...copies]}::int[]`;
  const has = (part: ManagedPart) => parts.includes(part);
  const columns = parts.flatMap(p => COLUMNS[p]);
  if (columns.length) {
    // Their texts in other languages too: the template's for these fields, the copy's own for the rest.
    const said = SERVICE_TEXTS.filter(field => parts.some(p => PART_KEYS[p].includes(field)));
    const others = SERVICE_TEXTS.filter(field => !said.includes(field));
    await tx.$executeRaw`
      UPDATE "appointments" c SET ${list(columns, n => `"${n}" = t."${n}"`)}, "texts" = (c."texts" - ${[...said]}::text[]) || (t."texts" - ${[...others]}::text[]), "updated_at" = now()
      FROM "appointments" t WHERE t."id" = ${templateId} AND c."id" = ANY(${ids}) AND c."template_id" = t."id"`;
  }
  const replace = async (table: string, names: readonly string[]) => {
    await tx.$executeRaw`DELETE FROM ${Prisma.raw(`"${table}"`)} WHERE "appointment_id" = ANY(${ids})`;
    await tx.$executeRaw`
      INSERT INTO ${Prisma.raw(`"${table}"`)} ("appointment_id", ${list(names, n => `"${n}"`)})
      SELECT c.id, ${list(names, n => `x."${n}"`)} FROM ${Prisma.raw(`"${table}"`)} x CROSS JOIN unnest(${ids}) AS c(id) WHERE x."appointment_id" = ${templateId}`;
  };
  if (has('price')) {
    await replace('appointment_prices', ['price_key', 'position']);
    await replace('appointment_length_prices', ['duration_min', 'price_key']);
  }
  if (has('places')) await replace('appointment_locations', ['position', 'kind', 'value', 'pin_lat', 'pin_lng']);
  if (has('hours')) {
    await replace('weekly_hours', ['weekday', 'start_min', 'end_min', 'updated_at']);
    await replace('date_overrides', ['date', 'start_min', 'end_min', 'updated_at']);
  }
  if (has('questions')) {
    const fields = ['label', 'kind', 'required', 'choices', 'position', 'show_if_position', 'show_if_answer', 'texts'] as const;
    await tx.$executeRaw`
      DELETE FROM "invitee_questions" q WHERE q."appointment_id" = ANY(${ids})
        AND NOT EXISTS (SELECT 1 FROM "invitee_questions" t WHERE t."appointment_id" = ${templateId} AND t."id" = q."source_id")`;
    await tx.$executeRaw`
      UPDATE "invitee_questions" q SET ${list(fields, n => `"${n}" = t."${n}"`)}, "updated_at" = now()
      FROM "invitee_questions" t WHERE t."appointment_id" = ${templateId} AND t."id" = q."source_id" AND q."appointment_id" = ANY(${ids})`;
    await tx.$executeRaw`
      INSERT INTO "invitee_questions" ("appointment_id", ${list(fields, n => `"${n}"`)}, "source_id", "updated_at")
      SELECT c.id, ${list(fields, n => `t."${n}"`)}, t."id", now() FROM "invitee_questions" t CROSS JOIN unnest(${ids}) AS c(id)
      WHERE t."appointment_id" = ${templateId}
        AND NOT EXISTS (SELECT 1 FROM "invitee_questions" q WHERE q."appointment_id" = c.id AND q."source_id" = t."id")`;
  }
}

/** A template was edited: its locked parts go to every copy. The addresses of the copies, for the caches. */
export async function pushTemplate(tx: Tx, templateId: number): Promise<string[]> {
  const row = await tx.managedTemplate.findUnique({where: {appointmentId: templateId}, select: {locks: true}});
  const copies = await lockCopies(tx, templateId);
  await pushParts(tx, templateId, copies.map(c => c.id), locksOf(row?.locks));
  return copies.map(c => c.slug);
}

/** Copies whose host no longer has one: hidden, and the host's own from now on. Their bookings stay. */
async function letGo(tx: Tx, copies: readonly number[]): Promise<void> {
  if (copies.length) await tx.appointment.updateMany({where: {id: {in: [...copies]}}, data: {status: 'DRAFT', templateId: null, groupId: null}});
}

/** A free address for each host's copy: the service's, then the host's name. */
async function addressesFor(tx: Tx, title: string, hosts: readonly {id: number; name: string}[]): Promise<Map<number, string>> {
  const wanted = hosts.map(h => ({id: h.id, slug: slugify(`${slugify(title).slice(0, 40)} ${h.name}`).slice(0, 70).replace(/-+$/, '')}));
  const taken = new Set((await tx.appointment.findMany({where: {slug: {in: wanted.map(w => w.slug)}}, select: {slug: true}, take: wanted.length})).map(a => a.slug));
  const out = new Map<number, string>();
  for (const w of wanted) {
    const slug = taken.has(w.slug) ? `${w.slug}-${crypto.randomUUID().slice(0, 6)}` : w.slug;
    taken.add(slug);
    out.set(w.id, slug);
  }
  return out;
}

/** The columns a copy starts with: every part's, and what its kind of service is. */
const COPIED = [...new Set([...PART_IDS.flatMap(p => COLUMNS[p]), 'position', 'group_id'])];

/** A copy each for `hosts`, from the template as it is now: its automations too, which are the host's from then on. */
async function makeCopies(tx: Tx, templateId: number, hosts: readonly number[], live: boolean, by: number, locks: readonly ManagedPart[]): Promise<void> {
  if (!hosts.length) return;
  const [template, people] = await Promise.all([
    tx.appointment.findUniqueOrThrow({where: {id: templateId}, select: {title: true}}),
    tx.user.findMany({where: {id: {in: [...hosts]}, status: 'active'}, select: {id: true, name: true}, orderBy: {id: 'asc'}, take: hosts.length}),
  ]);
  if (!people.length) return;
  const slugs = await addressesFor(tx, template.title, people);
  const made = await tx.$queryRaw<{id: number}[]>`
    INSERT INTO "appointments" ("host_id", "slug", "status", "template_id", "created_by", "updated_at", ${list(COPIED, n => `"${n}"`)})
    SELECT h.id, h.slug, ${live ? 'LIVE' : 'DRAFT'}, t."id", ${by}, now(), ${list(COPIED, n => `t."${n}"`)}
    FROM "appointments" t CROSS JOIN unnest(${people.map(p => p.id)}::int[], ${people.map(p => slugs.get(p.id)!)}::text[]) AS h(id, slug)
    WHERE t."id" = ${templateId} RETURNING "id"`;
  const ids = made.map(m => m.id);
  await pushParts(tx, templateId, ids, PART_IDS);
  // One that changes contacts keeps its "only if", or it would change people it isn't about; about an answer, it stays behind
  // (a copy's questions are its own).
  await tx.$executeRaw`
    INSERT INTO "notification_rules" ("appointment_id", "trigger", "offset_min", "recipient", "subject", "body", "texts", "action", "conditions", "active", "ask_attending", "position", "updated_at")
    SELECT c.id, r."trigger", r."offset_min", r."recipient", r."subject", r."body", r."texts", r."action", CASE WHEN r."action" IS NULL THEN '[]'::jsonb ELSE r."conditions" END, r."active", r."ask_attending", r."position", now()
    FROM "notification_rules" r CROSS JOIN unnest(${ids}::int[]) AS c(id) WHERE r."appointment_id" = ${templateId}
      AND (r."action" IS NULL OR NOT r."conditions" @> '[{"kind": "answer"}]'::jsonb)`;
  // Hours that aren't locked are the host's own, when they have some: their default schedule.
  if (!locks.includes('hours')) {
    await tx.$executeRaw`
      UPDATE "appointments" c SET "schedule_id" = s."id" FROM "availability_schedules" s
      WHERE c."id" = ANY(${ids}::int[]) AND s."owner_id" = c."host_id" AND s."is_default"`;
  }
}

/** The people of a team who may have a copy: active accounts, in the team's order. */
export const groupHosts = (db: Pick<PrismaClient, '$queryRaw'>, groupId: number) =>
  db.$queryRaw<{id: number; name: string}[]>`
    SELECT u."id", u."name" FROM "host_group_members" m JOIN "users" u ON u."id" = m."user_id" AND u."status" = 'active'
    WHERE m."group_id" = ${groupId} ORDER BY m."position", m."user_id" LIMIT ${MANAGED_LIMITS.hosts}`;

/**
 * Makes the copies of a template (its row locked) those of `hosts`: new ones made, others let go, and the locked parts written
 * to the ones that stay when `push` (the locks changed). The addresses touched, for the caches.
 */
export async function setCopies(tx: Tx, templateId: number, hosts: readonly number[], how: {live: boolean; by: number; locks: readonly ManagedPart[]; push: boolean}): Promise<{slugs: string[]; made: number; removed: number}> {
  const now = await lockCopies(tx, templateId);
  const gone = now.filter(c => !hosts.includes(c.host_id));
  const kept = now.filter(c => hosts.includes(c.host_id));
  const fresh = hosts.filter(id => !now.some(c => c.host_id === id));
  await letGo(tx, gone.map(c => c.id));
  if (how.push) await pushParts(tx, templateId, kept.map(c => c.id), how.locks);
  await makeCopies(tx, templateId, fresh, how.live, how.by, how.locks);
  return {slugs: now.map(c => c.slug), made: fresh.length, removed: gone.length};
}

/** Who is in a team changed (its row locked): the templates that everybody in it has follow. */
export async function syncGroupTemplates(tx: Tx, groupId: number, by: number): Promise<string[]> {
  const templates = await tx.$queryRaw<{id: number; locks: Prisma.JsonValue; start_live: boolean}[]>`
    SELECT a."id", m."locks", m."start_live" FROM "appointments" a JOIN "managed_templates" m ON m."appointment_id" = a."id"
    WHERE a."group_id" = ${groupId} AND a."is_template" AND m."for_group" ORDER BY a."id" LIMIT ${MANAGED_LIMITS.templates} FOR UPDATE OF a`;
  if (!templates.length) return [];
  const hosts = (await groupHosts(tx, groupId)).map(h => h.id);
  const slugs: string[] = [];
  for (const t of templates) slugs.push(...(await setCopies(tx, t.id, hosts, {live: t.start_live, by, locks: locksOf(t.locks), push: false})).slugs);
  return slugs;
}

/** Deletes a template (its row locked): its copies are hidden and stay with their hosts, with their bookings. */
export async function dropTemplate(tx: Tx, templateId: number): Promise<string[]> {
  const copies = await lockCopies(tx, templateId);
  await letGo(tx, copies.map(c => c.id));
  await tx.appointment.delete({where: {id: templateId}, select: {id: true}});
  return copies.map(c => c.slug);
}
