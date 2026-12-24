import {linkValues, PREFILL_KEYS, prefillName, utmOf} from './booking-page';
import type {Utm} from './booking';

/**
 * BROWSER: what a link to the booking page fills in (`?name=…&email=…&a1=…`) and the campaign it came from (`utm_…`),
 * kept for this tab so a sign-in or a reload doesn't lose them, and forgotten once the time is booked. What it says about
 * the person leaves the address at once: it must not be copied, bookmarked or read by anything on the page.
 */
const keyOf = (slug: string) => `booking-link:${slug}`;

export function takeLinkValues(slug: string): Record<string, string> {
  const params = new URLSearchParams(window.location.search);
  let values = linkValues(params);
  try {
    if (Object.keys(values).length) sessionStorage.setItem(keyOf(slug), JSON.stringify(values));
    else values = JSON.parse(sessionStorage.getItem(keyOf(slug)) ?? '{}') as Record<string, string>;
  } catch {
    // Storage blocked or broken: this page load's own values only.
  }
  if (PREFILL_KEYS.some(key => params.has(key))) {
    for (const key of PREFILL_KEYS) params.delete(key);
    const rest = params.toString().replace(/(^|&)link=(?=&|$)/, '$1link');
    // Keep `history.state` (the client router's) and the fragment (a single-use link's token).
    history.replaceState(history.state, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  }
  return values;
}

export function forgetLinkValues(slug: string): void {
  try {
    sessionStorage.removeItem(keyOf(slug));
  } catch {
    // Nothing kept.
  }
}

export const utmOfValues = (values: Record<string, string>): Utm | null => utmOf(new URLSearchParams(values));

const YES = new Set(['yes', 'true', '1', 'on']);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Fills the form in: a choice that isn't one of a question's options is left for the client. */
export function prefillForm(form: HTMLFormElement, values: Record<string, string>): void {
  const set = (name: string, value: string | undefined) => {
    const input = form.elements.namedItem(name);
    if (value && (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) && !input.value) input.value = value;
  };
  const {first, last} = prefillName(values);
  set('firstName', first);
  set('lastName', last);
  set('email', values.email);
  // A `+` in an address bar means a space: `?phone=+44…` arrives as ` 44…`.
  set('phone', values.phone && (/^\d/.test(values.phone) && !values.phone.startsWith('0') ? `+${values.phone}` : values.phone));
  if (values.guests && form.elements.namedItem('guests')) {
    set('guests', values.guests);
    form.querySelector<HTMLButtonElement>('[data-add-guests]')?.click();
  }
  [...form.querySelectorAll<HTMLElement>('[data-question]')].forEach((field, i) => {
    const value = values[`a${i + 1}`];
    if (!value) return;
    const kind = field.dataset.kind;
    const inputs = [...field.querySelectorAll<HTMLInputElement>('input')];
    if (kind === 'checkbox') inputs[0]!.checked = YES.has(value.trim().toLowerCase());
    else if (kind === 'radio' || kind === 'checkboxes') {
      // The whole value first: an option can hold a comma.
      const wanted = kind === 'radio' || inputs.some(input => same(input.value, value)) ? [value] : value.split(',');
      for (const input of inputs) if (wanted.some(w => same(w, input.value))) input.checked = true;
    } else if (kind === 'select') {
      const select = field.querySelector('select');
      const option = [...(select?.options ?? [])].find(o => o.value && same(o.value, value));
      if (select && option) select.value = option.value;
    } else {
      const input = field.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
      if (input && !input.value) input.value = value;
    }
  });
}
