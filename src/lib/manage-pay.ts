/**
 * BROWSER: the "Pay" button of a booking its host approved (`/book/manage/<token>/`). The server hands out the one checkout
 * there is for it, for its own amount, and only the server says what was paid: this opens the payment, and the thanks page asks.
 */
import {siteFetch} from '../platform/browser';
import {type CheckoutResult, openCheckout} from './checkout-session';
import {postJson} from './form';
import {languageHeader, t} from './i18n/page';

/** `form`: PayForm.astro. `signIn`: shown when it was booked with an account nobody is signed in to. */
export function bindManagePay(form: HTMLFormElement, signIn: HTMLElement | null): void {
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const note = form.querySelector<HTMLElement>('[data-pay-note]')!;
  const box = form.querySelector<HTMLElement>('[data-gateways]')!;
  const label = button.textContent;
  const say = (text: string, error = true) => {
    note.textContent = text;
    note.hidden = !text;
    note.className = error ? 'notice notice-error' : 'notice';
    note.setAttribute('role', error ? 'alert' : 'status');
  };
  const busy = (on: boolean) => {
    button.disabled = on;
    button.setAttribute('aria-busy', String(on));
    button.textContent = on ? t('book.opening') : label;
  };

  const open = async (ref: string, checkout: CheckoutResult) => {
    try {
      const outcome = await openCheckout(checkout, {
        getStatus: async () => {
          const res = await siteFetch(`${form.dataset.status}/${ref}/status`, {headers: {accept: 'application/json'}});
          const body = res.ok ? ((await res.json().catch(() => null)) as {status?: unknown} | null) : null;
          return typeof body?.status === 'string' ? body.status : null;
        },
        onPaid: () => window.location.assign(`${form.dataset.back}?ref=${ref}`),
        onDismiss: reason => say(t(reason === 'failed' ? 'pay.again' : 'pay.closed')),
      });
      if (outcome === 'element') say(t('pay.notHere'));
      else if (outcome !== 'redirect') say(t('pay.finishWindow'), false);
    } catch {
      say(t('pay.notOpened'));
    }
  };

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    say('');
    const gateway = form.querySelector<HTMLInputElement>('input[name="gateway"]:checked')?.value ?? null;
    if (!box.hidden && !gateway) return say(t('pay.choose'));
    busy(true);
    try {
      const {data, result} = await postJson(siteFetch, form.dataset.pay!, gateway ? {gateway} : {}, languageHeader());
      // Paid meanwhile, in another window: the page says so.
      if (data?.paid === true) return window.location.reload();
      const started = data?.checkout as {id?: unknown; ref?: unknown; mode?: unknown; embedded?: unknown; redirectUrl?: unknown} | undefined;
      if (typeof started?.redirectUrl === 'string' && started.redirectUrl.startsWith('/')) return window.location.assign(started.redirectUrl);
      if (typeof started?.id === 'string' && /^\d{1,9}$/.test(String(started.ref)) && started.embedded && typeof started.embedded === 'object') {
        return await open(String(started.ref), {id: started.id, mode: started.mode === 'live' ? 'live' : 'test', embedded: started.embedded} as CheckoutResult);
      }
      if (data?.error === 'choose_gateway' && Array.isArray(data.gateways)) {
        showWays(data.gateways as {slug: string; name: string}[]);
        return say(t('pay.chooseThen'), false);
      }
      if (data?.error === 'sign_in_required' && signIn) signIn.hidden = false;
      say(result.ok ? t('pay.notOpened') : (result.message ?? t('form.failed')));
    } finally {
      busy(false);
    }
  });

  function showWays(ways: {slug: string; name: string}[]) {
    box.querySelector('[data-gateway-list]')!.replaceChildren(
      ...ways.slice(0, 10).map(way => {
        const choice = document.createElement('label');
        choice.className = 'bk-choice';
        const input = document.createElement('input');
        Object.assign(input, {type: 'radio', name: 'gateway', value: way.slug});
        const text = document.createElement('span');
        text.textContent = way.name;
        choice.append(input, text);
        return choice;
      })
    );
    box.hidden = false;
  }
}
