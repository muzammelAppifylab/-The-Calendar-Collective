import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';

import type {Viewer} from '../../lib/types';
import {problem, withDb} from '../../platform/guards';
import {book, bookBody, holdBody, keepTime} from './bookings';
import {carry, carryBody, start, startBody} from './start';

/**
 * Booking inside another website's frame (`/embed/<slug>/`, docs/API.md "Inside another website"):
 *
 *   POST /site-api/embed-bookings        book as a guest (the body and answers of `POST /bookings`)
 *   POST /site-api/embed-bookings/hold   keep a time while the form is filled in
 *   POST /site-api/embed-bookings/start  answer a form that sends people to the right place (routes/start.ts)
 *   POST /site-api/embed-bookings/carry  what those answers fill in on the booking form
 *
 * Browsers keep this site's cookies out of a frame on another website, the CSRF cookie too, so these are mounted before
 * `csrf` in app.ts (after `sameOrigin`: the frame's own page is this site's). Nothing is lost by that: they never read who
 * is signed in, not even when a cookie does come, so a forged post can only do what anybody can do without one. The same
 * limits per visitor and per address apply. A paid service, or one that wants an account, is booked in a tab of its own.
 */
const NOBODY: Viewer = {state: 'guest', id: null, name: null, email: null, emailVerified: false};

export const embedBookingRoutes = new Hono()
  .use(bodyLimit({maxSize: 64 * 1024, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)}))
  .post('/', bookBody, withDb, async c => book(c, c.var.db, c.req.valid('json'), NOBODY, true))
  .post('/hold', holdBody, withDb, async c => keepTime(c, c.var.db, c.req.valid('json'), NOBODY))
  .post('/start', startBody, withDb, async c => start(c, c.var.db, c.req.valid('json')))
  .post('/carry', carryBody, withDb, async c => carry(c, c.var.db, c.req.valid('json')));
