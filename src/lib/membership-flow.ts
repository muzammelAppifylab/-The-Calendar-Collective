/** BROWSER: `/memberships/`: "Yes, cancel it", and the wait for a payment that isn't recorded yet. */
import {siteFetch} from '../platform/browser';
import {postJson} from './form';

/** Every `<form data-cancel-membership="/site-api/memberships/…/cancel">`: cancels at the end of the paid time, then shows the page again. */
export function bindMembershipCancel(): void {
  for (const form of document.querySelectorAll<HTMLFormElement>('form[data-cancel-membership]')) {
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const note = form.querySelector<HTMLElement>('[data-form-status]')!;
    const label = button.textContent;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (button.disabled) return;
      note.hidden = true;
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.textContent = form.dataset.pending ?? label;
      const {result} = await postJson(siteFetch, form.dataset.cancelMembership!, {atPeriodEnd: true});
      if (result.ok) return window.location.assign(form.dataset.back!);
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.textContent = label;
      note.textContent = result.message ?? '';
      note.hidden = false;
    });
  }
}

/** Asks about the payment every 3 seconds, ten times at most, and shows the page again once it is over. */
export function awaitMembership(checkoutId: string): void {
  let left = 10;
  const timer = window.setInterval(async () => {
    if (!left--) return window.clearInterval(timer);
    const res = await siteFetch(`/site-api/checkout/${encodeURIComponent(checkoutId)}`, {headers: {accept: 'application/json'}}).catch(() => null);
    const body = res?.ok ? ((await res.json().catch(() => null)) as {checkout?: {status?: unknown}} | null) : null;
    if (typeof body?.checkout?.status === 'string' && body.checkout.status !== 'open') window.location.reload();
  }, 3000);
  document.addEventListener('astro:before-swap', () => window.clearInterval(timer), {once: true});
}
