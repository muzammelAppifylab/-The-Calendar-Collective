import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';

import {isPreview} from '../platform/api';
import {adminRoutes, authRoutes, getAccess, getViewer} from '../platform/auth';
import {config} from '../platform/config';
import {getDb} from '../platform/db';
import {csrf, previewCookies, problem, sameOrigin} from '../platform/guards';
import {syncPermissions} from '../platform/permission-sync';
import {authSettings} from './auth-settings';
import {refuseDemoAccountWrites} from './demo-guard';
import {forgetTickets} from './erase';
import {mobileRoutes} from './mobile';
import {ownAnswers} from './own-answers';
import {mcp} from './public-api/mcp';
import {publicApi} from './public-api/v1';
import {apiKeyRoutes} from './routes/api-keys';
import {checkoutRoutes, membershipRoutes} from './routes/checkout';
import {abilitiesFor, CATALOGUE} from './permissions';
import {activityRoutes} from './routes/activity';
import {ownTextRoutes} from './routes/own-texts';
import {memberBookingRoutes} from './routes/member-booking';
import {packageRoutes} from './routes/packages';
import {couponRoutes} from './routes/coupons';
import {ratingRoutes} from './routes/ratings';
import {connectRoutes} from './routes/connect';
import {realtimeRoutes} from './routes/realtime';
import {waitlistRoutes} from './routes/waitlist';
import {pollRoutes} from './routes/polls';
import {providerAdminRoutes} from './routes/provider-admin';
import {providerCheckoutRoutes} from './routes/provider-checkout';
import {providerWebhooks} from './routes/provider-webhooks';
import {analyticsRoutes} from './routes/analytics';
import {bulkServiceRoutes} from './routes/bulk-services';
import {hostsWithRole} from './host-people';
import {appointmentRoutes, clearHostCaches} from './routes/appointments';
import {duplicateRoutes} from './routes/duplicate';
import {automationRoutes} from './routes/automations';
import {blockedClientRoutes} from './routes/blocked-clients';
import {bannerRoutes} from './routes/banners';
import {bookingSettingsRoutes} from './routes/booking-settings';
import {textReminderRoutes} from './routes/text-reminders';
import {bookingMoneyRoutes} from './routes/booking-money';
import {bookingToolRoutes} from './routes/booking-tools';
import {bookingRoutes} from './routes/bookings';
import {calendarRoutes} from './routes/calendars';
import {contactRoutes} from './routes/contacts';
import {exportRoutes} from './routes/exports';
import {eventAdminRoutes} from './routes/event-admin';
import {eventRoutes} from './routes/events';
import {embedBookingRoutes} from './routes/embed-bookings';
import {groupRoutes} from './routes/groups';
import {hostTagRoutes} from './routes/host-tags';
import {managedRoutes} from './routes/managed';
import {hostRoutes} from './routes/hosts';
import {limitGroupRoutes} from './routes/limit-groups';
import {unfinishedRoutes} from './routes/unfinished';
import {noticeChoiceRoutes} from './routes/notice-choices';
import {newsRoutes} from './routes/news';
import {noticeAddressRoutes} from './routes/notice-addresses';
import {oneOffLinkRoutes} from './routes/one-off-links';
import {oneOffMeetingRoutes} from './routes/one-off-meetings';
import {roleAccessRoutes} from './routes/role-access';
import {roomRoutes} from './routes/rooms';
import {saleRoutes} from './routes/sales';
import {scheduleHolidayRoutes} from './routes/schedule-holidays';
import {scheduleRoutes} from './routes/schedules';
import {serviceRoutes} from './routes/services';
import {siteRoutes} from './routes/site';
import {timeOffRoutes} from './routes/time-off';
import {comboRoutes} from './routes/combos';
import {repeatRoutes} from './routes/repeat';
import {recordingRoutes} from './routes/recordings';
import {visitRoutes} from './routes/visits';
import {whyNotRoutes} from './routes/why-not';
import {webhookRoutes} from './routes/webhooks';

/**
 * The Site API: this site's ONLY backend, one Hono app at `/site-api/*`.
 *
 * Everything reads and writes through it: the Astro pages call it IN-PROCESS
 * (`src/server/backend.ts`), the portal and the `/account` pages call it from
 * the browser (`siteFetch` / the typed `hc` client, `src/portal/api.ts`).
 * Mounted by ONE catch-all page, `src/pages/site-api/[...path].ts`.
 *
 *   GET  /health        what this site has been given (booleans only)
 *   GET  /me            the visitor + what the UI may show them
 *   *    /auth/...      sign-up, sign-in, sessions, passwords   platform/auth/routes.ts
 *   *    /admin/...     users, roles, audit log (admins)        platform/auth/admin.ts
 *   *    /role-access/... who has a role, role invitations       routes/role-access.ts
 *   GET  /site          the site's brand                        routes/site.ts
 *   *    /checkout/...  start and confirm a payment             routes/checkout.ts
 *   *    /memberships/... the member's memberships               routes/checkout.ts
 *   *    /payments/...  the owner's payment provider and its prices routes/provider-admin.ts
 *   GET  /provider-checkout/:id  confirm a booking paid at that provider routes/provider-checkout.ts
 *   POST /payment-webhooks/{stripe,ezypay,paypal}  that provider's events routes/provider-webhooks.ts
 *   *    /appointments/... bookable appointments, slots           routes/appointments.ts
 *   *    /bookings/...  book, manage link, mine, staff list       routes/bookings.ts
 *   *    /booking-settings  guest booking on/off                 routes/booking-settings.ts
 *   *    /schedules/... hosts' reusable availability             routes/schedules.ts
 *   *    /schedules/holidays, /schedules/:id/holidays  public holidays as days off  routes/schedule-holidays.ts
 *   GET  /why-not       why a time can't be booked               routes/why-not.ts
 *   GET  /repeat/:slug  the dates of a booking that repeats      routes/repeat.ts
 *   *    /recordings    a booking's recorded meeting           routes/recordings.ts
 *   *    /visits        bookings made in one go, together        routes/visits.ts
 *   *    /limit-groups/... one limit over several services       routes/limit-groups.ts
 *   *    /time-off/...  hosts' time off                          routes/time-off.ts
 *   *    /calendars     a host's Google calendar                 routes/calendars.ts
 *   *    /bookings/...  own times, guests, many at once          routes/booking-tools.ts
 *   *    /bookings/...  paid at the location                     routes/booking-money.ts
 *   *    /packages/...          prepaid slots                        routes/packages.ts
 *   *    /text-reminders  texts beside the reminder emails     routes/text-reminders.ts
 *   *    /coupons/...   codes that open a cheaper price         routes/coupons.ts
 *   *    /sales/...     what a package can cost, refunds marked  routes/sales.ts
 *   *    /events/...    events, sign-up, a ticket's own page     routes/events.ts; staff: /events/admin/... routes/event-admin.ts
 *   POST /embed-bookings book inside another website's frame     routes/embed-bookings.ts
 *   *    /blocked-clients who may not book online                routes/blocked-clients.ts
 *   POST /banners/...   the picture above a service's booking page routes/banners.ts
 *   *    /hosts/...     host pages (/u/<slug>/), own profile     routes/hosts.ts
 *   GET  /services      what clients can book (/services/)      routes/services.ts
 *   *    /automations/... emails a booking sends by rule          routes/automations.ts
 *   *    /unfinished-bookings  one email to who doesn't finish     routes/unfinished.ts
 *   *    /notice-choices which emails I get about bookings       routes/notice-choices.ts
 *   *    /news/:ref     who ticked news says yes from their mailbox routes/news.ts
 *   *    /notice-addresses/... fixed addresses automations go to  routes/notice-addresses.ts
 *   *    /one-off-links/... single-use booking links              routes/one-off-links.ts
 *   *    /webhooks/...  outgoing webhooks (booking events out)    routes/webhooks.ts
 *   *    /api-keys/...  keys for the public API                   routes/api-keys.ts
 *   *    /v1/...        the public API, with a key (docs/PUBLIC-API.md) public-api/v1.ts
 *   POST /mcp           AI assistants (MCP), with a key           public-api/mcp.ts
 *   GET  /analytics     booking numbers per day, appointment, host routes/analytics.ts
 *   *    /contacts/...  the people who booked or were added, what staff keep about them  routes/contacts.ts, contact-*.ts
 *   *    /exports/...   CSV exports of bookings and contacts       routes/exports.ts
 *   *    /mobile/v1/...  the phone app's own API, by version      mobile/ (docs/agent/mobile-api.md)
 *
 * Add a feature as a new `routes/<name>.ts` and one `.route()` line below,
 * CHAINED so `AppType` carries every route to the typed client. Errors are
 * JSON `{error, message}`. `sameOrigin` + `csrf` refuse every cross-site or
 * token-less write; keep them, with `previewCookies` before them (a webhook
 * that must accept a cross-site write gets its own app, mounted before them,
 * with its own authentication).
 */
/** A path safe to log: a manage link's token (`/bookings/by-token/<token>/…`) never reaches a log. */
export const redactPath = (path: string) => path.replace(/(\/(?:by-token|by-link|coming|confirm|connect|news|poll|rate|room-invite|ticket|waiting)\/)[^/]+/g, '$1[token]');

export const app = new Hono()
  .basePath('/site-api')
  // The editor Preview only: auth cookies carried in headers (its gateway drops cookies).
  .use(previewCookies)
  // The owner's payment provider posts here cross-site, with no CSRF token: BEFORE `sameOrigin` and `csrf`,
  // with its own per-IP limit, body limit and signature check (docs/agent/payments-providers.md §4).
  .route('/payment-webhooks', providerWebhooks)
  // Other tools and AI assistants, with a key instead of a cookie: BEFORE `sameOrigin` and `csrf`, with their own key
  // check, limit and body limit (src/server/public-api/, docs/PUBLIC-API.md).
  .route('/v1', publicApi)
  .route('/mcp', mcp)
  .use(sameOrigin)
  // The Buy button posts here as a plain form too (no JavaScript): BEFORE `csrf`, with its own
  // `formCsrf` (the token, or a same-origin form post). Keep it here (docs/agent/payments.md).
  .route('/checkout', checkoutRoutes)
  // Booking inside another website's frame, where the CSRF cookie never arrives: BEFORE `csrf`, always as nobody
  // (it never reads who is signed in), with its own body limit (routes/embed-bookings.ts).
  .route('/embed-bookings', embedBookingRoutes)
  // Live-update tokens: the platform's browser half asks without the token. They change nothing (routes/realtime.ts).
  .route('/realtime', realtimeRoutes)
  .use(csrf)
  // No route here takes a big body; uploads never pass through the Worker.
  .use(bodyLimit({maxSize: 64 * 1024, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)}))
  // New catalogue codenames reach the `permissions` table (once per isolate; no migration).
  .use(syncPermissions(CATALOGUE))
  // A page in another language: what refuses its request says it in the owner's words.
  .use(ownAnswers)

  .get('/health', c =>
    c.json({
      ok: true,
      preview: isPreview(),
      database: Boolean(config.databaseUrl),
      auth: Boolean(config.jwtSecret && config.databaseUrl),
      siteKey: Boolean(config.siteKey),
    })
  )

  // `abilities` only decides what the UI SHOWS; every guarded route checks again.
  .get('/me', async c => {
    const [viewer, access] = await Promise.all([getViewer(c.req.raw), getAccess(c.req.raw)]);
    c.header('Cache-Control', 'private, no-store');
    // One flag per catalogue entry with an `ability` (src/server/permissions.ts).
    const abilities = abilitiesFor(new Set(access.permissions));
    return c.json({viewer, roles: access.roles, abilities});
  })

  // A new name: the pages of the services they host show it at once (platform route, our caches).
  .use('/auth/me', async (c, next) => {
    await next();
    if (c.req.method !== 'PATCH' || !c.res.ok) return;
    const [db, viewer] = [getDb(), await getViewer(c.req.raw)];
    if (db && viewer.id) await clearHostCaches(db, viewer.id);
  })
  // They deleted their account: their name and address leave their event tickets too (platform route, our tables).
  .use('/auth/delete-account', async (c, next) => {
    const {id, email, emailVerified} = await getViewer(c.req.raw);
    await next();
    const db = getDb();
    if (c.req.method === 'POST' && c.res.ok && db && id) {
      // Their account is gone either way: this answer stays theirs.
      // The services they hosted stop offering times at once, as for somebody suspended.
      await clearHostCaches(db, id).catch((error: Error) => console.error(`[erase] pages of deleted account ${id}: ${error.message}`.slice(0, 200)));
      await forgetTickets(db, {id, email: emailVerified ? email : null}).catch((error: Error) => console.error(`[erase] event tickets of deleted account ${id}: ${error.message}`.slice(0, 200)));
    }
  })
  // The store demo's account is everybody's: nobody changes its name, password, email, two-step sign-in or devices.
  // Signing in and out stay open (platform routes, our guard).
  .use('/auth/*', refuseDemoAccountWrites)
  .route('/auth', authRoutes(authSettings))
  // Suspended or back: the services they host stop or start taking bookings at once (platform route, our caches).
  .use('/admin/users/:id', async (c, next) => {
    const id = Number(c.req.param('id'));
    await next();
    if (c.req.method !== 'PATCH' || !c.res.ok) return;
    const db = getDb();
    if (db && Number.isSafeInteger(id)) await clearHostCaches(db, id);
  })
  // Their roles say whether they can host: the same.
  .use('/admin/users/:id/roles', async (c, next) => {
    const id = Number(c.req.param('id'));
    await next();
    const db = getDb();
    if (c.req.method === 'PUT' && c.res.ok && db && Number.isSafeInteger(id)) await clearHostCaches(db, id);
  })
  // A role allows something else, or is gone: whoever hosts and has it (read before: a deleted role has nobody).
  .use('/admin/roles/:slug', async (c, next) => {
    const db = getDb();
    const hosts = db && ['PATCH', 'DELETE'].includes(c.req.method) ? await hostsWithRole(db, c.req.param('slug')) : [];
    await next();
    if (db && c.res.ok) await clearHostCaches(db, ...hosts);
  })
  .route('/admin', adminRoutes)
  .route('/role-access', roleAccessRoutes)
  .route('/site', siteRoutes)
  .route('/memberships', membershipRoutes)
  .route('/payments', providerAdminRoutes)
  .route('/provider-checkout', providerCheckoutRoutes)
  .route('/sales', saleRoutes)
  .route('/member-booking', memberBookingRoutes)
  .route('/packages', packageRoutes)
  .route('/coupons', couponRoutes)
  .route('/ratings', ratingRoutes)
  .route('/appointments/manage/bulk', bulkServiceRoutes)
  .route('/appointments', appointmentRoutes)
  .route('/appointments', duplicateRoutes)
  .route('/bookings', bookingRoutes)
  .route('/bookings', bookingToolRoutes)
  .route('/bookings', bookingMoneyRoutes)
  .route('/blocked-clients', blockedClientRoutes)
  .route('/banners', bannerRoutes)
  .route('/booking-settings', bookingSettingsRoutes)
  .route('/text-reminders', textReminderRoutes)
  // Before the schedules themselves: `/holidays` is no schedule's id.
  .route('/schedules', scheduleHolidayRoutes)
  .route('/schedules', scheduleRoutes)
  .route('/limit-groups', limitGroupRoutes)
  .route('/why-not', whyNotRoutes)
  .route('/repeat', repeatRoutes)
  .route('/combos', comboRoutes)
  .route('/recordings', recordingRoutes)
  .route('/visits', visitRoutes)
  .route('/time-off', timeOffRoutes)
  .route('/calendars', calendarRoutes)
  .route('/hosts', hostRoutes)
  .route('/groups', groupRoutes)
  .route('/templates', managedRoutes)
  .route('/host-tags', hostTagRoutes)
  .route('/services', serviceRoutes)
  .route('/own-texts', ownTextRoutes)
  .route('/automations', automationRoutes)
  .route('/news', newsRoutes)
  .route('/notice-addresses', noticeAddressRoutes)
  .route('/notice-choices', noticeChoiceRoutes)
  .route('/unfinished-bookings', unfinishedRoutes)
  .route('/one-off-links', oneOffLinkRoutes)
  .route('/one-off-meetings', oneOffMeetingRoutes)
  .route('/polls', pollRoutes)
  .route('/connect', connectRoutes)
  .route('/waiting-list', waitlistRoutes)
  .route('/rooms', roomRoutes)
  .route('/events/admin', eventAdminRoutes)
  .route('/events', eventRoutes)
  .route('/webhooks', webhookRoutes)
  .route('/api-keys', apiKeyRoutes)
  .route('/analytics', analyticsRoutes)
  .route('/contacts', contactRoutes)
  .route('/exports', exportRoutes)
  .route('/activity', activityRoutes)
  // The phone app's own routes, one folder per API version (src/server/mobile/). Keep this line.
  .route('/mobile', mobileRoutes)

  .notFound(c => c.json(problem('not_found', 'No such Site API route.'), 404))
  .onError((err, c) => {
    // The message only: an error object can carry request details.
    console.error(`site-api ${c.req.method} ${redactPath(c.req.path)}: ${err.message}`);
    return c.json(problem('internal_error', 'Something went wrong.'), 500);
  });

export type AppType = typeof app;
