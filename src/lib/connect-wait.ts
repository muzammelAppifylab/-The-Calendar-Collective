import {siteFetch} from '../platform/browser';
import {CONNECT_LIMITS as L, type ConnectPage} from './instant';

/** BROWSER: `/connect/<ref>/`: asks until somebody answers, or until nobody did. */
export function bindConnect(root: HTMLElement): void {
  const at = `/site-api/connect/by-link/${root.dataset.connect}`;
  const $ = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-${name}]`)!;
  let page = JSON.parse(root.dataset.page!) as ConnectPage;
  let timer = 0;
  let ended = false;
  const say = (title: string, lede: string) => {
    ended = true;
    window.clearTimeout(timer);
    $('title').textContent = title;
    $('lede').textContent = lede;
    $('waiting').hidden = true;
    $('leave').hidden = true;
    document.title = title;
  };
  const show = () => {
    if (page.state === 'taken' && page.joinPath) {
      say('Somebody is ready for you', 'The meeting opens now. If it doesn’t, press the button.');
      const join = $<HTMLAnchorElement>('join');
      join.href = page.joinPath;
      join.hidden = false;
      join.focus();
      window.location.assign(page.joinPath);
    } else if (page.state === 'nobody') {
      say('Nobody could answer just now', 'Sorry about that. Choose a time that suits you instead.');
      $('times').hidden = false;
      $('title').focus();
    }
  };
  const ask = async () => {
    const res = await siteFetch(at, {headers: {accept: 'application/json'}}).catch(() => null);
    if (ended) return;
    if (res?.ok) page = (await res.json()) as ConnectPage;
    else if (res?.status === 404) page = {...page, state: 'nobody'};
    show();
    if (!ended) next();
  };
  const next = () => (timer = window.setTimeout(ask, L.askSec * 1000));
  $('leave').addEventListener('click', () => {
    ended = true;
    window.clearTimeout(timer);
    void siteFetch(`${at}/leave`, {method: 'POST', keepalive: true}).catch(() => {});
    window.location.assign(`/book/${encodeURIComponent(page.slug)}/`);
  });
  // The public pages change without leaving the document.
  document.addEventListener('astro:before-swap', () => ((ended = true), window.clearTimeout(timer)), {once: true});
  show();
  if (!ended) next();
}
