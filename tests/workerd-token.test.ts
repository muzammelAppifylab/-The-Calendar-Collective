import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {afterAll, beforeAll, describe, expect, it} from 'vitest';

/**
 * The phone app's token sign-in in the REAL Workers runtime (workerd through Miniflare, which
 * `@astrojs/cloudflare` installs with wrangler), bundled with esbuild: WebCrypto (HMAC JWTs,
 * SHA-256, random tokens), Headers and Response, and Hono's answer rewriting in `asTokenClient`.
 * Node can differ from Workers there (docs/agent/mobile-api.md: a password hash Node accepted,
 * Workers refused). SKIPPED only when miniflare or esbuild is missing.
 */
const here = dirname(fileURLToPath(import.meta.url));
const modules = join(here, '..', 'node_modules');
const missing = !existsSync(join(modules, 'miniflare')) || !existsSync(join(modules, 'esbuild'));

type MiniflareLike = {dispatchFetch(url: string, init?: RequestInit): Promise<Response>; dispose(): Promise<void>};
let mf: MiniflareLike | undefined;

const DEVICE = 'device-aaaaaaaaaaaaaaaa';
const call = async (path: string, init: RequestInit = {}) => {
  const res = await mf!.dispatchFetch(`https://site.example${path}`, init);
  const text = await res.text();
  return {status: res.status, json: (text ? JSON.parse(text) : {}) as Record<string, unknown>, headers: res.headers};
};
const post = (path: string, body: unknown = {}, headers: Record<string, string> = {'x-device-id': DEVICE}) =>
  call(path, {method: 'POST', headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)});

describe.skipIf(missing)('phone app tokens in the Workers runtime (workerd)', () => {
  beforeAll(async () => {
    const require = createRequire(join(modules, 'noop.js'));
    const {Miniflare} = (await import(pathToFileURL(require.resolve('miniflare')).href)) as {
      Miniflare: new (options: Record<string, unknown>) => MiniflareLike;
    };
    const esbuild = (await import(pathToFileURL(require.resolve('esbuild')).href)) as {
      build(options: Record<string, unknown>): Promise<{outputFiles: {text: string}[]}>;
    };
    const bundled = await esbuild.build({
      entryPoints: [join(here, 'workerd', 'token-worker.ts')],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      write: false,
    });
    mf = new Miniflare({
      cf: false,
      workers: [
        {
          config: {
            name: 'site',
            compatibilityDate: '2026-07-01',
            compatibilityFlags: ['nodejs_compat'],
            manifest: {mainModule: 'index.js', modules: {'index.js': {type: 'esm', contents: bundled.outputFiles[0]!.text}}},
          },
        },
      ],
    });
  }, 60_000);
  afterAll(async () => {
    await mf?.dispose();
  });

  it('a sign-in answers tokens, keeps its own fields, drops `next` and every cookie', async () => {
    const res = await post('/sign-in');
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ok: true, user: {id: 7}, tokenType: 'Bearer', expiresIn: 600});
    expect(res.json.next).toBeUndefined();
    expect(res.json.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(res.headers.get('cache-control')).toBe('no-store');

    const who = await call('/whoami', {headers: {authorization: `Bearer ${res.json.accessToken as string}`, 'x-device-id': DEVICE}});
    expect(who.json).toMatchObject({tokenClient: true, deviceId: DEVICE, verified: {ok: true, claims: {sub: '7', typ: 'access'}}});
  });

  it('leaves a two-step challenge and a refusal as they are, and never hands the owner a token', async () => {
    expect((await post('/two-step')).json).toEqual({ok: false, twoFactor: true, challenge: 'abc'});
    expect((await post('/wrong')).status).toBe(401);
    const owner = await post('/owner');
    expect(owner.status).toBe(403);
    expect(owner.json.error).toBe('owner_account');
    const ended = await post('/ended');
    expect(ended.status).toBe(401);
    expect(ended.json.error).toBe('signed_out');
    const noDevice = await post('/sign-in', {}, {'x-device-id': 'short'});
    expect(noDevice.status).toBe(400);
    expect(noDevice.json.error).toBe('device_required');
  });

  it('rotates a refresh token only for its own install, and revokes from that install only', async () => {
    const {json} = await post('/sign-in');
    const first = json.refreshToken as string;
    const thief = await post('/rotate', {refreshToken: first}, {'x-device-id': 'device-bbbbbbbbbbbbbbbb'});
    expect(thief.json.kind).toBe('reuse');
    // The copy ended the family: the owner of the install signs in again.
    expect((await post('/rotate', {refreshToken: first})).json.kind).toBe('invalid');

    const again = (await post('/sign-in')).json.refreshToken as string;
    const rotated = await post('/rotate', {refreshToken: again});
    expect(rotated.json.kind).toBe('ok');
    // A browser (no install id) can't use it either.
    expect((await post('/rotate', {refreshToken: rotated.json.token}, {})).json.kind).toBe('reuse');

    const third = (await post('/sign-in')).json.refreshToken as string;
    expect((await post('/revoke', {refreshToken: third}, {'x-device-id': 'device-bbbbbbbbbbbbbbbb'})).json.user).toBeNull();
    expect((await post('/revoke', {refreshToken: third})).json.user).toBe(7);
    expect((await post('/rotate', {refreshToken: third})).json.kind).toBe('invalid');
  });

  it('reads the headers the way the platform does', async () => {
    expect((await call('/whoami')).json).toMatchObject({tokenClient: false, deviceId: null, verified: null});
    expect((await call('/whoami', {headers: {authorization: 'Basic abc'}})).json.tokenClient).toBe(false);
    expect((await call('/whoami', {headers: {authorization: 'Bearer not.a.jwt'}})).json).toMatchObject({tokenClient: true, verified: {ok: false}});
  });
});
