import {siteFetch} from '../platform/browser';
import {connectRealtime} from '../platform/realtime-client';
import {t} from './i18n/page';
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
    stop();
    window.clearTimeout(timer);
    $('title').textContent = title;
    $('lede').textContent = lede;
    $('waiting').hidden = true;
    $('leave').hidden = true;
    document.title = title;
  };
  const show = () => {
    if (page.state === 'taken' && page.joinPath) {
      say(t('talk.ready'), t('talk.readyText'));
      const join = $<HTMLAnchorElement>('join');
      join.href = page.joinPath;
      join.hidden = false;
      join.focus();
      window.location.assign(page.joinPath);
    } else if (page.state === 'nobody') {
      say(t('talk.nobody'), t('talk.nobodyText'));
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
  // Told at once with the owner's Realtime pack; asking stays, slower, and says this page is open.
  let told = false;
  let stop = () => {};
  const next = () => {
    // One at a time, also when an answer comes while another is still being asked for.
    window.clearTimeout(timer);
    timer = window.setTimeout(ask, (told ? L.liveSec : L.askSec) * 1000);
  };
  const listen = async () => {
    // Asked first: without the pack nothing would answer, and it would try to connect again and again.
    const tokenUrl = `/site-api/realtime/connect/${root.dataset.connect}`;
    const has = await siteFetch(tokenUrl, {method: 'POST'}).then(res => res.ok, () => false);
    if (!has || ended) return;
    const live = connectRealtime({tokenUrl});
    // A second request in the same visit has another channel than the connection's token: refused, so it goes on asking.
    let refused = false;
    const off = live.onStatus(status => (told = status === 'open' && !refused));
    const leave = live.subscribe(
      `private-connect-request.${root.dataset.connect!.split('.')[0]}`,
      'connect.changed',
      () => {
        window.clearTimeout(timer);
        void ask();
      },
      () => ((refused = true), (told = false))
    );
    stop = () => (off(), leave());
  };
  $('leave').addEventListener('click', () => {
    ended = true;
    window.clearTimeout(timer);
    void siteFetch(`${at}/leave`, {method: 'POST', keepalive: true}).catch(() => {});
    window.location.assign(`/book/${encodeURIComponent(page.slug)}/`);
  });
  // The public pages change without leaving the document.
  document.addEventListener('astro:before-swap', () => ((ended = true), stop(), window.clearTimeout(timer)), {once: true});
  show();
  if (!ended) {
    next();
    void listen();
  }
}
