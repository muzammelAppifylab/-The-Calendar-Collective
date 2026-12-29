import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {START_HEADER} from '../../lib/routing';
import {isEvery, SERIES_LIMITS} from '../../lib/series';
import {problem, withDb} from '../../platform/guards';
import {checkRepeat, parseStarts, repeatMax, repeatStarts} from '../booking-sets';
import {answerIn} from '../client-language';
import {matchOption, narrow} from '../match';
import {bookingSpan} from '../slots';
import {startedBy} from '../started';
import {loadLiveAppointment, slotRulesOf} from './appointments';
import {invalid} from './bookings';

/**
 * The dates of a repeat, before it is booked (`POST /site-api/bookings` with `repeat`), for a service whose clients may:
 *   GET /site-api/repeat/:slug?start=&every=WEEK|TWO_WEEKS|MONTH&count=&duration=   the first time, and how it goes on
 *   GET /site-api/repeat/:slug?starts=<ISO>,<ISO>,…&duration=                       these times (one was changed)
 * `match` and the form somebody came from say whom they can meet, as for the times (match.ts).
 * Says of each only what the calendar of the page says too: free, taken, or not a time people can book.
 */
const repeatQuery = validator('query', (value, c) => {
  const t = answerIn(c);
  const duration = value.duration ? Number(value.duration) : null;
  const match = typeof value.match === 'string' && /^\d{1,3}$/.test(value.match) ? Number(value.match) : null;
  const given = typeof value.starts === 'string' && value.starts.length <= SERIES_LIMITS.max * 41 ? parseStarts(value.starts.split(',')) : undefined;
  if (value.starts !== undefined) return given ? {duration, match, starts: given, start: null} : c.json(invalid({repeat: t('err.datesAgain')}), 422);
  const start = typeof value.start === 'string' && value.start.length <= 40 ? new Date(value.start) : new Date(NaN);
  const count = Number(value.count);
  const every = value.every;
  if (Number.isNaN(start.getTime()) || !isEvery(every) || !Number.isInteger(count) || count < SERIES_LIMITS.min || count > SERIES_LIMITS.max) return c.json(invalid({repeat: t('err.howOften')}), 422);
  return {duration, match, starts: null, start, every, count};
});

export const repeatRoutes = new Hono().get('/:slug', repeatQuery, withDb, async c => {
  const q = c.req.valid('query');
  const t = answerIn(c);
  const a = await loadLiveAppointment(c.var.db, c.req.param('slug'));
  const max = a && !a.hostGone ? repeatMax(a) : 0;
  if (!a || !max) return c.json(problem('not_found', t('err.noSuch')), 404);
  if (a.paused) return c.json(problem('paused', t('err.paused')), 409);
  const durationMin = q.duration ?? a.durationMin;
  if (!a.durationOptions.includes(durationMin)) return c.json(invalid({duration: t('err.durationOffered')}), 422);
  const now = new Date();
  const {opens, closes} = bookingSpan(slotRulesOf(a), now);
  const first = q.start ?? q.starts[0]!;
  if (first.getTime() < opens || first.getTime() >= closes) return c.json(problem('slot_unavailable', t('err.noLonger')), 409);
  const starts = q.starts ?? repeatStarts(a.timezone, q.start, q.every, q.count);
  if (starts.length > max) return c.json(invalid({repeat: t('err.maxVisits', {count: max})}), 422);
  c.header('Cache-Control', 'no-store');
  const matched = await narrow(c.var.db, a, matchOption(a, q.match), (await startedBy(c.var.db, c.req.header(START_HEADER), a.id))?.ask, t);
  if ('nobody' in matched) return c.json(problem('no_match', matched.nobody), 409);
  return c.json(await checkRepeat(c.var.db, matched.a, starts, durationMin, now));
});
