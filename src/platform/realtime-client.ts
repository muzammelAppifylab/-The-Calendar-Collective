import {type Channel, Presence, Socket} from 'phoenix';
import {useEffect, useRef, useState} from 'react';

/**
 * Realtime, the BROWSER's half (`docs/agent/realtime.md`). No secrets here: the page connects to
 * this site's own address (`/__platform/realtime/socket`, which the platform answers) and gets its
 * token from YOUR server route (default `POST /site-api/realtime/token`), which checks who the
 * person is and asks `connectionToken()` in `./realtime.ts`.
 *
 *   useChannel(channel, event, onEvent)   React: call onEvent for each `event` on `channel`
 *   usePresence(channel)                  React: who is on a presence channel, kept up to date
 *   useRealtimeStatus()                   React: 'connecting' | 'open' | 'offline'
 *   connectRealtime(options?)             the one connection of this page (the hooks use it):
 *                                         subscribe(), presence(), socketId(), status()
 *
 * One WebSocket per page, shared by every hook; channels are joined while something listens and
 * left after. It reconnects by itself (backoff) and rejoins every channel, and asks your route for
 * a fresh token before the old one expires. Never throws into a page: a channel it may not join
 * (no token grant) reports through `onError`, and `useChannel` simply gets no events.
 *
 * An event's `data` is what the server published. Treat it as a hint ("order 42 changed"), not the
 * truth: on a reconnect, events sent while offline are gone, so re-fetch what the page shows when
 * `useRealtimeStatus()` turns back to 'open'.
 */

export interface RealtimeOptions {
  /**
   * Your server route that answers `{token}` (JSON) for the signed-in person, from
   * `connectionToken()`. Default `/site-api/realtime/token`. `null`: no token, public channels only.
   */
  tokenUrl?: string | null;
}

export type RealtimeStatus = 'connecting' | 'open' | 'offline';

export interface RealtimeMember {
  /** The `sub` their token carried. One entry per person, however many tabs. */
  id: string;
  info: unknown;
}

export interface EventMeta {
  /** The platform's id of this message. */
  id?: string;
  /** When it was published, unix ms. */
  ts?: number;
}

type Listener = (data: unknown, meta: EventMeta) => void;

const SOCKET_PATH = '/__platform/realtime/socket';
const DEFAULT_TOKEN_URL = '/site-api/realtime/token';
/** What `connectionToken()` answers in local development: nothing to connect to. */
const LOCAL_TOKEN = 'local-development';
const AUTH_PREFIX = 'base64url.bearer.phx.';

/** phoenix sends the token as standard base64; browsers refuse "/" in a subprotocol, so url-safe it. */
function urlSafeTransport(): typeof WebSocket {
  const Base = globalThis.WebSocket;
  return class extends Base {
    constructor(url: string | URL, protocols?: string | string[]) {
      const fix = (p: string) =>
        p.startsWith(AUTH_PREFIX) ? AUTH_PREFIX + p.slice(AUTH_PREFIX.length).replace(/\+/g, '-').replace(/\//g, '_') : p;
      super(url, Array.isArray(protocols) ? protocols.map(fix) : protocols === undefined ? undefined : fix(protocols));
    }
  };
}

/** A JWT's `exp` in ms, unverified (only to know when to ask for a new one). */
function expiresAt(token: string): number | null {
  try {
    const body = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof body.exp === 'number' ? body.exp * 1000 : null;
  } catch {
    return null;
  }
}

class RealtimeConnection {
  private socket: Socket | null = null;
  private token = '';
  private refreshTimer: ReturnType<typeof setTimeout> | null = null;
  private current: RealtimeStatus = 'connecting';
  private readonly statusListeners = new Set<(s: RealtimeStatus) => void>();
  private readonly channels = new Map<string, {channel: Channel; users: number}>();
  private lastSocketId: string | null = null;
  private started: Promise<void> | null = null;

  constructor(private readonly tokenUrl: string | null) {}

  status(): RealtimeStatus {
    return this.current;
  }

  /** This connection's id once a channel is joined: pass it to your server as `excludeSocketId`. */
  socketId(): string | null {
    return this.lastSocketId;
  }

  onStatus(fn: (s: RealtimeStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  private setStatus(s: RealtimeStatus) {
    if (s === this.current) return;
    this.current = s;
    for (const fn of this.statusListeners) fn(s);
  }

  private async fetchToken(): Promise<boolean> {
    if (!this.tokenUrl) return true;
    try {
      const res = await fetch(this.tokenUrl, {method: 'POST', credentials: 'same-origin', headers: {accept: 'application/json'}});
      if (!res.ok) return false;
      const body = (await res.json()) as {token?: unknown; data?: {token?: unknown}};
      const token = typeof body.token === 'string' ? body.token : body.data?.token;
      if (typeof token !== 'string' || !token) return false;
      this.token = token;
      this.scheduleRefresh();
      return true;
    } catch {
      return false;
    }
  }

  /** At 80% of the token's life: a new one, then reconnect so every join is checked with it. */
  private scheduleRefresh() {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    const exp = expiresAt(this.token);
    if (!exp) return;
    const wait = Math.max(5_000, (exp - Date.now()) * 0.8);
    this.refreshTimer = setTimeout(async () => {
      if ((await this.fetchToken()) && this.socket) {
        const socket = this.socket;
        socket.disconnect(() => socket.connect());
      }
    }, wait);
  }

  private start(): Promise<void> {
    this.started ??= (async () => {
      if (typeof window === 'undefined') return;
      await this.fetchToken();
      if (this.token === LOCAL_TOKEN) {
        // Local development: the platform isn't here, so there is nothing to connect to.
        console.info('[realtime] local development: no live connection (events are printed by the server).');
        this.setStatus('offline');
        return;
      }
      const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
      const socket = new Socket(`${scheme}://${location.host}${SOCKET_PATH}`, {
        transport: urlSafeTransport(),
        heartbeatIntervalMs: 25_000,
        ...(this.tokenUrl ? {authToken: () => this.token} : {}),
      } as ConstructorParameters<typeof Socket>[1]);
      socket.onOpen(() => this.setStatus('open'));
      socket.onClose(() => this.setStatus(navigator.onLine === false ? 'offline' : 'connecting'));
      socket.onError(() => this.setStatus('connecting'));
      socket.connect();
      this.socket = socket;
    })();
    return this.started;
  }

  /** Join `name` while at least one caller holds it. */
  private async hold(name: string, onError?: (reason: string) => void): Promise<Channel | null> {
    await this.start();
    if (!this.socket) return null;
    const held = this.channels.get(name);
    if (held) {
      held.users += 1;
      return held.channel;
    }
    const channel = this.socket.channel(name, {});
    channel
      .join()
      .receive('ok', (reply: {socket_id?: string}) => {
        if (reply?.socket_id) this.lastSocketId = reply.socket_id;
      })
      .receive('error', (reply: {reason?: string}) => onError?.(reply?.reason ?? 'error'));
    this.channels.set(name, {channel, users: 1});
    return channel;
  }

  private release(name: string) {
    const held = this.channels.get(name);
    if (!held) return;
    held.users -= 1;
    if (held.users > 0) return;
    held.channel.leave();
    this.channels.delete(name);
  }

  /** Call `listener` for each `event` on `channel`. Returns the function that stops listening. */
  subscribe(channel: string, event: string, listener: Listener, onError?: (reason: string) => void): () => void {
    let stopped = false;
    let ref: number | null = null;
    let joined: Channel | null = null;
    this.hold(channel, onError).then(ch => {
      if (!ch) return;
      if (stopped) return this.release(channel);
      joined = ch;
      ref = ch.on(event, (payload: {data?: unknown; id?: string; ts?: number}) =>
        listener(payload?.data ?? null, {id: payload?.id, ts: payload?.ts})
      );
    });
    return () => {
      if (stopped) return;
      stopped = true;
      if (joined && ref !== null) {
        joined.off(event, ref);
        this.release(channel);
      }
    };
  }

  /** Who is on a presence channel, each change to `onChange`. Returns the function that stops it. */
  presence(channel: string, onChange: (members: RealtimeMember[]) => void, onError?: (reason: string) => void): () => void {
    let stopped = false;
    let joined = false;
    this.hold(channel, onError).then(ch => {
      if (!ch) return;
      if (stopped) return this.release(channel);
      joined = true;
      const presence = new Presence(ch);
      presence.onSync(() => {
        if (stopped) return;
        onChange(
          presence.list((id: string, {metas}: {metas: Array<{info?: unknown}>}) => ({id, info: metas[0]?.info ?? null}))
        );
      });
    });
    return () => {
      if (stopped) return;
      stopped = true;
      if (joined) this.release(channel);
    };
  }
}

let shared: RealtimeConnection | null = null;

/** The page's one connection, made on first use. Options count on the first call only. */
export function connectRealtime(options: RealtimeOptions = {}): RealtimeConnection {
  shared ??= new RealtimeConnection(options.tokenUrl === undefined ? DEFAULT_TOKEN_URL : options.tokenUrl);
  return shared;
}

/**
 * Call `onEvent` for every `event` on `channel` while the component is mounted. `onEvent` may change
 * on every render; the subscription doesn't. `channel` null: nothing (e.g. until the user is known).
 */
export function useChannel(
  channel: string | null,
  event: string,
  onEvent: Listener,
  options: RealtimeOptions & {onError?: (reason: string) => void} = {}
): void {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  const onError = useRef(options.onError);
  onError.current = options.onError;
  useEffect(() => {
    if (!channel) return;
    return connectRealtime(options).subscribe(
      channel,
      event,
      (data, meta) => handler.current(data, meta),
      reason => onError.current?.(reason)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, event]);
}

/** Who is on a presence channel, kept up to date. `[]` until joined (and if it can't be). */
export function usePresence(channel: string | null, options: RealtimeOptions = {}): RealtimeMember[] {
  const [members, setMembers] = useState<RealtimeMember[]>([]);
  useEffect(() => {
    setMembers([]);
    if (!channel) return;
    return connectRealtime(options).presence(channel, setMembers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel]);
  return members;
}

/** 'open' while connected. When it turns back to 'open', re-fetch what the page shows. */
export function useRealtimeStatus(options: RealtimeOptions = {}): RealtimeStatus {
  const connection = connectRealtime(options);
  const [status, setStatus] = useState<RealtimeStatus>(connection.status());
  useEffect(() => connection.onStatus(setStatus), [connection]);
  return status;
}
