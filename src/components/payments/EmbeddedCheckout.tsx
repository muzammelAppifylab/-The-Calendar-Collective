import type {Stripe, StripeElementLocale, StripeElements} from '@stripe/stripe-js';
// `pure`: Stripe's script loads when its form is shown, not with every checkout page (whose CSP may not allow it).
import {loadStripe} from '@stripe/stripe-js/pure';
import {useEffect, useMemo, useRef, useState} from 'react';

import {ALREADY_PAID_CODE, type CheckoutError, type CheckoutResult, CheckoutSession, type CheckoutState, NOT_LOADED, type PaymentStep, TRIAL_USED_CODE, TRIAL_USED_MESSAGE} from '../../lib/checkout-session';
import {siteCheckoutTransport} from '../../lib/checkout-transport';
import {siteFetch} from '../../platform/browser';

/**
 * BROWSER: the checkout ON this site (docs/agent/payments.md), mounted by
 * `src/pages/checkout/index.astro` as `client:only="react"`. Drives one `CheckoutSession`:
 *
 *   1. how to pay: the ways to pay this price (`load()`); a radio list when there are several
 *   2. Continue / Pay: the checkout starts (`continue()`) and opens:
 *        element  the provider's form right here (Stripe Payment Element), Pay confirms it
 *        popup    the provider's popup over the page; closed → Pay opens the same one again
 *        window   the provider's page in a payment window; this page waits, then goes on
 *   3. paid → the thanks page (`successPath?checkout=…`), which confirms with the platform
 *
 * `result` is a checkout the server already started (`/checkout/?id=…`): step 2 straight away.
 * The page adds the provider's hosts to its own CSP (`allowEmbeddedCheckout`). Card details go
 * from the provider's own frame or page to the provider: never through this site.
 */
export interface EmbeddedCheckoutProps {
  price: string;
  quantity?: number;
  successPath?: string;
  cancelPath?: string;
  /** A checkout the server already started. */
  result?: CheckoutResult | null;
  /** "Pay 19.99 USD" */
  payLabel?: string;
  /** What it says, on a page in another language; none = English. */
  words?: CheckoutWords;
  /** It pays for a booking: looked at again before Stripe charges, as staff may have confirmed it without the payment. */
  booking?: boolean;
  /** The page's language, for the provider's own form; none = the browser's. */
  lang?: string;
}

const ENGLISH = {
  payNow: 'Pay now',
  ways: 'Loading the ways to pay…',
  finish: 'Finish paying in the payment window.',
  goesOn: 'This page goes on by itself once your payment is through.',
  reopen: 'Reopen the payment window',
  cancel: 'Cancel',
  failed: 'The payment did not go through. Nothing was charged. Try again.',
  closed: 'Not paid yet. Press the button to open the payment window again. Still paying there? This page goes on by itself.',
  noTrial: 'Continue without the trial',
  next: 'Continue',
  how: 'How do you want to pay?',
  choose: 'Choose how you want to pay.',
  finishing: 'Finishing in the payment window…',
  opening: 'Opening checkout…',
  cantShow: 'This payment method cannot be shown on this page. Go back and try again later.',
  formFailed: 'The payment form did not load. Reload the page to try again.',
  declined: 'The payment did not go through. Try again.',
  form: 'Loading the payment form…',
  paying: 'Paying…',
  notLoaded: NOT_LOADED,
  notOpened: 'Checkout did not open. Try again.',
  already: 'This has already been paid.',
  noNeed: 'You’re booked already. There is nothing left to pay here.',
  trialUsed: TRIAL_USED_MESSAGE,
};
export type CheckoutWords = Record<keyof typeof ENGLISH, string>;

/** A refusal: the platform's own words in English; in another language, ours for its code. */
const problemOf = (error: CheckoutError, words: CheckoutWords | undefined): string =>
  !words
    ? error.message
    : error.code === 'gateway_required'
    ? words.choose
    : error.code === ALREADY_PAID_CODE
    ? words.already
    : error.code === TRIAL_USED_CODE
    ? words.trialUsed
    : error.message === NOT_LOADED
    ? words.notLoaded
    : words.notOpened;

/** Stripe's form has no Bangla: it then follows the browser. */
const stripeLocale = (lang: string) => (lang === 'bn' ? 'auto' : lang) as StripeElementLocale;

/** The site's accent colour, so the provider's form matches (falls back to the provider's own). */
const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || undefined;

function useSession(props: EmbeddedCheckoutProps): [CheckoutSession, CheckoutState] {
  const session = useMemo(
    () =>
      new CheckoutSession(siteCheckoutTransport, {
        price: props.price,
        quantity: props.quantity ?? 1,
        successPath: props.successPath ?? '/thanks/',
        cancelPath: props.cancelPath ?? '/',
        result: props.result ?? null,
      }),
    [] // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [state, setState] = useState(session.getState());
  useEffect(() => {
    const stop = session.subscribe(setState);
    if (!props.result) void session.load().catch(() => undefined);
    return () => {
      stop();
      session.cancel();
    };
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps
  return [session, state];
}

export default function EmbeddedCheckout(props: EmbeddedCheckoutProps) {
  const words = props.words ?? ENGLISH;
  const payLabel = props.payLabel ?? words.payNow;
  const [session, state] = useSession(props);
  const step = state.result?.embedded ?? null;
  const go = () => void session.continue().catch(() => undefined);

  if (state.status === 'loading' || (state.status === 'idle' && !step)) {
    return (
      <p className="form-status" role="status">
        {words.ways}
      </p>
    );
  }
  if (step?.kind === 'element') return <ElementForm step={step} payLabel={payLabel} words={words} lang={props.lang} bookingCheckout={props.booking ? props.result?.id : undefined} />;
  if (state.status === 'redirecting' && step?.kind === 'window') {
    return (
      <div className="embedded-checkout" aria-live="polite">
        <p className="lede">{words.finish}</p>
        <p className="form-status" role="status">
          {words.goesOn}
        </p>
        <p>
          <button type="button" className="button" onClick={() => void session.open()}>
            {words.reopen}
          </button>{' '}
          <button type="button" className="button button-secondary" onClick={() => session.cancel()}>
            {words.cancel}
          </button>
        </p>
      </div>
    );
  }

  const choosing = !step && state.gateways.length > 1;
  const pending = state.status === 'submitting' || state.status === 'redirecting';
  const message = state.error ? problemOf(state.error, props.words) : state.closed === 'failed' ? words.failed : state.closed ? words.closed : null;
  const tone = state.error && !state.trialUsed ? 'error' : undefined;
  const label = state.trialUsed && !step ? words.noTrial : choosing || !step ? words.next : payLabel;
  return (
    <div className="embedded-checkout">
      {choosing && (
        <fieldset className="checkout-ways">
          <legend>{words.how}</legend>
          {state.gateways.map(g => (
            <label className="checkout-way" key={g.slug}>
              <input type="radio" name="gateway" value={g.slug} checked={state.selectedGateway === g.slug} onChange={() => session.selectGateway(g.slug)} />
              <span>{g.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      <button
        type="button"
        className="button"
        onClick={go}
        disabled={pending || (choosing && !state.selectedGateway)}
        aria-busy={pending || undefined}
      >
        {pending && <span className="spinner" aria-hidden="true" />}
        {pending ? (step?.kind === 'popup' ? words.finishing : words.opening) : label}
      </button>
      <p className="form-status" data-tone={tone} role="status" aria-live="polite">
        {message ?? ''}
      </p>
    </div>
  );
}

/** The booking this checkout is for is confirmed without it. No answer in time: the payment goes on, and is owed back if it wasn't needed. */
async function isSettled(id: string): Promise<boolean> {
  const answer = await siteFetch(`/site-api/checkout/${encodeURIComponent(id)}`, {headers: {accept: 'application/json'}, signal: AbortSignal.timeout(4000)})
    .then(res => (res.ok ? (res.json() as Promise<{settled?: boolean}>) : null))
    .catch(() => null);
  return answer?.settled === true;
}

/** `bookingCheckout`: the checkout that pays for a booking, looked at again when Pay is pressed. */
function ElementForm({step, payLabel, words, lang, bookingCheckout}: {step: Extract<PaymentStep, {kind: 'element'}>; payLabel: string; words: CheckoutWords; lang?: string; bookingCheckout?: string}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const stripeRef = useRef<{stripe: Stripe; elements: StripeElements} | null>(null);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (step.gateway !== 'stripe') {
      setError(words.cantShow);
      return;
    }
    loadStripe(step.publishableKey, {...(step.gatewayAccountId ? {stripeAccount: step.gatewayAccountId} : {}), ...(lang ? {locale: stripeLocale(lang)} : {})})
      .then(stripe => {
        if (cancelled || !stripe || !mountRef.current) return;
        const color = accent();
        const elements = stripe.elements({clientSecret: step.clientSecret, appearance: color ? {variables: {colorPrimary: color}} : undefined});
        const payment = elements.create('payment');
        payment.on('ready', () => setReady(true));
        payment.mount(mountRef.current);
        stripeRef.current = {stripe, elements};
      })
      .catch(() => setError(words.formFailed));
    return () => {
      cancelled = true;
    };
  }, [step.gateway, step.clientSecret, step.publishableKey, step.gatewayAccountId, lang]);

  async function pay() {
    if (pending || !ready || !stripeRef.current) return;
    setError(null);
    setPending(true);
    try {
      const {stripe, elements} = stripeRef.current;
      if (bookingCheckout) {
        // The form first (a wallet opens on the press itself), then anything that waits.
        const {error: wrong} = await elements.submit();
        const settled = !wrong && (await isSettled(bookingCheckout));
        if (wrong || settled) {
          setError(settled ? words.noNeed : (wrong?.message ?? words.declined));
          setPending(false);
          return;
        }
      }
      const confirm = step.clientSecret.startsWith('seti_') ? stripe.confirmSetup.bind(stripe) : stripe.confirmPayment.bind(stripe);
      // Success leaves the page for `returnUrl`; only a problem comes back here.
      const result = await confirm({elements, confirmParams: {return_url: step.returnUrl}});
      setError(result.error?.message ?? words.declined);
    } catch {
      setError(words.declined);
    }
    setPending(false);
  }

  return (
    <div className="embedded-checkout">
      <div ref={mountRef} className="embedded-checkout-form" />
      {!ready && !error && (
        <p className="form-status" role="status">
          {words.form}
        </p>
      )}
      <button type="button" className="button" onClick={pay} disabled={!ready || pending} aria-busy={pending || undefined}>
        {pending && <span className="spinner" aria-hidden="true" />}
        {pending ? words.paying : payLabel}
      </button>
      <p className="form-status" data-tone={error ? 'error' : undefined} role="status" aria-live="polite">
        {error ?? ''}
      </p>
    </div>
  );
}
