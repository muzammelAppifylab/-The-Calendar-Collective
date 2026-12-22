import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {type BookingSettings, normalizePhone} from '../../lib/booking';
import {audit, normalizeEmail} from '../../platform/auth';
import {cache} from '../../platform/cache';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {meetingUsage} from '../../platform/meetings';
import {OWNER_EMAIL_PROBLEMS} from '../email-status';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';

/**
 * Site-wide booking settings (one row in `platform_settings`).
 *
 *   GET /site-api/booking-settings     public: {settings: {guestBookingEnabled, contactEmail, contactPhone}}
 *   PUT /site-api/booking-settings     `site:booking:settings`: any of them (one left out stays as it is)
 *   GET /site-api/booking-settings/email   `site:booking:settings` or `site:setup:read`: {problem: {code, message, since} | null}
 *                                       why booking emails can't go out (src/server/email-status.ts)
 *   GET /site-api/booking-settings/meetings   the same readers: {available: boolean | null}, platform meetings
 *
 * Read on every booking and public appointment read, so it is cached (cleared on save).
 */

/** `v2`: with the contact details. */
const SETTINGS_KEY = 'booking:settings:v2';
const WEEK = 7 * 86_400;
const DEFAULTS: BookingSettings = {guestBookingEnabled: true, contactEmail: null, contactPhone: null};
const select = {guestBookingEnabled: true, contactEmail: true, contactPhone: true} as const;

/** The settings every visitor sees; the row is created by the migration (defaults if missing). */
export async function loadBookingSettings(db: PrismaClient): Promise<BookingSettings> {
  return cache.getOrSet(SETTINGS_KEY, WEEK, async () => {
    return (await db.platformSetting.findUnique({where: {id: 1}, select})) ?? DEFAULTS;
  });
}

/** Any of the settings, each checked. The contact details are public: every visitor may read them. */
const settingsBody = validator('json', (value, c) => {
  const v = (value ?? {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  const input: Partial<BookingSettings> = {};
  if (v.guestBookingEnabled !== undefined) {
    if (typeof v.guestBookingEnabled === 'boolean') input.guestBookingEnabled = v.guestBookingEnabled;
    else fields.guestBookingEnabled = 'Choose whether guests may book without an account.';
  }
  const blank = (x: unknown) => x === null || (typeof x === 'string' && !x.trim());
  if (v.contactEmail !== undefined) {
    const email = blank(v.contactEmail) ? null : normalizeEmail(v.contactEmail);
    if (email || blank(v.contactEmail)) input.contactEmail = email;
    else fields.contactEmail = 'Enter an email address like name@example.com, or leave it empty.';
  }
  if (v.contactPhone !== undefined) {
    const phone = blank(v.contactPhone) ? null : normalizePhone(v.contactPhone);
    if (phone || blank(v.contactPhone)) input.contactPhone = phone;
    else fields.contactPhone = 'Enter a phone number with its country code, like +44 20 7946 0000, or leave it empty.';
  }
  if (!Object.keys(fields).length && !Object.keys(input).length) fields.guestBookingEnabled = 'Choose whether guests may book without an account.';
  const first = Object.values(fields)[0];
  return first ? c.json({...problem('invalid_input', first), fields}, 422) : input;
});

export const bookingSettingsRoutes = new Hono()
  .get('/', withDb, async c => {
    const settings = await loadBookingSettings(c.var.db);
    return c.json({settings});
  })

  .get('/email', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const row = await c.var.db.platformSetting.findUnique({where: {id: 1}, select: {emailProblem: true, emailProblemAt: true}});
    const code = row?.emailProblem ?? null;
    const message = code ? OWNER_EMAIL_PROBLEMS[code] : undefined;
    return c.json({problem: code && message ? {code, message, since: row?.emailProblemAt?.toISOString() ?? null} : null});
  })

  // Whether online meetings on the platform can start: asked by the setup guide once a live service uses them.
  .get('/meetings', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.BOOKING_SETTINGS), async c => {
    const usage = await meetingUsage(c.req.url).catch(() => null);
    c.header('Cache-Control', 'private, no-store');
    // Null: no Site Key here, or the platform didn't answer. Unknown is never shown as "not set up".
    return c.json({available: usage?.ok ? usage.data.available : null});
  })

  .put('/', settingsBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const input = c.req.valid('json');
    const settings: BookingSettings = await c.var.db.platformSetting.upsert({where: {id: 1}, create: {id: 1, ...input}, update: input, select});
    await cache.del(SETTINGS_KEY);
    await audit(c.var.db, {
      actorUserId: c.var.viewer.id,
      action: 'booking_settings_changed',
      target: ['booking_settings', '1'],
      // Which ones, never the details themselves.
      meta: {changed: Object.keys(input), ...(input.guestBookingEnabled === undefined ? {} : {guestBookingEnabled: input.guestBookingEnabled})},
    });
    return c.json({settings});
  });
