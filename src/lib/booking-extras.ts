import {siteFetch} from '../platform/browser';
import {me} from './booking-flow';
import {bindForm, postJson} from './form';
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
    name: [rules.required('Enter your name.')],
    email: [rules.required('Enter your email address.'), rules.email(), rules.maxLength(254)],
  };

  const connect = root.querySelector<HTMLElement>('[data-connect-box]');
  if (connect) {
    void siteFetch(`/site-api/connect/available?appointment=${encodeURIComponent(slug)}`, {headers: {accept: 'application/json'}})
      .then(async res => (connect.hidden = !(res.ok && ((await res.json()) as {available?: boolean}).available)))
      .catch(() => {});
    const form = opens(connect);
    bindForm(form, {
      rules: person,
      pendingLabel: 'Asking…',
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
      if (!mayAsk) window.location.assign(`/account/login/?next=${encodeURIComponent(window.location.pathname)}`);
      return mayAsk;
    });
    const last = day(Number(root.dataset.window) || 60);
    for (const [name, start] of [['from', day(0)], ['until', day(13) < last ? day(13) : last]] as const) Object.assign(value(form, name), {min: day(0), max: last, value: start});
    bindForm(form, {
      rules: {
        ...person,
        from: [rules.required('Choose the first day that suits you.')],
        until: [
          rules.required('Choose the last day that suits you.'),
          text => (text < value(form, 'from').value ? 'The last day is before the first.' : Date.parse(text) - Date.parse(value(form, 'from').value) >= WAIT_LIMITS.days * 86_400_000 ? `Choose at most ${WAIT_LIMITS.days} days.` : null),
        ],
      },
      pendingLabel: 'Joining…',
      submit: async ({name, email, from, until}) => {
        const {data, result} = await postJson(siteFetch, '/site-api/waiting-list', {appointment: slug, name, email, from, until, timezone: timezone()});
        if (!result.ok) return result;
        return typeof data?.path === 'string' && data.path.startsWith('/waiting/') ? {ok: true, redirect: data.path} : {ok: true, message: `You are on the waiting list. We sent ${email} a link to see or leave it, and write again when a time opens.`};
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
