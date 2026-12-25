import {siteFetch} from '../platform/browser';
import {prefillForm} from './booking-prefill';
import {postJson} from './form';
import {languageHeader} from './i18n/page';

/** BROWSER: "Email me once if I don't finish booking" (src/server/unfinished.ts). The booking goes on whatever comes of it. */
/** Shown once the page knows the client is signed in: their address is theirs, a typed one could be anybody's. */
export function offerReminder(form: HTMLFormElement, slug: string): void {
  const box = form.querySelector<HTMLInputElement>('[data-unfinished]');
  const field = form.querySelector<HTMLElement>('[data-unfinished-field]');
  if (!box || !field) return;
  field.hidden = false;
  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement | null)?.value.trim() ?? '';
  box.addEventListener('change', () => {
    void postJson(siteFetch, '/site-api/unfinished-bookings', {appointment: slug, on: box.checked, firstName: value('firstName'), lastName: value('lastName')}, languageHeader()).catch(() => {});
  });
}

/** `#again=…`: stays in this browser until it is asked for, and leaves the address at once. */
export async function openAgain(form: HTMLFormElement): Promise<void> {
  const ref = /^#again=(\d{1,10}\.[A-Za-z0-9_-]{43})$/.exec(window.location.hash)?.[1];
  if (!ref) return;
  history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}`);
  const {data} = await postJson(siteFetch, '/site-api/unfinished-bookings/open', {ref});
  if (typeof data?.name === 'string' && typeof data.email === 'string') prefillForm(form, {name: data.name, email: data.email});
}
