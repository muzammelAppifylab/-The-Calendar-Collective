import {MAP_ORIGIN} from './map-pin';

/**
 * BROWSER, every public page (Base.astro). A document keeps the Content-Security-Policy it was loaded with (a header, on the
 * pages made on request), and a page the client router brings in can only add a stricter one (a tag, on the prerendered ones).
 * So a page with a map (`PlaceMap.astro`), reached from one without, could never show it: it is loaded in full.
 */
const hasMap = (page: Document) => page.querySelector('[data-place-map]') !== null;
const refuses = (page: Document) => {
  const policy = page.querySelector('meta[http-equiv="content-security-policy" i]')?.getAttribute('content');
  return Boolean(policy) && !policy!.includes(MAP_ORIGIN);
};

export function loadMapPagesInFull(): void {
  let allowed = hasMap(document) && !refuses(document);
  document.addEventListener('astro:page-load', () => {
    allowed &&= !refuses(document);
  });
  document.addEventListener('astro:before-preparation', event => {
    const load = event.loader;
    event.loader = async () => {
      await load();
      if (!allowed && !event.formData && !event.defaultPrevented && event.newDocument && hasMap(event.newDocument)) event.preventDefault();
    };
  });
}
