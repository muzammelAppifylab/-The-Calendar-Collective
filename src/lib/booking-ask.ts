import type {SlotsAnswer} from './booking';
import {t} from './i18n/page';

/**
 * BROWSER: what a client says before the times, so the calendar only shows hosts who fit: the question of a service that
 * matches its clients (`src/server/match.ts`), asked above the calendar and kept the same as the question in the details form.
 */

export interface PickAnswer {
  /** The place of the answer among the question's; null = none given, or nothing is asked. */
  place: () => number | null;
  /** Must be answered before a time is chosen, and isn't: says so, and goes there. */
  missing: () => boolean;
  /** The form was filled in (by a link): the answer above the calendar follows. `quiet`: no times are shown yet. */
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
