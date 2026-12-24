import {createMiddleware} from 'hono/factory';

import {getDb} from '../platform/db';
import {foreign, keepOwn} from './client-language';
import {loadBookingSettings} from './routes/booking-settings';

/**
 * A change asked for from a page that isn't in English: what the owner wrote (their words, their corrections) is read before
 * the route, so whatever refuses it says it in their words too. One cached read; none for a page in English, and none for a
 * plain read (the times of a calendar), which has next to nothing to refuse.
 */
export const ownAnswers = createMiddleware(async (c, next) => {
  if (c.req.method !== 'GET' && foreign(c)) {
    const db = getDb();
    const settings = db && (await loadBookingSettings(db).catch(() => null));
    if (settings) keepOwn(c, settings);
  }
  await next();
});
