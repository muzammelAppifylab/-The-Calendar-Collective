import {type Context, Hono} from 'hono';
import {createMiddleware} from 'hono/factory';
import {validator} from 'hono/validator';

import {Prisma} from '../../generated/prisma/client';
import {PAY_LINK_FILTERS, type PayLinkFilter, type PayLinkRow, payLinkState, type PayPage, SALE_LIMITS as L, type SaleItem} from '../../lib/sales';
import {audit, normalizeEmail} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {forbidden, permissionScope, problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {IdempotencyConflict, idempotencyKeyOf, idempotent} from '../../platform/idempotency';
import type {Viewer} from '../../platform/types';
import {sendNotice} from '../booking-notices';
import {maskEmail} from '../booking-queries';
import {can} from '../can';
import {contactScope, detailsOf} from '../contact-store';
import {handleOf} from '../contact-queries';
import {answerIn, bookingLanguage, english} from '../client-language';
import {refuseDemo} from '../demo-guard';
import {payLinkOf, payPath} from '../pay-links';
import {type PriceRead, sellingCatalogue} from '../payments/settings';
import {PERMISSIONS} from '../permissions';
import {checkoutParam, confirmOpenSales, confirmSale, openSale, takeSale, wayToPay} from '../sale-checkout';
import {refundSale} from '../sales';
import {loadBookingSettings} from './booking-settings';
import {idOf, invalid, overLimit, tooMany} from './bookings';

/**
 * Payment links: money for other work than a booking (docs/API.md).
 *
 *   GET  /site-api/pay/:ref?checkout=      PUBLIC (the signed link): what it is for, what it costs, and what became of the
 *                                          payment this browser came back from
 *   GET  /site-api/pay/:ref/status?checkout=   the recorded status only, while a payment window is open
 *   POST /site-api/pay/:ref/checkout       {gateway?}: the site's checkout for its price
 *
 * Staff (`site:payments:manage`; `site:payments:view` reads):
 *   GET  /site-api/pay-links?show=&before= newest first, 20 at a time
 *   GET  /site-api/pay-links/prices        what a link or a package can cost
 *   GET  /site-api/pay-links/:id           its payments
 *   POST /site-api/pay-links               {title, priceKey, email?, contactId?, reusable, validUntil?}
 *   POST /site-api/pay-links/:id/stop      {stopped}: stops it, or lets it be paid again
 *   POST /site-api/pay-links/:id/send      emails it to its client, only when staff press it
 *   POST /site-api/pay-links/sales/:id/refunded   the money of one payment (a link's or a package's) went back
 */
const PAGE = 20;
const CLOSED = {paid: 'err.sale.paid', refunded: 'err.sale.refunded', stopped: 'err.sale.stopped', expired: 'err.sale.expired'} as const;

type Row = NonNullable<Awaited<ReturnType<typeof payLinkOf>>>;

/** What the picked catalogue asks for each key now. */
async function pricesNow(c: Context, db: PrismaClient, wanted: PriceRead = {now: true}) {
  const catalogue = await sellingCatalogue(db, c.req.url, wanted);
  return new Map(catalogue.ok ? catalogue.prices.map(p => [p.key, {amountMinor: p.amountCents, currency: p.currency}] as const) : []);
}

/** The viewer's own payment of this link, asked about where the money is. */
async function paymentOf(c: Context, db: PrismaClient, linkId: number, checkoutId: string | null, ask: boolean): Promise<PayPage['payment']> {
  if (!checkoutId) return null;
  if (ask) await confirmSale(c, db, checkoutId);
  const sale = await db.sale.findFirst({where: {checkoutId, payLinkId: linkId}, select: {status: true, amountMinor: true, currency: true}});
  return sale && {status: sale.status.toLowerCase() as 'open', amount: {amountMinor: sale.amountMinor, currency: sale.currency}};
}

/** `{gateway?}`: the way to pay, where the buyer picked one. */
export const gatewayBody = validator('json', value => {
  const gateway = (value as {gateway?: unknown} | null)?.gateway;
  return {gateway: typeof gateway === 'string' && /^[a-z0-9_-]{1,40}$/.test(gateway) ? gateway : null};
});

export const payRoutes = new Hono()
  .get('/:ref', withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const first = await payLinkOf(db, c.req.param('ref'));
    if (!first) return c.json(problem('not_found', answerIn(c)('err.sale.link')), 404);
    const payment = await paymentOf(c, db, first.id, checkoutParam(c.req.query('checkout')), true);
    // Read again after a payment was recorded just now.
    const [link, prices] = await Promise.all([payment?.status === 'paid' ? payLinkOf(db, c.req.param('ref')) : first, pricesNow(c, db, {need: [first.priceKey]})]);
    const l: Row = link ?? first;
    const page: PayPage = {title: l.title, state: payLinkState(l), reusable: l.reusable, price: prices.get(l.priceKey) ?? null, validUntil: l.validUntil?.toISOString() ?? null, payment};
    return c.json(page);
  })

  .get('/:ref/status', withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const link = await payLinkOf(db, c.req.param('ref'));
    const payment = link && (await paymentOf(c, db, link.id, checkoutParam(c.req.query('checkout')), false));
    return payment ? c.json({status: payment.status}) : c.json(problem('not_found', answerIn(c)('err.sale.link')), 404);
  })

  .post('/:ref/checkout', gatewayBody, withViewer, refuseDemo, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const ref = c.req.param('ref');
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _) with each payment.'), 400);
    const found = await payLinkOf(db, ref);
    if (!found) return c.json(problem('not_found', answerIn(c)('err.sale.link')), 404);
    // Somebody may have paid it in another window a moment ago.
    if (!found.reusable && payLinkState(found) === 'open') await confirmOpenSales(c, db, {payLinkId: found.id});
    const way = await wayToPay(c, db, found.priceKey, c.req.valid('json').gateway);
    if (way instanceof Response) return way;
    const shut = (state: Exclude<ReturnType<typeof payLinkState>, 'open'>) => c.json(problem(`link_${state}`, answerIn(c)(CLOSED[state])), state === 'paid' ? 409 : 410);

    /** On the link's locked row: of two people paying one link at once, both get the SAME checkout. */
    const take = async (tx: Prisma.TransactionClient): Promise<{id: number} | {state: 'paid' | 'refunded' | 'stopped' | 'expired'}> => {
      const [l] = await tx.$queryRaw<{closed_at: Date | null; valid_until: Date | null; paid: number; refunded: number}[]>`
        WITH l AS (SELECT * FROM "pay_links" WHERE "id" = ${found.id} FOR UPDATE)
        SELECT l."closed_at", l."valid_until" FROM l`;
      const counts = await tx.sale.groupBy({by: ['status'], where: {payLinkId: found.id, status: {in: ['PAID', 'REFUNDED']}}, _count: {_all: true}});
      const count = (status: string) => counts.find(x => x.status === status)?._count._all ?? 0;
      const state = payLinkState({reusable: found.reusable, closedAt: l?.closed_at ?? null, validUntil: l?.valid_until ?? null, paid: count('PAID'), refunded: count('REFUNDED')});
      if (state !== 'open') return {state};
      return {id: await takeSale(tx, {payLinkId: found.id}, way, {title: found.title, email: found.email, fresh: found.reusable})};
    };
    let taken: Awaited<ReturnType<typeof take>>;
    try {
      // A link for many payments: one sale per attempt of a browser. A link for one: its open sale is everybody's.
      taken = found.reusable
        ? (await idempotent(db, {scope: `pay-link:${found.id}`, key, request: {price: way.price, gateway: way.gateway, own: way.own?.id ?? null}}, take)).value
        : await db.$transaction(take);
    } catch (error) {
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', answerIn(c)('err.sale.reload')), 409);
      throw error;
    }
    if ('state' in taken) return shut(taken.state);
    const answer = await openSale(c, db, taken.id, way, {returnPath: `/pay/${ref}/`, email: found.email});
    // Not started: a retry with this key is a new attempt.
    if (answer.status >= 500 && found.reusable) await db.idempotencyKey.deleteMany({where: {scope: `pay-link:${found.id}`, key}});
    return answer;
  });

/* --------------------------------- staff --------------------------------- */

/** `site:payments:view` or `:manage`: may look. */
export const canSee = createMiddleware<{Variables: {viewer: Viewer}}>(async (c, next) => {
  if ((await can(c, PERMISSIONS.PAYMENTS_VIEW)) || (await can(c, PERMISSIONS.PAYMENTS_MANAGE))) return next();
  return forbidden(c);
});

const linkBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const title = typeof v.title === 'string' ? v.title.trim().replace(/\s+/g, ' ') : '';
  if (!title || title.length > L.title) fields.title = `Say what it is for, in up to ${L.title} characters.`;
  const priceKey = typeof v.priceKey === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(v.priceKey) ? v.priceKey : '';
  if (!priceKey) fields.priceKey = 'Choose a price.';
  const typed = typeof v.email === 'string' && v.email.trim() ? v.email : null;
  const email = typed ? normalizeEmail(typed) : null;
  if (typed && !email) fields.email = 'Enter an email address like name@example.com.';
  let validUntil: Date | null = null;
  if (v.validUntil !== undefined && v.validUntil !== null) {
    validUntil = typeof v.validUntil === 'string' && v.validUntil.length <= 40 ? new Date(v.validUntil) : new Date(NaN);
    const left = validUntil.getTime() - Date.now();
    if (!(left > 0 && left <= L.linkDays * 86_400_000)) fields.validUntil = 'Choose a day from today on, at most two years away.';
  }
  if (Object.keys(fields).length) return c.json(invalid(fields), 422);
  return {title, priceKey, email, contactId: !email && typeof v.contactId === 'string' ? v.contactId.slice(0, 12) : null, reusable: v.reusable === true, validUntil};
});

const stopBody = validator('json', (value, c) => {
  const stopped = (value as {stopped?: unknown} | null)?.stopped;
  return typeof stopped === 'boolean' ? {stopped} : c.json(invalid({stopped: 'Say whether it is stopped.'}), 422);
});

export const saleSelect = {id: true, amountMinor: true, currency: true, email: true, paidAt: true, needsRefund: true, refundedAt: true, partRefundMinor: true} as const;
/** One payment as staff see it; the payer's address in full only for who may see addresses. */
export const saleItem = (s: Prisma.SaleGetPayload<{select: typeof saleSelect}>, fullEmails: boolean): SaleItem => ({
  id: s.id,
  amount: {amountMinor: s.amountMinor, currency: s.currency},
  email: s.email && !fullEmails ? maskEmail(s.email) : s.email,
  paidAt: s.paidAt?.toISOString() ?? null,
  needsRefund: s.needsRefund,
  refundedAt: s.refundedAt?.toISOString() ?? null,
  partRefund: s.partRefundMinor && !s.refundedAt ? {amountMinor: s.partRefundMinor, currency: s.currency} : null,
});

type LinkSqlRow = {id: number; title: string; price_key: string; email: string | null; reusable: boolean; valid_until: Date | null; closed_at: Date | null; sent_at: Date | null; created_at: Date; paid: number; refunded: number; owed: boolean};

async function rowsOf(c: Context, db: PrismaClient, where: Prisma.Sql, take: number): Promise<PayLinkRow[]> {
  const [rows, prices, fullEmails, manage] = await Promise.all([
    db.$queryRaw<LinkSqlRow[]>`
      SELECT l.*, s."paid", s."refunded", s."owed"
      FROM "pay_links" l CROSS JOIN LATERAL (
        SELECT count(*) FILTER (WHERE x."status" = 'PAID')::int AS "paid", count(*) FILTER (WHERE x."status" = 'REFUNDED')::int AS "refunded", COALESCE(bool_or(x."needs_refund"), false) AS "owed"
        FROM "sales" x WHERE x."pay_link_id" = l."id") s
      WHERE ${where} ORDER BY l."id" DESC LIMIT ${take}`,
    pricesNow(c, db),
    can(c, PERMISSIONS.BOOKING_EMAILS),
    can(c, PERMISSIONS.PAYMENTS_MANAGE),
  ]);
  return Promise.all(
    rows.map(async r => ({
      id: r.id,
      title: r.title,
      priceKey: r.price_key,
      price: prices.get(r.price_key) ?? null,
      state: payLinkState({reusable: r.reusable, closedAt: r.closed_at, validUntil: r.valid_until, paid: r.paid, refunded: r.refunded}),
      reusable: r.reusable,
      email: r.email && !fullEmails ? maskEmail(r.email) : r.email,
      validUntil: r.valid_until?.toISOString() ?? null,
      sentAt: r.sent_at?.toISOString() ?? null,
      createdAt: r.created_at.toISOString(),
      paid: r.paid,
      refundOwed: r.owed,
      path: manage ? await payPath(r.id) : null,
    }))
  );
}

const SHOW: Record<PayLinkFilter, Prisma.Sql> = {
  open: Prisma.sql`l."closed_at" IS NULL AND (l."valid_until" IS NULL OR l."valid_until" > now()) AND (l."reusable" OR (s."paid" = 0 AND s."refunded" = 0))`,
  paid: Prisma.sql`s."paid" > 0`,
  refund: Prisma.sql`l."id" IN (SELECT o."pay_link_id" FROM "sales" o WHERE o."needs_refund")`,
};

export const payLinkRoutes = new Hono()
  /** What a link or a package can cost: the picked catalogue's one-time prices. */
  .get('/prices', withViewer, requireAuth, canSee, withDb, async c => {
    const catalogue = await sellingCatalogue(c.var.db, c.req.url, {now: true});
    c.header('Cache-Control', 'private, no-store');
    return catalogue.ok ? c.json({prices: catalogue.prices}) : c.json(problem('payments_unavailable', catalogue.message), 503);
  })

  .get('/', withViewer, requireAuth, canSee, withDb, async c => {
    const show = PAY_LINK_FILTERS.find(f => f === c.req.query('show'));
    const before = idOf(c.req.query('before'));
    const items = await rowsOf(c, c.var.db, Prisma.sql`${show ? SHOW[show] : Prisma.sql`true`} AND ${before ? Prisma.sql`l."id" < ${before}` : Prisma.sql`true`}`, PAGE + 1);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: items.slice(0, PAGE), nextBefore: items.length > PAGE ? items[PAGE - 1]!.id : null});
  })

  .get('/:id', withViewer, requireAuth, canSee, withDb, async c => {
    const id = idOf(c.req.param('id'));
    const db = c.var.db;
    const [link] = id ? await rowsOf(c, db, Prisma.sql`l."id" = ${id}`, 1) : [];
    if (!link) return c.json(problem('not_found', 'No such payment link.'), 404);
    const [payments, fullEmails] = await Promise.all([
      db.sale.findMany({where: {payLinkId: link.id, status: {in: ['PAID', 'REFUNDED']}}, orderBy: {id: 'desc'}, take: 100, select: saleSelect}),
      can(c, PERMISSIONS.BOOKING_EMAILS),
    ]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({link, payments: payments.map(s => saleItem(s, fullEmails))});
  })

  .post('/', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), linkBody, withDb, async c => {
    const {contactId, ...input} = c.req.valid('json');
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const key = idempotencyKeyOf(c.req.raw);
    if (!key) return c.json(problem('idempotency_key_required', 'Send an Idempotency-Key header (16 to 64 letters, digits, - or _).'), 400);
    if (!(await pricesNow(c, db)).has(input.priceKey)) return c.json(invalid({priceKey: 'This price isn’t for sale now. Choose another.'}), 422);
    let email = input.email;
    if (contactId) {
      const handle = handleOf(contactId);
      const known = handle && (await permissionScope(c, PERMISSIONS.BOOKING_READ)) && (await detailsOf(db, handle, await contactScope(c, PERMISSIONS.BOOKING_READ)));
      if (!known) return c.json(problem('not_found', 'No such contact.'), 404);
      email = known.email;
    }
    try {
      const {value, replayed} = await idempotent(db, {scope: `pay-link-new:${me}`, key, request: {...input, contactId, validUntil: input.validUntil?.toISOString() ?? null}}, tx =>
        tx.payLink.create({data: {title: input.title, priceKey: input.priceKey, email, reusable: input.reusable, validUntil: input.validUntil, createdById: me}, select: {id: true}})
      );
      if (!replayed) await audit(db, {actorUserId: me, action: 'pay_link_created', target: ['pay_link', value.id], meta: {price: input.priceKey}});
      const [link] = await rowsOf(c, db, Prisma.sql`l."id" = ${value.id}`, 1);
      return c.json({link: link!}, 201);
    } catch (error) {
      if (error instanceof IdempotencyConflict) return c.json(problem('idempotency_conflict', 'This key was already used for another link.'), 409);
      throw error;
    }
  })

  .post('/:id/stop', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), stopBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    const db = c.var.db;
    const {stopped} = c.req.valid('json');
    const done = id ? await db.payLink.updateMany({where: {id, closedAt: stopped ? null : {not: null}}, data: {closedAt: stopped ? new Date() : null}}) : {count: 0};
    if (done.count) await audit(db, {actorUserId: c.var.viewer.id, action: stopped ? 'pay_link_stopped' : 'pay_link_opened', target: ['pay_link', id!]});
    const [link] = id ? await rowsOf(c, db, Prisma.sql`l."id" = ${id}`, 1) : [];
    return link ? c.json({link}) : c.json(problem('not_found', 'No such payment link.'), 404);
  })

  .post('/:id/send', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const db = c.var.db;
    const me = c.var.viewer.id!;
    const [[link], stored] = id ? await Promise.all([rowsOf(c, db, Prisma.sql`l."id" = ${id}`, 1), db.payLink.findUnique({where: {id}, select: {email: true}})]) : [[], null];
    if (!id || !link) return c.json(problem('not_found', 'No such payment link.'), 404);
    if (!stored?.email) return c.json(problem('no_email', 'This link has no client to send it to. Copy it instead.'), 409);
    if (link.state !== 'open') return c.json(problem('not_allowed', `This link can’t be paid any more: ${english(CLOSED[link.state]).toLowerCase()}`), 409);
    if (!link.path) return c.json(problem('email_not_sent', 'Links can’t be sent from here. Copy it instead.'), 503);
    if (await overLimit(c, db, {kind: 'message', account: me})) return tooMany(c);
    try {
      const contact = await loadBookingSettings(db);
      // Agreed with the business, not started on a page: in the site's default language.
      const language = bookingLanguage(null, contact);
      const {t} = language;
      await sendNotice({
        to: stored.email,
        contact,
        language,
        subject: t('mail.paylink.subject', {title: '{{title}}'}),
        // Pressed twice in a minute: one email.
        key: `pay-link-${id}-${Math.floor(Date.now() / 60_000)}`,
        text: `${t('mail.greet')}\n\n${t('mail.paylink', {title: '{{title}}'})}`,
        path: link.path,
        template: {ref: 'pay-link', variables: {title: link.title}},
      });
    } catch (error) {
      console.warn(`[pay-links] send ${id}: ${(error as Error).message}`);
      return c.json(problem('email_not_sent', 'The email could not be sent. Copy the link and send it yourself.'), 503);
    }
    await db.payLink.update({where: {id}, data: {sentAt: new Date()}, select: {id: true}});
    await audit(db, {actorUserId: me, action: 'pay_link_sent', target: ['pay_link', id]});
    return c.json({ok: true});
  })

  // Only written down: the money goes back at the payment provider. Of a package, what is left of it stops.
  .post('/sales/:id/refunded', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.PAYMENTS_MANAGE), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const db = c.var.db;
    if (id && (await refundSale(db, {id}, c.var.viewer.id))) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'sale_refunded', target: ['sale', id]});
      return c.json({ok: true});
    }
    const sale = id ? await db.sale.findUnique({where: {id}, select: {status: true}}) : null;
    if (!sale) return c.json(problem('not_found', 'No such payment.'), 404);
    // Pressed twice: the same answer.
    return sale.status === 'REFUNDED' ? c.json({ok: true}) : c.json(problem('not_allowed', 'This was not paid, so nothing can go back.'), 409);
  });
