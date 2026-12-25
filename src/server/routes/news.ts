import {type Context, Hono} from 'hono';

import {problem, withDb} from '../../platform/guards';
import type {PrismaClient} from '../../platform/db';
import {answerIn} from '../client-language';
import {saidYes, sayYes} from '../consents';
import {newsTickOf} from '../news-link';
import {loadBookingSettings} from './booking-settings';
import {overLimit, tooMany} from './bookings';

/**
 * The link of a booking confirmation for who ticked news (src/server/news-link.ts). Public: the signed link is the key.
 *
 *   GET  /site-api/news/:ref  {wording, language, done}: the words they ticked, and whether they said yes. Changes nothing
 *   POST /site-api/news/:ref  the button: their yes, in those words
 */
const badLink = (c: Context) => c.json(problem('not_found', answerIn(c)('err.linkOld')), 404);

/** Only while the site sends news. */
const tickOf = async (db: PrismaClient, ref: string) => ((await loadBookingSettings(db)).newsEnabled ? newsTickOf(db, ref) : null);

export const newsRoutes = new Hono()
  .get('/:ref', withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    const tick = await tickOf(c.var.db, c.req.param('ref'));
    return tick ? c.json({wording: tick.wording, language: tick.language, done: (await saidYes(c.var.db, [tick.email.toLowerCase()])).size > 0}) : badLink(c);
  })
  .post('/:ref', withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    if (await overLimit(c, c.var.db, {kind: 'manage'})) return tooMany(c);
    const tick = await tickOf(c.var.db, c.req.param('ref'));
    if (!tick) return badLink(c);
    await sayYes(c.var.db, {email: tick.email, kind: 'news', wording: tick.wording, source: 'booking'});
    return c.json({done: true});
  });
