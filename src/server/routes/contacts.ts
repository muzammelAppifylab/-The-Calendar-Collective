import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {can} from '../can';
import {PERMISSIONS} from '../permissions';
import {audit} from '../../platform/auth';
import {background} from '../../platform/auth/kit';
import {refuseDemo} from '../demo-guard';
import {kickEffects} from '../effects';
import {eraseClient} from '../erase';
import {type ContactFilterValues, handleOf, listContacts, parseContactFilter, readContact} from '../contact-queries';
import {contactScope} from '../contact-store';
import {contactEmailRoutes} from './contact-emails';
import {contactDealRoutes} from './contact-deals';
import {contactImportRoutes} from './contact-import';
import {contactMembershipRoutes} from './contact-membership';
import {contactPeopleRoutes} from './contact-people';
import {contactSetupRoutes} from './contact-setup';

/**
 * Contacts (docs/CALENDLY-PARITY-DESIGN.md step 2.8; docs/API.md has the requests and answers): the people
 * who booked, one row each, with how many bookings, the last and the next.
 *
 *   GET /site-api/contacts?search=&list=&company=&favourites=1&cursor=   a page of contacts (25), keyset
 *   GET /site-api/contacts/:id?cursor=          one contact and their bookings (25 a page, newest first)
 *   POST /site-api/contacts/:id/erase           `site:booking:manage`: they asked to be forgotten (src/server/erase.ts); `t<id>`: whoever has that event ticket
 *
 *   the card (own fields, notes, lists, reminders, favourites), adding somebody, companies: contact-people.ts
 *   the owner's fields, lists and stages: contact-setup.ts; CSV import: contact-import.ts; deals: contact-deals.ts;
 *   emails to those who said yes: contact-emails.ts; their membership: contact-membership.ts
 *
 * A contact is `coalesce(user_id, email)`: a signed-in booker by their account (`u<userId>`), a guest by the
 * address they booked with (`g<bookingId>`, the newest booking of that address the viewer may see: an
 * address never goes in a URL, a cursor or a log). The list walks accounts by `user_id`, then guests by
 * address, each on its own index (`(user_id, id)`, `(email, id)`), grouping as it goes and stopping after
 * a page, so a page costs about one page of contacts whatever the table holds; ONE statement.
 *
 * After them, for `site:booking:read` only, the people staff added or imported who haven't booked (`c<contactId>`,
 * by id). What staff saved about a person (src/server/contact-store.ts) comes with their row, whichever it is.
 *
 * Scope as the bookings list: `site:booking:read` sees every booking; `_own` only bookings of appointments
 * they host or were booked with, and a contact (and its counts) only through those. Addresses and phone
 * numbers are masked unless the viewer holds `site:booking:emails`, and only then may the search match an
 * address (else a prefix search would spell a masked address out). Never cached (per viewer, staff only).
 */

type Fields = Record<string, string>;

const listQuery = validator('query', (value, c) => {
  const filter = parseContactFilter(value);
  const fields: Fields = 'fields' in filter ? filter.fields : {};
  const raw = typeof value.cursor === 'string' ? value.cursor : '';
  const cursor = raw ? handleOf(raw) : null;
  if (raw && !cursor) fields.cursor = 'Start from the first page again.';
  if (Object.keys(fields).length) return c.json({...problem('invalid_input', Object.values(fields)[0]!), fields}, 422);
  return {filter: filter as ContactFilterValues, cursor};
});

const detailQuery = validator('query', (value, c) => {
  const raw = typeof value.cursor === 'string' ? value.cursor : '';
  const match = /^(\d{1,15})\.(\d{1,10})$/.exec(raw);
  if (raw && !match) return c.json({...problem('invalid_input', 'Start from the first page again.'), fields: {cursor: 'Start from the first page again.'}}, 422);
  return {cursor: match ? {at: new Date(Number(match[1])), id: Number(match[2])} : null};
});

export const contactRoutes = new Hono()
  // Before `/:id`: their paths start with a word.
  .route('/', contactSetupRoutes)
  .route('/', contactImportRoutes)
  .route('/', contactDealRoutes)
  .route('/', contactEmailRoutes)
  .route('/', contactMembershipRoutes)
  .route('/', contactPeopleRoutes)
  .get('/', listQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const q = c.req.valid('query');
    const [scope, full] = await Promise.all([contactScope(c, PERMISSIONS.BOOKING_READ), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    const page = await listContacts(c.var.db, {...scope, full, filter: q.filter, cursor: q.cursor});
    c.header('Cache-Control', 'private, no-store');
    return c.json({...page, items: page.items.map(({savedId: _, ...row}) => row)});
  })

  .get('/:id', detailQuery, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_READ, {orOwn: true}), withDb, async c => {
    const handle = handleOf(c.req.param('id'));
    if (!handle) return c.json(problem('not_found', 'No such contact.'), 404);
    const [scope, full] = await Promise.all([contactScope(c, PERMISSIONS.BOOKING_READ), can(c, PERMISSIONS.BOOKING_EMAILS)]);
    const detail = await readContact(c.var.db, {...scope, full, handle, cursor: c.req.valid('query').cursor});
    if (!detail) return c.json(problem('not_found', 'No such contact.'), 404);
    c.header('Cache-Control', 'private, no-store');
    return c.json(detail);
  })

  // Every host's bookings with them, so only `site:booking:manage` itself, never `_own`. There is no undo.
  .post('/:id/erase', withViewer, requireAuth, refuseDemo, requirePermission(PERMISSIONS.BOOKING_MANAGE), withDb, async c => {
    const id = c.req.param('id');
    const ticket = /^t([1-9]\d{0,8})$/.exec(id);
    const handle = ticket ? {kind: 't' as const, id: Number(ticket[1])} : handleOf(id);
    const outcome = handle ? await eraseClient(c.var.db, handle) : null;
    if (!outcome) return c.json(problem('not_found', 'No such contact.'), 404);
    if ('refused' in outcome) {
      return outcome.refused === 'upcoming'
        ? c.json(problem('has_upcoming', 'This client has a booking or a ticket still to come. Cancel it first.'), 409)
        : outcome.refused === 'prepaid'
        ? c.json(problem('has_visits', 'This client still has prepaid visits. Refund their package first, on Payments, Packages.'), 409)
        : c.json(problem('refund_owed', 'This client is still owed a refund. Refund them and mark it as refunded first.'), 409);
    }
    // Their name leaves the hosts' Google calendars too.
    background(c, kickEffects(c.req.url));
    // Who did it and how many bookings; never whose.
    await audit(c.var.db, {actorUserId: c.var.viewer.id, action: 'contact_erased', meta: {bookings: outcome.done}});
    return c.json({ok: true, bookings: outcome.done});
  });
