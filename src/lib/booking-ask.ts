import type {SlotsAnswer} from './booking';
import {t} from './i18n/page';
import {siteFetch} from '../platform/browser';

/**
 * BROWSER: what a client says before the times, so the calendar only shows hosts who fit:
 * - the question of a service that matches its clients (`src/server/match.ts`): asked above the calendar, and kept the same
 *   as the question in the details form;
 * - the answers to a form they came from (`/start/<slug>/`): a token, never the answers themselves, kept for this tab. It
 *   comes in the FRAGMENT when the page opens in a new tab (never sent to a server), and leaves the address at once.
 */

const TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;
const keyOf = (slug: string) => `booking-start:${slug}`;

/** Before going to the booking page of `slug` in this tab. */
export function keepStart(slug: string, token: string): void {
  try {
    sessionStorage.setItem(keyOf(slug), token);
  } catch {
    // Storage blocked: the booking form opens empty.
  }
}

export function takeStart(slug: string): string | null {
  const hash = new URLSearchParams(window.location.hash.slice(1)).get('start') ?? '';
  if (TOKEN_RE.test(hash)) {
    keepStart(slug, hash);
    history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}`);
    return hash;
  }
  try {
    const kept = sessionStorage.getItem(keyOf(slug)) ?? '';
    return TOKEN_RE.test(kept) ? kept : null;
  } catch {
    return null;
  }
}

export function forgetStart(slug: string): void {
  try {
    sessionStorage.removeItem(keyOf(slug));
  } catch {
    // Nothing kept.
  }
}

/** What the form's answers fill in, as a link's own values do; {} = nothing (it ran out, or this is another service). */
export async function carriedBy(token: string, slug: string, framed: boolean): Promise<Record<string, string>> {
  try {
    const init: RequestInit = {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({token, appointment: slug})};
    const res = await (framed ? fetch('/site-api/embed-bookings/carry', {...init, credentials: 'omit'}) : siteFetch('/site-api/start/carry', init));
    return res.ok ? ((await res.json()) as {values: Record<string, string>}).values : {};
  } catch {
    return {};
  }
}

export interface PickAnswer {
  /** The place of the answer among the question's; null = none given, or nothing is asked. */
  place: () => number | null;
  /** Must be answered before a time is chosen, and isn't: says so, and goes there. */
  missing: () => boolean;
  /** The form was filled in (by a link, or a form they came from): the answer above the calendar follows. `quiet`: no times are shown yet. */
  sync: (quiet?: boolean) => void;
}

/** `changed`: another answer, so other times. `inForm`: it was changed in the details form. */
export function bindMatch(root: HTMLElement, changed: (inForm: boolean) => void): PickAnswer {
  const select = root.querySelector<HTMLSelectElement>('[data-match] select');
  const error = root.querySelector<HTMLElement>('[data-match-error]');
  const field = select && root.querySelector<HTMLElement>(`[data-question="${select.dataset.asks}"]`);
  const say = (message: string) => {
    if (!select || !error) return;
    error.textContent = message;
    error.hidden = !message;
    if (message) select.setAttribute('aria-invalid', 'true');
    else select.removeAttribute('aria-invalid');
  };
  const inForm = () => field?.querySelector('select')?.value ?? field?.querySelector<HTMLInputElement>('input:checked')?.value ?? '';
  const intoForm = (value: string) => {
    const own = field?.querySelector('select');
    if (own) own.value = value;
    else for (const input of field?.querySelectorAll<HTMLInputElement>('input') ?? []) input.checked = input.value === value;
  };
  select?.addEventListener('change', () => {
    say('');
    intoForm(select.value);
    changed(false);
  });
  field?.addEventListener('change', () => {
    if (!select || select.value === inForm()) return;
    select.value = inForm();
    changed(true);
  });
  return {
    place: () => (select && select.selectedIndex > 0 ? select.selectedIndex - 1 : null),
    missing() {
      if (!select || select.value || select.dataset.required !== '1') return false;
      say(t('match.first'));
      select.focus();
      return true;
    },
    sync(quiet = false) {
      if (!select || !inForm() || select.value === inForm()) return;
      select.value = inForm();
      if (!quiet) changed(false);
    },
  };
}

/** Nobody fits: the owner's words, in the place the page has for them. */
export function showNobody(answer: Pick<SlotsAnswer, 'nobody'>): void {
  const line = document.querySelector<HTMLElement>('[data-nobody]');
  if (!line) return;
  line.textContent = answer.nobody ?? '';
  line.hidden = !answer.nobody;
}
