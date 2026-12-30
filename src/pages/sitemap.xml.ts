import type {APIRoute} from 'astro';

import type {EventCard} from '../lib/events';
import {postHref, publishedPosts} from '../lib/posts';
import {absoluteUrl, xmlEscape as escape} from '../lib/seo';
import type {SiteMenu} from '../lib/site-menu';
import {backend, read} from '../server/backend';

/**
 * `/sitemap.xml`, rendered ON REQUEST (it lists the live booking pages from the Site
 * Database) and cached for an hour: the public pages in `src/pages/` (found
 * automatically), every blog post, the newest live PUBLIC appointments' booking pages and the
 * host and team pages listing them (`/u/<slug>/`, `/team/<slug>/`) (bounded and cached: `GET /site-api/appointments/sitemap`).
 * An UNLISTED appointment (its link only) and a draft are never listed.
 *
 * Never listed: sign-in pages, the dashboard, the API, the 404 and 500 pages. A new public
 * dynamic route (`[slug].astro`) is not found automatically: add its URLs
 * here, as posts and booking pages are. A page with `<Base noindex>` goes in EXCLUDE.
 */
export const prerender = false;

const EXCLUDE = new Set(['/404/', '/500/', '/checkout/', '/thanks/', '/thanks-provider/', '/book/manage/', '/events/', '/packages/', '/memberships/', '/blog/', '/privacy/']);
const PRIVATE = /^\/(account|portal|site-api)(\/|$)/;

/** `./about.astro` → `/about/`, `./blog/index.astro` → `/blog/` (every page URL ends with `/`, like the canonical). */
const pagePaths = Object.keys(import.meta.glob('./**/*.astro'))
  .filter(file => !file.includes('['))
  .map(file => `/${file.slice(2).replace(/\.astro$/, '').replace(/(^|\/)index$/, '')}/`.replace(/\/+/g, '/'))
  .filter(path => !PRIVATE.test(path) && !EXCLUDE.has(path))
  .sort();

export const GET: APIRoute = async ({request}) => {
  const [posts, booking, events, menu] = await Promise.all([
    publishedPosts(),
    read<{appointments: {slug: string; updatedAt: string}[]; hosts: {slug: string; updatedAt: string}[]; teams: {slug: string; updatedAt: string}[]}>(backend(request).appointments.sitemap.$get()),
    read<{events: EventCard[]}>(backend(request).events.$get()).catch(() => null),
    read<SiteMenu>(backend(request).site.menu.$get()).catch(() => null),
  ]);
  const entries: {path: string; lastmod?: string}[] = [
    ...pagePaths.map(path => ({path})),
    ...posts.map(post => ({path: postHref(post), lastmod: (post.data.updatedAt ?? post.data.publishedAt).toISOString()})),
    ...(booking?.appointments ?? []).map(a => ({path: `/book/${encodeURIComponent(a.slug)}/`, lastmod: a.updatedAt})),
    ...(booking?.hosts ?? []).map(h => ({path: `/u/${encodeURIComponent(h.slug)}/`, lastmod: h.updatedAt})),
    ...(booking?.teams ?? []).map(t => ({path: `/team/${encodeURIComponent(t.slug)}/`, lastmod: t.updatedAt})),
    // Only while there is something on them.
    ...(posts.length ? [{path: '/blog/'}] : []),
    ...(menu?.packages ? [{path: '/packages/'}] : []),
    ...(menu?.memberships ? [{path: '/memberships/'}] : []),
    ...(events?.events.length ? [{path: '/events/'}] : []),
    ...(events?.events ?? []).map(e => ({path: `/events/${encodeURIComponent(e.slug)}/`})),
  ];
  const urls = entries.flatMap(({path, lastmod}) => {
    const loc = absoluteUrl(path);
    return loc ? [`  <url><loc>${escape(loc)}</loc>${lastmod ? `<lastmod>${lastmod.slice(0, 10)}</lastmod>` : ''}</url>`] : [];
  });
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}${urls.length ? '\n' : ''}</urlset>\n`;
  return new Response(body, {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      // The same for everyone (no cookies read): browsers and caches may keep it an hour,
      // but only a complete one: without the booking pages (a database outage) a few minutes.
      'Cache-Control': booking ? 'public, max-age=3600' : 'public, max-age=300',
    },
  });
};
