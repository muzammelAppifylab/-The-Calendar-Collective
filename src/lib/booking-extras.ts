import {siteFetch} from '../platform/browser';
import {me} from './booking-flow';
import {todayIn} from './booking-picker';
import {weekdaySpan} from './booking-window';
import {bindForm, postJson} from './form';
import {t} from './i18n/page';
import {WAIT_LIMITS} from './instant';
import {rules} from './rules';

/**
 * BROWSER: beside the calendar of `/book/<slug>/`, only for a service that has them: "Talk now" (while somebody is there) and
 * the waiting list. Each is one line until it is opened.
 */
const day = (offset: number) => new Intl.DateTimeFormat('en-CA').format(new Date(Date.now() + offset * 86_400_000));
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const value = (form: HTMLFormElement, name: string) => form.elements.namedItem(name) as HTMLInputElement;

/** The form opens under its line; what the account knows is filled in once. */
function opens(box: HTMLElement, onOpen?: () => boolean): HTMLFormElement {
  const button = box.querySelector<HTMLButtonElement>('[data-extra-open]')!;
  const form = box.querySelector('form')!;
  let known = false;
  button.addEventListener('click', async () => {
    if (onOpen && !onOpen()) return;
    form.hidden = !form.hidden;
    button.setAttribute('aria-expanded', String(!form.hidden));
    if (form.hidden) return;
    form.querySelector<HTMLElement>('input')?.focus();
    if (known) return;
    known = true;
    const viewer = await me();
    if (!viewer) return;
    for (const [name, text] of [['name', viewer.name], ['email', viewer.email]] as const) if (text && !value(form, name).value) value(form, name).value = text;
    // The list writes to the account's own address.
    const email = form.querySelector<HTMLElement>('[data-wait-email]');
    if (email && viewer.email) email.hidden = true;
  });
  return form;
}

export function startExtras(root: HTMLElement): void {
  const slug = root.dataset.slug ?? '';
  const person = {
    name: [rules.required(t('form.name'))],
    email: [rules.required(t('form.emailNeeded')), rules.email(t('form.email')), rules.maxLength(254, t('form.max', {max: 254}))],
  };

  const connect = root.querySelector<HTMLElement>('[data-connect-box]');
  if (connect) {
    void siteFetch(`/site-api/connect/available?appointment=${encodeURIComponent(slug)}`, {headers: {accept: 'application/json'}})
      .then(async res => (connect.hidden = !(res.ok && ((await res.json()) as {available?: boolean}).available)))
      .catch(() => {});
    const form = opens(connect);
    bindForm(form, {
      rules: person,
      pendingLabel: t('connect.asking'),
      submit: async ({name, email}) => {
        const {data, result} = await postJson(siteFetch, '/site-api/connect/requests', {appointment: slug, name, email, timezone: timezone()});
        return result.ok && typeof data?.path === 'string' && data.path.startsWith('/connect/') ? {ok: true, redirect: data.path} : result.ok ? {ok: false} : result;
      },
    });
  }

  const wait = root.querySelector<HTMLElement>('[data-wait-box]');
  if (wait) {
    const mayAsk = root.dataset.guest === '1' || root.dataset.signedIn === '1';
    const form = opens(wait, () => {
      follow();
      if (!mayAsk) window.location.assign(`/account/login/?next=${encodeURIComponent(window.location.pathname)}`);
      return mayAsk;
    });
    const {window: ahead, weekdays, from: firstDay, until: lastDay} = root.dataset;
    // Bookable between two dates: those days, never one that is over.
    const first = firstDay && firstDay > day(0) ? firstDay : day(0);
    const last = firstDay && lastDay ? (lastDay > first ? lastDay : first) : day(weekdays ? weekdaySpan(todayIn(weekdays), Number(ahead)) : Number(ahead) || 60);
    const twoWeeks = new Date(Date.parse(first) + 13 * 86_400_000).toISOString().slice(0, 10);
    for (const [name, start] of [['from', first], ['until', twoWeeks < last ? twoWeeks : last]] as const) Object.assign(value(form, name), {min: first, max: last, value: start});
    // A day without times: the one they pressed (it can be pressed, it only shows none), else the first one the calendar shows,
    // of a weekday that has times at all when there is one. Else none: a day that still has times is refused. Until they type days of their own.
    const calendar = root.querySelector<HTMLElement>('[data-cal]');
    let pressed: string | undefined;
    let typed = false;
    /** Null: every day it shows has times; undefined: not known. */
    const firstFull = (): string | null | undefined => {
      if (!calendar || calendar.querySelector('[aria-busy="true"]')) return undefined;
      const days = [...calendar.querySelectorAll<HTMLElement>('.cal-day, .wk-day')].map(el => ({date: el.dataset.date ?? '', full: el.dataset.none !== undefined || el.getAttribute('aria-disabled') === 'true'}));
      const weekday = (date: string) => new Date(date).getUTCDay();
      const open = new Set(days.filter(d => !d.full).map(d => weekday(d.date)));
      // Today only when it was pressed: its times are over, not taken.
      const full = days.filter(d => d.full && d.date >= first && d.date > day(0) && d.date <= last).map(d => d.date);
      const free = days.some(d => !d.full && d.date === pressed);
      if (!days.length) return undefined;
      return pressed && !free && pressed >= first && pressed <= last ? pressed : (full.find(date => open.has(weekday(date))) ?? full[0] ?? null);
    };
    const follow = () => {
      const full = firstFull();
      if (!typed && full !== undefined) value(form, 'from').value = value(form, 'until').value = full ?? '';
    };
    calendar?.addEventListener('click', event => {
      const date = (event.target as HTMLElement).closest<HTMLElement>('.cal-day')?.dataset.date;
      if (!date) return;
      pressed = date;
      follow();
    });
    for (const name of ['from', 'until']) value(form, name).addEventListener('input', () => (typed = true));
    bindForm(form, {
      // In the order of the form: the first wrong one gets the focus.
      rules: {
        from: [rules.required(t('wait.first'))],
        until: [
          rules.required(t('wait.last')),
          text => (text < value(form, 'from').value ? t('wait.order') : Date.parse(text) - Date.parse(value(form, 'from').value) >= WAIT_LIMITS.days * 86_400_000 ? t('wait.max', {max: WAIT_LIMITS.days}) : null),
        ],
        ...person,
      },
      pendingLabel: t('wait.joining'),
      submit: async ({name, email, from, until}) => {
        const {data, result} = await postJson(siteFetch, '/site-api/waiting-list', {appointment: slug, name, email, from, until, timezone: timezone()});
        if (!result.ok) return result;
        return typeof data?.path === 'string' && data.path.startsWith('/waiting/') ? {ok: true, redirect: data.path} : {ok: true, message: t('wait.done', {email: email!})};
      },
      done: message => {
        const line = wait.querySelector<HTMLElement>('.bk-extra-line')!;
        line.textContent = message ?? '';
        line.setAttribute('role', 'status');
        line.tabIndex = -1;
        form.remove();
        line.focus();
      },
    });
  }
}
