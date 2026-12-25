import {t} from './i18n/page';

/**
 * BROWSER: the way on to the owner's own page after a booking (`confirmationRedirectUrl`): a link that says where. Nobody is
 * moved by a clock: the ticket has the calendar buttons, and they may still be reading. `target: '_top'`: out of a frame.
 */
export function offerNextPage(line: HTMLElement, raw: string, target?: '_top'): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
  const go = document.createElement('a');
  go.className = 'button';
  go.href = url.href;
  go.textContent = t('redirect.continue', {site: url.hostname});
  if (target) go.target = target;
  line.replaceChildren(go);
  line.hidden = false;
}
