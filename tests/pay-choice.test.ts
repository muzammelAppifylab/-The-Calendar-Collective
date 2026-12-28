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
 * No Payments screen: the built-in payments are managed where the site is managed. Settings keeps one closed line with
 * the choice the store asks of an app that sells (STORE-LISTING.md "Payments: the owner picks the provider").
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

async function open(path: string, {on = [], payments = PAYMENTS, abilities = ADMIN}: {on?: Extra[]; payments?: PaymentsSettings; abilities?: Partial<Abilities>} = {}) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', {status: 500})));
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, staleTime: Infinity}}});
  queryClient.setQueryData(['me'], {viewer: {state: 'user', id: 1, name: 'Ada'}, roles: ['admin'], abilities});
  queryClient.setQueryData(['booking-settings', 'extras'], {on});
  queryClient.setQueryData(['payments'], payments);
  queryClient.setQueryData(['prices'], {prices: [], ready: false, mode: null});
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
  it('the old Payments address leads to the line on Settings', async () => {
    expect((await open('/payments')).at).toBe('/settings#get-paid');
  });

  it('Settings has no Payments screen, only a closed line with every choice the store asks for', async () => {
    const {html} = await open('/settings');
    expect(html).not.toContain('href="/dashboard/payments');
    expect(html).toContain('How you get paid');
    expect(html).toMatch(/<details class="form-group">/);
    for (const name of ['Built-in payments', 'Ezypay', 'Stripe', 'PayPal']) expect(html, name).toContain(name);
    // Nothing to set up for the built-in ones: no keys, no webhook, no price list.
    for (const text of ['SECRET_KEY', 'Webhook address', 'New price']) expect(html, text).not.toContain(text);
  });

  it('a link to it opens it', async () => {
    expect((await open('/settings#get-paid')).html).toMatch(/<details class="form-group" open/);
  });

  it('the owner’s own provider shows its keys, its webhook address and its prices', async () => {
    const {html} = await open('/settings', {payments: {...PAYMENTS, provider: 'stripe', providers: [own('ezypay', 'Ezypay'), own('stripe', 'Stripe', true), own('paypal', 'PayPal')]}});
    for (const text of ['With your own Stripe account.', 'STRIPE_SECRET_KEY', 'payment-webhooks/stripe', 'Stripe prices', 'New price']) expect(html, text).toContain(text);
    expect(html).not.toContain('EZYPAY_SECRET_KEY');
  });

  it('somebody who may not see payments has no such line; somebody with only that has it', async () => {
    expect((await open('/settings', {abilities: {seeSetup: true}})).html).not.toContain('How you get paid');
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
