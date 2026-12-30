import {cache} from '../platform/cache';

/**
 * Which of the optional public pages have something on them (`GET /site-api/site/menu`), so the website's menu never leads to an
 * empty one. The same for every visitor. A saved event or package clears it; anything else (a membership's price, a paused
 * service) is seen within `SITE_MENU_TTL`.
 */
export const SITE_MENU_KEY = 'site:menu';
export const SITE_MENU_TTL = 300;
export const clearSiteMenu = () => cache.del(SITE_MENU_KEY);
