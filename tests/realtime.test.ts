import {env} from 'cloudflare:workers';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {
  channelState,
  channelToken,
  connectionToken,
  presenceMembers,
  publish,
  publishBatch,
} from '../src/platform/realtime';

const KEY = 'stk_0123456789abcdef_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const URL_ = 'https://shop.example/site-api/orders';
const vars = env as Record<string, string | undefined>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete vars.SITE_KEY;
  delete vars.SITE_URL;
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', ...headers}});

const lastCall = (fetch: ReturnType<typeof vi.fn>) => fetch.mock.calls.at(-1) as unknown as [string, RequestInit];

function platform(answer: () => Response) {
  vars.SITE_KEY = KEY;
  vars.SITE_URL = 'https://shop.example';
  const fetch = vi.fn(async () => answer());
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('realtime: publish', () => {
  it('posts the event with the Site Key, on the platform origin', async () => {
    const fetch = platform(() => json(202, {data: {ids: ['m_1']}}));
    const res = await publish(URL_, {channels: 'private-user.17', event: 'order.updated', data: {id: 42}});
    expect(res).toEqual({ok: true, test: false, ids: ['m_1']});
    const [url, init] = lastCall(fetch);
    expect(url).toBe('https://shop.example/api/site/v1/realtime/events');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(init.body))).toEqual({channels: ['private-user.17'], event: 'order.updated', data: {id: 42}});
  });

  it('refuses a bad name or a big payload before any call', async () => {
    const fetch = platform(() => json(202, {data: {ids: []}}));
    for (const event of [
      {channels: 'bad channel', event: 'x'},
      {channels: [], event: 'x'},
      {channels: 'chat', event: 'client-typing'},
      {channels: 'chat', event: 'phx_join'},
      {channels: 'chat', event: 'x', data: 'a'.repeat(11 * 1024)},
    ]) {
      const res = await publish(URL_, event);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.problem).toBe('invalid');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('turns the platform answers into problems', async () => {
    const cases: Array<[Response, string]> = [
      [json(403, {errors: [{code: 'E_REALTIME_NOT_ENABLED', message: 'off'}]}), 'not_enabled'],
      [json(402, {errors: [{code: 'E_REALTIME_LIMIT_REACHED', message: 'used up'}]}), 'limit_reached'],
      [json(422, {errors: [{code: 'E_REALTIME_REFUSED', message: 'no'}]}), 'invalid'],
      [json(429, {errors: [{code: 'E_REALTIME_RATE_LIMITED', message: 'slow'}]}, {'retry-after': '3'}), 'rate_limited'],
      [json(503, {errors: [{code: 'E_REALTIME_UNAVAILABLE', message: 'later'}]}), 'try_later'],
    ];
    for (const [answer, problem] of cases) {
      platform(() => answer);
      const res = await publish(URL_, {channels: 'chat', event: 'x'});
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.problem).toBe(problem);
    }
  });

  it('never throws when the platform is down', async () => {
    vars.SITE_KEY = KEY;
    vars.SITE_URL = 'https://shop.example';
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('down'))));
    const res = await publish(URL_, {channels: 'chat', event: 'x'});
    expect(res).toMatchObject({ok: false, problem: 'try_later', status: 0});
  });

  it('a batch counts every channel of every event', async () => {
    const fetch = platform(() => json(202, {data: {ids: ['a', 'b', 'c']}}));
    const ok = await publishBatch(URL_, [
      {channels: ['a', 'b'], event: 'x'},
      {channels: 'c', event: 'y', data: 1},
    ]);
    expect(ok.ok).toBe(true);
    expect(lastCall(fetch)[0]).toBe('https://shop.example/api/site/v1/realtime/batch_events');
    const many = Array.from({length: 101}, (_, i) => `c${i}`);
    const tooMany = await publishBatch(URL_, [{channels: many.slice(0, 60), event: 'x'}, {channels: many.slice(60), event: 'y'}]);
    expect(tooMany.ok).toBe(false);
  });
});

describe('realtime: tokens and reads', () => {
  it('asks for a connection token with exactly the grant given', async () => {
    const fetch = platform(() => json(200, {data: {token: 'jwt', expiresAt: '2026-11-24T10:00:00.000Z'}}));
    const res = await connectionToken(URL_, {sub: '17', info: {name: 'Ada'}, channels: ['private-user.17', 'presence-room.*']});
    expect(res).toMatchObject({ok: true, token: 'jwt'});
    const [url, init] = lastCall(fetch);
    expect(url).toBe('https://shop.example/api/site/v1/realtime/tokens');
    expect(JSON.parse(String(init.body))).toEqual({
      kind: 'connection',
      channels: ['private-user.17', 'presence-room.*'],
      sub: '17',
      info: {name: 'Ada'},
    });
  });

  it('a presence channel token needs sub; a bad pattern is refused', async () => {
    const fetch = platform(() => json(200, {data: {token: 'jwt', expiresAt: 'x'}}));
    expect((await channelToken(URL_, {channel: 'presence-room.1'})).ok).toBe(false);
    expect((await connectionToken(URL_, {channels: ['bad pattern']})).ok).toBe(false);
    expect((await connectionToken(URL_, {ttlSeconds: 5})).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reads channel state and presence members', async () => {
    const fetch = platform(() => json(200, {data: {users: [{id: '17', info: {name: 'Ada'}}]}}));
    const members = await presenceMembers(URL_, 'presence-room.42');
    expect(members).toMatchObject({ok: true, users: [{id: '17'}]});
    expect(lastCall(fetch)[0]).toBe('https://shop.example/api/site/v1/realtime/channels/presence-room.42/users');
    expect((await presenceMembers(URL_, 'chat')).ok).toBe(false);
    platform(() => json(200, {data: {occupied: true, subscriptionCount: 3, userCount: null}}));
    expect(await channelState(URL_, 'chat')).toMatchObject({ok: true, occupied: true, subscriptionCount: 3});
  });
});

describe('realtime: local development', () => {
  it('sends nothing and answers test: true', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(await publish(URL_, {channels: 'chat', event: 'x'})).toMatchObject({ok: true, test: true});
    expect(await connectionToken(URL_, {sub: '1'})).toMatchObject({ok: true, test: true, token: 'local-development'});
    expect(fetch).not.toHaveBeenCalled();
  });
});
