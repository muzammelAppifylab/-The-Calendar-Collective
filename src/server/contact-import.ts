import {Prisma} from '../generated/prisma/client';
import {normalizePhone} from '../lib/booking';
import {importCell, type ImportPart, type ImportResult, mapColumns, splitName} from '../lib/contact-import';
import {cleanFieldValue, type ContactFieldDef, CONTACT_LIMITS as L} from '../lib/contacts';
import {normalizeEmail} from '../platform/auth/input';
import type {PrismaClient} from '../platform/db';
import {contactOfSql, lockContacts} from './contact-store';

/**
 * One part of a CSV import (routes/contact-import.ts; the browser's side: src/lib/contact-import.ts).
 *
 * A person is found by address: a row staff already have (whichever way it is tied to them), or somebody who
 * booked. What the file says is put over what staff wrote; an empty cell changes nothing, so a file with fewer
 * columns empties nothing, and the same file again changes nothing. The plan is made again when it is saved, under
 * the lock every new contact is made under, so a person added, imported or booked meanwhile is updated, not doubled.
 */

interface ImportRow {
  line: number;
  email: string;
  /** The name as one column had it (split into `first` and `last` by a guess). */
  whole: string | null;
  first: string | null;
  last: string | null;
  phone: string | null;
  company: string | null;
  values: Record<string, string>;
}

/** Each line as a person, or why it can't be one. Pure. */
export function readRows(part: ImportPart, fields: ContactFieldDef[]): {rows: ImportRow[]; skipped: ImportResult['skipped']; unused: string[]} | {error: string} {
  const {columns, own, unused} = mapColumns(part.header, fields);
  if (columns.email === undefined) return {error: 'This file has no “Email” column.'};
  const rows: ImportRow[] = [];
  const skipped: ImportResult['skipped'] = [];
  const seen = new Set<string>();
  for (const {line, cells} of part.rows) {
    const cell = (at: number | undefined) => (at === undefined ? '' : importCell(cells[at]));
    const typed = cell(columns.email);
    const email = normalizeEmail(typed);
    const named = cell(columns.name);
    // "Unknown" is what our own export calls somebody without a name.
    const full = splitName(named === 'Unknown' ? '' : named);
    const first = cell(columns.firstName) || full.firstName;
    const last = cell(columns.lastName) || (cell(columns.firstName) ? '' : full.lastName);
    const phoneText = cell(columns.phone);
    const phone = phoneText ? normalizePhone(phoneText) : null;
    const company = cell(columns.company);
    const skip = (reason: string) => skipped.push({line, reason});
    if (!typed) skip('No email address.');
    // A partly hidden one, from an export made without the right to see addresses.
    else if (typed.includes('•')) skip('The email address is partly hidden.');
    else if (!email) skip('The email address isn’t right.');
    else if (seen.has(email)) skip('Same email as a line before it.');
    else if (first.length > L.name || last.length > L.name) skip(`The name is over ${L.name} characters.`);
    else if (phoneText && !phone) skip(phoneText.includes('•') ? 'The phone number is partly hidden.' : 'The phone number needs its country code, like +44 20 7946 0000.');
    else if (company.length > L.company) skip(`The company is over ${L.company} characters.`);
    else {
      const values: Record<string, string> = {};
      let wrong: string | null = null;
      for (const {field, at} of own) {
        const clean = cleanFieldValue(field, cell(at));
        if ('error' in clean) wrong ??= `${field.name}: ${clean.error}`;
        else if (clean.value) values[field.id] = clean.value;
      }
      if (wrong) skip(wrong);
      else {
        seen.add(email);
        rows.push({line, email, whole: cell(columns.firstName) || cell(columns.lastName) ? null : named || null, first: first || null, last: last || null, phone, company: company || null, values});
      }
    }
  }
  return {rows, skipped, unused};
}

type Known = {email: string; id: number | null; booked: boolean; first_name: string | null; last_name: string | null; phone: string | null; company: string | null; values: Record<string, string> | null; listed: boolean};

/** What is known about these addresses. One statement, each address on its indexes. */
const readKnown = (db: Pick<PrismaClient, '$queryRaw'>, emails: string[], listId: number | null) => db.$queryRaw<Known[]>`
  SELECT e."email", ct."id", ct."first_name", ct."last_name", ct."phone", ct."company",
    (SELECT jsonb_object_agg(v."field_id", v."value") FROM "contact_values" v WHERE v."contact_id" = ct."id") AS "values",
    EXISTS (SELECT 1 FROM "contact_list_members" m WHERE m."contact_id" = ct."id" AND m."list_id" = ${listId}::int) AS listed,
    ((SELECT b."id" FROM "bookings" b WHERE b."user_id" IS NULL AND b."email" = e."email" LIMIT 1) IS NOT NULL
      OR (SELECT b."id" FROM "bookings" b WHERE b."user_id" = u."id" LIMIT 1) IS NOT NULL) AS booked
  FROM unnest(${emails}::text[]) AS e("email")
  LEFT JOIN "users" u ON u."email" = e."email"
  LEFT JOIN LATERAL (${contactOfSql(Prisma.sql`u."id"`, Prisma.sql`e."email"`)}) ct ON true`;

/** Each row sorted into new, updated (staff or bookings know them) and the same. Pure. */
export function planRows(rows: ImportRow[], known: Known[], listId: number | null) {
  const by = new Map(known.map(k => [k.email, k]));
  const added: ImportRow[] = [];
  const updated: (ImportRow & {id: number | null})[] = [];
  let same = 0;
  for (const read of rows) {
    const k = by.get(read.email);
    // The name they have, whole in one column (our own export): not split again another way.
    const sameName = read.whole !== null && read.whole === [k?.first_name, k?.last_name].filter(Boolean).join(' ');
    const row = sameName ? {...read, first: null, last: null} : read;
    if (!k || (k.id === null && !k.booked)) added.push(row);
    else if (
      k.id !== null &&
      (row.first === null || row.first === k.first_name) &&
      (row.last === null || row.last === k.last_name) &&
      (row.phone === null || row.phone === k.phone) &&
      (row.company === null || row.company === k.company) &&
      Object.entries(row.values).every(([id, value]) => k.values?.[id] === value) &&
      (listId === null || k.listed)
    ) {
      same++;
    } else updated.push({...row, id: k.id});
  }
  return {added, updated, same};
}

export type ImportOutcome = ImportResult | {error: string} | 'full';

/** What the part would do (`save` false), or doing it. Saving: one transaction, a part is saved whole or not at all. */
export async function importPart(db: PrismaClient, part: ImportPart, fields: ContactFieldDef[], o: {save: boolean; listId: number | null; me: number}): Promise<ImportOutcome> {
  const file = readRows(part, fields);
  if ('error' in file) return file;
  const {rows, skipped, unused} = file;
  const emails = rows.map(r => r.email);
  const answer = (plan: ReturnType<typeof planRows>): ImportResult => ({added: plan.added.length, updated: plan.updated.length, same: plan.same, skipped, unused});
  if (!o.save || !rows.length) return answer(planRows(rows, rows.length ? await readKnown(db, emails, o.listId) : [], o.listId));
  return db.$transaction(
    async tx => {
      await lockContacts(tx);
      const plan = planRows(rows, await readKnown(tx, emails, o.listId), o.listId);
      const write = [...plan.added.map(r => ({...r, id: null})), ...plan.updated];
      if (!write.length) return answer(plan);
      const making = write.filter(r => r.id === null).length;
      const data = JSON.stringify(write.map(r => ({id: r.id, email: r.email, first: r.first, last: r.last, phone: r.phone, company: r.company, vals: r.values})));
      const [done] = await tx.$queryRaw<{room: boolean}[]>`
        WITH r AS (SELECT * FROM jsonb_to_recordset(${data}::jsonb) AS x("id" int, "email" text, "first" text, "last" text, "phone" text, "company" text, "vals" jsonb)),
        room AS (SELECT (SELECT count(*) FROM "contacts") + ${making}::int <= ${L.saved}::int AS ok),
        made AS (
          INSERT INTO "contacts" ("email", "first_name", "last_name", "phone", "company", "source", "created_by_id")
          SELECT r."email", r."first", r."last", r."phone", r."company", 'import', ${o.me}::int FROM r, room WHERE r."id" IS NULL AND room.ok
          RETURNING "id", "email"
        ),
        changed AS (
          UPDATE "contacts" ct SET "first_name" = COALESCE(r."first", ct."first_name"),
            -- "Ana" over "Ana Lopez": a new first name without a last one keeps the last one.
            "last_name" = COALESCE(r."last", ct."last_name"), "phone" = COALESCE(r."phone", ct."phone"), "company" = COALESCE(r."company", ct."company"), "updated_at" = now()
          FROM r, room WHERE ct."id" = r."id" AND room.ok
          RETURNING ct."id"
        ),
        who AS (SELECT made."id", r."vals" FROM made JOIN r ON r."email" = made."email" AND r."id" IS NULL UNION ALL SELECT changed."id", r."vals" FROM changed JOIN r ON r."id" = changed."id"),
        vals AS (
          INSERT INTO "contact_values" ("contact_id", "field_id", "value")
          SELECT who."id", f."id", v."value" FROM who CROSS JOIN LATERAL jsonb_each_text(who."vals") AS v("key", "value") JOIN "contact_fields" f ON f."id" = v."key"::int
          ON CONFLICT ("contact_id", "field_id") DO UPDATE SET "value" = EXCLUDED."value"
        ),
        listed AS (
          INSERT INTO "contact_list_members" ("contact_id", "list_id")
          SELECT who."id", l."id" FROM who, "contact_lists" l WHERE l."id" = ${o.listId}::int
          ON CONFLICT ("contact_id", "list_id") DO NOTHING
        )
        SELECT room.ok AS room FROM room`;
      return done?.room ? answer(plan) : 'full';
    },
    {timeout: 20_000}
  );
}
