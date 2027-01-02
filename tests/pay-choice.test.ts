import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {createMemoryHistory, createRouter, RouterProvider} from '@tanstack/react-router';
import {createElement} from 'react';
import {renderToString} from 'react-dom/server';
import {afterEach, describe, expect, it, vi} from 'vitest';

import type {Extra} from '../src/lib/extras';
import type {PaymentsSettings, ProviderName} from '../src/lib/provider-payments';
import type {Abilities} from '../src/lib/types';
import {routeTree} from '../src/portal/routes';

/**
 * No Payments screen: the built-in payments are managed where the site is managed. The choice the store asks of an app
 * that sells (STORE-LISTING.md "Payments: the owner picks the provider") is a tool in Extra tools; on, it is a tab.
 */

const own = (provider: ProviderName, name: string, set = false) => ({
  provider,
  name,
  ready: set,
  mode: set ? ('test' as const) : null,
  secrets: [{name: `${provider.toUpperCase()}_SECRET_KEY`, set}],
  keyLooksWrong: false,
  modesDiffer: false,
  liveInPreview: false,
  webhookUrl: `https://site.example/site-api/payment-webhooks/${provider}`,
});
const PAYMENTS: PaymentsSettings = {provider: 'platform', providers: [own('ezypay', 'Ezypay'), own('stripe', 'Stripe'), own('paypal', 'PayPal')], prices: [], canManage: true};
const ADMIN: Partial<Abilities> = {manageBookingSettings: true, seeSetup: true, managePayments: true, seePayments: true};

type Catalogue = {ready: boolean; mode: 'test' | 'live' | null};
type Opened = {on?: Extra[]; payments?: PaymentsSettings; abilities?: Partial<Abilities>; owner?: boolean; catalogue?: Catalogue};
/** The one closed line, and what shows without opening it. */
const parts = (html: string) => {
  const [before = '', rest = ''] = html.split('<details class="form-group"');
  return {before, tag: rest.slice(0, rest.indexOf('>')), summary: rest.slice(0, rest.indexOf('</summary>')), inside: rest.slice(rest.indexOf('</summary>'), rest.indexOf('</details>'))};
};

async function open(path: string, {on = ['ownpay'], payments = PAYMENTS, abilities = ADMIN, owner = false, catalogue = {ready: false, mode: null}}: Opened = {}) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', {status: 500})));
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, staleTime: Infinity}}});
  queryClient.setQueryData(['me'], {viewer: {state: 'user', id: 1, name: 'Ada', platformOwner: owner}, roles: ['admin'], abilities});
  queryClient.setQueryData(['booking-settings', 'extras'], {on});
  queryClient.setQueryData(['payments'], payments);
  queryClient.setQueryData(['prices'], {prices: [], ...catalogue});
  const router = createRouter({routeTree, basepath: '/dashboard', history: createMemoryHistory({initialEntries: [`/dashboard${path}`]}), context: {queryClient}});
  await router.load();
  const away = (router as unknown as {_serverResult?: {redirect?: Response}})._serverResult?.redirect;
  if (away) return {at: String(away.headers.get('Location')).replace('/dashboard', ''), html: ''};
  vi.stubGlobal('document', {title: 'Dashboard · Site', documentElement: {dataset: {}}});
  const html = renderToString(createElement(QueryClientProvider, {client: queryClient}, createElement(RouterProvider, {router} as never)));
  // A second router in the same test must see no browser again.
  vi.unstubAllGlobals();
  return {at: path, html: html.replace(/<!-- -->/g, '')};
}

afterEach(() => vi.unstubAllGlobals());

describe('how the site is paid', () => {
  it('off, as it starts: nothing about payments in Settings, for the owner or an admin', async () => {
    for (const owner of [true, false]) {
      const {html} = await open('/settings?tab=payments', {on: [], owner});
      for (const text of ['How you get paid', 'Clients pay with', 'type="radio" name="payment-provider"', '>Payments<']) expect(html, text).not.toContain(text);
      expect(html).toContain('Extra tools');
    }
  });

  it('Extra tools has it, and names all three for whoever looks for the choice', async () => {
    const {html} = await open('/settings?tab=tools', {on: []});
    expect(html).toContain('Your own payment account');
    expect(html).toContain('your own Ezypay, Stripe or PayPal keys');
  });

  it('the old Payments address leads to the tab, or to where it is turned on', async () => {
    expect((await open('/payments')).at).toBe('/settings?tab=payments');
    expect((await open('/payments', {on: []})).at).toBe('/settings?tab=tools');
  });

  it('Settings has no Payments screen, only a tab with every choice the store asks for', async () => {
    const {html} = await open('/settings?tab=payments');
    expect(html).not.toContain('href="/dashboard/payments');
    expect(html).toContain('How you get paid');
    for (const name of ['Built-in payments', 'Ezypay', 'Stripe', 'PayPal']) expect(html, name).toContain(name);
    // Nothing to set up for the built-in ones: no keys, no webhook, no price list.
    for (const text of ['SECRET_KEY', 'Webhook address', 'New price']) expect(html, text).not.toContain(text);
  });

  it('on, with the built-in payments: says how clients pay, then the choice, with nothing to save yet', async () => {
    const {html} = await open('/settings?tab=payments', {owner: true, catalogue: {ready: true, mode: 'test'}});
    for (const text of ['Clients pay with the built-in payments.', 'Nothing to set up here.', 'only test cards work', 'what you connected there does not show here']) expect(html, text).toContain(text);
    expect(html.match(/type="radio"/g)).toHaveLength(4);
    expect(html).not.toContain('<details class="form-group"');
    expect(html).not.toContain('Save');
  });

  it('says whether the built-in payments can take a payment, to the owner and to an admin', async () => {
    const line = async (owner: boolean, catalogue: Catalogue) => (await open('/settings?tab=payments', {owner, catalogue})).html;
    expect(await line(true, {ready: false, mode: null})).toContain('No payment company is connected yet, so clients can’t pay online.');
    expect(await line(true, {ready: true, mode: 'live'})).toContain('They are ready.');
    const admin = await line(false, {ready: true, mode: 'live'});
    expect(admin).toContain('The site owner looks after prices, payments and refunds');
    expect(admin).toContain('Only the site owner can add or change a price.');
  });

  it('a picked account that lost a key says so at once, and its keys are open', async () => {
    const lost = {...own('stripe', 'Stripe'), secrets: [{name: 'STRIPE_SECRET_KEY', set: false}, {name: 'STRIPE_WEBHOOK_SECRET', set: true}]};
    const providers = [own('ezypay', 'Ezypay'), lost, own('paypal', 'PayPal')];
    const {before, tag, inside} = parts((await open('/settings?tab=payments', {payments: {...PAYMENTS, provider: 'stripe', providers}})).html);
    expect(before).toContain('Clients can’t pay online right now');
    expect(before).toContain('1 of 2 keys added.');
    expect(tag).toContain('open');
    expect(inside).toContain('STRIPE_SECRET_KEY');
    // Only the webhook's key is missing: payments start, but may not reach their booking.
    const deaf = {...lost, mode: 'test' as const, secrets: [{name: 'STRIPE_SECRET_KEY', set: true}, {name: 'STRIPE_WEBHOOK_SECRET', set: false}]};
    const half = parts((await open('/settings?tab=payments', {payments: {...PAYMENTS, provider: 'stripe', providers: [providers[0]!, deaf, providers[2]!]}})).html);
    expect(half.before).toContain('Stripe is missing a key');
    expect(half.before).not.toContain('can’t pay online');
  });

  it('somebody who may only look can’t choose or add a price', async () => {
    const providers = [own('ezypay', 'Ezypay'), own('stripe', 'Stripe', true), own('paypal', 'PayPal')];
    const {html} = await open('/settings?tab=payments', {payments: {...PAYMENTS, provider: 'stripe', providers, canManage: false}, abilities: {seePayments: true}});
    expect(html.match(/<input[^>]*type="radio"[^>]*>/g)!.every(input => input.includes('disabled'))).toBe(true);
    expect(html).not.toContain('New price');
  });

  it('the old link to that part of Settings opens its tab', async () => {
    expect((await open('/settings#get-paid')).at).toBe('/settings?tab=payments');
  });

  it('the owner’s own provider shows its keys, its webhook address and its prices', async () => {
    const {html} = await open('/settings?tab=payments', {payments: {...PAYMENTS, provider: 'stripe', providers: [own('ezypay', 'Ezypay'), own('stripe', 'Stripe', true), own('paypal', 'PayPal')]}});
    for (const text of ['Clients pay with your own Stripe account.', 'STRIPE_SECRET_KEY', 'payment-webhooks/stripe', 'Stripe prices', 'New price']) expect(html, text).toContain(text);
    expect(html).not.toContain('EZYPAY_SECRET_KEY');
    // Working: the prices show, the keys stay behind the closed line.
    expect(parts(html).before).toContain('Stripe prices');
    expect(parts(html).before).not.toContain('STRIPE_SECRET_KEY');
    expect(parts(html).tag).not.toContain('open');
  });

  it('somebody who may not see payments has no such tab; somebody with only that has it', async () => {
    expect((await open('/settings?tab=payments', {abilities: {seeSetup: true}})).html).not.toContain('How you get paid');
    const {html} = await open('/settings', {abilities: {seePayments: true}});
    expect(html).toContain('How you get paid');
    expect(html).not.toContain('Nothing here for your role');
  });

  it('packages, coupons and links have a screen only while one is on', async () => {
    expect((await open('/settings', {on: ['coupons']})).html).toContain('href="/dashboard/payments');
    expect((await open('/payments', {on: ['coupons']})).at).toBe('/payments?tab=coupons');
    expect((await open('/payments', {on: ['coupons', 'packages']})).at).toBe('/payments?tab=packages');
  });
});
