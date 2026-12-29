import {MAP_ORIGIN, mapFrameUrl, mapsLink, type Pin} from './map-pin';

/**
 * BROWSER: `PlaceMap.astro`. The map loads only when "Show map" is pressed: nobody is asked for anything before that.
 */

const close = (root: HTMLElement) => {
  const button = root.querySelector<HTMLButtonElement>('[data-map-show]');
  const box = root.querySelector<HTMLElement>('[data-map-box]');
  if (!button || !box) return;
  box.querySelector('iframe')?.remove();
  box.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  button.textContent = button.dataset.show ?? '';
};

/** The ticket's place, known once it is booked: no address, no map. */
export function setPlaceMap(root: HTMLElement | null, place: {kind: string; value: string | null; pin?: Pin}): void {
  if (!root) return;
  close(root);
  const shown = place.kind === 'IN_PERSON' && place.value ? place.value : null;
  root.hidden = !shown;
  if (!shown) return;
  root.querySelector<HTMLAnchorElement>('[data-map-link]')!.href = mapsLink(shown, place.pin);
  const button = root.querySelector<HTMLButtonElement>('[data-map-show]')!;
  button.hidden = !place.pin;
  button.dataset.src = place.pin ? mapFrameUrl(place.pin) : '';
}

/** Once for the document: it stays across client navigations. */
export function bindPlaceMaps(): void {
  document.addEventListener('click', event => {
    const button = (event.target as Element | null)?.closest?.<HTMLButtonElement>('[data-map-show]');
    const root = button?.closest<HTMLElement>('[data-place-map]');
    const box = root?.querySelector<HTMLElement>('[data-map-box]');
    if (!button || !root || !box) return;
    if (!box.hidden) return close(root);
    const src = button.dataset.src ?? '';
    if (!src.startsWith(`${MAP_ORIGIN}/`)) return;
    const frame = document.createElement('iframe');
    frame.title = button.dataset.title ?? '';
    // These pages may have a private link in their address.
    frame.referrerPolicy = 'no-referrer';
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox');
    frame.src = src;
    box.prepend(frame);
    box.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.textContent = button.dataset.hide ?? '';
  });
  // Several places to choose from: the map of the one ticked.
  document.addEventListener('change', event => {
    const input = event.target as HTMLInputElement | null;
    if (input?.name !== 'location' || !input.form) return;
    for (const root of input.form.querySelectorAll<HTMLElement>('[data-map-at]')) {
      root.hidden = root.dataset.mapAt !== input.value;
      if (root.hidden) close(root);
    }
  });
}
