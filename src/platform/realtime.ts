import {PLATFORM_HEADERS, platformOrigin, SiteKeyMissing} from './api';
import {config} from './config';

/**
 * Realtime, the SERVER's half (`docs/agent/realtime.md`): live updates pushed to the browsers of
 * people on this site, with no polling. Server code only: every call carries the Site Key, which
 * never reaches the browser. The browser's half is `./realtime-client.ts`.
 *
 *   publish()           send an event to everyone subscribed to one or more channels
 *   publishBatch()      several events at once (up to 100 deliveries)
 *   connectionToken()   AFTER your own check: a token saying which channels this person may join
 *   channelToken()      the same for exactly one channel
 *   channelState()      is anyone on a channel, and how many
 *   presenceMembers()   who is on a presence channel
 *
 * Channels: a plain name (`news`, `scores.42`) is PUBLIC: anyone on the site can listen. A
 * `private-…` channel needs a token that grants it, and a `presence-…` channel also lists who is on
 * it (`sub` and `info`). The app decides who may join what; the platform signs a token that says
 * exactly that ("you authorise, the platform mints").
 *
 * Every function resolves to `{ok: true, test, …}` or `{ok: false, problem, code, status, message}`;
 * it never throws into a page (except SiteKeyMissing: no Site Key on this machine, outside local
 * development). In local development nothing is sent and the answer has `test: true`.
 */

export type Json = null | boolean | number | string | Json[] | {[key: string]: Json};

export interface RealtimeEvent {
  /** One name or up to 100. */
  channels: string | string[];
  /** Your event's name: letters, digits, `_ - . :`, up to 100. Not `client-…`, `phx_…` or `presence_…`. */
  event: string;
  /** Any JSON, 10 KB at most. Send ids and small fields; the browser fetches the rest if it needs it. */
  data?: Json;
  /** The `socketId` of the browser that caused it, so it doesn't get its own event back. */
  excludeSocketId?: string;
}

/**
 * Why a call was not accepted. What to do with each: `docs/agent/realtime.md` "Problems to handle".
 *
 *   not_enabled    the owner hasn't turned Realtime on for this site (Plugins → Realtime)
 *   limit_reached  this month's messages are used up: nothing was sent until the month starts again
 *                  or the owner adds a bigger pack (publish only)
 *   invalid        a channel or event name, a size, a missing `sub`: fix the call
 *   rate_limited   too many calls: slow down (`retryAfter` seconds)
 *   try_later      the platform is busy or not answering: try again later
 */
export type RealtimeProblem = 'not_enabled' | 'limit_reached' | 'invalid' | 'rate_limited' | 'try_later';

export interface RealtimeFailure {
  ok: false;
  problem: RealtimeProblem;
  /** The platform's code (`E_REALTIME_…`), for a log line. Branch on `problem`. */
  code: string;
  /** 0: the platform did not answer, or the call was refused here before any request. */
  status: number;
  /** For the owner or a log, never for a visitor. */
  message: string;
  retryAfter?: number;
}

export type RealtimeResult<T> = ({ok: true; test: boolean} & T) | RealtimeFailure;

export interface TokenGrant {
  /** The person's id in YOUR app. Required for presence channels. */
  sub?: string;
  /** What other people on a presence channel see about them (a name, an avatar URL). 1 KB at most. */
  info?: Json;
  /** Seconds, 60 to 86,400 (default 3,600). */
  ttlSeconds?: number;
}

export interface RealtimeToken {
  token: string;
  expiresAt: string;
}

export const MAX_CHANNELS = 100;
export const MAX_DATA_BYTES = 10 * 1024;

const CHANNEL = /^[A-Za-z0-9_\-=@,.;:]{1,164}$/;
const PATTERN = /^[A-Za-z0-9_\-=@,.;:]{1,164}\*?$/;
const EVENT = /^(?!phx_|chan_|presence_|client-)[A-Za-z0-9_\-.:]{1,100}$/;
const TIMEOUT_MS = 8000;

const PROBLEMS: Record<string, RealtimeProblem> = {
  E_REALTIME_NOT_ENABLED: 'not_enabled',
  E_REALTIME_LIMIT_REACHED: 'limit_reached',
  E_REALTIME_REFUSED: 'invalid',
  E_VALIDATION_ERROR: 'invalid',
  E_REALTIME_RATE_LIMITED: 'rate_limited',
  E_TOO_MANY_REQUESTS: 'rate_limited',
  E_REALTIME_UNAVAILABLE: 'try_later',
};

const invalid = (message: string): RealtimeFailure => ({
  ok: false,
  problem: 'invalid',
  code: 'E_REALTIME_INVALID',
  status: 0,
  message,
});

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value ?? null)).length;
const list = (v: string | string[]) => (Array.isArray(v) ? v : [v]).map(c => String(c).trim());

async function call<T>(
  requestUrl: string | URL,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown
): Promise<RealtimeResult<T>> {
  const key = config.siteKey;
  if (!key) throw new SiteKeyMissing();
  let res: Response;
  try {
    res = await fetch(`${platformOrigin(requestUrl)}/api/site/v1/realtime${path}`, {
      method,
      headers: {
        ...PLATFORM_HEADERS,
        authorization: `Bearer ${key}`,
        ...(method === 'POST' ? {'content-type': 'application/json'} : {}),
      },
      ...(method === 'POST' ? {body: JSON.stringify(body)} : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return {ok: false, problem: 'try_later', code: 'E_PLATFORM_UNREACHABLE', status: 0, message: 'Realtime did not answer.'};
  }
  const answer = (await res.json().catch(() => null)) as
    | {data?: T; errors?: Array<{code?: string; message?: string}>}
    | null;
  if (res.ok && answer?.data) return {...answer.data, ok: true, test: false};
  const error = answer?.errors?.[0];
  const code = error?.code ?? `HTTP_${res.status}`;
  const wait = Number(res.headers.get('retry-after'));
  return {
    ok: false,
    problem: PROBLEMS[code] ?? (res.status === 422 || res.status === 400 ? 'invalid' : res.status === 429 ? 'rate_limited' : 'try_later'),
    code,
    status: res.status,
    message: error?.message ?? 'Realtime refused the call.',
    ...(Number.isFinite(wait) && wait > 0 ? {retryAfter: Math.ceil(wait)} : {}),
  };
}

function checkEvent(e: RealtimeEvent): RealtimeFailure | {channels: string[]} {
  const channels = list(e.channels);
  if (!channels.length || channels.length > MAX_CHANNELS) return invalid(`1 to ${MAX_CHANNELS} channels.`);
  const bad = channels.find(c => !CHANNEL.test(c));
  if (bad !== undefined) return invalid(`Not a channel name: "${bad}". Letters, digits and _ - = @ , . ; : only.`);
  if (!EVENT.test(e.event ?? '')) return invalid(`Not an event name: "${e.event}".`);
  if (bytes(e.data) > MAX_DATA_BYTES) return invalid('data is over 10 KB. Send ids and let the browser fetch the rest.');
  return {channels};
}

function printLocal(events: RealtimeEvent[]): void {
  for (const e of events) {
    console.log(`[realtime · local development, not sent] ${list(e.channels).join(', ')} ← ${e.event}`, e.data ?? null);
  }
}

const shape = (e: RealtimeEvent, channels: string[]) => ({
  channels,
  event: e.event,
  ...(e.data === undefined ? {} : {data: e.data}),
  ...(e.excludeSocketId ? {excludeSocketId: e.excludeSocketId} : {}),
});

/**
 * Send one event. Call it AFTER your own write is saved (the order, the message), and never make
 * the visitor's request fail because an event didn't go: the browser catches up on its next load.
 */
export async function publish(requestUrl: string | URL, event: RealtimeEvent): Promise<RealtimeResult<{ids: string[]}>> {
  const checked = checkEvent(event);
  if ('ok' in checked) return checked;
  if (config.localDev) {
    printLocal([event]);
    return {ok: true, test: true, ids: checked.channels.map(() => `test_local_${crypto.randomUUID()}`)};
  }
  return call<{ids: string[]}>(requestUrl, 'POST', '/events', shape(event, checked.channels));
}

/** Several events in one call: 100 deliveries at most (each channel of each event counts). */
export async function publishBatch(
  requestUrl: string | URL,
  events: RealtimeEvent[]
): Promise<RealtimeResult<{ids: string[]}>> {
  if (!events.length) return invalid('No events.');
  const shaped = [];
  let deliveries = 0;
  for (const e of events) {
    const checked = checkEvent(e);
    if ('ok' in checked) return checked;
    deliveries += checked.channels.length;
    shaped.push(shape(e, checked.channels));
  }
  if (deliveries > MAX_CHANNELS) return invalid(`At most ${MAX_CHANNELS} deliveries a call. Send the rest in another.`);
  if (config.localDev) {
    printLocal(events);
    return {ok: true, test: true, ids: Array.from({length: deliveries}, () => `test_local_${crypto.randomUUID()}`)};
  }
  return call<{ids: string[]}>(requestUrl, 'POST', '/batch_events', {batch: shaped});
}

function checkGrant(g: TokenGrant): RealtimeFailure | null {
  if (g.sub !== undefined && (!String(g.sub).trim() || String(g.sub).length > 200)) return invalid('sub: 1 to 200 characters.');
  if (g.info !== undefined && bytes(g.info) > 1024) return invalid('info is over 1 KB.');
  if (g.ttlSeconds !== undefined && (!Number.isInteger(g.ttlSeconds) || g.ttlSeconds < 60 || g.ttlSeconds > 86_400)) {
    return invalid('ttlSeconds: a whole number from 60 to 86,400.');
  }
  return null;
}

const localToken = (): RealtimeResult<RealtimeToken> => ({
  ok: true,
  test: true,
  token: 'local-development',
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
});

/**
 * The token for one person's connection: the channels they may join, as patterns (a trailing `*`
 * matches the rest: `private-user.17`, `presence-room.*`). Only after YOUR check of who they are and
 * what they may see (`requireUser`, their role, the record's owner). End a pattern at a dot
 * (`private-team.4.*`) so `private-team.4*` can't also match team 40.
 */
export async function connectionToken(
  requestUrl: string | URL,
  grant: TokenGrant & {channels?: string[]}
): Promise<RealtimeResult<RealtimeToken>> {
  const problem = checkGrant(grant);
  if (problem) return problem;
  const channels = (grant.channels ?? []).map(c => c.trim());
  const bad = channels.find(c => !PATTERN.test(c));
  if (bad !== undefined) return invalid(`Not a channel pattern: "${bad}".`);
  if (config.localDev) return localToken();
  return call<RealtimeToken>(requestUrl, 'POST', '/tokens', {
    kind: 'connection',
    channels,
    ...(grant.sub !== undefined ? {sub: String(grant.sub)} : {}),
    ...(grant.info !== undefined ? {info: grant.info} : {}),
    ...(grant.ttlSeconds ? {ttlSeconds: grant.ttlSeconds} : {}),
  });
}

/** The token for exactly one channel (a presence channel needs `sub`). `socketId` binds it to one connection. */
export async function channelToken(
  requestUrl: string | URL,
  grant: TokenGrant & {channel: string; socketId?: string}
): Promise<RealtimeResult<RealtimeToken>> {
  const problem = checkGrant(grant);
  if (problem) return problem;
  if (!CHANNEL.test(grant.channel ?? '')) return invalid(`Not a channel name: "${grant.channel}".`);
  if (grant.channel.startsWith('presence-') && grant.sub === undefined) return invalid('A presence channel needs sub (the user id).');
  if (config.localDev) return localToken();
  return call<RealtimeToken>(requestUrl, 'POST', '/tokens', {
    kind: 'channel',
    channel: grant.channel,
    ...(grant.sub !== undefined ? {sub: String(grant.sub)} : {}),
    ...(grant.info !== undefined ? {info: grant.info} : {}),
    ...(grant.socketId ? {socketId: grant.socketId} : {}),
    ...(grant.ttlSeconds ? {ttlSeconds: grant.ttlSeconds} : {}),
  });
}

/** Is anyone on this channel right now (`userCount` on presence channels)? */
export async function channelState(
  requestUrl: string | URL,
  channel: string
): Promise<RealtimeResult<{occupied: boolean; subscriptionCount: number; userCount: number | null}>> {
  if (!CHANNEL.test(channel)) return invalid(`Not a channel name: "${channel}".`);
  if (config.localDev) return {ok: true, test: true, occupied: false, subscriptionCount: 0, userCount: null};
  return call(requestUrl, 'GET', `/channels/${encodeURIComponent(channel)}`);
}

/** Who is on a presence channel right now: each person once, with the `info` their token carried. */
export async function presenceMembers(
  requestUrl: string | URL,
  channel: string
): Promise<RealtimeResult<{users: Array<{id: string; info: Json}>}>> {
  if (!channel.startsWith('presence-') || !CHANNEL.test(channel)) return invalid(`Not a presence channel: "${channel}".`);
  if (config.localDev) return {ok: true, test: true, users: []};
  return call(requestUrl, 'GET', `/channels/${encodeURIComponent(channel)}/users`);
}
