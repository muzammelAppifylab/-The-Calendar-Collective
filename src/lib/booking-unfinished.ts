import {siteFetch} from '../platform/browser';
import {prefillForm} from './booking-prefill';
import {postJson} from './form';
import {languageHeader} from './i18n/page';

/** BROWSER: "Email me once if I don't finish booking" (src/server/unfinished.ts). The booking goes on whatever comes of it. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function offerReminder(form: HTMLFormElement, slug: string): void {
  const box = form.querySelector<HTMLInputElement>('[data-unfinished]');
  if (!box) return;
  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value.trim() ?? '';
  /** The address the server was last told of. */
  let told: string | null = null;
  const send = (on: boolean, email: string) =>
    void postJson(siteFetch, '/site-api/unfinished-bookings', {appointment: slug, on, email, firstName: value('firstName'), lastName: value('lastName')}, languageHeader()).catch(() => {});
  const tell = () => {
    // A signed-in client has no address to type: theirs is known.
    const typed = form.querySelector<HTMLElement>('[data-bk-guest]')?.hidden ? '' : value('email').toLowerCase();
    const ready = typed ? EMAIL_RE.test(typed) : Boolean(form.querySelector<HTMLElement>('[data-bk-guest]')?.hidden);
    if (box.checked && ready && told !== typed) {
      if (told) send(false, told);
      send(true, typed);
      told = typed;
    } else if (!box.checked && told !== null) {
      send(false, told);
      told = null;
    }
  };
  box.addEventListener('change', tell);
  (form.elements.namedItem('email') as HTMLInputElement | null)?.addEventListener('change', tell);
}

/** `#again=…`: stays in this browser until it is asked for, and leaves the address at once. */
export async function openAgain(form: HTMLFormElement): Promise<void> {
  const ref = /^#again=(\d{1,10}\.[A-Za-z0-9_-]{43})$/.exec(window.location.hash)?.[1];
  if (!ref) return;
  history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}`);
  const {data} = await postJson(siteFetch, '/site-api/unfinished-bookings/open', {ref});
  if (typeof data?.name === 'string' && typeof data.email === 'string') prefillForm(form, {name: data.name, email: data.email});
}
