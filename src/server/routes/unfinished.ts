import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {BOOKING_LIMITS as L} from '../../lib/booking';
import {splitName} from '../../lib/contact-import';
import {normalizeEmail} from '../../platform/auth';
import {problem, withDb, withViewer} from '../../platform/guards';
import {localeOf} from '../client-language';
import {refuseDemo} from '../demo-guard';
import {noteUnfinished, readUnfinished} from '../unfinished';
import {loadBookingSettings} from './booking-settings';
import {overLimit, tooMany} from './bookings';

/**
 * "Email me once if I don't finish booking" (src/server/unfinished.ts), from the booking page.
 *
 *   POST /site-api/unfinished-bookings        {appointment, on, firstName?, lastName?}: always 202; kept only for a signed-in client with a confirmed address (no name sent: their account's)
 *   POST /site-api/unfinished-bookings/open   {ref}: what the emailed link fills in again
 */
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');

const noteBody = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const slug = typeof v.appointment === 'string' && /^[a-z0-9-]{1,100}$/.test(v.appointment) ? v.appointment : null;
  if (!slug || typeof v.on !== 'boolean') return c.json(problem('invalid_input', 'Choose a service.'), 422);
  return {slug, on: v.on, firstName: text(v.firstName, L.firstName), lastName: text(v.lastName, L.lastName)};
});
const openBody = validator('json', (value, c) => {
  const ref = (value as {ref?: unknown} | null)?.ref;
  return typeof ref === 'string' && ref.length <= 60 ? {ref} : c.json(problem('not_found', 'This link no longer works.'), 404);
});

export const unfinishedRoutes = new Hono()
  .post('/', noteBody, withViewer, refuseDemo, withDb, async c => {
    const input = c.req.valid('json');
    const viewer = c.var.viewer;
    const email = viewer.state === 'user' && viewer.id !== null && viewer.emailVerified ? normalizeEmail(viewer.email) : null;
    if (await overLimit(c, c.var.db, {kind: 'unfinished'})) return tooMany(c);
    if (email) {
      // The page asks a signed-in client for no name: their account has it.
      const {firstName, lastName} = input.firstName ? input : splitName(viewer.name ?? '');
      await noteUnfinished(c.var.db, {...input, firstName, lastName, email, locale: localeOf(c, await loadBookingSettings(c.var.db))});
    }
    return c.json({ok: true}, 202);
  })
  .post('/open', openBody, withDb, async c => {
    if (await overLimit(c, c.var.db, {kind: 'unfinished'})) return tooMany(c);
    const found = await readUnfinished(c.var.db, c.req.valid('json').ref);
    c.header('Cache-Control', 'private, no-store');
    return found ? c.json(found) : c.json(problem('not_found', 'This link no longer works.'), 404);
  });
