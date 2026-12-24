import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {dateTag} from '../../lib/i18n/dates';
import {RATING_LIMITS as L, type RatePage, rateState} from '../../lib/ratings';
import {background} from '../../platform/auth/kit';
import type {PrismaClient} from '../../platform/db';
import {problem, withDb} from '../../platform/guards';
import {clearPublicRating, ratedBookingId, saveRating, tellLowRatings} from '../ratings';
import {answerIn} from '../client-language';
import {loadBookingSettings} from './booking-settings';
import {invalid, overLimit, tooMany} from './bookings';
import {textsOf} from '../../lib/own-texts';

/**
 * A client rates one visit, from the link in the email after it (docs/API.md; src/server/ratings.ts). PUBLIC: the signed
 * link is the only way in, and it reaches that one visit.
 *
 *   GET  /site-api/ratings/:ref    what was visited and what they said (opening the link changes nothing)
 *   POST /site-api/ratings/:ref    {stars: 1..5, comment?}: once, changeable for 7 days
 *
 * 404 while ratings are off, and for a visit that was cancelled, missed, moved ahead or erased.
 */
const rateBody = validator('json', (value, c) => {
  const v = (value ?? {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const t = answerIn(c);
  const stars = typeof v.stars === 'number' && Number.isInteger(v.stars) && v.stars >= 1 && v.stars <= 5 ? v.stars : 0;
  if (!stars) fields.stars = t('rate.choose');
  const comment = typeof v.comment === 'string' ? v.comment.replace(/\r\n?/g, '\n').replaceAll('\0', '').trim() : '';
  if (comment.length > L.comment) fields.comment = t('err.rate.max', {max: L.comment.toLocaleString(dateTag(t))});
  return Object.keys(fields).length ? c.json(invalid(fields), 422) : {stars, comment};
});

/** What the link shows now, or null. */
async function pageOf(db: PrismaClient, ref: string): Promise<{id: number; appointmentId: number; page: RatePage} | null> {
  const id = await ratedBookingId(ref);
  if (!id || !(await loadBookingSettings(db)).ratingsEnabled) return null;
  const b = await db.booking.findFirst({
    where: {id, status: 'CONFIRMED', erasedAt: null},
    select: {appointmentId: true, startsAt: true, endsAt: true, timezone: true, locale: true, appointment: {select: {title: true, texts: true}}, rating: {select: {stars: true, comment: true, createdAt: true}}},
  });
  const state = b && rateState({endsAt: b.endsAt, ratedAt: b.rating?.createdAt ?? null});
  if (!b || !state || state === 'early') return null;
  return {
    id,
    appointmentId: b.appointmentId,
    page: {
      title: b.appointment.title,
      ...textsOf(b.appointment.texts, ['title']),
      startsAt: b.startsAt.toISOString(),
      timezone: b.timezone,
      state,
      ...(b.locale ? {language: b.locale} : {}),
      rating: b.rating && {stars: b.rating.stars, comment: b.rating.comment, changeUntil: new Date(b.rating.createdAt.getTime() + L.changeDays * 86_400_000).toISOString()},
    },
  };
}

export const ratingRoutes = new Hono()
  .get('/:ref', withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const found = await pageOf(c.var.db, c.req.param('ref'));
    return found ? c.json(found.page) : c.json(problem('not_found', answerIn(c)('err.rate.none')), 404);
  })

  .post('/:ref', rateBody, withDb, async c => {
    const db = c.var.db;
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, db, {kind: 'manage'})) return tooMany(c);
    const ref = c.req.param('ref');
    const found = await pageOf(db, ref);
    if (!found) return c.json(problem('not_found', answerIn(c)('err.rate.none')), 404);
    const {stars, comment} = c.req.valid('json');
    // The statement checks all of it again: a cancel or a second window may have come in between.
    if (found.page.state === 'over' || !(await saveRating(db, found.id, stars, comment))) return c.json(problem('rating_over', answerIn(c)('err.rate.over')), 409);
    await clearPublicRating(found.appointmentId);
    if (stars <= L.low) background(c, tellLowRatings(db, found.id));
    return c.json({ok: true});
  });
