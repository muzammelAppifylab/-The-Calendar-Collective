import {Hono} from 'hono';
import {validator} from 'hono/validator';

import {DEFAULT_WORDING} from '../../lib/news';
import {ALL_NOTICES, type NoticeChoices, type NoticeChoicesAnswer} from '../../lib/notice-choices';
import {normalizeEmail} from '../../platform/auth';
import type {PrismaClient} from '../../platform/db';
import {permissionScope, problem, requireAuth, withDb, withViewer} from '../../platform/guards';
import type {Viewer} from '../../platform/types';
import {sayYes, stopYes} from '../consents';
import {refuseDemo} from '../demo-guard';
import {choicesOf, choicesSelect} from '../notice-choices';
import {PERMISSIONS} from '../permissions';
import {loadBookingSettings} from './booking-settings';

/**
 * Which emails I get (Your account › Emails). Always the viewer's own: nobody sets another person's.
 *
 *   GET /site-api/notice-choices   {choices, ratings, news}: `choices` about bookings, null for somebody who has none to hear
 *                                  of (no `site:booking:read` / `_own`); `ratings`: clients are asked how a visit was;
 *                                  `news`: the site's news emails, null when it sends none
 *   PUT /site-api/notice-choices   any of the choices, and `news`: true or false
 */
const KEYS = Object.keys(ALL_NOTICES) as (keyof NoticeChoices)[];

const body = validator('json', (value, c) => {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const choices: Partial<NoticeChoices> = {};
  const wrong = [...KEYS, 'news' as const].find(key => v[key] !== undefined && typeof v[key] !== 'boolean');
  if (wrong) return c.json({...problem('invalid_input', 'Choose on or off.'), fields: {[wrong]: 'Choose on or off.'}}, 422);
  for (const key of KEYS) if (v[key] !== undefined) choices[key] = v[key] as boolean;
  const news = v.news as boolean | undefined;
  return Object.keys(choices).length || news !== undefined ? {choices, news} : c.json(problem('invalid_input', 'Choose on or off.'), 422);
});

async function answerFor(db: PrismaClient, viewer: Viewer, hears: boolean): Promise<NoticeChoicesAnswer> {
  const email = normalizeEmail(viewer.email);
  const [choices, settings, yes] = await Promise.all([
    hears ? choicesOf(db, viewer.id!) : null,
    loadBookingSettings(db),
    email ? db.emailConsent.findUnique({where: {email_kind: {email, kind: 'news'}}, select: {stoppedAt: true}}) : null,
  ]);
  const on = Boolean(yes && !yes.stoppedAt);
  return {choices, ratings: settings.ratingsEnabled, news: settings.newsEnabled || on ? {on, text: settings.newsText || DEFAULT_WORDING} : null};
}

export const noticeChoiceRoutes = new Hono()
  .get('/', withViewer, requireAuth, withDb, async c => {
    const hears = (await permissionScope(c, PERMISSIONS.BOOKING_READ)) !== 'none';
    c.header('Cache-Control', 'private, no-store');
    return c.json(await answerFor(c.var.db, c.var.viewer, hears));
  })
  .put('/', body, withViewer, requireAuth, refuseDemo, withDb, async c => {
    const {choices, news} = c.req.valid('json');
    const db = c.var.db;
    const viewer = c.var.viewer;
    const userId = viewer.id!;
    const hears = (await permissionScope(c, PERMISSIONS.BOOKING_READ)) !== 'none';
    if (Object.keys(choices).length) {
      if (!hears) return c.json(problem('forbidden', 'There are no booking emails to choose from.'), 403);
      await db.noticeChoice.upsert({where: {userId}, create: {userId, ...choices}, update: choices, select: choicesSelect});
    }
    const email = normalizeEmail(viewer.email);
    if (news === false && email) await stopYes(db, email);
    if (news === true) {
      const settings = await loadBookingSettings(db);
      if (!settings.newsEnabled || !email || !viewer.emailVerified) return c.json(problem('not_offered', 'This site sends no news emails to this account.'), 409);
      await sayYes(db, {email, kind: 'news', wording: settings.newsText || DEFAULT_WORDING, source: 'account'});
    }
    return c.json(await answerFor(db, viewer, hears));
  });
