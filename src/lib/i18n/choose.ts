import {siteFetch} from '../../platform/browser';
import {fromHeader, isLang, LANG_COOKIE, LANG_PARAM} from './languages';

/**
 * BROWSER: the language select (`LanguageSelect.astro`). The choice is a cookie this script sets, so no answer of the site
 * carries one and nothing shared can hold it; then the page is asked for again. Inside another website's frame, where cookies
 * don't arrive, the choice stays in the frame's address.
 */
const YEAR = 365 * 86_400;

function keep(lang: string): boolean {
  document.cookie = `${LANG_COOKIE}=${lang}; Path=/; Max-Age=${YEAR}; SameSite=Lax${window.location.protocol === 'https:' ? '; Secure' : ''}`;
  return document.cookie.includes(`${LANG_COOKIE}=${lang}`);
}

export function bindLanguage(): void {
  const select = document.querySelector<HTMLSelectElement>('select[data-language]');
  if (!select || select.dataset.bound) return;
  select.dataset.bound = '1';
  const embedded = window.location.pathname.startsWith('/embed/');

  // A link that names a language (from an embed): kept, then taken off the address, so there is one address per page.
  const url = new URL(window.location.href);
  const named = url.searchParams.get(LANG_PARAM);
  if (named !== null && !embedded) {
    const shown = select.dataset.language;
    if (isLang(shown) && fromHeader(named, [shown])) keep(shown);
    url.searchParams.delete(LANG_PARAM);
    // As typed otherwise: `?link` stays without a `=`.
    const rest = url.searchParams.toString().replace(/(^|&)link=(&|$)/, '$1link$2');
    history.replaceState(history.state, '', `${url.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  }

  select.addEventListener('change', async () => {
    const lang = select.value;
    select.disabled = true;
    // Their booking too: its next emails are in this language.
    if (select.dataset.save) await siteFetch(select.dataset.save, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({language: lang})}).catch(() => null);
    if (!keep(lang) || embedded) {
      const next = new URL(window.location.href);
      next.searchParams.set(LANG_PARAM, lang);
      window.location.replace(next.href);
    } else window.location.reload();
  });
}
