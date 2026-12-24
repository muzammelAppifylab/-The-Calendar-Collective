import {config} from '../platform/config';
import {addDays, isCalendarDate, isTimeZone, zonedToUtc} from './slots';

/**
 * Google Calendar for the site's hosts, with the OWNER's own key and nobody's login (docs/agent/security.md ›
 * Calling other services). The owner adds one Google "service account" key as the site secret
 * `GOOGLE_CALENDAR_KEY` (the whole JSON file); each host shares their calendar with that account's address. So
 * no host's Google token is ever asked for or stored here.
 *
 *   calendarKey()     is the key there, and the address hosts share with
 *   listEvents()      the busy times of one calendar (never a title, a guest or a description)
 *   eventGone()       was one of OUR events deleted there
 *   putEvent()        write a booking's event (made again under the same id: updated, never a second one)
 *   deleteEvent()     take it out (already gone is fine)
 *
 * `fetch` to two fixed Google origins, a timeout on every call, answers `{ok: true, data}` or
 * `{ok: false, status, code}`: never a throw, never the key, a token, a calendar's address or Google's own message
 * in an answer or a log. Server only.
 */

/** The site secret's name (the app's Secrets page). */
export const CALENDAR_SECRET = 'GOOGLE_CALENDAR_KEY';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/calendar/v3/calendars';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';

/** Reading in a job, and every write. */
export const CALENDAR_TIMEOUT_MS = 8_000;
/** The check while somebody waits for their booking. */
export const LIVE_TIMEOUT_MS = 3_000;
/** Pages of 2,500 events read at most. */
const MAX_PAGES = 4;

export type CalendarResult<T> = {ok: true; data: T} | {ok: false; status: number; code: string};
const fail = (status: number, code: string) => ({ok: false as const, status, code});

/** Tests answer Google's calls here. */
export const calendarDeps = {fetch: (url: string, init: RequestInit): Promise<Response> => fetch(url, init)};

/* --------------------------------- the key --------------------------------- */

interface Key {
  email: string;
  pem: string;
}

/** The key as pasted: the JSON file Google gives. Pure. */
export function parseKey(raw: string): Key | null {
  try {
    const v = JSON.parse(raw) as {client_email?: unknown; private_key?: unknown} | null;
    const email = v?.client_email;
    const pem = v?.private_key;
    if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.gserviceaccount\.com$/.test(email)) return null;
    if (typeof pem !== 'string' || !/-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----/.test(pem)) return null;
    return {email, pem};
  } catch {
    return null;
  }
}

function readKey(): Key | 'missing' | 'invalid' {
  const raw = config.ownerSecret(CALENDAR_SECRET);
  return raw ? (parseKey(raw) ?? 'invalid') : 'missing';
}

/** Whether calendars can be connected here, and the address hosts share theirs with (not a secret). */
export function calendarKey(): {state: 'ready'; shareWith: string} | {state: 'missing' | 'invalid'} {
  const key = readKey();
  return typeof key === 'string' ? {state: key} : {state: 'ready', shareWith: key.email};
}

/* -------------------------------- the token -------------------------------- */

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const textOf = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)));

/** The signed request Google trades for an access token (RS256, one hour). */
async function assertion(key: Key, nowSec: number): Promise<string> {
  const der = Uint8Array.from(atob(key.pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '')), ch => ch.charCodeAt(0));
  const signer = await crypto.subtle.importKey('pkcs8', der, {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['sign']);
  const body = `${textOf({alg: 'RS256', typ: 'JWT'})}.${textOf({iss: key.email, scope: SCOPE, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600})}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signer, new TextEncoder().encode(body));
  return `${body}.${base64url(new Uint8Array(signature))}`;
}

/** The site's token in this isolate's memory only, until a minute before it runs out. Never cached, stored or logged. */
let held: {pem: string; token: string; until: number} | null = null;
export const resetCalendarTokenForTests = () => void (held = null);

async function call(url: string, init: RequestInit, label: string, timeoutMs: number): Promise<CalendarResult<Record<string, unknown>>> {
  let res: Response;
  try {
    res = await calendarDeps.fetch(url, {...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs)});
  } catch {
    console.error(`[calendar] ${label}: unreachable`);
    return fail(0, 'unreachable');
  }
  if (res.status === 204) return {ok: true, data: {}};
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    // Google's short reason only (`notFound`, `accessNotConfigured`, `invalid_grant`).
    const error = body?.error as {errors?: {reason?: unknown}[]} | string | undefined;
    const reason = typeof error === 'string' ? error : error?.errors?.[0]?.reason;
    const code = (typeof reason === 'string' ? reason : 'error').slice(0, 60);
    // A calendar that isn't there or isn't shared, or an event already made or gone, is an ordinary answer.
    if (![404, 409, 410].includes(res.status)) console.error(`[calendar] ${label}: ${res.status} ${code}`);
    return fail(res.status, code);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(502, 'bad_response');
  return {ok: true, data: body};
}

async function token(timeoutMs: number): Promise<CalendarResult<string>> {
  const key = readKey();
  if (typeof key === 'string') return fail(401, `key_${key}`);
  if (held && held.pem === key.pem && held.until > Date.now()) return {ok: true, data: held.token};
  let signed: string;
  try {
    signed = await assertion(key, Math.floor(Date.now() / 1000));
  } catch {
    return fail(401, 'key_invalid');
  }
  const res = await call(
    TOKEN_URL,
    {
      method: 'POST',
      headers: {'content-type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signed}).toString(),
    },
    'token',
    timeoutMs
  );
  // Google refuses the key itself (deleted, or the account is off): the owner's to fix, not a calendar's.
  if (!res.ok) return res.status >= 400 && res.status < 500 && res.status !== 429 ? fail(401, 'key_refused') : res;
  const value = res.data.access_token;
  if (typeof value !== 'string' || !value) return fail(502, 'bad_response');
  const seconds = typeof res.data.expires_in === 'number' ? res.data.expires_in : 300;
  held = {pem: key.pem, token: value, until: Date.now() + Math.max(0, seconds - 60) * 1000};
  return {ok: true, data: value};
}

async function google(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, opts: {body?: unknown; timeoutMs?: number} = {}): Promise<CalendarResult<Record<string, unknown>>> {
  const timeoutMs = opts.timeoutMs ?? CALENDAR_TIMEOUT_MS;
  const auth = await token(timeoutMs);
  if (!auth.ok) return auth;
  const res = await call(
    `${API}${path}`,
    {
      method,
      headers: {authorization: `Bearer ${auth.data}`, accept: 'application/json', ...(opts.body === undefined ? {} : {'content-type': 'application/json'})},
      ...(opts.body === undefined ? {} : {body: JSON.stringify(opts.body)}),
    },
    `${method} events`,
    timeoutMs
  );
  // A token Google no longer takes: the next call asks for a new one.
  if (!res.ok && res.status === 401) held = null;
  return res;
}

/* ------------------------------ what went wrong ------------------------------ */

/** Another try can get past it (Google busy or away). */
export const passing = (r: {status: number; code: string}) =>
  r.status === 0 || r.status === 429 || r.status >= 500 || (r.status === 403 && /rateLimit|quota|usageLimits/i.test(r.code));

/**
 * What to tell people: `key` (the owner's key is missing, wrong or refused), `api_off` (the Calendar API isn't on in
 * the owner's Google project), `not_shared` (no such calendar for us: not shared, or the address is wrong); null =
 * passing, say nothing yet.
 */
export type CalendarProblem = 'key' | 'api_off' | 'not_shared';
export function problemOf(r: {status: number; code: string}): CalendarProblem | null {
  if (passing(r)) return null;
  if (r.status === 401) return 'key';
  if (/accessNotConfigured|SERVICE_DISABLED/i.test(r.code)) return 'api_off';
  return 'not_shared';
}

/* --------------------------------- events --------------------------------- */

export interface BusyEvent {
  id: string;
  start: Date;
  end: Date;
}
export interface CalendarRead {
  /** The events that make the person busy, by start. */
  busy: BusyEvent[];
  /** We may write events in it. */
  canWrite: boolean;
  /** Every event there that isn't cancelled, busy or not. */
  ids: Set<string>;
  /** All of it was read; false = there were more pages than we ask for. */
  complete: boolean;
}

interface RawEvent {
  id?: unknown;
  status?: unknown;
  transparency?: unknown;
  start?: {date?: unknown; dateTime?: unknown};
  end?: {date?: unknown; dateTime?: unknown};
  attendees?: {self?: unknown; responseStatus?: unknown}[];
}

/** One end of an event: an instant, or a whole day's midnight in the calendar's own zone. */
function instantOf(value: RawEvent['start'], timeZone: string): Date | null {
  if (typeof value?.dateTime === 'string') {
    const at = new Date(value.dateTime);
    return Number.isNaN(at.getTime()) ? null : at;
  }
  return isCalendarDate(value?.date) ? zonedToUtc(value.date, 0, timeZone) : null;
}

/** The event when it makes the person busy: not cancelled, not shown as "Free", not an invitation they declined. Pure. */
export function busyOf(raw: RawEvent, timeZone: string): BusyEvent | null {
  if (typeof raw.id !== 'string' || raw.status === 'cancelled' || raw.transparency === 'transparent') return null;
  if (Array.isArray(raw.attendees) && raw.attendees.some(a => a?.self === true && a.responseStatus === 'declined')) return null;
  const start = instantOf(raw.start, timeZone);
  const end = instantOf(raw.end, timeZone) ?? (start && isCalendarDate(raw.start?.date) ? zonedToUtc(addDays(raw.start.date, 1), 0, timeZone) : null);
  return start && end && end.getTime() > start.getTime() ? {id: raw.id, start, end} : null;
}

/** The busy times of a calendar that touch [from, to). Only times are asked for: never what an event is about. */
export async function listEvents(calendarId: string, from: Date, to: Date, timeoutMs = CALENDAR_TIMEOUT_MS): Promise<CalendarResult<CalendarRead>> {
  const busy: BusyEvent[] = [];
  const ids = new Set<string>();
  let canWrite = false;
  let pageToken: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({
      timeMin: from.toISOString(),
      timeMax: to.toISOString(),
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '2500',
      // Only the person's own answer to an invitation, not the other guests.
      maxAttendees: '1',
      fields: 'accessRole,timeZone,nextPageToken,items(id,status,transparency,start,end,attendees(self,responseStatus))',
      ...(pageToken ? {pageToken} : {}),
    });
    const res = await google('GET', `/${encodeURIComponent(calendarId)}/events?${query}`, {timeoutMs});
    if (!res.ok) return res;
    const zone = isTimeZone(res.data.timeZone) ? res.data.timeZone : 'UTC';
    canWrite = res.data.accessRole === 'writer' || res.data.accessRole === 'owner' || res.data.accessRole === 'writerWithoutPrivateAccess';
    for (const raw of Array.isArray(res.data.items) ? (res.data.items as RawEvent[]) : []) {
      if (typeof raw.id === 'string' && raw.status !== 'cancelled') ids.add(raw.id);
      const event = busyOf(raw, zone);
      if (event) busy.push(event);
    }
    pageToken = typeof res.data.nextPageToken === 'string' ? res.data.nextPageToken : null;
    if (!pageToken) break;
  }
  return {ok: true, data: {busy, canWrite, ids, complete: !pageToken}};
}

/**
 * Whether an event of OURS was deleted there. Google keeps a deleted event and answers it with the status `cancelled`
 * (Calendar API, Events: get); only that counts. Not found, no longer allowed or no answer says nothing: false.
 */
export async function eventGone(calendarId: string, eventId: string): Promise<boolean> {
  const res = await google('GET', `/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?fields=id,status`);
  return res.ok && res.data.id === eventId && res.data.status === 'cancelled';
}

/** Whether the event is in this calendar, as far as Google says so. */
export async function eventThere(calendarId: string, eventId: string): Promise<boolean> {
  const res = await google('GET', `/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?fields=id,status`);
  // Not sure (Google away): as if it were, nothing is cancelled on a doubt.
  return res.ok ? res.data.status !== 'cancelled' : passing(res);
}

export interface EventInput {
  summary: string;
  description: string;
  location: string | null;
  start: Date;
  end: Date;
}

/** Writes the event under OUR id: a retry, or one taken out before, is updated in place, never made twice. */
export async function putEvent(calendarId: string, eventId: string, e: EventInput): Promise<CalendarResult<unknown>> {
  const body = {
    id: eventId,
    status: 'confirmed',
    summary: e.summary,
    description: e.description,
    ...(e.location ? {location: e.location} : {}),
    start: {dateTime: e.start.toISOString()},
    end: {dateTime: e.end.toISOString()},
  };
  const events = `/${encodeURIComponent(calendarId)}/events`;
  const made = await google('POST', `${events}?sendUpdates=none`, {body});
  if (made.ok || made.status !== 409) return made;
  return google('PUT', `${events}/${encodeURIComponent(eventId)}?sendUpdates=none`, {body});
}

/** Takes the event out. One that is gone already is done. */
export async function deleteEvent(calendarId: string, eventId: string): Promise<CalendarResult<unknown>> {
  const res = await google('DELETE', `/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=none`);
  return !res.ok && (res.status === 410 || (res.status === 404 && res.code === 'notFound')) ? {ok: true, data: null} : res;
}
