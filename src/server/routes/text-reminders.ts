import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {CLIENT_CODES, type TextReminders} from '../../lib/text-reminders';
import {audit} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {problem, requireAuth, requirePermission, withDb, withViewer} from '../../platform/guards';
import {PERMISSIONS} from '../permissions';
import {requireReadOr} from '../read-access';
import {textKeys, textsReady} from '../texts';
import {clearBookingSettings} from './booking-settings';

/**
 * The switch of the text reminders (src/server/texts.ts; docs/API.md):
 *   GET /site-api/text-reminders   `site:booking:settings` or `site:setup:read`: `TextReminders`
 *   PUT /site-api/text-reminders   `site:booking:settings`: {on}; 409 `texts_keys_missing` without the owner's Twilio keys
 */
async function stateOf(db: PrismaClient): Promise<TextReminders> {
  const [row, rule, last] = await Promise.all([
    db.platformSetting.findUnique({where: {id: 1}, select: {smsEnabled: true}}),
    db.notificationRule.findFirst({where: {active: true, trigger: 'before_start', recipient: 'guest'}, select: {id: true}}),
    db.bookingText.findFirst({where: {OR: [{status: 'sent'}, {status: 'failed', error: {notIn: CLIENT_CODES}}]}, orderBy: {createdAt: 'desc'}, select: {status: true, error: true, createdAt: true}}),
  ]);
  return {
    on: row?.smsEnabled ?? false,
    keys: textKeys(),
    reminds: rule !== null,
    problem: last?.status === 'failed' && last.error ? {code: last.error, at: last.createdAt.toISOString()} : null,
  };
}

const switchBody = validator('json', (value, c) => {
  const on = (value as {on?: unknown} | null)?.on;
  return typeof on === 'boolean' ? {on} : c.json({...problem('invalid_input', 'Choose on or off.'), fields: {on: 'Choose on or off.'}}, 422);
});

export const textReminderRoutes = new Hono()
  .get('/', withViewer, requireAuth, requireReadOr(PERMISSIONS.SETUP_READ, PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json(await stateOf(c.var.db));
  })

  .put('/', switchBody, withViewer, requireAuth, requirePermission(PERMISSIONS.BOOKING_SETTINGS), withDb, async c => {
    const {on} = c.req.valid('json');
    const db = c.var.db;
    if (on && !textsReady()) return c.json(problem('texts_keys_missing', 'Add your Twilio keys on the Secrets page first.'), 409);
    await db.platformSetting.upsert({where: {id: 1}, create: {id: 1, smsEnabled: on}, update: {smsEnabled: on}, select: {id: true}});
    await clearBookingSettings();
    await audit(db, {actorUserId: c.var.viewer.id!, action: on ? 'texts_on' : 'texts_off', target: ['booking_settings', '1']});
    return c.json(await stateOf(db));
  });
