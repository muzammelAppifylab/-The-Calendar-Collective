import {postJson} from './form';
import {t} from './i18n/page';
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
  if (!token) return say(t('gate.incomplete'), t('gate.again'));
  const {data} = await postJson(siteFetch, '/site-api/one-off-links/status', {appointment: slug, token});
  if (!data?.link) return say(t('gate.broken'), typeof data?.message === 'string' ? data.message : t('gate.noAnswer'));
  const path = `/book/${encodeURIComponent(slug)}/`;
  const had = document.cookie.includes(`${LINK_COOKIE}=${token}`);
  document.cookie = `${LINK_COOKIE}=${token}; Path=${path}; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
  // Not kept: this browser blocks cookies. Kept before and still not let in: loading again would go round for ever.
  if (!document.cookie.includes(`${LINK_COOKIE}=${token}`)) return say(t('gate.cookies'), t('gate.cookiesText'));
  if (had && gate.dataset.hadLink === '1') return say(t('gate.broken'), t('gate.again'));
  window.location.reload();
}
