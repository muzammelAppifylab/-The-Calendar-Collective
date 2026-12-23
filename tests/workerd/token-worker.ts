import {type Context, Hono} from 'hono';

import {bearerOf, deviceIdHash, deviceIdOf, isTokenClient} from '../../src/platform/auth/bearer';
import {signAccessToken, verifyAccessToken} from '../../src/platform/auth/jwt';
import type {Env} from '../../src/platform/auth/kit';
import {type NewRefreshRow, type RefreshRow, type RefreshStore, issueFamily, revokeByToken, rotate} from '../../src/platform/auth/refresh';
import {asTokenClient} from '../../src/platform/auth/token-client';

/**
 * The phone app's token sign-in, run in the REAL Workers runtime (workerd, through Miniflare) by
 * `tests/workerd-token.test.ts`: the parts that depend on the runtime (WebCrypto, Response and
 * Headers, Hono's answer rewriting). The database parts run in Node with Postgres
 * (`tests/integration/app-token.test.ts`).
 */
const SECRET = 'workerd-test-secret-0123456789-abcdefghijklmnop';

type Row = RefreshRow & {tokenHash: string; deviceIdHash: string | null; rotatedFromId: bigint | null};
const rows: Row[] = [];
let nextId = 1n;
const store: RefreshStore = {
  async findByHash(tokenHash) {
    return rows.find(row => row.tokenHash === tokenHash) ?? null;
  },
  async findSuccessor(familyId, id) {
    return rows.find(row => row.familyId === familyId && row.rotatedFromId === id) ?? null;
  },
  async markUsed(id, at) {
    const row = rows.find(one => one.id === id);
    if (!row || row.usedAt || row.revokedAt) return false;
    row.usedAt = at;
    return true;
  },
  async insert(row: NewRefreshRow) {
    rows.push({...row, id: nextId++, usedAt: null, revokedAt: null});
  },
  async familyRevoked(familyId) {
    return rows.some(row => row.familyId === familyId && row.revokedAt);
  },
  async revokeFamily(familyId, at) {
    for (const row of rows) if (row.familyId === familyId && !row.revokedAt) row.revokedAt = at;
  },
  async revokeAllForUser(userId, at) {
    for (const row of rows) if (row.userId === userId && !row.revokedAt) row.revokedAt = at;
  },
};

/** Stands in for `startSession` on a token route: a family bound to the install, tokens left for the wrapper. */
async function fakeSignIn(c: Context<Env>) {
  const client = c.get('tokenClient')!;
  const family = await issueFamily(store, 7, {userAgent: 'workerd', ipHash: null, deviceIdHash: client.deviceIdHash});
  client.issued = {
    accessToken: await signAccessToken(SECRET, {userId: 7, familyId: family.familyId, sessionVersion: 1}),
    refreshToken: family.token,
    refreshExpiresAt: family.expiresAt,
  };
}

const app = new Hono<Env>()
  .post('/sign-in', asTokenClient, async c => {
    await fakeSignIn(c);
    c.header('Set-Cookie', 'site_at=x; Path=/; HttpOnly', {append: true});
    c.header('Set-Cookie', 'site_device=y; Path=/; HttpOnly', {append: true});
    return c.json({ok: true, user: {id: 7, name: 'Maya'}, next: '/dashboard/'});
  })
  .post('/two-step', asTokenClient, c => c.json({ok: false, twoFactor: true, challenge: 'abc'}, 202))
  .post('/wrong', asTokenClient, c => c.json({error: 'invalid_credentials', message: 'Email or password is incorrect.'}, 401))
  .post('/owner', asTokenClient, c => {
    c.get('tokenClient')!.refused = 'owner_account';
    return c.json({ok: true}, 200);
  })
  .post('/ended', asTokenClient, c => c.json({ok: true}, 200))
  .get('/whoami', async c => {
    const token = bearerOf(c.req.raw);
    const verified = token ? await verifyAccessToken(SECRET, token) : null;
    return c.json({tokenClient: isTokenClient(c.req.raw), deviceId: deviceIdOf(c.req.raw), verified});
  })
  .post('/rotate', async c => {
    const {refreshToken} = await c.req.json<{refreshToken: string}>();
    const id = deviceIdOf(c.req.raw);
    const result = await rotate(store, refreshToken, {userAgent: null, ipHash: null, deviceIdHash: id ? await deviceIdHash(id) : null});
    return c.json(result);
  })
  .post('/revoke', async c => {
    const {refreshToken} = await c.req.json<{refreshToken: string}>();
    const id = deviceIdOf(c.req.raw)!;
    return c.json({user: await revokeByToken(store, refreshToken, new Date(), {deviceIdHash: await deviceIdHash(id)})});
  });

export default {fetch: app.fetch};
