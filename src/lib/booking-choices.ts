import {durationText} from './booking';

/**
 * BROWSER: what the client ticks above the calendar besides how long (`PickNotes.astro`): who joins, on a service whose
 * clients choose that, and other services to have right after it. The times are read for what is ticked and the booking says it; a service without any of it has
 * none of these boxes, and nothing here is sent.
 */
export interface Choices {
  /** How many services are booked together: 1 = only this one. */
  services: () => number;
  /** Added to a read of the times, and to the page's address when somebody signs in first. */
  query: () => Record<string, string>;
  /** Added to the booking, and to a time being kept. */
  body: () => Record<string, unknown>;
}

const ticked = (inputs: HTMLInputElement[]) => inputs.filter(input => input.checked).map(input => input.value);

/** `initial`: the page's address, with what was ticked before signing in. `changed`: something else is ticked now. */
export function startChoices(root: HTMLElement, initial: URLSearchParams, changed: () => void): Choices {
  const box = root.querySelector<HTMLElement>('[data-choose]');
  const hosts = [...(box?.querySelectorAll<HTMLInputElement>('input') ?? [])];
  const min = Number(box?.dataset.min) || 1;
  const max = Number(box?.dataset.max) || hosts.length;
  const note = box?.querySelector<HTMLElement>('[data-choose-note]');
  const nameOf = (input: HTMLInputElement) => input.parentElement?.textContent?.trim() ?? '';

  const before = new Set((initial.get('hosts') ?? '').split(','));
  const known = hosts.filter(input => before.has(input.value));
  if (known.length >= min && known.length <= max) for (const input of hosts) input.checked = known.includes(input);

  /** Ticked first, first in line: one too many takes the longest-ticked one off. */
  let order = hosts.filter(input => input.checked);
  for (const input of hosts) {
    input.addEventListener('change', () => {
      let said = '';
      order = order.filter(o => o !== input);
      if (input.checked) {
        order.push(input);
        if (order.length > max) {
          const off = order.shift()!;
          off.checked = false;
          said = `${nameOf(off)} is off again: ${max === 1 ? 'one person' : `${max} people`} at most.`;
        }
      } else if (order.length < min) {
        // Never fewer than the service needs: there would be no times to show.
        input.checked = true;
        order.push(input);
        said = min === max ? 'Tick somebody else to swap.' : `Choose at least ${min}.`;
        if (note) note.textContent = said;
        return;
      }
      if (note) note.textContent = said;
      changed();
    });
  }

  const together = root.querySelector<HTMLElement>('[data-combine]');
  const extras = [...(together?.querySelectorAll<HTMLInputElement>('input') ?? [])];
  const wanted = new Set((initial.get('with') ?? '').split(','));
  for (const input of extras) input.checked = wanted.has(input.value);
  const total = together?.querySelector<HTMLElement>('[data-combine-note]');
  const showTotal = () => {
    if (!together || !total) return;
    const own = Number(root.querySelector<HTMLInputElement>('[data-durations] input:checked')?.value) || Number(together.dataset.min);
    const more = extras.filter(input => input.checked).reduce((sum, input) => sum + Number(input.dataset.min), 0);
    total.textContent = more ? `${durationText(own + more)} in all, one after the other.` : '';
  };
  for (const input of extras) {
    input.addEventListener('change', () => {
      showTotal();
      changed();
    });
  }
  if (together) root.querySelector('[data-durations]')?.addEventListener('change', showTotal);
  showTotal();

  return {
    services: () => 1 + ticked(extras).length,
    query: (): Record<string, string> => ({...(hosts.length ? {hosts: ticked(hosts).join(',')} : {}), ...(ticked(extras).length ? {with: ticked(extras).join(',')} : {})}),
    body: () => ({...(hosts.length ? {hosts: ticked(hosts)} : {}), ...(ticked(extras).length ? {extras: ticked(extras)} : {})}),
  };
}
