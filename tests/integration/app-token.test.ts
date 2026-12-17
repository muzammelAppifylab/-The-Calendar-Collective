import {afterAll, beforeAll, beforeEach, describe, expect, it} from 'vitest';

import {hashRefreshToken, REFRESH_POLICY} from '../../src/platform/auth/refresh';
import {getDb} from '../../src/platform/db';
import {inRequestScope} from '../../src/platform/request-scope';
import {app} from '../../src/server/app';
import {
  codeFrom,
  configureEnv,
  DATABASE_URL,
  db,
  mailGateOpen,
  ORIGIN,
  OWNER_ID,
  ownerAccountId,
  ownerSignedIn,
  resetDatabase,
  signedIn,
  signUpCodeFrom,
  userId,
} from './support/harness';

/**
 * A phone app on this site's backend (src/platform/auth/token.ts, docs/agent/mobile-api.md): the
 * same accounts and checks as the browser, tokens instead of cookies, bound to one app install,
 * and never the owner.
 */
const PASSWORD = 'a long test passphrase';
const DEVICE = 'device-aaaaaaaaaaaaaaaa';
const OTHER_DEVICE = 'device-bbbbbbbbbbbbbbbb';

/** A phone: no Origin, no Sec-Fetch-Site, no cookies; its install id on every call. */
class Phone {
  accessToken = '';
  refreshToken = '';
  constructor(readonly device = DEVICE, readonly ip = '198.51.100.7') {}

  async request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers = new Headers({'cf-connecting-ip': this.ip, 'user-agent': 'Dart/3.5 (dart:io)', 'x-device-id': this.device, ...extra});
    if (this.accessToken && !('authorization' in extra)) headers.set('authorization', `Bearer ${this.accessToken}`);
    if (body !== undefined) headers.set('content-type', 'application/json');
    for (const [name, value] of Object.entries(extra)) if (value === '') headers.delete(name);
    const res = await inRequestScope(async () => {
      const pending: Promise<unknown>[] = [];
      const ctx = {waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {}, props: {}};
      const response = await app.request(`${ORIGIN}${path}`, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)}, {}, ctx as never);
      while (pending.length) await pending.shift();
      await getDb()?.$disconnect();
      return response;
    });
    const text = await res.text();
    const json = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
    if (typeof json.accessToken === 'string') this.accessToken = json.accessToken;
    if (typeof json.refreshToken === 'string') this.refreshToken = json.refreshToken;
    return {status: res.status, json, headers: res.headers};
  }

  post = (path: string, body: unknown = {}, extra?: Record<string, string>) => this.request('POST', path, body, extra);
  get = (path: string, extra?: Record<string, string>) => this.request('GET', path, undefined, extra);
  signIn = (email: string, password = PASSWORD) => this.post('/site-api/auth/token', {email, password});
  refresh = (token = this.refreshToken) => this.post('/site-api/auth/token/refresh', {refreshToken: token});
}

async function account(email: string) {
  await signedIn(app, email, PASSWORD);
  return userId(email);
}

describe.skipIf(!DATABASE_URL)('phone app sign-in with tokens (integration, real Postgres)', () => {
  beforeAll(configureEnv);
  beforeEach(resetDatabase);
  afterAll(() => db.$disconnect());

  it('signs in with the same email and password, answers tokens and sets no cookie', async () => {
    const id = await account('maya@example.com');
    const phone = new Phone();
    const res = await phone.signIn('maya@example.com');
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ok: true, tokenType: 'Bearer', expiresIn: 600, user: {id, email: 'maya@example.com'}});
    expect(res.json.next).toBeUndefined();
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(res.headers.get('cache-control')).toContain('no-store');
    // Only hashes are stored, and the sign-in is bound to this install.
    const rows = await db.refreshToken.findMany({where: {userId: id, deviceIdHash: {not: null}}, select: {tokenHash: true, deviceIdHash: true}});
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toBe(await hashRefreshToken(phone.refreshToken));
    expect(JSON.stringify(rows)).not.toContain(DEVICE);

    // The bearer token is the session on every platform helper, with no CSRF token.
    const me = await phone.get('/site-api/auth/me');
    expect(me.status).toBe(200);
    expect(me.json.user).toMatchObject({id, state: 'user', token: true});
    const patched = await phone.request('PATCH', '/site-api/auth/me', {name: 'Maya P'});
    expect(patched.status).toBe(200);
    const sessions = await phone.get('/site-api/auth/sessions');
    expect((sessions.json.sessions as {device: string; current: boolean}[]).find(s => s.current)?.device).toBe('The app');

    // The app's own routes (src/server/mobile/v1/) take the same bearer token through the whole Site API.
    const mobileMe = await phone.get('/site-api/mobile/v1/me', {'x-app-version': '1.0.0+1'});
    expect(mobileMe.status).toBe(200);
    expect(mobileMe.json).toEqual({user: {id, name: 'Maya P', email: 'maya@example.com', emailVerified: true}});
    expect(mobileMe.headers.get('x-api-version')).toBe('v1');
    expect((await new Phone().get('/site-api/mobile/v1/me')).status).toBe(401);
  });

  it('refuses what the browser refuses, in the same words', async () => {
    await account('maya@example.com');
    const phone = new Phone();
    const wrong = await phone.signIn('maya@example.com', 'not the passphrase');
    expect(wrong.status).toBe(401);
    expect(wrong.json.error).toBe('invalid_credentials');
    const unknown = await phone.signIn('nobody@example.com');
    expect(unknown.status).toBe(401);
    expect(unknown.json.message).toBe(wrong.json.message);
    await db.user.updateMany({where: {email: 'maya@example.com'}, data: {status: 'suspended'}});
    expect((await phone.signIn('maya@example.com')).json.error).toBe('account_suspended');
  });

  it('needs the install id, and a bearer token works only from its own install', async () => {
    await account('maya@example.com');
    const phone = new Phone();
    // With neither header it is a browser's request without its CSRF token.
    const none = await phone.post('/site-api/auth/token', {email: 'maya@example.com', password: PASSWORD}, {'x-device-id': ''});
    expect(none.status).toBe(403);
    const bad = await phone.post('/site-api/auth/token', {email: 'maya@example.com', password: PASSWORD}, {'x-device-id': 'short'});
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBe('device_required');
    await phone.signIn('maya@example.com');
    expect((await phone.get('/site-api/auth/me')).status).toBe(200);
    expect((await phone.get('/site-api/auth/me', {'x-device-id': OTHER_DEVICE})).status).toBe(401);
    // The binding is never skipped: the same token with no install id, or a malformed one, signs no one in.
    expect((await phone.get('/site-api/auth/me', {'x-device-id': ''})).status).toBe(401);
    expect((await phone.get('/site-api/auth/me', {'x-device-id': 'short'})).status).toBe(401);
    expect((await phone.get('/site-api/mobile/v1/me', {'x-device-id': ''})).status).toBe(401);
    expect((await phone.get('/site-api/auth/me', {authorization: 'Bearer nonsense'})).status).toBe(401);
  });

  it('rotates the refresh token; a used one coming back ends the sign-in', async () => {
    const id = await account('maya@example.com');
    const phone = new Phone();
    await phone.signIn('maya@example.com');
    const first = phone.refreshToken;
    const rotated = await phone.refresh();
    expect(rotated.status).toBe(200);
    expect(rotated.json).toMatchObject({ok: true, tokenType: 'Bearer', expiresIn: 600});
    expect(phone.refreshToken).not.toBe(first);
    expect((await phone.get('/site-api/auth/me')).status).toBe(200);

    // The phone has used its new token since: the old one coming back is no lost answer.
    expect((await phone.refresh()).status).toBe(200);
    // Inside the grace window: a race, nothing revoked.
    expect((await phone.refresh(first)).status).toBe(409);
    // After it: someone holds a copy. The whole sign-in ends.
    await db.refreshToken.updateMany({where: {userId: id, usedAt: {not: null}}, data: {usedAt: new Date(Date.now() - (REFRESH_POLICY.reuseGraceSeconds + 5) * 1000)}});
    const reused = await phone.refresh(first);
    expect(reused.status).toBe(401);
    expect(reused.json.error).toBe('signed_out');
    expect((await phone.get('/site-api/auth/me')).status).toBe(401);
    expect((await phone.refresh()).status).toBe(401);
  });

  it('an answer lost on the way: the same refresh token again gets new tokens, not a sign-out', async () => {
    const id = await account('maya@example.com');
    const phone = new Phone();
    await phone.signIn('maya@example.com');
    const first = phone.refreshToken;
    expect((await phone.refresh()).status).toBe(200);
    // The app never saved that answer: it still holds the first token, and sends it again.
    const retry = await phone.refresh(first);
    expect(retry.status).toBe(200);
    expect(phone.refreshToken).not.toBe(first);
    expect((await phone.get('/site-api/auth/me')).status).toBe(200);
    expect((await phone.refresh()).status).toBe(200);
    expect(await db.refreshToken.count({where: {userId: id, revokedAt: {not: null}}})).toBe(0);
  });

  it('changing the password from the app answers new tokens for this install, and no cookie', async () => {
    const id = await account('maya@example.com');
    const phone = new Phone();
    await phone.signIn('maya@example.com');
    const before = phone.refreshToken;
    const changed = await phone.post('/site-api/auth/change-password', {currentPassword: PASSWORD, newPassword: `${PASSWORD}-new!`});
    expect(changed.status).toBe(200);
    expect(changed.json).toMatchObject({ok: true, tokenType: 'Bearer'});
    expect(changed.headers.get('set-cookie')).toBeNull();
    expect(phone.refreshToken).not.toBe(before);
    expect((await phone.get('/site-api/auth/me')).status).toBe(200);
    expect((await phone.refresh()).status).toBe(200);
    expect(await db.refreshToken.count({where: {userId: id, revokedAt: null, deviceIdHash: null}})).toBe(0);
  });

  it('a refresh token copied to another install is refused and ends the sign-in', async () => {
    await account('maya@example.com');
    const phone = new Phone();
    await phone.signIn('maya@example.com');
    const thief = new Phone(OTHER_DEVICE);
    expect((await thief.refresh(phone.refreshToken)).status).toBe(401);
    expect((await phone.refresh()).status).toBe(401);
  });

  it('revoke signs this install out; sign out everywhere ends app sign-ins too', async () => {
    const id = await account('maya@example.com');
    const phone = new Phone();
    await phone.signIn('maya@example.com');
    // Revoking from another install does nothing, and says nothing.
    expect((await new Phone(OTHER_DEVICE).post('/site-api/auth/token/revoke', {refreshToken: phone.refreshToken})).json).toEqual({ok: true});
    expect((await phone.refresh()).status).toBe(200);
    expect((await phone.post('/site-api/auth/token/revoke', {refreshToken: phone.refreshToken})).json).toEqual({ok: true});
    expect((await phone.get('/site-api/auth/me')).status).toBe(401);
    expect((await phone.refresh()).status).toBe(401);

    const again = new Phone();
    await again.signIn('maya@example.com');
    expect((await again.post('/site-api/auth/logout-all')).status).toBe(200);
    expect((await again.refresh()).status).toBe(401);
    expect(await db.refreshToken.count({where: {userId: id, revokedAt: null}})).toBe(0);
  });

  it('signing in again on the same install ends the sign-in before', async () => {
    const id = await account('maya@example.com');
    const phone = new Phone();
    await phone.signIn('maya@example.com');
    const before = phone.refreshToken;
    await phone.signIn('maya@example.com');
    expect((await phone.refresh(before)).status).toBe(401);
    expect(await db.refreshToken.count({where: {userId: id, revokedAt: null, deviceIdHash: {not: null}}})).toBe(1);
  });

  it('signs in with an emailed code, and signs up with the sign-up code', async () => {
    const id = await account('maya@example.com');
    await mailGateOpen();
    const phone = new Phone();
    expect((await phone.post('/site-api/auth/token/code', {email: 'maya@example.com'})).status).toBe(200);
    const verified = await phone.post('/site-api/auth/token/code/verify', {email: 'maya@example.com', code: codeFrom('maya@example.com')});
    expect(verified.status).toBe(200);
    expect(verified.json.user).toMatchObject({id});
    expect((await phone.get('/site-api/auth/me')).status).toBe(200);

    const fresh = new Phone('device-cccccccccccccccc');
    const reg = await fresh.post('/site-api/auth/register', {email: 'lee@example.com', name: 'Lee', password: PASSWORD});
    expect(reg.status).toBe(202);
    expect(reg.headers.getSetCookie()).toEqual([]);
    const done = await fresh.post('/site-api/auth/token/register/verify', {email: 'lee@example.com', code: signUpCodeFrom('lee@example.com')});
    expect(done.status).toBe(201);
    expect(typeof done.json.accessToken).toBe('string');
    expect((await fresh.get('/site-api/auth/me')).json.user).toMatchObject({email: 'lee@example.com'});
  });

  it('a browser\'s cookie session is not a bearer token, and a token client is never signed in by cookies', async () => {
    await account('maya@example.com');
    const browser = await signedIn(app, 'lee@example.com', PASSWORD);
    const cookieJwt = browser.cookie('site_at')!;
    expect((await new Phone().get('/site-api/auth/me', {authorization: `Bearer ${cookieJwt}`})).status).toBe(401);
    // The browser's own cookies with a token client's header: a guest, so no CSRF is skipped for a cookie session.
    const res = await browser.request('GET', '/site-api/me', undefined, {'x-device-id': DEVICE});
    expect((res.json.viewer as {state: string}).state).toBe('guest');
    // And a cookie write without the CSRF token is still refused.
    expect((await browser.request('POST', '/site-api/auth/logout-all', {}, {'x-csrf-token': ''})).status).toBe(403);
  });

  it('never makes the owner: not by password, not with the owner\'s cookie, not by role', async () => {
    const owner = await ownerSignedIn(app, OWNER_ID);
    const ownerId = await ownerAccountId();
    // Even an owner account with a password set on it gets no token.
    const {hashPassword} = await import('../../src/platform/auth/password');
    await db.user.update({where: {id: ownerId}, data: {email: 'owner@example.com', passwordHash: await hashPassword(PASSWORD)}, select: {id: true}});
    const phone = new Phone();
    const res = await phone.signIn('owner@example.com');
    expect(res.status).toBe(403);
    expect(res.json.error).toBe('owner_account');
    expect(res.json.accessToken).toBeUndefined();
    expect(await db.refreshToken.count({where: {userId: ownerId, deviceIdHash: {not: null}, revokedAt: null}})).toBe(0);
    // The owner's own browser session as a bearer token: refused.
    expect((await new Phone().get('/site-api/auth/me', {authorization: `Bearer ${owner.cookie('site_at')!}`})).status).toBe(401);

    // A normal account somehow holding the owner role: a token never carries it.
    const id = await account('maya@example.com');
    const ownerRole = await db.role.findUniqueOrThrow({where: {slug: 'owner'}, select: {id: true}});
    await db.userRole.create({data: {userId: id, roleId: ownerRole.id}});
    const member = new Phone('device-dddddddddddddddd');
    await member.signIn('maya@example.com');
    const me = await member.get('/site-api/auth/me');
    expect(me.status).toBe(200);
    expect(me.json.roles).not.toContain('owner');
    expect(me.json.permissions).not.toContain('*');
  });
});
