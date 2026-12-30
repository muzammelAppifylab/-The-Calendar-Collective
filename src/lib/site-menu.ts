import {siteFetch} from '../platform/browser';

/**
 * The website's menu links that are only there while their page has something on it: events, packages, memberships
 * (`data-offer` in Base.astro; the footer reads `data-offers` on the body). BROWSER only for the filling: a prerendered page
 * can't know, and no page waits for it. The answer is kept for the tab, so the next page shows them at once.
 */
export const OFFERS = ['events', 'packages', 'memberships'] as const;
export type Offer = (typeof OFFERS)[number];
export type SiteMenu = Record<Offer, boolean>;

const KEY = 'site:menu';
const FRESH_MS = 60_000;

function kept(): {at: number; menu: SiteMenu} | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as {at?: unknown; menu?: SiteMenu} | null;
    return value && typeof value.at === 'number' && value.menu ? {at: value.at, menu: value.menu} : null;
  } catch {
    return null;
  }
}

function show(menu: SiteMenu): void {
  for (const link of document.querySelectorAll<HTMLElement>('[data-offer]')) link.hidden = !menu[link.dataset.offer as Offer];
  document.body.dataset.offers = OFFERS.filter(offer => menu[offer]).join(' ');
}

/** What is known already, before the page is painted. */
export function showKeptMenu(): void {
  const last = kept();
  if (last) show(last.menu);
}

export async function fillSiteMenu(): Promise<void> {
  if (!document.querySelector('[data-offer]')) return;
  const last = kept();
  if (last) show(last.menu);
  if (last && Date.now() - last.at < FRESH_MS) return;
  try {
    const res = await siteFetch('/site-api/site/menu', {headers: {accept: 'application/json'}});
    if (!res.ok) return;
    const menu = (await res.json()) as SiteMenu;
    show(menu);
    sessionStorage.setItem(KEY, JSON.stringify({at: Date.now(), menu}));
  } catch {
    // No answer, or storage blocked: the menu stays as it is.
  }
}
