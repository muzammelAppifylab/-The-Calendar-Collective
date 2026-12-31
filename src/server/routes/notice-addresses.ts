import {type Context, Hono} from 'hono';
import {validator} from 'hono/validator';

import {SITE} from '../../content/site';
import {AUTOMATION_LIMITS as L, type NoticeAddressItem} from '../../lib/automations';
import {publicGet} from '../../platform/api';
import {audit, normalizeEmail} from '../../platform/auth';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {maskEmail} from '../booking-queries';
import {can} from '../can';
import {answerIn} from '../client-language';
import {addressOf, askAddress} from '../notice-addresses';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {overLimit, tooMany} from './bookings';

/**
 * Fixed addresses for automations (src/server/notice-addresses.ts). `site:appointment:manage` (every service), as the
 * automations for every service; `site:setup:read` reads. The confirming page's two are public: the link is the key.
 *
 *   GET    /site-api/notice-addresses              {items, max}: addresses masked without `site:booking:emails`
 *   POST   /site-api/notice-addresses              {label, email} -> 201 {item, asked}: it is asked by email
 *   POST   /site-api/notice-addresses/:id/ask      asked again (at most every 5 minutes)
 *   DELETE /site-api/notice-addresses/:id          409 while an automation uses it
 *   GET    /site-api/notice-addresses/confirm/:ref {confirmed}
 *   POST   /site-api/notice-addresses/confirm/:ref the button
 */
const AGAIN_MIN = 5;
const select = {id: true, label: true, email: true, confirmedAt: true, askedAt: true, _count: {select: {rules: true}}} as const;
type Row = {id: number; label: string; email: string; confirmedAt: Date | null; askedAt: Date; _count: {rules: number}};
const itemOf = (r: Row, whole: boolean): NoticeAddressItem => ({
  id: r.id,
  label: r.label,
  email: whole ? r.email : maskEmail(r.email),
  confirmed: r.confirmedAt !== null,
  askedAt: r.askedAt.toISOString(),
  used: r._count.rules,
});
/** As every page says it (routes/site.ts): the site's name, or its own when the platform has none to give. */
const siteName = async (c: Context): Promise<string> => {
  const site = await publicGet<{name?: unknown}>(c.req.url, '/site/v1/initial-data', {ttlSeconds: 60}).catch(() => null);
  return (typeof site?.name === 'string' && site.name.trim()) || SITE.name;
};
const idOf = (raw: string | undefined) => (/^[1-9]\d{0,8}$/.test(raw ?? '') ? Number(raw) : 0);
const gone = problem('not_found', 'No such address.');
const badLink = (c: Context) => c.json(problem('not_found', answerIn(c)('err.linkOld')), 404);

const body = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const label = typeof v.label === 'string' ? v.label.trim().replace(/\s+/g, ' ') : '';
  const email = normalizeEmail(v.email);
  if (!label || label.length > L.addressLabel) fields.label = `Name it, like “Front desk” (at most ${L.addressLabel} characters).`;
  if (!email) fields.email = 'Enter an email address like name@example.com.';
  const first = Object.values(fields)[0];
  return first ? c.json({...problem('invalid_input', first), fields}, 422) : {label, email: email!};
});

const manage = requirePermission(PERMISSIONS.APPOINTMENT_MANAGE);

export const noticeAddressRoutes = new Hono()
  .get('/', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.APPOINTMENT_MANAGE), withDb, async c => {
    const [rows, whole] = await Promise.all([c.var.db.noticeAddress.findMany({select, orderBy: {id: 'asc'}, take: L.addresses}), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    c.header('Cache-Control', 'private, no-store');
    return c.json({items: rows.map(r => itemOf(r, whole)), max: L.addresses});
  })

  .post('/', body, withViewer, requireAuth, manage, withDb, async c => {
    const {label, email} = c.req.valid('json');
    const db = c.var.db;
    const rows = await db.noticeAddress.findMany({select: {email: true}, take: L.addresses});
    if (rows.some(r => r.email === email)) return c.json({...problem('invalid_input', 'This address is in the list already.'), fields: {email: 'This address is in the list already.'}}, 422);
    // ONE statement counts and inserts; two at once can pass the cap by one, never by more than the people pressing.
    const [made] = await db.$queryRaw<{id: number}[]>`
      INSERT INTO "notice_addresses" ("label", "email", "created_by_id")
      SELECT ${label}, ${email}, ${c.var.viewer.id!}::int WHERE (SELECT count(*) FROM "notice_addresses") < ${L.addresses}
      ON CONFLICT ("email") DO NOTHING RETURNING "id"`;
    if (!made) return c.json(problem('too_many_addresses', `At most ${L.addresses} addresses. Remove one first.`), 409);
    const row = await db.noticeAddress.findUniqueOrThrow({where: {id: made.id}, select});
    const asked = await askAddress(row, await siteName(c));
    await audit(db, {actorUserId: c.var.viewer.id, action: 'notice_address_added', target: ['notice_address', row.id], meta: {label}});
    return c.json({item: itemOf(row, await can(c, PERMISSIONS.BOOKING_EMAILS)), asked}, 201);
  })

  .post('/:id/ask', withViewer, requireAuth, manage, withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    // The time in ONE statement: pressed twice, one email.
    const {count} = await db.noticeAddress.updateMany({where: {id, confirmedAt: null, askedAt: {lte: new Date(Date.now() - AGAIN_MIN * 60_000)}}, data: {askedAt: new Date()}});
    const row = await db.noticeAddress.findUnique({where: {id}, select});
    if (!row) return c.json(gone, 404);
    if (!count) return c.json(row.confirmedAt ? problem('already_confirmed', 'This address has confirmed already.') : problem('just_asked', `It was asked a moment ago. Try again in ${AGAIN_MIN} minutes.`), 409);
    return c.json({item: itemOf(row, await can(c, PERMISSIONS.BOOKING_EMAILS)), asked: await askAddress(row, await siteName(c))});
  })

  .delete('/:id', withViewer, requireAuth, manage, withDb, async c => {
    const db = c.var.db;
    const id = idOf(c.req.param('id'));
    // The database refuses too, should an automation take it in this moment (Restrict).
    const {count} = await db.noticeAddress.deleteMany({where: {id, rules: {none: {}}}});
    if (!count) {
      const used = await db.notificationRule.count({where: {addressId: id}});
      return used
        ? c.json(problem('in_use', `${used === 1 ? 'A booking email goes' : `${used} booking emails go`} to this address. Change or delete ${used === 1 ? 'it' : 'them'} first.`), 409)
        : c.json(gone, 404);
    }
    await audit(db, {actorUserId: c.var.viewer.id, action: 'notice_address_removed', target: ['notice_address', id]});
    return c.json({ok: true});
  })

  .get('/confirm/:ref', withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const row = await addressOf(c.var.db, c.req.param('ref'));
    return row ? c.json({confirmed: row.confirmedAt !== null}) : badLink(c);
  })

  .post('/confirm/:ref', withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, c.var.db, {kind: 'manage'})) return tooMany(c);
    const row = await addressOf(c.var.db, c.req.param('ref'));
    if (!row) return badLink(c);
    await c.var.db.noticeAddress.updateMany({where: {id: row.id, confirmedAt: null}, data: {confirmedAt: new Date()}});
    return c.json({confirmed: true});
  });
