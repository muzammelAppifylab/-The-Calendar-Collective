/**
 * BROWSER: the "Pay" button of a package (`/packages/`) and of a ticket (`/ticket/…`). The server starts the checkout
 * (POST `data-pay`, the amount is its own) and only it says what was paid: this opens the payment and comes back to
 * `data-back?checkout=…`, which asks.
 */
import {siteFetch} from '../platform/browser';
import {type CheckoutResult, NOT_LOADED, openCheckout} from './checkout-session';
import {postJson} from './form';
import {languageHeader, t} from './i18n/page';
import {SOURCE} from './i18n/languages';
import {attemptKey, forgetAttempt} from './idempotency';

type Started = {id?: unknown; mode?: unknown; embedded?: unknown; redirectUrl?: unknown} | null;

/** Why the payment didn't open: `openCheckout` says it in English. */
const whyNot = (error: unknown): string => {
  const message = error instanceof Error ? error.message : '';
  if (message === NOT_LOADED) return t('sale.notLoaded');
  return message && t.lang === SOURCE ? message : t('pay.notOpened');
};

/** Every `<form data-pay="/site-api/…" data-status="/site-api/…/status" data-back="/ticket/…/">` on the page. */
export function bindPayForms(root: ParentNode = document): void {
  for (const form of root.querySelectorAll<HTMLFormElement>('form[data-pay]')) bindPayForm(form);
}

function bindPayForm(form: HTMLFormElement): void {
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const note = form.querySelector<HTMLElement>('[data-pay-note]')!;
  const box = form.querySelector<HTMLElement>('[data-gateways]')!;
  const label = button.textContent;
  let open: CheckoutResult | null = null;
  /** Stops watching the payment window opened before. */
  let stopWaiting: (() => void) | null = null;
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
  const back = (id: string) => `${form.dataset.back}?checkout=${encodeURIComponent(id)}`;

  const pay = async (checkout: CheckoutResult) => {
    stopWaiting?.();
    stopWaiting = null;
    try {
      const outcome = await openCheckout(checkout, {
        onWindow: (_win, stop) => (stopWaiting = stop),
        getStatus: async () => {
          const res = await siteFetch(`${form.dataset.status}?checkout=${encodeURIComponent(checkout.id)}`, {headers: {accept: 'application/json'}});
          const body = res.ok ? ((await res.json().catch(() => null)) as {status?: unknown} | null) : null;
          return typeof body?.status === 'string' ? body.status : null;
        },
        onPaid: () => window.location.assign(back(checkout.id)),
        onDismiss: reason => {
          if (reason === 'failed') open = null;
          say(reason === 'failed' ? t('sale.failed') : t('pay.closed'));
        },
      });
      if (outcome === 'element') {
        open = null;
        say(t('sale.notHere'));
      } else if (outcome !== 'redirect') say(t('pay.finishWindow'), false);
    } catch (error) {
      say(whyNot(error));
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
      if (open) return await pay(open);
      const attempt = ['sale', form.dataset.pay, gateway];
      const {res, data, result} = await postJson(siteFetch, form.dataset.pay!, {gateway}, {'idempotency-key': attemptKey(attempt), ...languageHeader()});
      if (res && res.status < 500) forgetAttempt(attempt);
      const started = (data?.checkout ?? null) as Started;
      if (res?.status === 201 && started && typeof started.id === 'string') {
        if (typeof started.redirectUrl === 'string' && started.redirectUrl.startsWith('/')) return window.location.assign(started.redirectUrl);
        if (started.embedded && typeof started.embedded === 'object') {
          open = {id: started.id, mode: started.mode === 'live' ? 'live' : 'test', embedded: started.embedded} as CheckoutResult;
          return await pay(open);
        }
      }
      if (data?.error === 'choose_gateway' && Array.isArray(data.gateways)) {
        showWays(data.gateways as {slug: string; name: string}[]);
        return say(t('pay.chooseThen'), false);
      }
      say(result.ok ? t('sale.notOpened') : (result.message ?? t('form.failed')));
    } finally {
      busy(false);
    }
  });

  function showWays(ways: {slug: string; name: string}[]) {
    box.querySelector('[data-gateway-list]')!.replaceChildren(
      ...ways.slice(0, 10).map(way => {
        const label = document.createElement('label');
        label.className = 'bk-choice';
        const input = document.createElement('input');
        Object.assign(input, {type: 'radio', name: 'gateway', value: way.slug});
        const text = document.createElement('span');
        text.textContent = way.name;
        label.append(input, text);
        return label;
      })
    );
    box.hidden = false;
  }
}

/** Back from a payment that isn't recorded yet: asks every 3 seconds, ten times at most, and shows the page again once it is. */
export function awaitPayment(statusUrl: string): void {
  let left = 10;
  const timer = window.setInterval(async () => {
    if (!left--) return window.clearInterval(timer);
    const res = await siteFetch(statusUrl, {headers: {accept: 'application/json'}}).catch(() => null);
    const body = res?.ok ? ((await res.json().catch(() => null)) as {status?: unknown} | null) : null;
    // Paid, failed or sent back: the page says which.
    if (typeof body?.status === 'string' && body.status !== 'open') {
      window.clearInterval(timer);
      window.location.reload();
    }
  }, 3000);
  document.addEventListener('astro:before-swap', () => window.clearInterval(timer), {once: true});
}
