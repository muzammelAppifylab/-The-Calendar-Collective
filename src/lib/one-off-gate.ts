import {postJson} from './form';
import {LINK_COOKIE, takeLinkToken} from './one-off-link';
import {siteFetch} from '../platform/browser';

/**
 * BROWSER: the first visit to a one-off meeting's link (`/book/<slug>/?link#<token>`). The server never sees the fragment,
 * so the page asks whether the link still books, puts its token in a cookie that is only sent to this page's own address,
 * and loads the page again, once. Any other answer is said here.
 */
export async function openLinkGate(gate: HTMLElement): Promise<void> {
  const say = (title: string, text: string) => {
    const heading = gate.querySelector<HTMLElement>('[data-gate-title]');
    if (heading) heading.textContent = title;
    const line = gate.querySelector<HTMLElement>('[data-gate-text]');
    if (line) line.textContent = text;
    heading?.focus();
  };
  const slug = gate.dataset.slug ?? '';
  const token = takeLinkToken(slug);
  if (!token) return say('This link isn’t complete', 'Open the link you were sent again, or ask for a new one.');
  const {data} = await postJson(siteFetch, '/site-api/one-off-links/status', {appointment: slug, token});
  if (!data?.link) return say('This link doesn’t work', typeof data?.message === 'string' ? data.message : 'The site did not answer. Try again in a minute.');
  const path = `/book/${encodeURIComponent(slug)}/`;
  const had = document.cookie.includes(`${LINK_COOKIE}=${token}`);
  document.cookie = `${LINK_COOKIE}=${token}; Path=${path}; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
  // Not kept: this browser blocks cookies. Kept before and still not let in: loading again would go round for ever.
  if (!document.cookie.includes(`${LINK_COOKIE}=${token}`)) return say('Allow cookies to open this link', 'This page needs one cookie to know your link. Allow cookies for this site, then open the link again.');
  if (had && gate.dataset.hadLink === '1') return say('This link doesn’t work', 'Open the link you were sent again, or ask for a new one.');
  window.location.reload();
}
