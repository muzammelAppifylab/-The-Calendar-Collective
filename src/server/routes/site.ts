import {Hono} from 'hono';

import {SITE} from '../../content/site';
import {SALE_LIMITS} from '../../lib/sales';
import type {Site} from '../../lib/types';
import {publicGet} from '../../platform/api';
import {cache} from '../../platform/cache';
import {withDb} from '../../platform/guards';
import type {SiteMenu} from '../../lib/site-menu';
import {publicEvents} from '../event-store';
import {membershipOffers} from '../membership-offers';
import {notPaused} from '../paused';
import {SITE_MENU_KEY, SITE_MENU_TTL} from '../site-menu';
import {packagePrices} from '../slots-monthly';

/**
 * `GET /site-api/site` — the site's brand: name, logo, favicon, read from the
 * platform's public API (`/api/public/site/v1/initial-data`, cached 60 s per
 * isolate). Re-projected field by field.
 *
 * `GET /site-api/site/menu` — PUBLIC, the same for everybody: which of `/events/`, `/packages/` and
 * `/memberships/` have something on them. Yes or no only.
 */
export const siteRoutes = new Hono().get('/', async c => {
  const raw = await publicGet<Record<string, unknown>>(c.req.url, '/site/v1/initial-data', {
    ttlSeconds: 60,
  }).catch(() => null);
  const site: Site | null = raw
    ? {
        id: Number(raw.id),
        name: String(raw.name ?? '') || SITE.name,
        favIcon: (raw.favIcon as string | null) ?? null,
        logo: (raw.logo as string | null) ?? null,
      }
    : null;
  return c.json({site});
}).get('/menu', withDb, async c => {
  const db = c.var.db;
  const menu = await cache.getOrSet(SITE_MENU_KEY, SITE_MENU_TTL, async (): Promise<SiteMenu> => {
    const [events, packages, memberships, catalogue] = await Promise.all([
      publicEvents(db),
      db.package.findMany({where: {onSale: true, services: {some: {appointment: {status: 'LIVE', ...notPaused()}}}}, select: {priceKey: true}, take: SALE_LIMITS.packages}),
      membershipOffers(db, c.req.url),
      packagePrices(db, c.req.url),
    ]);
    return {events: events.length > 0, packages: catalogue.ok && packages.some(p => catalogue.prices.some(price => price.key === p.priceKey && (!price.renews || catalogue.subscriptions))), memberships: Boolean(memberships?.items.length)};
  });
  c.header('Cache-Control', 'public, max-age=60');
  return c.json(menu);
});
