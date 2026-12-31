import type {Hono} from 'hono';

import {resetOwnerSeatForTests} from '../../../src/platform/auth/owner-seat';
import {setCacheModeForTests} from '../../../src/platform/cache';
import {PREVIEW_COOKIE_HEADER, PREVIEW_SET_COOKIE_HEADER} from '../../../src/platform/auth/preview-cookies';
import {createDb, getDb} from '../../../src/platform/db';
import {resetEmailStatusForTests} from '../../../src/server/email-status';
import {inRequestScope} from '../../../src/platform/request-scope';
import {env} from './cloudflare-workers';

/**
 * Drives the REAL Site API (`src/server/app.ts`) in Node, against a real
 * Postgres, the way a browser would: an origin, cookies kept in a jar, the
 * CSRF cookie echoed in `x-csrf-token`, a client IP (`cf-connecting-ip`).
 * Each request runs in its own request scope with an execution context, and
 * its background work (`waitUntil`: relayed emails) finishes before it returns.
 *
 * Emails to the platform (`POST {SITE_URL}/api/site/v1/emails`) are
 * captured here, and so are platform meetings (`{SITE_URL}/api/site/v1/meetings…`, `meetingCalls`),
 * answered by a small fake that keeps them in `meetings` (`meetingMode` switches its answers). With `TEST_PLATFORM_URL` + `TEST_SITE_KEY` set, they are ALSO
 * sent to that real platform API, and its status is recorded.
 */

export const DATABASE_URL = process.env.TEST_DATABASE_URL ?? '';
export const ORIGIN = 'https://shop.example.test';
const PLATFORM = process.env.TEST_PLATFORM_URL?.replace(/\/+$/, '') || 'https://platform.example.test';

export function configureEnv() {
  env.DATABASE_URL = DATABASE_URL;
  env.JWT_SECRET = 'integration-test-secret-0123456789-abcdefghijklmnop';
  env.SITE_URL = PLATFORM;
  env.SITE_KEY = process.env.TEST_SITE_KEY ?? 'stk_test_stub';
  env.SITE_PREVIEW = '';
  env.SITE_OWNER_ID = OWNER_ID;
}

export interface SentEmail {
  kind: string;
  to: string;
  path?: string;
  expiresInMinutes?: number;
  /** `sign_in_code` only: the 6 digits. */
  code?: string;
  /** The real platform's answer, when TEST_PLATFORM_URL is set. */
  platformStatus?: number;
  /** The app's own email (`sendEmail`, kind `app`): its subject and idempotency key. */
  subject?: string;
  key?: string;
  /** The app's own email: where a reply goes, when not the sender's own address. */
  replyTo?: string;
  /** The app's own email: its text. */
  text?: string;
  /** The app's own email: its html (a template email: filled in and escaped, as the platform does). */
  html?: string;
  /** A template email (`template` + `variables`): what was SENT, before the platform filled it in. */
  sent?: {subject: string; html?: string; text?: string; template?: {ref?: string; variables: {name: string}[]}; variables?: Record<string, string>};
}

/** The platform's filling-in of a template email: each `{{name}}` its value (escaped in the html). */
function fillTemplate(source: string | undefined, values: Record<string, string>, escape: boolean): string | undefined {
  if (source === undefined) return undefined;
  const esc = (v: string) => v.replace(/[&<>"'`]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&#34;', "'": '&#39;', '`': '&#96;'})[c]!);
  return source.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => (escape ? esc(values[name] ?? '') : (values[name] ?? '')));
}

/** The platform reads an empty text as nothing, and a variable must be a text: a send with an empty one is refused (422). */
const emptyVariable = (values: Record<string, unknown> | undefined) => Object.values(values ?? {}).some(v => typeof v !== 'string' || v === '');
const refused = () => new Response(JSON.stringify({errors: [{code: 'E_VALIDATION_ERROR', message: 'The variable must be a string'}]}), {status: 422});

/** `sendEmail()` keys seen (key → body): the same key again sends nothing, with another body it is a conflict. */
const appEmailKeys = new Map<string, string>();

/** The platform's opaque id for this site's owner. */
export const OWNER_ID = Buffer.alloc(32, 1).toString('base64url');
export const NEXT_OWNER_ID = Buffer.alloc(32, 2).toString('base64url');

export const emails: SentEmail[] = [];
const realFetch = globalThis.fetch;

/** A platform meeting the fake keeps (`src/platform/meetings.ts`). Tests set `status: 'live'` to let people join. */
export interface FakeMeeting {
  id: number;
  title: string;
  externalRef: string | null;
  status: 'scheduled' | 'live' | 'ended' | 'cancelled';
  startsAt: string | null;
  durationMinutes: number;
  recording?: boolean;
}
/** What `GET /meetings/:id/recording` answers, by meeting (none: not recorded), and every playback asked of the platform's video. */
export const meetingRecordings = new Map<number, {status: string; videoId?: string | null; deletesAfter?: string | null}>();
/** How a video stands (`GET /videos/:id`; none: ready), and what `/videos/usage` answers. */
export const videoStatus = new Map<string, string>();
export const videoUsageAnswer: {current: {available: boolean; full: boolean | null} | null} = {current: {available: true, full: false}};
export const playbacks: {videoId: string; viewer: Record<string, unknown>}[] = [];
/** Every meetings call: method, path after `/meetings`, body. */
export const meetingCalls: {method: string; path: string; body: Record<string, unknown> | null}[] = [];
export const meetings = new Map<number, FakeMeeting>();
/** `ok`, `needs_package` (every call: E_MEETING_NEEDS_PACKAGE, 402) or `down` (the platform doesn't answer). */
export const meetingMode: {current: 'ok' | 'needs_package' | 'down'} = {current: 'ok'};
/** The app's own email (`sendEmail`): `ok`, or a problem code every send answers (`E_EMAIL_NOT_SET_UP`, …). */
export const appEmailMode: {current: 'ok' | string} = {current: 'ok'};
/** The package's people cap (null: none): a create asking for more answers 422 E_MEETING_TOO_MANY_PEOPLE, as the platform does, and `/usage` says it. */
export const meetingCap: {current: number | null} = {current: null};

function fakeMeetings(method: string, path: string, body: Record<string, unknown> | null): Response {
  const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), {status});
  const error = (status: number, code: string) => json(status, {errors: [{code, message: code}]});
  // As the platform answers: `available` stays true without a package, `blocked` says why nothing can start.
  if (method === 'GET' && path === '/usage' && meetingMode.current === 'needs_package') return json(200, {data: {available: true, blocked: 'needs_package', package: null, maxPeople: 1, maxMinutes: 300}});
  if (meetingMode.current === 'needs_package') return error(402, 'E_MEETING_NEEDS_PACKAGE');
  const full = (m: FakeMeeting) => ({...m, kind: 'meeting', maxParticipants: 4, recording: m.recording === true, heldMinutes: 0, usedMinutes: 0, liveAt: null, endedAt: null});
  if (method === 'POST' && path === '') {
    if (meetingCap.current !== null && Number(body?.maxParticipants ?? meetingCap.current) > meetingCap.current) return error(422, 'E_MEETING_TOO_MANY_PEOPLE');
    // A retried create with the same externalRef answers the same meeting.
    const ref = typeof body?.externalRef === 'string' ? body.externalRef : null;
    const same = ref ? [...meetings.values()].find(m => m.externalRef === ref) : undefined;
    if (same) return json(200, {data: {meeting: full(same)}});
    const meeting: FakeMeeting = {
      id: 1000 + meetings.size + 1,
      title: String(body?.title ?? ''),
      externalRef: ref,
      status: 'scheduled',
      startsAt: typeof body?.startsAt === 'string' ? body.startsAt : null,
      durationMinutes: Number(body?.durationMinutes ?? 0),
      recording: body?.recording === true,
    };
    meetings.set(meeting.id, meeting);
    return json(201, {data: {meeting: full(meeting)}});
  }
  if (method === 'GET' && path === '/usage') return json(200, {data: {available: true, blocked: null, package: null, maxPeople: meetingCap.current ?? 300, maxMinutes: 300}});
  const match = /^\/(\d+)(\/[a-z/]+)?$/.exec(path);
  const meeting = match ? meetings.get(Number(match[1])) : undefined;
  if (!meeting) return error(404, 'E_MEETING_NOT_FOUND');
  const action = match![2] ?? '';
  if (method === 'POST' && action === '/cancel') {
    if (meeting.status === 'live') return error(409, 'E_MEETING_LIVE');
    meeting.status = 'cancelled';
    return json(200, {data: {meeting: full(meeting)}});
  }
  if (method === 'POST' && action === '/links') {
    if (meeting.status !== 'live') return error(409, meeting.status === 'scheduled' ? 'E_MEETING_NOT_LIVE' : 'E_MEETING_OVER');
    const user = body?.user as {id?: string} | undefined;
    return json(200, {data: {url: `${PLATFORM}/room/${meeting.id}?as=${encodeURIComponent(String(user?.id ?? ''))}`, expiresAt: new Date(Date.now() + 60_000).toISOString()}});
  }
  if (method === 'POST' && action === '/start') {
    if (meeting.status === 'cancelled' || meeting.status === 'ended') return error(409, 'E_MEETING_OVER');
    meeting.status = 'live';
    const host = body?.host as {id?: string} | undefined;
    return json(200, {
      data: {meeting: full(meeting), endsAt: new Date(Date.now() + 3600_000).toISOString(), link: {url: `${PLATFORM}/room/${meeting.id}?host=${encodeURIComponent(String(host?.id ?? ''))}`, expiresAt: new Date(Date.now() + 60_000).toISOString()}},
    });
  }
  if (method === 'POST' && action === '/end') {
    if (meeting.status !== 'live') return error(409, meeting.status === 'scheduled' ? 'E_MEETING_NOT_LIVE' : 'E_MEETING_OVER');
    meeting.status = 'ended';
    return json(200, {data: {meeting: full(meeting), usedMinutes: 1}});
  }
  if (action === '/recording' || action === '/recording/save') {
    const kept = meetingRecordings.get(meeting.id) ?? {status: 'none'};
    if (method === 'POST') {
      if (kept.status !== 'ready' && kept.status !== 'failed') return error(409, 'E_MEETING_RECORDING_NOT_READY');
      Object.assign(kept, {status: 'saving', videoId: 'vid_abcdefgh'});
    }
    return json(200, {data: {recording: {durationMinutes: 30, deletesAfter: null, videoId: null, error: null, ...kept}}});
  }
  if (method === 'GET' && action === '') return json(200, {data: {meeting: full(meeting)}});
  return error(404, 'E_NOT_FOUND');
}

/**
 * The platform's contract for `POST /api/site/v1/emails`, copied from
 * `api/app/modules/site_api/site_api.validator.ts`: a payload the real API
 * would refuse fails the test here.
 */
const KINDS = [
  'password_reset',
  'verify_email',
  'password_changed',
  'account_exists',
  'notification',
  'confirm_email_change',
  'email_changed',
  'sign_in_code',
  'sign_up_code',
  'email_change_requested',
  'two_factor_on',
  'two_factor_off',
  'recovery_codes_new',
];
const LINK_REQUIRED = ['password_reset', 'verify_email', 'confirm_email_change', 'sign_up_code', 'email_change_requested'];
// eslint-disable-next-line no-control-regex
const SITE_PATH = /^\/(?![/\\])[^\s\\\u0000-\u001f\u007f]*$/;

function assertContract(body: Record<string, unknown>) {
  const fail = (why: string) => {
    throw new Error(`email payload breaks the platform contract: ${why} ${JSON.stringify(body)}`);
  };
  const allowed = new Set(['kind', 'to', 'path', 'expiresInMinutes', 'subject', 'text', 'code']);
  for (const key of Object.keys(body)) if (!allowed.has(key)) fail(`unknown field ${key}`);
  if (!KINDS.includes(String(body.kind))) fail('kind');
  if (typeof body.to !== 'string' || body.to.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.to)) fail('to');
  if (body.path !== undefined && (typeof body.path !== 'string' || body.path.length > 512 || !SITE_PATH.test(body.path))) {
    fail('path');
  }
  if (LINK_REQUIRED.includes(String(body.kind)) && body.path === undefined) fail('path required');
  if ((body.kind === 'sign_in_code' || body.kind === 'sign_up_code') && (typeof body.code !== 'string' || !/^\d{6}$/.test(body.code))) fail('code');
  if (body.kind !== 'sign_in_code' && body.kind !== 'sign_up_code' && body.code !== undefined) fail('code only for code kinds');
  if (
    body.expiresInMinutes !== undefined &&
    (!Number.isInteger(body.expiresInMinutes) || (body.expiresInMinutes as number) < 1 || (body.expiresInMinutes as number) > 7 * 24 * 60)
  ) {
    fail('expiresInMinutes');
  }
}

/**
 * One-click owner sign-in tickets the fake platform will redeem ONCE
 * (`POST /api/site/v1/owner-sign-in`, apps/api owner_sign_in.service.ts): ticket → answer.
 */
export const ownerTickets = new Map<string, {ownerId: string}>();

/** Who the fake platform says owns the site now (`POST /api/site/v1/owner-current`). Null: it can't be reached. Undefined: nobody. */
export const platformOwner: {current: string | null | undefined} = {current: null};

globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url === `${PLATFORM}/api/site/v1/owner-sign-in`) {
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Bearer ${env.SITE_KEY}`) throw new Error('owner sign-in without the Site Key');
    const {ticket} = JSON.parse(String(init?.body ?? '{}')) as {ticket?: string};
    const answer = ticket ? ownerTickets.get(ticket) : undefined;
    if (!answer || !ticket) return new Response(JSON.stringify({errors: [{code: 'E_OWNER_TICKET_INVALID'}]}), {status: 404});
    ownerTickets.delete(ticket);
    return new Response(JSON.stringify({data: answer}), {status: 200});
  }
  if (url === `${PLATFORM}/api/site/v1/owner-current`) {
    if (platformOwner.current === undefined) return new Response(JSON.stringify({data: {ownerId: null}}), {status: 200});
    return platformOwner.current ? new Response(JSON.stringify({data: {ownerId: platformOwner.current}}), {status: 200}) : new Response('{}', {status: 503});
  }
  if (url === `${PLATFORM}/api/site/v1/emails`) {
    const body = JSON.parse(String(init?.body ?? '{}')) as SentEmail;
    assertContract(body as unknown as Record<string, unknown>);
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Bearer ${env.SITE_KEY}`) throw new Error('email relay without the Site Key');
    if (process.env.TEST_PLATFORM_URL) {
      const res = await realFetch(input, init);
      body.platformStatus = res.status;
      emails.push(body);
      return res;
    }
    emails.push(body);
    return new Response(JSON.stringify({data: {queued: true}}), {status: 202});
  }
  // The app's own email (`src/platform/email.ts` sendEmail): captured as kind `app`, its link's path in `path`.
  if (url === `${PLATFORM}/api/site/v1/email/messages`) {
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Bearer ${env.SITE_KEY}`) throw new Error('email without the Site Key');
    const key = new Headers(init?.headers).get('idempotency-key');
    if (!key) throw new Error('email without an idempotency key');
    if (appEmailMode.current !== 'ok') return new Response(JSON.stringify({errors: [{code: appEmailMode.current, message: 'refused'}]}), {status: 422});
    const raw = String(init?.body ?? '{}');
    const body = JSON.parse(raw) as NonNullable<SentEmail['sent']> & {to: string[]; replyTo?: string};
    if (emptyVariable(body.variables)) return refused();
    const seen = appEmailKeys.get(key);
    if (seen !== undefined && seen !== raw) {
      return new Response(JSON.stringify({errors: [{code: 'E_EMAIL_IDEMPOTENCY_CONFLICT'}]}), {status: 409});
    }
    if (seen === undefined) {
      appEmailKeys.set(key, raw);
      const values = body.template ? (body.variables ?? {}) : null;
      const subject = values ? fillTemplate(body.subject, values, false)! : body.subject;
      const text = values ? fillTemplate(body.text, values, false) : body.text;
      const html = values ? fillTemplate(body.html, values, true) : body.html;
      const link = text?.match(/https?:\/\/\S+$/)?.[0];
      for (const to of body.to) {
        emails.push({kind: 'app', to, subject, key, text, html, ...(body.replyTo ? {replyTo: body.replyTo} : {}), ...(values ? {sent: body} : {}), ...(link ? {path: new URL(link).pathname} : {})});
      }
    }
    const messages = body.to.map((to, i) => ({id: `msg_${appEmailKeys.size}_${i}`, to, kind: 'to', status: 'queued'}));
    return new Response(JSON.stringify({data: {messages, test: false}}), {status: 202});
  }
  // One email to a list (`sendEmailBatch`): each recipient's own copy, their values filled in.
  if (url === `${PLATFORM}/api/site/v1/email/batches`) {
    const key = new Headers(init?.headers).get('idempotency-key');
    if (new Headers(init?.headers).get('authorization') !== `Bearer ${env.SITE_KEY}` || !key) throw new Error('a list email without the Site Key or a key');
    if (appEmailMode.current !== 'ok') return new Response(JSON.stringify({errors: [{code: appEmailMode.current, message: 'refused'}]}), {status: 422});
    const raw = String(init?.body ?? '{}');
    const body = JSON.parse(raw) as NonNullable<SentEmail['sent']> & {stream?: string; recipients: {email: string; variables?: Record<string, string>}[]};
    if (body.recipients.some(r => emptyVariable(r.variables))) return refused();
    const seen = appEmailKeys.get(key);
    if (seen !== undefined && seen !== raw) return new Response(JSON.stringify({errors: [{code: 'E_EMAIL_IDEMPOTENCY_CONFLICT'}]}), {status: 409});
    if (seen === undefined) {
      appEmailKeys.set(key, raw);
      for (const r of body.recipients) {
        const values = {...Object.fromEntries((body.template?.variables ?? []).map(v => [v.name, (v as {default?: string}).default ?? ''])), ...Object.fromEntries(Object.entries(r.variables ?? {}).filter(([, v]) => v))};
        emails.push({kind: 'app', to: r.email, subject: fillTemplate(body.subject, values, false)!, key, text: fillTemplate(body.text, values, false), html: fillTemplate(body.html, values, true), sent: body});
      }
    }
    return new Response(JSON.stringify({data: {batch: {id: `batch_${appEmailKeys.size}`, stream: body.stream, status: 'queued', total: body.recipients.length}, test: false}}), {status: 202});
  }
  // A template email's preview (`previewEmail`): filled in as the platform would.
  if (url === `${PLATFORM}/api/site/v1/email/previews`) {
    const body = JSON.parse(String(init?.body ?? '{}')) as NonNullable<SentEmail['sent']>;
    const values = body.variables ?? {};
    const preview = {subject: fillTemplate(body.subject, values, false), html: fillTemplate(body.html, values, true) ?? null, text: fillTemplate(body.text, values, false) ?? null};
    return new Response(JSON.stringify({data: {preview, test: false}}), {status: 200});
  }
  // Platform meetings (`src/platform/meetings.ts`).
  if (url.startsWith(`${PLATFORM}/api/site/v1/meetings`)) {
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Bearer ${env.SITE_KEY}`) throw new Error('meetings without the Site Key');
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.slice(`${PLATFORM}/api/site/v1/meetings`.length);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    meetingCalls.push({method, path, body});
    if (meetingMode.current === 'down') throw new TypeError('fetch failed');
    return fakeMeetings(method, path, body);
  }
  if (url === `${PLATFORM}/api/site/v1/videos/usage`) {
    const usage = videoUsageAnswer.current;
    if (!usage) throw new TypeError('fetch failed');
    return new Response(JSON.stringify({data: {available: usage.available, kept: {limitMinutes: 600, usedMinutes: 0, full: usage.full}, watched: {}}}), {status: 200});
  }
  const asked = url.startsWith(`${PLATFORM}/api/site/v1/videos/`) && /\/videos\/(\w+)$/.exec(url);
  if (asked) return new Response(JSON.stringify({data: {video: {id: asked[1], status: videoStatus.get(asked[1]!) ?? 'ready'}}}), {status: 200});
  // The platform's video (`src/platform/video.ts`): playback links.
  const play = url.startsWith(`${PLATFORM}/api/site/v1/videos/`) && /\/videos\/(\w+)\/playback$/.exec(url);
  if (play) {
    playbacks.push({videoId: play[1]!, viewer: (JSON.parse(String(init?.body ?? '{}')) as {viewer: Record<string, unknown>}).viewer});
    return new Response(JSON.stringify({data: {url: `https://video.example.test/${play[1]}/${playbacks.length}.m3u8`, expiresAt: new Date(Date.now() + 1800_000).toISOString(), kind: 'hls'}}), {status: 200});
  }
  // File storage (`src/platform/files.ts`): uploads, the storage's own PUT, complete, links, delete.
  if (url.startsWith(`${PLATFORM}/api/site/v1/files`)) {
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Bearer ${env.SITE_KEY}`) throw new Error('files without the Site Key');
    return fakeFiles((init?.method ?? 'GET').toUpperCase(), url.slice(`${PLATFORM}/api/site/v1/files`.length), init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null);
  }
  // The platform's upload relay (no direct storage): a path on SITE_URL, answers the file as JSON.
  if (url.startsWith(`${PLATFORM}/__platform/files/relay/`) && (init?.method ?? 'GET').toUpperCase() === 'PUT') {
    uploadPuts.push(url);
    const file = storedFiles.get(new URL(url).pathname.split('/')[4]!);
    if (!file) return new Response(JSON.stringify({errors: [{code: 'E_UPLOAD_EXPIRED'}]}), {status: 410});
    file.bytes = new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
    return new Response(JSON.stringify({data: {file: {id: file.id, name: file.name, contentType: file.contentType, size: file.size, visibility: file.visibility, status: file.status}}}), {status: 200});
  }
  if (url.startsWith(`${PLATFORM}/__storage/`)) {
    if ((init?.method ?? 'GET').toUpperCase() === 'PUT') uploadPuts.push(url);
    const id = new URL(url).pathname.split('/')[2]!;
    const file = storedFiles.get(id);
    if (!file) return new Response('', {status: 404});
    if ((init?.method ?? 'GET').toUpperCase() === 'PUT') {
      const bytes = new Uint8Array(await new Response(init?.body as BodyInit).arrayBuffer());
      // The storage takes exactly the size and type the upload was signed for.
      if (bytes.byteLength !== file.size || new Headers(init?.headers).get('content-type') !== file.contentType) return new Response('<Error/>', {status: 403});
      file.bytes = bytes;
      return new Response('', {status: 200});
    }
    if (file.status !== 'ready' || !file.bytes) return new Response('', {status: 404});
    return new Response(new Blob([file.bytes as Uint8Array<ArrayBuffer>]), {status: 200, headers: {'content-type': file.contentType}});
  }
  if (url.startsWith(PLATFORM)) return new Response('{}', {status: 404});
  return realFetch(input, init);
};

/** A file the fake storage keeps: what the upload asked for, then its bytes. */
export interface FakeFile {
  id: string;
  name: string;
  contentType: string;
  size: number;
  visibility: string;
  status: 'pending' | 'ready';
  bytes?: Uint8Array;
}
export const storedFiles = new Map<string, FakeFile>();
/** `ok`, `relay` (no direct storage: the platform's relay path, as `site_files.service.ts` gives), or `needs_pack` (every upload: E_STORAGE_NEEDS_PACK, 402). */
export const storageMode: {current: 'ok' | 'relay' | 'needs_pack'} = {current: 'ok'};
/** Where each upload PUT went (the storage, or the relay), for the tests. */
export const uploadPuts: string[] = [];

function fakeFiles(method: string, path: string, body: Record<string, unknown> | null): Response {
  const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), {status});
  const error = (status: number, code: string) => json(status, {errors: [{code, message: code}]});
  const shape = (f: FakeFile) => ({id: f.id, name: f.name, contentType: f.contentType, size: f.size, visibility: f.visibility, status: f.status, environment: 'staging', createdAt: new Date().toISOString(), completedAt: null});
  if (method === 'POST' && path === '/uploads') {
    if (storageMode.current === 'needs_pack') return error(402, 'E_STORAGE_NEEDS_PACK');
    const id = `file_${String(storedFiles.size + 1).padStart(26, '0')}`;
    const file: FakeFile = {id, name: String(body?.name), contentType: String(body?.contentType), size: Number(body?.size), visibility: String(body?.visibility ?? 'private'), status: 'pending'};
    storedFiles.set(id, file);
    const upload =
      storageMode.current === 'relay'
        ? {method: 'PUT', url: `/__platform/files/relay/${id}`, headers: {'Content-Type': 'application/octet-stream'}, expiresAt: new Date(Date.now() + 900_000).toISOString(), direct: false, file: shape(file)}
        : {method: 'PUT', url: `${PLATFORM}/__storage/${id}`, headers: {'content-type': file.contentType}, expiresAt: new Date(Date.now() + 900_000).toISOString(), direct: true, file: shape(file)};
    return json(201, {data: {file: shape(file), upload}});
  }
  const match = /^\/(file_[0-9a-z]{26})(\/[a-z]+)?$/.exec(path);
  const file = match ? storedFiles.get(match[1]!) : undefined;
  if (!file) return error(404, 'E_FILE_NOT_FOUND');
  const action = match![2] ?? '';
  if (method === 'POST' && action === '/complete') {
    if (!file.bytes) return error(409, 'E_FILE_NOT_UPLOADED');
    file.status = 'ready';
    return json(200, {data: {file: shape(file)}});
  }
  if (method === 'POST' && action === '/url') {
    if (file.status !== 'ready') return error(409, 'E_FILE_NOT_READY');
    return json(200, {data: {url: `${PLATFORM}/__storage/${file.id}?sig=test`, expiresAt: new Date(Date.now() + Number(body?.expiresIn ?? 3600) * 1000).toISOString()}});
  }
  if (method === 'POST' && action === '/delete') {
    storedFiles.delete(file.id);
    return json(200, {data: {deleted: true}});
  }
  return error(404, 'E_NOT_FOUND');
}

/** The 6-digit code in the last sign-in code email to `to`. */
export function codeFrom(to: string): string {
  const mail = [...emails].reverse().find(e => e.kind === 'sign_in_code' && e.to === to);
  if (!mail?.code) throw new Error(`no sign-in code email to ${to}`);
  return mail.code;
}

/** The token in the last email of `kind` to `to`. */
export function tokenFrom(kind: string, to: string): string {
  const mail = [...emails].reverse().find(e => e.kind === kind && e.to === to);
  const token = mail?.path ? new URL(mail.path, ORIGIN).searchParams.get('token') : null;
  if (!token) throw new Error(`no ${kind} email to ${to}`);
  return token;
}

/** A direct client for setup and assertions (never the code under test). */
export const db = createDb(DATABASE_URL || 'postgresql://unused@localhost/unused');

export async function resetDatabase() {
  await db.$executeRawUnsafe(
    'TRUNCATE "orders", "host_groups", "host_group_members", "managed_templates", "host_tags", "host_tag_people", "booking_match_tags", "empty_searches", "pending_sign_ups", "users", "user_roles", "refresh_tokens", "password_resets", "email_verifications", "email_changes", "recovery_codes", "sign_in_codes", "login_attempts", "audit_events", "jobs", "job_deliveries", "bookings", "booking_series", "booking_hosts", "booking_fx_queue", "booking_syncs", "host_profiles", "host_calendars", "connected_calendars", "calendar_skips", "limit_groups", "limit_group_services", "schedule_trips", "extra_hours", "busy_blocks", "booking_attempts", "weekly_hours", "date_overrides", "availability_schedules", "invitee_questions", "appointment_prices", "appointments", "notification_rules", "booking_notices", "one_off_links", "role_invites", "webhook_subscriptions", "webhook_deliveries", "booking_daily_stats", "booking_exports", "idempotency_keys", "slot_holds", "blocked_clients", "banner_files", "provider_settings", "provider_prices", "provider_checkouts", "provider_events", "contacts", "contact_fields", "contact_values", "contact_lists", "contact_list_members", "contact_notes", "contact_reminders", "contact_favourites", "deals", "deal_stages", "api_keys", "packages", "sales", "client_packages", "booking_ratings", "notice_addresses", "notice_choices", "email_consents", "unfinished_bookings", "contact_messages", "campaigns", "campaign_recipients", "quick_rooms", "host_presence", "events", "event_agenda", "event_ticket_kinds", "event_signups", "orders", "memberships" RESTART IDENTITY CASCADE'
  );
  await db.$executeRawUnsafe('DELETE FROM "roles" WHERE NOT "is_system"');
  await db.$executeRawUnsafe('UPDATE "auth_state" SET "owner_user_id" = NULL, "owner_env_id" = NULL');
  await db.$executeRawUnsafe('UPDATE "platform_settings" SET "guest_booking_enabled" = true, "guest_pay_enabled" = false, "stats_from" = NULL, "stats_through" = NULL, "email_problem" = NULL, "email_problem_at" = NULL, "contact_email" = NULL, "contact_phone" = NULL, "owner_email" = NULL, "privacy_url" = NULL, "booking_theme" = \'LIGHT\', "word_host" = NULL, "word_guest" = NULL, "word_event" = NULL, "deals_enabled" = false, "week_starts_on" = 1, "tell_no_times" = false, "ratings_enabled" = false, "ratings_public" = false, "news_enabled" = false, "news_text" = \'\', "unfinished_enabled" = false, "unfinished_hours" = 24, "sms_enabled" = false, "booking_accent" = NULL, "client_language" = \'en\', "client_languages" = \'[]\', "texts" = \'{}\', "corrections" = \'{}\', "extras" = \'{}\'');
  // The Site Cache stand-in (memory) keeps public reads between tests: start empty.
  setCacheModeForTests('memory');
  emails.length = 0;
  appEmailKeys.clear();
  meetingCalls.length = 0;
  meetings.clear();
  meetingRecordings.clear();
  playbacks.length = 0;
  videoStatus.clear();
  videoUsageAnswer.current = {available: true, full: false};
  meetingMode.current = 'ok';
  meetingCap.current = null;
  appEmailMode.current = 'ok';
  resetEmailStatusForTests();
  storedFiles.clear();
  storageMode.current = 'ok';
  uploadPuts.length = 0;
  ownerTickets.clear();
  platformOwner.current = null;
  resetOwnerSeatForTests();
}

type App = Pick<Hono, 'request'>;

/**
 * One browser: a cookie jar, an IP, a user agent. `gateway: 'preview'` is a
 * browser behind the editor Preview's gateway, which drops `Cookie` and
 * `Set-Cookie`: the jar then travels only in the Preview's cookie headers
 * (`src/platform/auth/preview-cookies.ts`), as `src/platform/browser.ts` does.
 */
export class Browser {
  readonly jar = new Map<string, string>();
  constructor(
    private readonly app: App,
    readonly ip = '203.0.113.10',
    readonly gateway: 'direct' | 'preview' = 'direct'
  ) {}

  cookie(name: string): string | undefined {
    return this.jar.get(`__Host-${name}`);
  }

  async request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    const headers = new Headers({
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      'cf-connecting-ip': this.ip,
      'user-agent': 'integration-test',
      ...extra,
    });
    if (method !== 'GET') {
      if (!this.cookie('site_csrf')) await this.request('GET', '/site-api/auth/csrf');
      if (!('x-csrf-token' in extra)) headers.set('x-csrf-token', this.cookie('site_csrf') ?? '');
    }
    if (body !== undefined) headers.set('content-type', 'application/json');
    // A booking needs an idempotency key (orders-and-stock.md); the booking page sends a fresh one per attempt.
    // Pass `'idempotency-key': ''` to send none.
    if (method === 'POST' && /^\/site-api\/(embed-)?bookings$/.test(path) && !('idempotency-key' in extra)) headers.set('idempotency-key', `test-${crypto.randomUUID()}`);
    const jar = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.jar.size) headers.set(this.gateway === 'preview' ? PREVIEW_COOKIE_HEADER : 'cookie', jar);

    const res = await inRequestScope(async () => {
      const pending: Promise<unknown>[] = [];
      const ctx = {waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {}, props: {}};
      const response = await this.app.request(
        `${ORIGIN}${path}`,
        {method, headers, body: body === undefined ? undefined : JSON.stringify(body)},
        {},
        ctx as never
      );
      // Background work can start more background work (register → verify email): drain it all.
      while (pending.length) await pending.shift();
      await getDb()?.$disconnect();
      return response;
    });

    if (this.gateway === 'preview') {
      // The gateway dropped Set-Cookie; the Preview hands the cookies over in a header.
      const mirrored = JSON.parse(res.headers.get(PREVIEW_SET_COOKIE_HEADER) ?? '[]') as [string, string, number][];
      for (const [name, value, maxAge] of mirrored) {
        if (maxAge > 0) this.jar.set(name, value);
        else this.jar.delete(name);
      }
    } else {
      for (const line of res.headers.getSetCookie()) {
        const [pair, ...attrs] = line.split(';').map(part => part.trim());
        const eq = pair!.indexOf('=');
        const name = pair!.slice(0, eq);
        const value = pair!.slice(eq + 1);
        const maxAge = attrs.find(a => a.startsWith('Max-Age='));
        if (maxAge === 'Max-Age=0') this.jar.delete(name);
        else this.jar.set(name, value);
      }
    }
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = {text};
    }
    return {status: res.status, json, headers: res.headers};
  }

  get = (path: string) => this.request('GET', path);
  delete = (path: string) => this.request('DELETE', path);
  post = (path: string, body?: unknown) => this.request('POST', path, body ?? {});
}

/** Register, confirm and sign in: a ready signed-in browser. */
export async function signedIn(app: App, email: string, password = 'a long test passphrase', ip?: string) {
  const browser = new Browser(app, ip);
  const reg = await browser.post('/site-api/auth/register', {email, name: email.split('@')[0], password});
  if (reg.status !== 202) throw new Error(`register ${reg.status} ${JSON.stringify(reg.json)}`);
  const verify = await browser.post('/site-api/auth/register/verify', {email, code: signUpCodeFrom(email)});
  if (verify.status !== 201) throw new Error(`verify ${verify.status} ${JSON.stringify(verify.json)}`);
  // A new account's sign-up email shouldn't hold back what a test asks for next.
  await mailGateOpen();
  return browser;
}

/**
 * An account from before sign-up needed a code: a row with a password, never confirmed, and the
 * link that used to be emailed for it. Sites that upgrade have these, some of them a stranger's.
 */
export async function unconfirmedAccount(email: string, password = 'a long test passphrase') {
  const {hashPassword} = await import('../../../src/platform/auth/password');
  const {sha256Hex} = await import('../../../src/platform/auth/encoding');
  const created = await db.user.create({
    data: {email, name: email.split('@')[0]!, passwordHash: await hashPassword(password), roles: {create: {role: {connect: {slug: 'member'}}}}},
    select: {id: true},
  });
  const token = `${'t'.repeat(30)}${String(created.id).padStart(13, '0')}`;
  await db.emailVerification.create({
    data: {userId: created.id, email, tokenHash: await sha256Hex(token), expiresAt: new Date(Date.now() + 3600 * 1000)},
    select: {id: true},
  });
  return {user: {id: created.id, token}, password};
}

/** The 15-minute gap between emails to an address has passed. */
export const mailGateOpen = () => db.loginAttempt.deleteMany({where: {kind: {in: ['mail', 'notice']}}});

/** The newest sign-up code emailed to this address. */
export function signUpCodeFrom(to: string): string {
  const mail = [...emails].reverse().find(one => one.kind === 'sign_up_code' && one.to === to);
  if (!mail?.code) throw new Error(`no sign_up_code email to ${to}`);
  return mail.code;
}

/** The token in the newest sign-up email to this address. */
export function signUpTokenFrom(to: string): string {
  const mail = [...emails].reverse().find(one => one.kind === 'sign_up_code' && one.to === to);
  if (!mail?.path) throw new Error(`no sign_up_code email to ${to}`);
  return new URL(mail.path, ORIGIN).searchParams.get('signup')!;
}

let ticketCount = 0;

/** The account's owner pressing "View as admin": the one way to become owner. */
export async function ownerSignedIn(app: App, ownerId = OWNER_ID, ip?: string) {
  const ticket = `T${String(++ticketCount).padStart(42, '0')}`;
  ownerTickets.set(ticket, {ownerId});
  const browser = new Browser(app, ip);
  const res = await browser.get(`/site-api/auth/owner?ticket=${ticket}`);
  if (res.status !== 303 || res.headers.get('location')?.includes('notice=')) {
    throw new Error(`owner sign-in ${res.status} ${res.headers.get('location')}`);
  }
  return browser;
}

/** The owner account's `users.id`. */
export async function ownerAccountId(ownerId = OWNER_ID): Promise<number> {
  return (await db.user.findUniqueOrThrow({where: {platformOwnerId: ownerId}, select: {id: true}})).id;
}

/** A role that lets these people host (`CAN_HOST`, src/server/host-people.ts): without one nobody can book them. */
export async function letHost(...ids: number[]): Promise<void> {
  const role = await db.role.upsert({where: {slug: 'takes-bookings'}, create: {slug: 'takes-bookings', name: 'Takes bookings'}, update: {}, select: {id: true}});
  const permission = await db.permission.findUniqueOrThrow({where: {codename: 'site:booking:read_own'}, select: {id: true}});
  await db.rolePermission.createMany({data: [{roleId: role.id, permissionId: permission.id}], skipDuplicates: true});
  await db.userRole.createMany({data: ids.map(userId => ({userId, roleId: role.id})), skipDuplicates: true});
}

export async function userId(email: string): Promise<number> {
  return (await db.user.findUniqueOrThrow({where: {email}, select: {id: true}})).id;
}
