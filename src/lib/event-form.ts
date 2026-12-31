import {siteFetch} from '../platform/browser';
import {eventHour, eventWhen} from './events';
import {bindForm, postJson} from './form';
import {languageHeader, t} from './i18n/page';
import {attemptKey, forgetAttempt} from './idempotency';
import {rules} from './rules';

/** BROWSER: `/events/<slug>/` and `/ticket/<ref>/`. The server decides about seats, prices and who may; nothing here is trusted. */
const myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** Under an online event's times, which are on its own clock: the same on the visitor's, when that is another one. */
export function showLocalTimes(root: ParentNode = document): void {
  for (const line of root.querySelectorAll<HTMLElement>('[data-local-from]')) {
    const {localFrom: from = '', localTo: to = '', localZone: zone = 'UTC'} = line.dataset;
    const mine = eventWhen(from, to, myZone(), t);
    if (mine === eventWhen(from, to, zone, t)) continue;
    line.textContent = t('event.yours', {when: mine});
    line.hidden = false;
  }
}

/** The seats somebody still has to pay for, for this tab: they are offered again when they come back to the event. */
type Kept = {path: string; until: string};
const keptName = (slug: string) => `event-seats:${slug}`;
function keep(slug: string, kept: Kept): void {
  try {
    sessionStorage.setItem(keptName(slug), JSON.stringify(kept));
  } catch {
    // Private window: the ticket's page is open all the same.
  }
}
function keptOf(slug: string): Kept | null {
  try {
    const kept = JSON.parse(sessionStorage.getItem(keptName(slug)) ?? 'null') as Partial<Kept> | null;
    return typeof kept?.path === 'string' && kept.path.startsWith('/ticket/') && typeof kept.until === 'string' && Date.parse(kept.until) > Date.now() ? (kept as Kept) : null;
  } catch {
    return null;
  }
}
/** Paid, or given back. */
export function forgetSeats(slug: string): void {
  try {
    sessionStorage.removeItem(keptName(slug));
  } catch {
    // Nothing kept.
  }
}

export function bindEventForm(form: HTMLFormElement): void {
  if (form.dataset.bound) return;
  form.dataset.bound = 'true';
  const slug = form.dataset.slug!;
  const kept = keptOf(slug);
  const note = document.querySelector<HTMLElement>('[data-kept]');
  if (kept && note) {
    note.querySelector('[data-kept-until]')!.textContent = eventHour(kept.until, myZone(), t);
    note.querySelector<HTMLAnchorElement>('[data-kept-link]')!.href = kept.path;
    note.hidden = false;
  }

  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]');
  if (!button) return;
  const count = form.querySelector<HTMLElement>('[data-count]')!;
  const quantity = count.querySelector('select')!;
  const chosen = () => form.querySelector<HTMLInputElement>('input[name="kindId"]:checked');
  const follow = () => {
    const kind = chosen();
    const max = Number(kind?.dataset.max ?? 1);
    for (const option of quantity.options) option.hidden = option.disabled = Number(option.value) > max;
    if (Number(quantity.value) > max || !quantity.value) quantity.value = '1';
    count.hidden = max < 2;
    button.textContent = kind?.dataset.paid === undefined ? t('event.get') : t('event.pay');
  };
  form.addEventListener('change', follow);
  // The browser may bring back an earlier choice.
  follow();

  const guest = form.elements.namedItem('email') !== null;
  bindForm(form, {
    // The same words whether or not that address had a ticket: only its mailbox says.
    done: message => {
      const title = document.createElement('strong');
      title.textContent = t('event.check');
      const said = document.createElement('p');
      said.className = 'notice';
      said.tabIndex = -1;
      said.setAttribute('role', 'status');
      said.append(title, ' ', message ?? '');
      form.replaceWith(said);
      said.focus();
    },
    rules: {kindId: [value => (value ? null : t('event.choose'))], ...(guest ? {name: [rules.required(t('form.name')), rules.maxLength(80, t('form.max', {max: 80}))], email: [rules.required(t('form.emailNeeded')), rules.email(t('form.email')), rules.maxLength(254, t('form.max', {max: 254}))]} : {})},
    pendingLabel: t('start.sending'),
    submit: async values => {
      const body = {kindId: Number(values.kindId), quantity: Number(values.quantity ?? 1), ...(guest ? {name: values.name, email: values.email} : {})};
      const attempt = ['event', slug, body];
      const {res, data, result} = await postJson(siteFetch, `/site-api/events/by-slug/${encodeURIComponent(slug)}/sign-up`, body, {'idempotency-key': attemptKey(attempt), ...languageHeader()});
      if (res && res.status < 500) forgetAttempt(attempt);
      if (result.ok && data?.check === true) return {ok: true, message: t('event.checkLede', {email: values.email ?? ''})};
      if (!result.ok || typeof data?.path !== 'string' || !data.path.startsWith('/ticket/')) return result.ok ? {ok: false, message: t('form.failed')} : result;
      if (data.pay && typeof data.heldUntil === 'string') keep(slug, {path: data.path, until: data.heldUntil});
      return {ok: true, redirect: data.pay ? `${data.path}?pay` : data.path};
    },
  });
}

/** `/ticket/<ref>/`: into the room, and giving the ticket back. */
export function bindTicket(root: HTMLElement): void {
  if (root.dataset.bound) return;
  root.dataset.bound = 'true';
  const api = `/site-api/events/by-link/${root.dataset.ticket}`;
  const until = root.querySelector<HTMLTimeElement>('[data-until]');
  if (until) until.textContent = eventHour(until.dateTime, myZone(), t);
  if (root.dataset.status !== 'HELD') forgetSeats(root.dataset.slug!);

  const press = (name: string, path: string, body: () => unknown, done: (data: Record<string, unknown> | null) => void) => {
    const button = root.querySelector<HTMLButtonElement>(`[data-${name}]`);
    const error = root.querySelector<HTMLElement>(`[data-${name}-error]`);
    if (!button || !error) return;
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      error.hidden = true;
      const {data, result} = await postJson(siteFetch, `${api}/${path}`, body(), languageHeader());
      if (result.ok) return done(data);
      button.disabled = false;
      button.removeAttribute('aria-busy');
      error.textContent = result.message ?? t('form.failed');
      error.hidden = false;
    });
  };
  // A fresh link each time: it is only good for a while, and nothing keeps it.
  press('join', 'join', () => ({seat: Number(root.querySelector<HTMLSelectElement>('[data-seat]')?.value ?? 1)}), data => {
    if (typeof data?.url === 'string' && data.url.startsWith('https://')) window.location.assign(data.url);
    else window.location.reload();
  });
  press('leave', 'leave', () => ({}), () => window.location.replace(window.location.pathname));

  // "Give it back" asks once more, in place.
  const ask = root.querySelector<HTMLButtonElement>('[data-ask-leave]');
  const sure = root.querySelector<HTMLElement>('[data-sure]');
  const swap = (on: boolean) => {
    ask!.hidden = on;
    sure!.hidden = !on;
    (on ? sure!.querySelector<HTMLButtonElement>('[data-stay]') : ask)?.focus();
  };
  if (ask && sure) {
    ask.addEventListener('click', () => swap(true));
    sure.querySelector('[data-stay]')?.addEventListener('click', () => swap(false));
  }

  // Straight from signing up: the payment opens by itself, once (a reload or "back" doesn't open it again).
  if (new URLSearchParams(window.location.search).has('pay')) {
    window.history.replaceState(window.history.state, '', window.location.pathname);
    root.querySelector<HTMLFormElement>('form[data-pay]')?.requestSubmit();
  }
}
