import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {createMemoryHistory, createRouter, RouterProvider} from '@tanstack/react-router';
import {createElement, type ReactElement} from 'react';
import {renderToString} from 'react-dom/server';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import type {Abilities} from '../src/lib/types';
import {ApiError} from '../src/portal/api';
import {extrasQuery} from '../src/portal/queries';
import {routeTree} from '../src/portal/routes';
import {MoreTools} from '../src/portal/screens/more-tools';
import {ErrorNote, ToastProvider} from '../src/portal/ui';

/** What the dashboard shows when a read failed: the message with a way to ask again, and never an endless "Loading…". */

const client = () => new QueryClient({defaultOptions: {queries: {retry: false, staleTime: Infinity}}});
const draw = (queryClient: QueryClient, element: ReactElement) => renderToString(createElement(QueryClientProvider, {client: queryClient}, element)).replace(/<!-- -->/g, '');

async function failed(error: Error, queryKey: readonly unknown[] = ['something']) {
  const queryClient = client();
  await queryClient.fetchQuery({queryKey, queryFn: () => Promise.reject(error)}).catch(() => undefined);
  return queryClient;
}

beforeEach(() => void vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', {status: 500}))));
afterEach(() => vi.unstubAllGlobals());

describe('a read that failed', () => {
  it.each([
    ['the server had trouble', new ApiError('Something went wrong. Try again.', 500), true],
    ['too many requests', new ApiError('Wait a moment.', 429), true],
    ['no answer at all', new TypeError('Failed to fetch'), true],
    ['not allowed', new ApiError('Your role can’t do this.', 403), false],
    ['not there', new ApiError('Not found.', 404), false],
  ])('%s: "Try again" only when that can help', async (_name, error, offered) => {
    const html = draw(await failed(error), createElement(ErrorNote, {error}));
    expect(html).toContain(error.message);
    expect(html.includes('<button')).toBe(offered);
  });

  it('an action that failed has its own button, so no second one', () => {
    const error = new ApiError('Something went wrong. Try again.', 500);
    expect(draw(client(), createElement(ErrorNote, {error, title: 'Not saved'}))).not.toContain('<button');
  });

  it('Extra tools shows the error instead of asking again each time it appears', async () => {
    const error = new ApiError('Something went wrong. Try again.', 500);
    const html = draw(await failed(error, extrasQuery.queryKey), createElement(ToastProvider, null, createElement(MoreTools, {readOnly: false})));
    expect(html).toContain('Something went wrong. Try again.');
  });
});

describe('"Get started" on the overview', () => {
  async function overview(platformOwner: boolean) {
    const queryClient = client();
    const abilities: Partial<Abilities> = {manageUsers: true};
    queryClient.setQueryData(['me'], {viewer: {state: 'user', id: 1, name: 'Ada', emailVerified: false, platformOwner}, roles: ['admin'], abilities});
    queryClient.setQueryData(['account', 'two-factor'], {enabled: false});
    const router = createRouter({routeTree, basepath: '/dashboard', history: createMemoryHistory({initialEntries: ['/dashboard/']}), context: {queryClient}});
    await router.load();
    vi.stubGlobal('document', {title: 'Dashboard · Site', documentElement: {dataset: {}}});
    return draw(queryClient, createElement(RouterProvider, {router} as never));
  }

  it.each([
    ['somebody with a password here is asked to turn on two-step sign-in', false],
    ['the owner, who signs in through the platform, is not', true],
  ])('%s', async (_name, platformOwner) => {
    const html = await overview(platformOwner);
    expect(html).toContain('Confirm your email');
    expect(html.includes('Turn on two-step sign-in')).toBe(!platformOwner);
  });
});
