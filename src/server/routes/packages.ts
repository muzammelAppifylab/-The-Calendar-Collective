import {type Context, Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {joinPath, MEMBER_LIMITS, plansOf} from '../../lib/members';
import {type BoughtDetail, type BoughtPackage, type EntryKind, type Money, type MyPackage, type PackageAdmin, type PackageInput, type PackageOffer, packageState, SALE_LIMITS as L, type SaleItem, type ValidUnit} from '../../lib/sales';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {forbidden, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {maskEmail} from '../booking-queries';
import {can} from '../can';
import {answerIn} from '../client-language';
import {refuseDemo} from '../demo-guard';
import {closedPackages} from '../member-booking';
import {packagesFor} from '../packages';
import {type PriceRead, sellingCatalogue} from '../payments/settings';
import {isPaused, notPaused} from '../paused';
import {PERMISSIONS} from '../permissions';
import {checkoutParam, confirmOpenSales, confirmSale, gatewayBody, openSale, takeSale, wayToPay} from '../sale-checkout';
import {clearSiteMenu} from '../site-menu';
import {clearAppointmentCaches} from './appointments';
import {idOf, invalid, overLimit, tooMany} from './bookings';
import {textsOf} from '../../lib/own-texts';

/**
 * Packages: visits paid for in advance (docs/API.md, src/server/packages.ts).
 *
 *   GET  /site-api/packages                      PUBLIC: what is on sale
 *   GET  /site-api/packages/mine                 the viewer's own, and `closed`: those on sale they could book nothing with (members only); `?appointment=<slug>`: the ones that can pay for it
 *   GET  /site-api/packages/payment?checkout=    the viewer's own payment, asked about where the money is
 *   GET  /site-api/packages/payment/status?checkout=   the recorded status only
 *   POST /site-api/packages/:id/checkout         {gateway?}: buys one; needs an account
 *
 * Staff (`site:payments:manage`; `site:payments:view` reads):
 *   GET  /site-api/packages/admin                every package (50 at most)
 *   GET  /site-api/packages/admin/services       what one can cover
 *   GET  /site-api/packages/admin/:id/bought?before=   who bought it, 20 at a time
 *   GET  /site-api/packages/admin/bought/:id     one of those: its lines and its payment
 *   POST /site-api/packages/admin                makes one;  POST /site-api/packages/admin/:id saves it
 *   POST /site-api/packages/admin/bought/:id/correct   {visits, reason, expiresAt?}: adds or takes visits
 * Its payment is marked refunded at `POST /site-api/sales/:id/refunded`.
 */
const PAGE = 20;

type Selling = Awaited<ReturnType<typeof sellingCatalogue>>;
const pricesIn = (catalogue: Selling): Map<string, Money> => new Map(catalogue.ok ? catalogue.prices.map(p => [p.key, {amountMinor: p.amountCents, currency: p.currency}] as const) : []);
const pricesNow = async (c: Context, db: PrismaClient, wanted: PriceRead = {now: true}): Promise<Map<string, Money>> => pricesIn(await sellingCatalogue(db, c.req.url, wanted));

/** Bought, or perhaps being paid for right now: what the package holds stays as the buyer saw it. */
const inUse = () => ({OR: [{status: {in: ['PAID', 'REFUNDED']}}, {createdAt: {gt: new Date(Date.now() - 2 * 86_400_000)}}]});

const canSee = createMiddleware<{Variables: {viewer: Viewer}}>(async (c, next) => {
  if ((await can(c, PERMISSIONS.PAYMENTS_VIEW)) || (await can(c, PERMISSIONS.PAYMENTS_MANAGE))) return next();
  return forbidden(c);
});

const minePackage = {id: true, name: true, visits: true, visitsLeft: true, expiresAt: true, refundedAt: true} as const;
const mineOf = (p: Prisma.ClientPackageGetPayload<{select: typeof minePackage}>): MyPackage => ({id: p.id, name: p.name, visits: p.visits, left: p.visitsLeft, expiresAt: p.expiresAt.toISOString(), state: packageState(p)});

/** The viewer's own payment for a package; never says whether somebody else's exists. */
const ownSale = (db: PrismaClient, userId: number, checkoutId: string | null) =>
  checkoutId ? db.sale.findFirst({where: {checkoutId, userId, kind: 'PACKAGE'}, select: {status: true, title: true, amountMinor: true, currency: true}}) : Promise.resolve(null);

const packageBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const name = typeof v.name === 'string' ? v.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > L.title) fields.name = `Name it, in up to ${L.title} characters.`;
  const description = typeof v.description === 'string' ? v.description.trim() : '';
  if (description.length > L.description) fields.description = `Keep it under ${L.description} characters.`;
  const whole = (n: unknown, max: number): number | null => (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max ? n : null);
  const visits = whole(v.visits, L.visits);
  if (!visits) fields.visits = `From 1 to ${L.visits} visits.`;
  const priceKey = typeof v.priceKey === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(v.priceKey) ? v.priceKey : '';
  if (!priceKey) fields.priceKey = 'Choose a price.';
  const validUnit: ValidUnit = v.validUnit === 'DAYS' ? 'DAYS' : 'MONTHS';
  const most = validUnit === 'DAYS' ? L.validFor : Math.floor(L.validFor / 30);
  const validFor = whole(v.validFor, most);
  if (!validFor) fields.validFor = `From 1 to ${most} ${validUnit === 'DAYS' ? 'days' : 'months'}.`;
  const ids = Array.isArray(v.serviceIds) && v.serviceIds.length <= L.packageServices ? v.serviceIds.map(id => (typeof id === 'number' ? idOf(id) : undefined)) : [];
  const serviceIds = [...new Set(ids.filter((id): id is number => id !== undefined))].sort((a, b) => a - b);
  if (!serviceIds.length || serviceIds.length !== new Set(ids).size) fields.serviceIds = `Choose 1 to ${L.packageServices} services.`;
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {name, description, visits: visits!, priceKey, validFor: validFor!, validUnit, serviceIds, onSale: v.onSale === true} satisfies PackageInput;
});

const correctBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const visits = v.visits === undefined ? 0 : v.visits;
  if (typeof visits !== 'number' || !Number.isInteger(visits) || Math.abs(visits) > L.visits) fields.visits = `At most ${L.visits} visits at a time.`;
  const reason = typeof v.reason === 'string' ? v.reason.trim().replace(/\s+/g, ' ') : '';
  if (!reason || reason.length > L.reason) fields.reason = `Say why, in up to ${L.reason} characters.`;
  let expiresAt: Date | null = null;
  if (v.expiresAt !== undefined && v.expiresAt !== null) {
    expiresAt = typeof v.expiresAt === 'string' && v.expiresAt.length <= 40 ? new Date(v.expiresAt) : new Date(NaN);
    if (!(Math.abs(expiresAt.getTime() - Date.now()) <= 3 * 366 * 86_400_000)) fields.expiresAt = 'Choose a day in the next three years.';
  }
  if (!fields.visits && !visits && !expiresAt) fields.visits = 'Add or take at least one visit, or change the last day.';
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {visits: visits as number, reason, expiresAt};
});

/** Every service's page says whether a package covers it. */
const clearServices = (db: PrismaClient, ids: readonly number[]) => Promise.all([clearSiteMenu(), ids.length ? clearAppointmentCaches(db, {id: {in: [...ids]}}) : null]);

async function adminRows(c: Context, db: PrismaClient, id?: number): Promise<PackageAdmin[]> {
  const [rows, prices] = await Promise.all([
    db.package.findMany({
      where: id ? {id} : {},
      orderBy: [{onSale: 'desc'}, {id: 'desc'}],
      take: L.packages,
      select: {
        id: true, name: true, description: true, visits: true, priceKey: true, validFor: true, validUnit: true, onSale: true,
        services: {select: {appointment: {select: {id: true, title: true, status: true, paused: true, pausedUntil: true}}}, orderBy: {appointmentId: 'asc'}, take: L.packageServices},
        _count: {select: {bought: {where: {refundedAt: null}}, sales: {where: inUse()}}},
      },
    }),
    pricesNow(c, db),
  ]);
  return rows.map(({services, _count, ...p}) => ({
    ...p,
    validUnit: p.validUnit as ValidUnit,
    price: prices.get(p.priceKey) ?? null,
    services: services.map(({appointment: a}) => ({id: a.id, title: a.title})),
    closed: !services.some(({appointment: a}) => a.status === 'LIVE' && !isPaused(a)),
    serviceIds: services.map(s => s.appointment.id),
    sold: _count.bought,
    locked: _count.sales > 0,
  }));
}

const boughtSelect = {...minePackage, createdAt: true, userId: true, sale: {select: {email: true}}} as const;
type BoughtRow = Prisma.ClientPackageGetPayload<{select: typeof boughtSelect}>;

/** With each buyer's name; the address in full only for who may see addresses. */
async function boughtOf(c: Context, db: PrismaClient, rows: BoughtRow[]): Promise<BoughtPackage[]> {
  const ids = [...new Set(rows.flatMap(r => r.userId ?? []))];
  const [users, full] = await Promise.all([
    ids.length ? db.user.findMany({where: {id: {in: ids}}, select: {id: true, name: true, email: true}, take: ids.length}) : [],
    can(c, PERMISSIONS.BOOKING_EMAILS),
  ]);
  const by = new Map(users.map(u => [u.id, u]));
  return rows.map(r => {
    const user = r.userId ? by.get(r.userId) : undefined;
    const email = user?.email ?? r.sale.email;
    return {...mineOf(r), client: {name: user?.name || 'No longer here', email: email && !full ? maskEmail(email) : (email ?? null)}, boughtAt: r.createdAt.toISOString()};
  });
}

export const packageRoutes = new Hono()
  .get('/', withDb, async c => {
    const db = c.var.db;
    const rows = await db.package.findMany({
      where: {onSale: true, services: {some: {appointment: {status: 'LIVE', ...notPaused()}}}},
      orderBy: {id: 'asc'},
      take: L.packages,
      select: {
        id: true, name: true, description: true, visits: true, priceKey: true, validFor: true, validUnit: true,
        services: {where: {appointment: {status: 'LIVE'}}, select: {appointment: {select: {title: true, texts: true, slug: true, visibility: true, membersOnly: true, memberPlans: true, paused: true, pausedUntil: true}}}, orderBy: {appointmentId: 'asc'}, take: L.packageServices},
      },
    });
    const catalogue = await sellingCatalogue(db, c.req.url, {need: rows.map(p => p.priceKey)});
    // Packages are on sale, but what they cost can't be read for a moment: never "there are none".
    if (rows.length && !catalogue.ok && !catalogue.unset) return c.json(problem('payments_unavailable', answerIn(c)('err.sale.cant')), 503);
    const prices = pricesIn(catalogue);
    const items = rows.flatMap(({priceKey, services, ...p}): PackageOffer[] => {
      const price = prices.get(priceKey);
      const plans = [...new Map(services.flatMap(s => plansOf(s.appointment.memberPlans)).map(m => [m.key, m])).values()].slice(0, MEMBER_LIMITS.plans);
      const members = services.every(s => s.appointment.membersOnly) ? {members: {plans: plans.map(m => m.name), keys: plans.map(m => m.key)}} : {};
      return price ? [{...p, ...members, validUnit: p.validUnit as ValidUnit, price, services: services.map(({appointment: a}) => ({title: a.title, ...textsOf(a.texts, ['title']), slug: a.visibility === 'PUBLIC' ? a.slug : null, paused: isPaused(a)}))}] : [];
    });
    return c.json({items});
  })

  .get('/mine', withViewer, requireAuth, withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    c.header('Cache-Control', 'private, no-store');
    const slug = c.req.query('appointment');
    if (slug !== undefined) return c.json({usable: await packagesFor(db, me, slug.slice(0, 120))});
    // What ran out long ago isn't news any more.
    const [rows, closed] = await Promise.all([
      db.clientPackage.findMany({where: {userId: me, expiresAt: {gt: new Date(Date.now() - 90 * 86_400_000)}}, orderBy: {id: 'desc'}, take: 50, select: minePackage}),
      closedPackages(db, c.var.viewer),
    ]);
    return c.json({items: rows.map(mineOf), closed});
  })

  .get('/payment', withViewer, requireAuth, withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = checkoutParam(c.req.query('checkout'));
    c.header('Cache-Control', 'private, no-store');
    if (!(await ownSale(db, me, id))) return c.json(problem('not_found', answerIn(c)('err.sale.none')), 404);
    await confirmSale(c, db, id!);
    const sale = (await ownSale(db, me, id))!;
    return c.json({status: sale.status.toLowerCase(), title: sale.title, amount: {amountMinor: sale.amountMinor, currency: sale.currency}});
  })

  .get('/payment/status', withViewer, requireAuth, withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const sale = await ownSale(c.var.db, c.var.viewer.id!, checkoutParam(c.req.query('checkout')));
    return sale ? c.json({status: sale.status.toLowerCase()}) : c.json(problem('not_found', answerIn(c)('err.sale.none')), 404);
  })

  .post('/:id{[0-9]+}/checkout', gatewayBody, withViewer, requireAuth, refuseDemo, withDb, async c => {
    const db = c.var.db;
    const viewer = c.var.viewer;
    const me = viewer.id!;
    const id = idOf(c.req.param('id'));
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage', account: me})) return tooMany(c);
    const found = id ? await db.package.findFirst({where: {id, onSale: true, services: {some: {appointment: {status: 'LIVE', ...notPaused()}}}}, select: {id: true, name: true, priceKey: true}}) : null;
    if (!found) return c.json(problem('not_found', answerIn(c)('err.sale.package')), 404);
    // Paid in another window a moment ago: said, not charged again.
    if (await confirmOpenSales(c, db, {packageId: found.id, userId: me})) return c.json(problem('package_paid', answerIn(c)('err.sale.bought')), 409);
    // Everything in it is for members, and they aren't one: every visit would be refused.
    if ((await closedPackages(db, viewer, Prisma.sql`p."id" = ${found.id}`)).length) return c.json({...problem('members_only', answerIn(c)('err.sale.members')), join: joinPath([], '/packages/')}, 403);
    const way = await wayToPay(c, db, found.priceKey, c.req.valid('json').gateway);
    if (way instanceof Response) return way;
    const saleId = await db.$transaction(async tx => {
      // One at a time per buyer and package: a double click gets the same checkout.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`package-sale:${found.id}:${me}`}, 0))`;
      // On its locked row: from here on what it holds can't be changed any more.
      const [now] = await tx.$queryRaw<{id: number}[]>`SELECT "id" FROM "packages" WHERE "id" = ${found.id} AND "on_sale" AND "price_key" = ${found.priceKey} FOR SHARE`;
      return now ? takeSale(tx, {packageId: found.id, userId: me}, way, {title: found.name, email: viewer.email}) : null;
    });
    if (!saleId) return c.json(problem('not_found', answerIn(c)('err.sale.package')), 404);
    return openSale(c, db, saleId, way, {returnPath: '/packages/', buyer: {id: me, name: viewer.name, email: viewer.email}});
  })

  /* --------------------------------- staff --------------------------------- */

  .get('/admin', withViewer, requireAuth, canSee, withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: await adminRows(c, c.var.db)});
  })

  .get('/admin/services', withViewer, requireAuth, canSee, withDb, async c => {
    const rows = await c.var.db.appointment.findMany({where: {status: {in: ['LIVE', 'DRAFT']}, oneOff: false}, orderBy: {title: 'asc'}, take: 200, select: {id: true, title: true}});
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: rows});
  })

  .get('/admin/bought/:id', withViewer, requireAuth, canSee, withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    c.header('Cache-Control', 'private, no-store');
    const answer = id ? await boughtDetail(c, db, id) : null;
    return answer ? c.json(answer) : c.json(problem('not_found', 'No such package.'), 404);
  })

  .get('/admin/:id/bought', withViewer, requireAuth, canSee, withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const before = idOf(c.req.query('before'));
    c.header('Cache-Control', 'private, no-store');
    const [exists, rows] = id
      ? await Promise.all([
          db.package.findUnique({where: {id}, select: {id: true}}),
          db.clientPackage.findMany({where: {packageId: id, ...(before ? {id: {lt: before}} : {})}, orderBy: {id: 'desc'}, take: PAGE + 1, select: boughtSelect}),
        ])
      : [null, []];
    if (!exists) return c.json(problem('not_found', 'No such package.'), 404);
    return c.json({items: await boughtOf(c, db, rows.slice(0, PAGE)), nextBefore: rows.length > PAGE ? rows[PAGE - 1]!.id : null});
  })

  .post('/admin', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), packageBody, withDb, async c => {
    const db = c.var.db;
    const {serviceIds, ...p} = c.req.valid('json');
    const me = c.var.viewer.id!;
    const wrong = await unknownIn(c, db, p.priceKey, serviceIds);
    if (wrong) return wrong;
    const made = await db.$transaction(async tx => {
      // Two at once never pass the most there may be.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('packages', 0))`;
      if ((await tx.package.count()) >= L.packages) return null;
      return tx.package.create({data: {...p, createdById: me, services: {create: serviceIds.map(appointmentId => ({appointmentId}))}}, select: {id: true}});
    });
    if (!made) return c.json(problem('too_many', `There can be ${L.packages} packages at most.`), 409);
    await Promise.all([audit(db, {actorUserId: me, action: 'package_created', target: ['package', made.id]}), clearServices(db, serviceIds)]);
    return c.json({package: (await adminRows(c, db, made.id))[0]!}, 201);
  })

  .post('/admin/:id{[0-9]+}', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), packageBody, withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const {serviceIds, ...p} = c.req.valid('json');
    if (!id) return c.json(problem('not_found', 'No such package.'), 404);
    const wrong = await unknownIn(c, db, p.onSale ? p.priceKey : null, serviceIds);
    if (wrong) return wrong;
    const done = await db.$transaction(async tx => {
      // A purchase takes the same row first: it is never paid for one thing and given another.
      const [row] = await tx.$queryRaw<{id: number}[]>`SELECT "id" FROM "packages" WHERE "id" = ${id} FOR UPDATE`;
      if (!row) return null;
      const before = await tx.package.findUniqueOrThrow({
        where: {id},
        select: {visits: true, validFor: true, validUnit: true, services: {select: {appointmentId: true}, orderBy: {appointmentId: 'asc'}, take: L.packageServices}, _count: {select: {sales: {where: inUse()}}}},
      });
      const covered = before.services.map(s => s.appointmentId);
      const same = before.visits === p.visits && before.validFor === p.validFor && before.validUnit === p.validUnit && covered.join() === serviceIds.join();
      if (!same && before._count.sales > 0) return 'locked' as const;
      await tx.package.update({where: {id}, data: p, select: {id: true}});
      if (covered.join() !== serviceIds.join()) {
        await tx.packageService.deleteMany({where: {packageId: id}});
        await tx.packageService.createMany({data: serviceIds.map(appointmentId => ({packageId: id, appointmentId}))});
      }
      return covered;
    });
    if (!done) return c.json(problem('not_found', 'No such package.'), 404);
    if (done === 'locked') return c.json(problem('package_sold', 'Somebody bought this package or is paying for it, so its visits, services and time stay as they are. Stop selling it and make a new one.'), 409);
    await Promise.all([audit(db, {actorUserId: c.var.viewer.id, action: 'package_edited', target: ['package', id], meta: {on_sale: p.onSale}}), clearServices(db, [...new Set([...done, ...serviceIds])])]);
    return c.json({package: (await adminRows(c, db, id))[0]!});
  })

  .post('/admin/bought/:id/correct', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), correctBody, withDb, async c => {
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const id = idOf(c.req.param('id'));
    const {visits, reason, expiresAt} = c.req.valid('json');
    // ONE statement on the row as it is now: a visit booked in this moment is counted, and never fewer than none left.
    const changed = id
      ? await db.$executeRaw`
          WITH p AS (
            UPDATE "client_packages" SET "visits_left" = "visits_left" + ${visits}, "expires_at" = COALESCE(${expiresAt}::timestamptz, "expires_at"), "updated_at" = now()
            WHERE "id" = ${id} AND "refunded_at" IS NULL AND "visits_left" + ${visits} BETWEEN 0 AND 1000
            RETURNING "id"
          )
          INSERT INTO "package_entries" ("client_package_id", "kind", "delta", "note", "by_id") SELECT "id", 'STAFF', ${visits}, ${reason}, ${me} FROM p`
      : 0;
    if (!changed) {
      const row = id ? await db.clientPackage.findUnique({where: {id}, select: {refundedAt: true, visitsLeft: true}}) : null;
      if (!row) return c.json(problem('not_found', 'No such package.'), 404);
      return c.json(problem('not_allowed', row.refundedAt ? 'This package was refunded, so it can’t be changed.' : `It has ${row.visitsLeft} left. You can’t take more than that.`), 409);
    }
    // The reason is in the package's own lines, never in the activity.
    await audit(db, {actorUserId: me, action: 'package_corrected', target: ['client_package', id!], meta: {visits, ...(expiresAt ? {last_day: expiresAt.toISOString().slice(0, 10)} : {})}});
    return c.json((await boughtDetail(c, db, id!))!);
  });

const saleSelect = {id: true, amountMinor: true, currency: true, email: true, paidAt: true, needsRefund: true, refundedAt: true, partRefundMinor: true} as const;
/** Its payment as staff see it; the payer's address in full only for who may see addresses. */
const saleItem = (s: Prisma.SaleGetPayload<{select: typeof saleSelect}>, fullEmails: boolean): SaleItem => ({
  id: s.id,
  amount: {amountMinor: s.amountMinor, currency: s.currency},
  email: s.email && !fullEmails ? maskEmail(s.email) : s.email,
  paidAt: s.paidAt?.toISOString() ?? null,
  needsRefund: s.needsRefund,
  refundedAt: s.refundedAt?.toISOString() ?? null,
  partRefund: s.partRefundMinor && !s.refundedAt ? {amountMinor: s.partRefundMinor, currency: s.currency} : null,
});

async function boughtDetail(c: Context, db: PrismaClient, id: number): Promise<BoughtDetail | null> {
  const [row, entries, full] = await Promise.all([
    db.clientPackage.findUnique({where: {id}, select: {...boughtSelect, sale: {select: saleSelect}}}),
    db.packageEntry.findMany({where: {clientPackageId: id}, orderBy: {id: 'desc'}, take: 200, select: {id: true, kind: true, delta: true, bookingId: true, note: true, byId: true, createdAt: true}}),
    can(c, PERMISSIONS.BOOKING_EMAILS),
  ]);
  if (!row) return null;
  const staff = [...new Set(entries.flatMap(e => e.byId ?? []))];
  const [bought, names] = await Promise.all([boughtOf(c, db, [row]), staff.length ? db.user.findMany({where: {id: {in: staff}}, select: {id: true, name: true}, take: staff.length}) : []]);
  const by = new Map(names.map(u => [u.id, u.name]));
  return {
    bought: bought[0]!,
    entries: entries.map(e => ({id: e.id, kind: e.kind as EntryKind, delta: e.delta, bookingId: e.bookingId, note: e.note, by: e.byId ? (by.get(e.byId) ?? `User ${e.byId}`) : null, at: e.createdAt.toISOString()})),
    payment: saleItem(row.sale, full),
  };
}

/** A price that isn't for sale, or a service that isn't there. */
async function unknownIn(c: Context, db: PrismaClient, priceKey: string | null, serviceIds: number[]): Promise<Response | null> {
  const [prices, found] = await Promise.all([priceKey ? pricesNow(c, db) : null, db.appointment.count({where: {id: {in: serviceIds}, oneOff: false}})]);
  if (prices && !prices.has(priceKey!)) return c.json(invalid({priceKey: 'This price isn’t for sale now. Choose another.'}), 422);
  return found === serviceIds.length ? null : c.json(invalid({serviceIds: 'One of these services is gone. Choose them again.'}), 422);
}
