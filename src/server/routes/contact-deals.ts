import type {Context} from 'hono';
import {createMiddleware} from 'hono/factory';
import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {cleanLine, CONTACT_LIMITS as L, type DealBoard, type DealChoices, isDay} from '../../lib/contacts';
import {audit} from '../../platform/auth';
import {getDb, type PrismaClient} from '../../platform/db';
import {permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {cleanCurrency} from '../../platform/payment-providers/money';
import {scopeSql} from '../booking-queries';
import {readDeals, readStageDeals} from '../contact-cards';
import {handleOf} from '../contact-queries';
import {contactScope, ensureContact, findPerson, isContactGone, seenSql} from '../contact-store';
import {PERMISSIONS} from '../permissions';
import {hostChoices} from '../staff-bookings';
import {dealsOn} from './contact-setup';

/**
 * Deals on contacts (docs/API.md). Every route is a 404 until the owner turns deals on (contact-setup.ts).
 *
 *   GET    /site-api/contacts/deals?mine=1            the board: every stage, its count, totals and newest deals
 *   GET    /site-api/contacts/deals?stage=&cursor=    more of one stage
 *   GET    /site-api/contacts/deals/choices           who can look after one, and the currency to start with
 *   POST   /site-api/contacts/:id/deals               {title, stageId?, amountMinor, currency, expectedOn, ownerId}
 *   PATCH  /site-api/contacts/deals/:deal             {version, …}: only what is sent; 409 `changed` when somebody was first
 *   DELETE /site-api/contacts/deals/:deal
 *
 * A deal is seen by whoever may see its contact and changed by whoever may change it (`site:booking:read` /
 * `site:booking:manage`, or `_own` for people with a booking they host); anybody else gets a 404.
 */

type Fields = Record<string, string>;
const invalid = (fields: Fields) => ({...problem('invalid_input', Object.values(fields)[0] ?? 'Check the fields.'), fields});
const idOf = (value: unknown): number => (typeof value === 'string' && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : 0);
const noDeal = (c: Context) => c.json(problem('not_found', 'No such deal.'), 404);
const goneStage = (c: Context) => c.json(invalid({stageId: 'That stage is gone. Choose another.'}), 422);

/** Deals are off: as if none of this existed. After `withDb`. */
const whenOn = createMiddleware(async (c, next) => {
  const db = getDb();
  if (!db || !(await dealsOn(db))) return c.json(problem('not_found', 'Deals are off.'), 404);
  await next();
});

/** A deal's fields, each checked when it is sent; `null` empties it. */
const dealBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Fields = {};
  const title = v.title === undefined ? undefined : cleanLine(v.title);
  if (title === '') fields.title = 'Give the deal a name.';
  else if (title && title.length > L.dealTitle) fields.title = `Use at most ${L.dealTitle} characters.`;
  const id = (key: 'stageId' | 'ownerId', words: string) => {
    if (v[key] === undefined) return undefined;
    if (key === 'ownerId' && v[key] === null) return null;
    if (typeof v[key] === 'number' && Number.isSafeInteger(v[key]) && v[key] > 0 && v[key] < 1e9) return v[key];
    fields[key] = words;
    return undefined;
  };
  const stageId = id('stageId', 'Choose a stage.');
  const ownerId = id('ownerId', 'Choose who looks after it.');
  let amount: {minor: number; currency: string} | null | undefined;
  if (v.amountMinor !== undefined) {
    if (v.amountMinor === null) amount = null;
    else {
      const currency = cleanCurrency(v.currency);
      if (!currency) fields.currency = 'Use a three-letter code, like USD.';
      if (typeof v.amountMinor !== 'number' || !Number.isSafeInteger(v.amountMinor) || v.amountMinor < 0 || v.amountMinor > L.dealAmount) fields.amount = 'Enter an amount like 1400.';
      else if (currency) amount = {minor: v.amountMinor, currency};
    }
  }
  const expectedOn = v.expectedOn === undefined ? undefined : v.expectedOn === null || v.expectedOn === '' ? null : v.expectedOn;
  if (expectedOn && (typeof expectedOn !== 'string' || !isDay(expectedOn))) fields.expectedOn = 'Choose a day.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {title, stageId: stageId ?? undefined, ownerId, amount, expectedOn: expectedOn as string | null | undefined, version: typeof v.version === 'number' && Number.isSafeInteger(v.version) ? v.version : 0};
});

const read = [withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, whenOn] as const;
const write = [withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), withDb, whenOn] as const;

/** Somebody who can look after a deal: one of the hosts, or the person choosing. */
async function canLookAfter(db: PrismaClient, ownerId: number, me: number) {
  return ownerId === me || (await hostChoices(db)).some(h => h.id === ownerId);
}

/** The deal's stage was removed in the same moment (its foreign key). */
const isStageGone = (error: unknown) => {
  const e = error as {code?: unknown; meta?: {code?: unknown}; message?: unknown} | null;
  return e?.code === 'P2003' || e?.meta?.code === '23503' || (typeof e?.message === 'string' && /23503|foreign key/i.test(e.message));
};

export const contactDealRoutes = new Hono()
  .get('/deals', ...read, async c => {
    const db = c.var.db;
    const reach = await contactScope(c, PERMISSIONS.BOOKING_READ);
    const manages = await permissionScope(c, PERMISSIONS.BOOKING_MANAGE);
    const mayEdit = manages === 'all' ? Prisma.sql`true` : manages === 'own' ? seenSql({scope: scopeSql(false, reach.me), all: false}) : Prisma.sql`false`;
    const mine = c.req.query('mine') === '1' ? Prisma.sql`AND d."owner_id" = ${reach.me}` : Prisma.empty;
    const where = Prisma.sql`${seenSql(reach)} ${mine}`;
    c.header('Cache-Control', 'private, no-store');
    const stage = c.req.query('stage');
    if (stage !== undefined) {
      const cursor = c.req.query('cursor');
      if (!idOf(stage) || (cursor && !idOf(cursor))) return c.json(invalid({cursor: 'Start from the first page again.'}), 422);
      const rows = await readDeals(db, Prisma.sql`d."stage_id" = ${idOf(stage)} ${cursor ? Prisma.sql`AND d."id" < ${idOf(cursor)}` : Prisma.empty} AND ${where}`, L.dealsPage + 1, mayEdit);
      return c.json({items: rows.slice(0, L.dealsPage), nextCursor: rows.length > L.dealsPage ? String(rows[L.dealsPage - 1]!.id) : null});
    }
    const [stages, sums, items] = await Promise.all([
      db.dealStage.findMany({select: {id: true, name: true}, orderBy: [{position: 'asc'}, {id: 'asc'}], take: 50}),
      db.$queryRaw<{stage_id: number; currency: string | null; n: number; total: number | null}[]>`
        SELECT d."stage_id", d."currency", count(*)::int AS n, sum(d."amount_minor")::float8 AS total
        FROM "deals" d JOIN "contacts" ct ON ct."id" = d."contact_id" WHERE ${where} GROUP BY 1, 2 ORDER BY 1, 2`,
      readStageDeals(db, where, L.dealsPage + 1, mayEdit),
    ]);
    return c.json({
      stages: stages.map(s => {
        const own = items.filter(d => d.stageId === s.id);
        const money = sums.filter(x => x.stage_id === s.id);
        return {
          ...s,
          count: money.reduce((n, x) => n + x.n, 0),
          totals: money.flatMap(x => (x.currency && x.total !== null ? [{currency: x.currency, amountMinor: x.total}] : [])),
          items: own.slice(0, L.dealsPage),
          nextCursor: own.length > L.dealsPage ? String(own[L.dealsPage - 1]!.id) : null,
        };
      }),
    } satisfies DealBoard);
  })

  .get('/deals/choices', ...read, async c => {
    const db = c.var.db;
    const [people, [last], [price]] = await Promise.all([
      hostChoices(db),
      db.deal.findMany({where: {currency: {not: null}}, select: {currency: true}, orderBy: {id: 'desc'}, take: 1}),
      db.providerPrice.findMany({select: {currency: true}, orderBy: {id: 'desc'}, take: 1}),
    ]);
    const {id, name} = c.var.viewer;
    c.header('Cache-Control', 'private, no-store');
    return c.json({people: people.some(p => p.id === id) ? people : [{id: id!, name: name || 'Me'}, ...people], currency: last?.currency ?? price?.currency ?? 'USD'} satisfies DealChoices);
  })

  .post('/:id/deals', dealBody, ...write, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const d = c.req.valid('json');
    if (!d.title) return c.json(invalid({title: 'Give the deal a name.'}), 422);
    const handle = handleOf(c.req.param('id'));
    const reach = await contactScope(c, PERMISSIONS.BOOKING_MANAGE);
    const [person, owns] = await Promise.all([handle ? findPerson(db, handle, reach) : null, d.ownerId ? canLookAfter(db, d.ownerId, me) : true]);
    if (!person) return c.json(problem('not_found', 'No such contact.'), 404);
    if (!owns) return c.json(invalid({ownerId: 'Choose one of the people offered.'}), 422);
    const contactId = await ensureContact(db, person, me);
    if (contactId === null) return c.json(problem('not_found', 'No such contact.'), 404);
    // No stage given: the first one.
    const stage = d.stageId ? Prisma.sql`s."id" = ${d.stageId}` : Prisma.sql`true`;
    let row: {id: number | null; there: boolean; stage: boolean} | undefined;
    try {
      [row] = await db.$queryRaw<{id: number | null; there: boolean; stage: boolean}[]>`
        WITH st AS (SELECT s."id" FROM "deal_stages" s WHERE ${stage} ORDER BY s."position", s."id" LIMIT 1),
        made AS (
          INSERT INTO "deals" ("contact_id", "stage_id", "title", "amount_minor", "currency", "expected_on", "owner_id", "created_by_id")
          SELECT ct."id", st."id", ${d.title}, ${d.amount?.minor ?? null}::int, ${d.amount?.currency ?? null}, ${d.expectedOn ?? null}::date, ${d.ownerId ?? null}::int, ${me}::int
          FROM "contacts" ct, st WHERE ct."id" = ${contactId} AND (SELECT count(*) FROM "deals" x WHERE x."contact_id" = ct."id") < ${L.deals}
          RETURNING "id"
        )
        SELECT (SELECT "id" FROM made) AS id, EXISTS (SELECT 1 FROM "contacts" WHERE "id" = ${contactId}) AS there, EXISTS (SELECT 1 FROM st) AS stage`;
    } catch (error) {
      if (isContactGone(error)) return c.json(problem('not_found', 'No such contact.'), 404);
      if (isStageGone(error)) return goneStage(c);
      throw error;
    }
    if (!row?.there) return c.json(problem('not_found', 'No such contact.'), 404);
    if (!row.stage) return goneStage(c);
    if (!row.id) return c.json(problem('too_many', `One contact holds at most ${L.deals} deals. Delete an old one first.`), 409);
    await audit(db, {actorUserId: me, action: 'deal_added', target: ['deal', row.id]});
    return c.json({id: row.id}, 201);
  })

  .patch('/deals/:deal', dealBody, ...write, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('deal'));
    const d = c.req.valid('json');
    const reach = await contactScope(c, PERMISSIONS.BOOKING_MANAGE);
    const [now] = await db.$queryRaw<{owner_id: number | null}[]>`
      SELECT d."owner_id" FROM "deals" d JOIN "contacts" ct ON ct."id" = d."contact_id" WHERE d."id" = ${id} AND ${seenSql(reach)}`;
    if (!now) return noDeal(c);
    // Somebody who left keeps the deals they had until it is handed on.
    if (d.ownerId && d.ownerId !== now.owner_id && !(await canLookAfter(db, d.ownerId, me))) return c.json(invalid({ownerId: 'Choose one of the people offered.'}), 422);
    let count: number;
    try {
      ({count} = await db.deal.updateMany({
        where: {id, version: d.version},
        data: {
          version: {increment: 1},
          ...(d.title ? {title: d.title} : {}),
          ...(d.stageId ? {stageId: d.stageId} : {}),
          ...(d.ownerId !== undefined ? {ownerId: d.ownerId} : {}),
          ...(d.amount !== undefined ? {amountMinor: d.amount?.minor ?? null, currency: d.amount?.currency ?? null} : {}),
          ...(d.expectedOn !== undefined ? {expectedOn: d.expectedOn ? new Date(`${d.expectedOn}T00:00:00Z`) : null} : {}),
        },
      }));
    } catch (error) {
      if (isStageGone(error)) return goneStage(c);
      throw error;
    }
    if (!count) return c.json(problem('changed', 'Somebody changed this deal in the meantime. Look at it again.'), 409);
    await audit(db, {actorUserId: me, action: d.stageId ? 'deal_moved' : 'deal_edited', target: ['deal', id], meta: d.stageId ? {stage: d.stageId} : undefined});
    return c.json({ok: true});
  })

  .delete('/deals/:deal', ...write, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('deal'));
    const reach = await contactScope(c, PERMISSIONS.BOOKING_MANAGE);
    const count = await db.$executeRaw`DELETE FROM "deals" d USING "contacts" ct WHERE ct."id" = d."contact_id" AND d."id" = ${id} AND ${seenSql(reach)}`;
    if (!count) return noDeal(c);
    await audit(db, {actorUserId: c.var.viewer.id, action: 'deal_deleted', target: ['deal', id]});
    return c.json({ok: true});
  });
