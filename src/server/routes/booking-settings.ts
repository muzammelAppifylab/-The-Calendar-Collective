import {Hono} from 'hono';
import {validator} from 'hono/validator';

import type {BookingSettings} from '../../lib/booking';
import {audit} from '../../platform/auth';
import {cache} from '../../platform/cache';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {PERMISSIONS} from '../permissions';

/**
 * Site-wide booking settings (one row in `platform_settings`).
 *
 *   GET /site-api/booking-settings     public: {settings: {guestBookingEnabled}}
 *   PUT /site-api/booking-settings     `site:booking:settings`: {guestBookingEnabled}
 *
 * Read on every booking and public appointment read, so it is cached (cleared on save).
 */

const SETTINGS_KEY = 'booking:settings';
const WEEK = 7 * 86_400;
const DEFAULTS: BookingSettings = {guestBookingEnabled: true};

/** The settings every visitor sees; the row is created by the migration (defaults if missing). */
export async function loadBookingSettings(db: PrismaClient): Promise<BookingSettings> {
  return cache.getOrSet(SETTINGS_KEY, WEEK, async () => {
    const row = await db.platformSetting.findUnique({where: {id: 1}, select: {guestBookingEnabled: true}});
    return row ? {guestBookingEnabled: row.guestBookingEnabled} : DEFAULTS;
  });
}

const settingsBody = validator('json', (value, c) => {
  const v = (value ?? {}) as Record<string, unknown>;
  if (typeof v.guestBookingEnabled !== 'boolean') {
    const message = 'Choose whether guests may book without an account.';
    return c.json({...problem('invalid_input', message), fields: {guestBookingEnabled: message}}, 422);
  }
  return {guestBookingEnabled: v.guestBookingEnabled};
});

export const bookingSettingsRoutes = new Hono()
  .get('/', withDb, async c => {
    const settings = await loadBookingSettings(c.var.db);
    return c.json({settings});
  })

  .put('/', settingsBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const {guestBookingEnabled} = c.req.valid('json');
    const row = await c.var.db.platformSetting.upsert({
      where: {id: 1},
      create: {id: 1, guestBookingEnabled},
      update: {guestBookingEnabled},
      select: {guestBookingEnabled: true},
    });
    await cache.del(SETTINGS_KEY);
    await audit(c.var.db, {
      actorUserId: c.var.viewer.id,
      action: 'booking_settings_changed',
      target: ['booking_settings', '1'],
      meta: {guestBookingEnabled},
    });
    return c.json({settings: {guestBookingEnabled: row.guestBookingEnabled} satisfies BookingSettings});
  });
