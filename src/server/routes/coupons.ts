import {type Context, Hono} from 'hono';
import {validator} from 'hono/validator';

import type {Prisma} from '../../generated/prisma/client';
import {BOOKING_LIMITS, PRICE_KEY_RE, SLUG_RE} from '../../lib/booking';
import {COUPON_LIMITS as L, COUPON_RE, couponCode, type CouponItem, type CouponService} from '../../lib/coupons';
import {formatMoney} from '../../lib/format';
import {pricesOf} from '../../lib/prices';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {answerIn} from '../client-language';
import {openCoupon} from '../coupons';
import {refuseDemo} from '../demo-guard';
import {sellingCatalogue} from '../payments/settings';
import {PERMISSIONS} from '../permissions';
import {clearAppointmentCaches, durationsOf, lengthPricesOf, loadBookableAppointment, priceSelect} from './appointments';
import {idOf, invalid, overLimit, tooMany} from './bookings';
import {canSee} from './sales';

/**
 * Coupons: a code opens a cheaper ready price of a service, which nothing shows without it (docs/API.md, src/server/coupons.ts).
 *
 *   POST   /site-api/coupons/check   PUBLIC {appointment: slug, duration?, code} → {code, price: "£30.00"}
 *
 * Staff (`site:payments:manage`; `site:payments:view` reads):
 *   GET    /site-api/coupons         the ones that weren't stopped, newest first, and the services one can be for
 *   POST   /site-api/coupons         {code, appointmentId, minutes, priceKey, maxUses, expiresAt}
 *   DELETE /site-api/coupons/:id     stops it: nobody books with it any more; bookings made with it keep their price
 */

/** Services one can be for: with a page of their own, and a price. */
const FOR_SALE: Prisma.AppointmentWhereInput = {status: {in: ['LIVE', 'DRAFT']}, oneOff: false, OR: [{prices: {some: {}}}, {lengthPrices: {some: {}}}]};
const serviceSelect = {id: true, title: true, durationMin: true, durationOptions: true, ...priceSelect} as const;

const pricedOf = (row: Parameters<typeof lengthPricesOf>[0] & {prices: {priceKey: string}[]}) => ({priceKeys: row.prices.map(p => p.priceKey), lengthPrices: lengthPricesOf(row)});

const couponBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const code = typeof v.code === 'string' ? couponCode(v.code.slice(0, 80)) : '';
  if (!COUPON_RE.test(code)) fields.code = `3 to ${L.code} letters and digits, like SUMMER25.`;
  const appointmentId = typeof v.appointmentId === 'number' ? idOf(v.appointmentId) : undefined;
  if (!appointmentId) fields.appointmentId = 'Choose a service.';
  const {min, max} = BOOKING_LIMITS.durationMin;
  const minutes = typeof v.minutes === 'number' && Number.isInteger(v.minutes) && v.minutes >= min && v.minutes <= max ? v.minutes : 0;
  if (!minutes) fields.minutes = 'Choose a length.';
  const priceKey = typeof v.priceKey === 'string' && PRICE_KEY_RE.test(v.priceKey) ? v.priceKey : '';
  if (!priceKey) fields.priceKey = 'Choose a price.';
  const maxUses = v.maxUses ?? null;
  if (maxUses !== null && !(typeof maxUses === 'number' && Number.isInteger(maxUses) && maxUses >= 1 && maxUses <= L.uses)) fields.maxUses = `From 1 to ${L.uses.toLocaleString('en')}, or empty.`;
  let expiresAt: Date | null = null;
  if (v.expiresAt !== undefined && v.expiresAt !== null) {
    expiresAt = typeof v.expiresAt === 'string' && v.expiresAt.length <= 40 ? new Date(v.expiresAt) : new Date(NaN);
    const ahead = expiresAt.getTime() - Date.now();
    if (!(ahead > 0 && ahead <= L.days * 86_400_000)) fields.expiresAt = 'Choose a day in the next three years.';
  }
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {code, appointmentId: appointmentId!, minutes, priceKey, maxUses: maxUses as number | null, expiresAt};
});

const checkBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const appointment = typeof v.appointment === 'string' && v.appointment.length <= BOOKING_LIMITS.slug && SLUG_RE.test(v.appointment) ? v.appointment : '';
  if (!appointment) return c.json(problem('not_found', answerIn(c)('err.noService')), 404);
  return {appointment, duration: typeof v.duration === 'number' ? v.duration : null, code: typeof v.code === 'string' ? couponCode(v.code.slice(0, 80)) : ''};
});

async function rowsOf(c: Context, db: PrismaClient, id?: number): Promise<CouponItem[]> {
  const [rows, catalogue] = await Promise.all([
    db.coupon.findMany({
      where: {closedAt: null, ...(id ? {id} : {})},
      orderBy: {id: 'desc'},
      take: L.open,
      select: {id: true, code: true, durationMin: true, priceKey: true, uses: true, maxUses: true, expiresAt: true, appointment: {select: {title: true}}},
    }),
    sellingCatalogue(db, c.req.url, {now: true}),
  ]);
  const prices = new Map(catalogue.ok ? catalogue.prices.map(p => [p.key, p] as const) : []);
  return rows.map(({appointment, durationMin, expiresAt, ...r}) => {
    const price = prices.get(r.priceKey);
    return {...r, service: appointment.title, minutes: durationMin, expiresAt: expiresAt?.toISOString() ?? null, price: price ? {name: price.name, amountCents: price.amountCents, currency: price.currency} : null};
  });
}

/** Refuses a price that isn't there, isn't in the same money, or isn't cheaper than what the service costs at that length. */
async function wrongPrice(c: Context, db: PrismaClient, input: {appointmentId: number; minutes: number; priceKey: string}): Promise<Record<string, string> | Response | null> {
  const [service, catalogue] = await Promise.all([db.appointment.findFirst({where: {id: input.appointmentId, ...FOR_SALE}, select: serviceSelect}), sellingCatalogue(db, c.req.url, {now: true})]);
  if (!catalogue.ok) return c.json(problem('payments_unavailable', catalogue.message), 503);
  if (!service) return {appointmentId: 'Choose a service that has a price.'};
  const own = durationsOf(service).includes(input.minutes) ? pricesOf(pricedOf(service), input.minutes) : null;
  if (!own) return {minutes: 'Choose one of the service’s lengths.'};
  if (!own.length) return {minutes: 'This length is free already.'};
  const price = catalogue.prices.find(p => p.key === input.priceKey);
  if (!price) return {priceKey: 'Choose a price that is for sale now.'};
  const usual = catalogue.prices.filter(p => own.includes(p.key));
  if (!usual.length) return {appointmentId: 'The service’s own price isn’t for sale now. Choose another price for it first.'};
  if (usual.some(p => p.currency !== price.currency)) return {priceKey: `Choose a price in ${usual[0]!.currency}, like the service’s own.`};
  if (price.amountCents >= Math.min(...usual.map(p => p.amountCents))) return {priceKey: 'Choose a price that is lower than the service’s own.'};
  return null;
}

export const couponRoutes = new Hono()
  .post('/check', checkBody, withDb, async c => {
    const {appointment, duration, code} = c.req.valid('json');
    const db = c.var.db;
    const t = answerIn(c);
    c.header('Cache-Control', 'private, no-store');
    const [over, a] = await Promise.all([overLimit(c, db, {kind: 'code'}), loadBookableAppointment(db, appointment)]);
    if (over) return tooMany(c);
    if (!a || a.oneOff) return c.json(problem('not_found', t('err.noService')), 404);
    const minutes = duration ?? a.durationMin;
    const found = pricesOf(a, minutes).length ? await openCoupon(db, a.id, minutes, code) : ({problem: 'err.coupon.none'} as const);
    if ('problem' in found) return c.json(invalid({coupon: t(found.problem)}), 422);
    if (found.full) return c.json(invalid({coupon: t('err.coupon.used')}), 422);
    const catalogue = await sellingCatalogue(db, c.req.url, {need: [found.priceKey]});
    const price = catalogue.ok ? catalogue.prices.find(p => p.key === found.priceKey) : undefined;
    if (!price) return c.json(problem('price_unavailable', t('err.priceGone')), 409);
    return c.json({code, price: formatMoney(price.amountCents, price.currency, t.tag)});
  })

  /* --------------------------------- staff --------------------------------- */

  .get('/', withViewer, requireAuth, canSee, withDb, async c => {
    const db = c.var.db;
    const [items, rows] = await Promise.all([rowsOf(c, db), db.appointment.findMany({where: FOR_SALE, orderBy: {title: 'asc'}, take: 200, select: serviceSelect})]);
    const services: CouponService[] = rows.map(row => {
      const lengths = durationsOf(row).filter(minutes => pricesOf(pricedOf(row), minutes).length);
      return {id: row.id, title: row.title, lengths, prices: Object.fromEntries(lengths.map(minutes => [minutes, pricesOf(pricedOf(row), minutes)]))};
    });
    c.header('Cache-Control', 'private, no-store');
    return c.json({items, services: services.filter(s => s.lengths.length)});
  })

  .post('/', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), couponBody, withDb, async c => {
    const db = c.var.db;
    const input = c.req.valid('json');
    const me = c.var.viewer.id!;
    const wrong = await wrongPrice(c, db, input);
    if (wrong) return wrong instanceof Response ? wrong : c.json(invalid(wrong), 422);
    const made = await db.$transaction(async tx => {
      // Two at once never pass the most there may be, nor make the same code twice.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('coupons', 0))`;
      if ((await tx.coupon.count({where: {closedAt: null}})) >= L.open) return 'many' as const;
      const {minutes: durationMin, ...rest} = input;
      if (await tx.coupon.findFirst({where: {appointmentId: input.appointmentId, code: input.code, durationMin, closedAt: null}, select: {id: true}})) return 'there' as const;
      return tx.coupon.create({data: {...rest, durationMin, createdBy: me}, select: {id: true}});
    });
    if (made === 'many') return c.json(problem('too_many', `There can be ${L.open} coupons at most. Stop one first.`), 409);
    if (made === 'there') return c.json(invalid({code: 'This service has this code already.'}), 422);
    await Promise.all([audit(db, {actorUserId: me, action: 'coupon_created', target: ['coupon', made.id]}), clearAppointmentCaches(db, {id: input.appointmentId})]);
    return c.json({coupon: (await rowsOf(c, db, made.id))[0]!}, 201);
  })

  .delete('/:id{[0-9]+}', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    const [gone] = id ? await db.$queryRaw<{appointment_id: number}[]>`UPDATE "coupons" SET "closed_at" = now() WHERE "id" = ${id} AND "closed_at" IS NULL RETURNING "appointment_id"` : [];
    if (!gone) return c.json(problem('not_found', 'No such coupon.'), 404);
    await Promise.all([audit(db, {actorUserId: c.var.viewer.id!, action: 'coupon_stopped', target: ['coupon', id!]}), clearAppointmentCaches(db, {id: gone.appointment_id})]);
    return c.json({ok: true});
  });
