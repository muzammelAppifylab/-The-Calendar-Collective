import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {createMemoryHistory, createRouter, RouterProvider} from '@tanstack/react-router';
import {createElement} from 'react';
import {renderToString} from 'react-dom/server';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {readableTags, readyText} from '../src/lib/automations';
import {ALL_NOTICES} from '../src/lib/notice-choices';
import type {Abilities} from '../src/lib/types';
import {routeTree} from '../src/portal/routes';

/** The dashboard's Emails screen, drawn once from what is in the cache: which parts and emails somebody sees, and the old addresses. */

const RULE = {id: 7, appointmentId: null, trigger: 'booked', offsetMin: 0, recipient: 'guest', addressId: null, conditions: [], answerFallback: '', ...readyText('booked', 'guest'), active: true, askAttending: false, askRating: false, position: 0, texts: {}, updatedAt: '2026-12-01T00:00:00.000Z'};

async function open(path: string, abilities: Partial<Abilities>, more: [readonly unknown[], unknown][] = []) {
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false, staleTime: Infinity}}});
  queryClient.setQueryData(['me'], {viewer: {state: 'user', id: 1, name: 'Ada'}, roles: ['admin'], abilities});
  const seeded: [readonly unknown[], unknown][] = [
    // Only who manages every service is ever sent these.
    ...(abilities.manageAppointments ? ([[['automations', 'all'], {items: [RULE]}], [['automations', 'built-in'], {services: 3, cancelled: 2, noShow: 0}]] as [readonly unknown[], unknown][]) : []),
    [['booking-settings'], {settings: {newsEnabled: false, newsText: '', texts: {}, unfinishedEnabled: true, unfinishedHours: 24}}],
    [['contacts', 'news'], {yes: 0, messages: []}],
    [['contacts', 'news', 'sent'], {pages: [{items: [], nextCursor: null}], pageParams: [undefined]}],
    [['notice-addresses'], {items: [{id: 1, label: 'Front desk', email: 'd***@example.com', confirmed: true}], max: 10}],
    [['notice-choices'], {choices: ALL_NOTICES, ratings: true, news: null}],
    ...more,
  ];
  for (const [key, data] of seeded) queryClient.setQueryData(key, data);
  const router = createRouter({routeTree, basepath: '/dashboard', history: createMemoryHistory({initialEntries: [`/dashboard${path}`]}), context: {queryClient}});
  await router.load();
  // Without a browser the router says where to go instead of going.
  const away = (router as unknown as {_serverResult?: {redirect?: Response}})._serverResult?.redirect;
  if (away) return {at: String(away.headers.get('Location')).replace('/dashboard', ''), html: ''};
  // The shell reads the tab's title.
  vi.stubGlobal('document', {title: 'Dashboard · Site', documentElement: {dataset: {}}});
  const html = renderToString(createElement(QueryClientProvider, {client: queryClient}, createElement(RouterProvider, {router} as never)));
  // The screen only: the sidebar names other screens.
  return {at: path, html: html.slice(html.indexOf('screen-emails')).replace(/<!-- -->/g, '')};
}

const ADMIN: Partial<Abilities> = {manageAppointments: true, manageBookings: true, seeBookingEmails: true, manageBookingSettings: true, seeSetup: true, manageUsers: true};

beforeEach(() => void vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', {status: 500}))));
afterEach(() => vi.unstubAllGlobals());

describe('the Emails screen', () => {
  it('the old addresses lead there', async () => {
    expect((await open('/automations', ADMIN)).at).toBe('/emails');
    expect((await open('/automations?appointment=12', ADMIN)).at).toBe('/emails?appointment=12');
    expect((await open('/contacts?tab=emails', ADMIN)).at).toBe('/emails?tab=news');
  });

  it('one list of what a booking sends, and a warning about a second email', async () => {
    const {html} = await open('/emails', ADMIN);
    for (const text of ['Booking emails', 'News', 'Team', 'Before and after', 'Changes', 'Requests', 'Payments', 'Waiting list', 'Always on', 'On for 2 of 3', 'When they don’t finish booking', readableTags(RULE.subject), 'Second email', 'New automation']) expect(html, text).toContain(text);
    // In the order they happen, also those no automation can be about.
    const order = [
      ['When it is booked', 'When a recording is ready', 'When a saved recording can be watched', 'When a client gives a low rating', 'When it is marked as a no-show', 'When a no-show was a mistake'],
      ['When a request comes in', 'When a request is still not answered', 'When a client takes back a request', 'When a request is approved', 'When a request is declined or not answered'],
      ['When a request is approved but still to be paid', 'When an approved request is still not paid', 'When an approved request is not paid in time', 'When they pay too late to be booked', 'When a refund is owed'],
      ['When they join the waiting list', 'When a time opens for them', 'When your team books the time kept for them'],
    ];
    for (const texts of order) {
      const at = texts.map(text => html.indexOf(`>${text}<`));
      expect(Math.min(...at), texts.join()).toBeGreaterThan(-1);
      expect(at, texts.join()).toEqual([...at].sort((a, b) => a - b));
    }
  });

  it('news that is off is one switch', async () => {
    const {html} = await open('/emails?tab=news', ADMIN);
    expect(html).toContain('Ask on the booking form');
    for (const text of ['Write an email', 'Automatic emails', 'Sent']) expect(html, text).not.toContain(text);
  });

  it('the team: the front desk, and what hosts get', async () => {
    const {html} = await open('/emails?tab=team', ADMIN);
    for (const text of ['Front desk', 'Low ratings', 'tab=emails']) expect(html, text).toContain(text);
  });

  it('a host sees the emails of their own services only', async () => {
    const service = {id: 12, title: 'Consultation', notifyCancelled: true, notifyNoShow: true, questions: [], managed: null};
    const {html} = await open('/emails?appointment=12', {manageOwnAppointments: true}, [
      [['automations', 12], {items: []}],
      [['appointments', 'one', 12], {appointment: service}],
    ]);
    expect(html).toContain('Always on');
    for (const text of ['role="tab"', 'Every appointment', 'don’t finish booking', readableTags(RULE.subject)]) expect(html, text).not.toContain(text);
  });

  it('who only writes to clients gets the emails that need a yes', async () => {
    const {html} = await open('/emails', {manageBookings: true, seeBookingEmails: true});
    expect(html).toContain('When they don’t finish booking');
    expect(html).toContain('News');
    for (const text of ['New email', 'Always on', 'Team']) expect(html, text).not.toContain(text);
  });
});
