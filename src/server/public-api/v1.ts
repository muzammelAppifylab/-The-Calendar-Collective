import {type Context, Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';

import {config} from '../../platform/config';
import {problem} from '../../platform/guards';
import {ENDPOINTS, openApi} from './endpoints';
import {callerOf} from './keys';
import {type Answer, operations} from './operations';

/**
 * The public API, `/site-api/v1/*` (docs/PUBLIC-API.md): the addresses in `endpoints.ts`, each answered by its
 * operation. Mounted BEFORE `sameOrigin` and `csrf`: no cookie is ever read here, only `Authorization: Bearer <key>`,
 * which another website's page cannot send without a CORS preflight this site never allows.
 */

export const tooLarge = bodyLimit({maxSize: 64 * 1024, onError: c => c.json(problem('too_large', 'That request is too large.'), 413)});

/** This site's own address, for the file and the dashboard's instructions. */
export const siteOrigin = (c: Context) => new URL(config.siteUrl ?? c.req.url).origin;

const reply = (c: Context, answer: Answer) => {
  if (answer.retryAfter) c.header('Retry-After', answer.retryAfter);
  return c.json(answer.body, answer.status as 200);
};

/** The JSON a request carries; `{}` when it carries nothing, `null` when it isn't JSON. */
export async function jsonOf(c: Context): Promise<unknown> {
  const raw = await c.req.text();
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

export const publicApi = new Hono();
publicApi.use(tooLarge);

// For tools that read an API from its description. Nothing of this site is in it.
publicApi.get('/openapi.json', c => {
  c.header('Cache-Control', 'public, max-age=300');
  return c.json(openApi(siteOrigin(c)));
});

for (const e of ENDPOINTS) {
  publicApi.on(e.method.toUpperCase(), e.path, async c => {
    const caller = await callerOf(c);
    if (caller instanceof Response) return caller;
    const call = {caller, c};
    const id = c.req.param('id');
    const args: unknown[] = id === undefined ? [] : [id];
    if (e.query) args.push(c.req.query());
    if (e.body) {
      const body = await jsonOf(c);
      if (body === null) return c.json(problem('invalid_json', 'The body is not JSON.'), 400);
      args.push(body);
    }
    if (e.once) args.push(c.req.header('idempotency-key'));
    return reply(c, await operations[e.operation].run(call, ...args));
  });
}
