/**
 * Which `Cross-Origin-Opener-Policy` a page gets. The platform's default (`same-origin`, src/platform/headers.ts) cuts
 * the page off from the payment window it opens at another site: the browser then calls that window closed at once, so
 * the page says "not paid" while the buyer types their card number, and the window can't close itself afterwards.
 *
 *   every page            `same-origin-allow-popups`: it keeps the windows IT opens; another site still can't hold it
 *   `…?checkout=…`        `unsafe-none`: where the provider sends the payment window back to, so `notifyPaymentOpener`
 *                         (src/lib/checkout-session.ts) can tell the page that opened it, and close
 *
 * Prerendered pages get the first from `public/_headers`: keep the two in step. (After client navigation the FIRST
 * page's header still counts, so every page needs it, not only the ones that sell.)
 */
export function openerPolicy({pathname, searchParams}: URL): 'same-origin-allow-popups' | 'unsafe-none' {
  if (!searchParams.has('checkout')) return 'same-origin-allow-popups';
  // Nobody comes back from paying to these.
  return /^\/(dashboard|account|portal|site-api)(\/|$)/.test(pathname) ? 'same-origin-allow-popups' : 'unsafe-none';
}
