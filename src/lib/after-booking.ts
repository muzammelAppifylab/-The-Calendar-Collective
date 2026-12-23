/**
 * BROWSER: on to the owner's own thank-you page after a booking (`confirmationRedirectUrl`): says where, counts 3 seconds,
 * goes. With "reduce motion" on, or `wait: false`, it only gives the link (`target: '_top'`: out of a frame).
 */
export function startRedirect(line: HTMLElement, raw: string, {wait = true, target}: {wait?: boolean; target?: '_top'} = {}): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
  const go = document.createElement('a');
  go.href = url.href;
  go.textContent = 'Go now';
  if (target) go.target = target;
  const text = document.createElement('span');
  line.replaceChildren(text, ' · ', go);
  line.hidden = false;
  if (!wait || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    text.textContent = `Continue to ${url.hostname}`;
    return;
  }
  let left = 3;
  const tick = () => {
    // Gone to another page of this site meanwhile: they stay there.
    if (!line.isConnected) return;
    text.textContent = `Taking you back to ${url.hostname} in ${left} s`;
    if (left-- <= 0) window.location.assign(url.href);
    else window.setTimeout(tick, 1000);
  };
  tick();
}
