import {type Context, Hono} from 'hono';

import {BOOKING_LIMITS as L, type BookingStatus, changeKind} from '../../lib/booking';
import {calendarWords} from '../../lib/booking-page';
import {inLanguage, textsOf} from '../../lib/own-texts';
import type {Every, StaffVisits, Visits} from '../../lib/series';
import {bookingIcs, joinIcs} from '../../domain/ics';
import {Prisma} from '../../generated/prisma/client';
import {audit} from '../../platform/auth';
import {sha256Hex} from '../../platform/auth/encoding';
import {background} from '../../platform/auth/kit';
import {config} from '../../platform/config';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {cancelBookings} from '../booking-actions';
import {refundOwed} from '../booking-money';
import {joinPath, manageLinkToken, managePath, neverBooked, PLATFORM_MEETING} from '../booking-notices';
import {ownBookings, staffScopeSql} from '../booking-queries';
import {hostsOfBookings} from '../booking-hosts';
import {answerIn, bookingLanguage} from '../client-language';
import {enqueueFrom, kickEffects} from '../effects';
import {appointmentLocationSelect, bookingLocationOf, calendarLocation, isPlatformMeeting} from '../locations';
import {PERMISSIONS} from '../permissions';
import {releaseHosts} from '../pool';
import {reachOf} from '../reach';
import {loadBookingSettings} from './booking-settings';
import {cancelBody, changesOf, idOf, overLimit, staffCancelBody, tokenParam, tooMany} from './bookings';

/**
 * Bookings made in one go (`booking-sets.ts`), seen and cancelled together:
 *   GET  /site-api/visits/:token               all of them, for the client's own manage link of any one of them
 *   POST /site-api/visits/:token/cancel        cancel all that are left and may still be cancelled {reason?}
 *   GET  /site-api/visits/:token/invite.ics    one calendar file with all of them
 *   GET  /site-api/visits/admin/:id            staff: all of them, from one booking they may read
 *   POST /site-api/visits/admin/:id/cancel     staff: cancel all that are left {reason?}
 * One visit alone is cancelled or moved like any booking, on its own manage page (`path`).
 * A token is for one client's booking, and a set is one client's: it opens nothing but that set.
 */
const MAX = 24;

const visitSelect = {
  id: true,
  version: true,
  status: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  locale: true,
  firstName: true,
  priceKey: true,
  clientPackageId: true,
  membershipUseId: true,
  checkoutId: true,
  releasedAt: true,
  moveAskedAt: true,
  cancelReason: true,
  manageTokenHash: true,
  confirmationSentAt: true,
  locationKind: true,
  locationValue: true,
  appointment: {
    select: {title: true, texts: true, cancelCutoffMin: true, allowCancel: true, allowMove: true, movePastDays: true, membersOnly: true, paused: true, pausedUntil: true, allowRepeat: true, allowGuests: true, capacity: true, calendarTitle: true, calendarText: true, ...appointmentLocationSelect},
  },
  syncs: {where: {target: PLATFORM_MEETING}, select: {status: true, recordingFor: true, recordingState: true}, take: 1},
} as const;

/** The link of its own that a visit has: the one this page was opened with, or the one its email would have; none for one nobody was told of yet. */
const linkOf = async (db: PrismaClient, r: {id: number; version: number; status: string; manageTokenHash: string | null; confirmationSentAt: Date | null}, set: {id: number; token: string}) =>
  r.status !== 'CONFIRMED' ? null : r.id === set.id ? set.token : r.confirmationSentAt ? manageLinkToken(db, r) : null;

/** The set a client's link is for; null = no such link, or a booking of its own. */
async function setOf(db: PrismaClient, token: string) {
  const mine = await db.booking.findUnique({where: {manageTokenHash: await sha256Hex(token)}, select: {id: true, seriesId: true}});
  if (!mine?.seriesId) return null;
  const [series, rows] = await Promise.all([
    db.bookingSeries.findUnique({where: {id: mine.seriesId}, select: {kind: true, every: true}}),
    db.booking.findMany({where: {seriesId: mine.seriesId}, select: visitSelect, orderBy: [{startsAt: 'asc'}, {id: 'asc'}], take: MAX}),
  ]);
  return series && {id: mine.id, token, seriesId: mine.seriesId, kind: series.kind as Visits['kind'], every: series.every as Every | null, rows};
}

const notFound = (c: Context) => problem('not_found', answerIn(c)('err.linkDead'));

export const visitRoutes = new Hono()
  .get('/admin/:id', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const id = idOf(c.req.param('id'));
    const db = c.var.db;
    const own = ownBookings(await reachOf(c, PERMISSIONS.BOOKING_READ));
    c.header('Cache-Control', 'private, no-store');
    const mine = id ? await db.booking.findFirst({where: {AND: [{id}, own]}, select: {seriesId: true}}) : null;
    if (!mine?.seriesId) return c.json(problem('not_found', 'No such booking.'), 404);
    const [series, rows] = await Promise.all([
      db.bookingSeries.findUnique({where: {id: mine.seriesId}, select: {kind: true, every: true}}),
      db.booking.findMany({where: {AND: [{seriesId: mine.seriesId}, own]}, select: {id: true, status: true, startsAt: true, endsAt: true, appointment: {select: {title: true, notifyCancelled: true}}}, orderBy: [{startsAt: 'asc'}, {id: 'asc'}], take: MAX}),
    ]);
    const now = Date.now();
    const open = rows.filter(r => r.status === 'CONFIRMED' && r.endsAt.getTime() > now);
    return c.json({
      kind: (series?.kind ?? 'SERIES') as Visits['kind'],
      every: (series?.every ?? null) as Every | null,
      visits: rows.map(r => ({id: r.id, title: r.appointment.title, startsAt: r.startsAt.toISOString(), status: r.status as BookingStatus})),
      left: open.length,
      notifies: open.some(r => r.appointment.notifyCancelled),
    } satisfies StaffVisits);
  })

  .post('/admin/:id/cancel', withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_MANAGE, {orOwn: true}), staffCancelBody, withDb, async c => {
    const id = idOf(c.req.param('id'));
    const db = c.var.db;
    const {reason, emailClient} = c.req.valid('json');
    const scope = await staffScopeSql(c, PERMISSIONS.BOOKING_MANAGE);
    const left = id
      ? await db.$queryRaw<{id: number; series_id: number | null; open: boolean}[]>`
          SELECT x."id", x."series_id", (x."status" = 'CONFIRMED' AND x."ends_at" > now()) AS open
          FROM "bookings" b JOIN "bookings" x ON x."series_id" = b."series_id" WHERE b."id" = ${id} AND ${scope} LIMIT ${MAX}`
      : [];
    if (!left.length) return c.json(problem('not_found', 'No such booking.'), 404);
    const ids = left.filter(r => r.open).map(r => r.id);
    // One statement: one `cancelled_at`, so the client gets one email (`set-notices.ts`).
    const done = ids.length ? (await cancelBookings(db, ids, reason, scope, emailClient)).filter(r => r.changed) : [];
    if (done.length) {
      await audit(db, {actorUserId: c.var.viewer.id, action: 'booking_set_cancelled', target: ['booking', id!], meta: {count: done.length, series: left[0]!.series_id, ...(emailClient === null ? {} : {emailClient})}});
      background(c, kickEffects(c.req.url));
    }
    return c.json({ok: true, cancelled: done.length});
  })

  .get('/:token', tokenParam, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const set = await setOf(db, c.req.valid('param').token);
    if (!set) return c.json(notFound(c), 404);
    const visits = await Promise.all(
      set.rows.map(async r => {
        const token = await linkOf(db, r, set);
        const {canCancel, canMove} = changesOf(r, r.appointment);
        return {title: r.appointment.title, ...textsOf(r.appointment.texts, ['title']), startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString(), timezone: r.timezone, status: r.status as BookingStatus, current: r.id === set.id, path: token && managePath(token), canCancel, canMove};
      })
    );
    return c.json({kind: set.kind, every: set.every, visits} satisfies Visits);
  })

  .post('/:token/cancel', tokenParam, cancelBody, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const hash = await sha256Hex(c.req.valid('param').token);
    const {reason} = c.req.valid('json');
    // As one booking is cancelled (bookings.ts), each by its own service's rules; locked in the order of their ids.
    const [row] = await db.$queryRaw<{found: boolean; cancelled: number; open: number}[]>`
      WITH me AS (SELECT "series_id" FROM "bookings" WHERE "manage_token_hash" = ${hash} AND "series_id" IS NOT NULL),
      t AS (
        SELECT b."id" FROM "bookings" b JOIN "appointments" ap ON ap."id" = b."appointment_id"
        WHERE b."series_id" = (SELECT "series_id" FROM me) AND b."status" = 'CONFIRMED' AND ap."allow_cancel"
          AND b."starts_at" > now() + make_interval(mins => COALESCE(ap."cancel_cutoff_min", ${L.changeCutoffMin}))
        ORDER BY b."id" FOR UPDATE OF b
      ),
      c AS (
        UPDATE "bookings" b SET "status" = 'CANCELLED', "cancel_reason" = 'invitee', "cancel_note" = ${reason}, "cancelled_at" = now(), "hold_expires_at" = NULL,
          "move_asked_at" = NULL, "needs_refund" = b."needs_refund" OR ${refundOwed}, "version" = b."version" + 1, "updated_at" = now()
        FROM t WHERE b."id" = t."id" AND b."status" = 'CONFIRMED'
        RETURNING b."id", b."version"
      ),
      ${releaseHosts(Prisma.sql`c`)},
      fx AS (${enqueueFrom(Prisma.sql`c`)})
      SELECT EXISTS (SELECT 1 FROM me) AS found, (SELECT count(*) FROM c)::int AS cancelled,
        (SELECT count(*) FROM "bookings" b WHERE b."series_id" = (SELECT "series_id" FROM me) AND b."status" = 'CONFIRMED' AND b."ends_at" > now())::int AS open`;
    if (!row?.found) return c.json(notFound(c), 404);
    if (!row.cancelled && row.open) return c.json(problem('too_late', answerIn(c)('err.visitsLate')), 409);
    if (row.cancelled) background(c, kickEffects(c.req.url));
    return c.json({ok: true, cancelled: row.cancelled, left: row.open - row.cancelled});
  })

  .get('/:token/invite.ics', tokenParam, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    const set = await setOf(db, c.req.valid('param').token);
    const rows = set?.rows.filter(r => !neverBooked(r)) ?? [];
    if (!rows.length) return c.json(notFound(c), 404);
    const site = new URL(config.siteUrl ?? c.req.url).origin;
    const [hosts, settings] = await Promise.all([hostsOfBookings(db, rows.map(r => r.id)), loadBookingSettings(db)]);
    const {lang, t} = bookingLanguage(rows[0]!.locale, settings);
    const files = await Promise.all(
      rows.map(async r => {
        const token = await linkOf(db, r, set!);
        const where = bookingLocationOf(r, r.appointment);
        const platform = isPlatformMeeting(where) && r.syncs[0]?.status !== 'skipped';
        const joinUrl = platform ? token && `${site}${joinPath(token)}` : where.kind === 'LINK' ? where.value : null;
        const words = calendarWords(inLanguage(r.appointment, lang), {client: r.firstName, host: hosts.get(r.id) ?? null});
        return bookingIcs({
          id: r.id,
          status: r.status,
          startsAt: r.startsAt,
          endsAt: r.endsAt,
          timezone: r.timezone,
          version: r.version,
          title: words.title,
          text: words.text,
          location: calendarLocation(where, joinUrl, undefined, t),
          joinUrl,
          t,
          manageUrl: token && `${site}${managePath(token)}`,
          changes: r.status === 'CONFIRMED' ? changeKind(r.appointment, r.startsAt) : null,
          attendees: [],
          siteHost: new URL(site).host,
          now: new Date(),
        });
      })
    );
    c.header('Content-Type', 'text/calendar; charset=utf-8');
    c.header('Content-Disposition', 'attachment; filename="bookings.ics"');
    return c.body(joinIcs(files));
  });
