import {generateKeyPairSync, verify} from 'node:crypto';

import {afterEach, beforeEach, describe, expect, it} from 'vitest';

import {mergeBusy} from '../src/server/calendar-sync';
import {busyOf, calendarDeps, calendarKey, CALENDAR_SECRET, deleteEvent, listEvents, parseKey, problemOf, putEvent, resetCalendarTokenForTests} from '../src/server/google-calendar';
import {env} from './integration/support/cloudflare-workers';

/** The Google Calendar client on its own: the key, the signed token request, what counts as busy, what an answer means. */

const pair = generateKeyPairSync('rsa', {modulusLength: 2048});
const KEY = JSON.stringify({type: 'service_account', client_email: 'site@my-project.iam.gserviceaccount.com', private_key: pair.privateKey.export({type: 'pkcs8', format: 'pem'})}, null, 2);
const realFetch = calendarDeps.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json'}});
const refuse = (status: number, reason: string) => json({error: {code: status, message: 'secret details', errors: [{reason}]}}, status);

let calls: {method: string; url: URL; init: RequestInit}[] = [];
let answer: (method: string, url: URL) => Response = () => json({accessRole: 'owner', timeZone: 'UTC', items: []});

beforeEach(() => {
  env[CALENDAR_SECRET] = KEY;
  resetCalendarTokenForTests();
  calls = [];
  answer = () => json({accessRole: 'owner', timeZone: 'UTC', items: []});
  calendarDeps.fetch = async (url, init) => {
    const at = new URL(url);
    calls.push({method: init.method ?? 'GET', url: at, init});
    return at.hostname === 'oauth2.googleapis.com' ? json({access_token: 'tok', expires_in: 3600}) : answer(init.method ?? 'GET', at);
  };
});
afterEach(() => {
  delete env[CALENDAR_SECRET];
  calendarDeps.fetch = realFetch;
});

const from = new Date('2027-01-10T00:00:00Z');
const to = new Date('2027-01-11T00:00:00Z');

describe('the key', () => {
  it('is the pasted JSON file, and nothing else', () => {
    expect(parseKey(KEY)?.email).toBe('site@my-project.iam.gserviceaccount.com');
    for (const bad of ['', '{}', 'null', '"x"', KEY.replace('PRIVATE KEY', 'PUBLIC KEY'), JSON.stringify({client_email: 'me@gmail.com', private_key: 'x'})]) expect(parseKey(bad), bad.slice(0, 30)).toBeNull();
    expect(calendarKey()).toEqual({state: 'ready', shareWith: 'site@my-project.iam.gserviceaccount.com'});
    env[CALENDAR_SECRET] = 'not json';
    expect(calendarKey()).toEqual({state: 'invalid'});
    delete env[CALENDAR_SECRET];
    expect(calendarKey()).toEqual({state: 'missing'});
  });

  it('signs a request Google can verify, once, and keeps the token', async () => {
    await listEvents('ana@gmail.com', from, to);
    await listEvents('ana@gmail.com', from, to);
    const asks = calls.filter(c => c.url.hostname === 'oauth2.googleapis.com');
    expect(asks).toHaveLength(1);
    const form = new URLSearchParams(String(asks[0]!.init.body));
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [head, claims, signature] = form.get('assertion')!.split('.') as [string, string, string];
    expect(verify('sha256', Buffer.from(`${head}.${claims}`), pair.publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(head, 'base64url').toString())).toEqual({alg: 'RS256', typ: 'JWT'});
    const c = JSON.parse(Buffer.from(claims, 'base64url').toString()) as Record<string, number | string>;
    expect(c).toMatchObject({iss: 'site@my-project.iam.gserviceaccount.com', aud: 'https://oauth2.googleapis.com/token', scope: 'https://www.googleapis.com/auth/calendar.events'});
    expect(Number(c.exp) - Number(c.iat)).toBe(3600);
  });
});

describe('what makes somebody busy', () => {
  const at = {start: {dateTime: '2027-01-10T10:00:00+01:00'}, end: {dateTime: '2027-01-10T11:00:00+01:00'}};
  it('a meeting, not one shown as free, cancelled or declined', () => {
    expect(busyOf({id: 'a', ...at}, 'UTC')?.start.toISOString()).toBe('2027-01-10T09:00:00.000Z');
    expect(busyOf({id: 'a', ...at, transparency: 'transparent'}, 'UTC')).toBeNull();
    expect(busyOf({id: 'a', ...at, status: 'cancelled'}, 'UTC')).toBeNull();
    expect(busyOf({id: 'a', ...at, attendees: [{self: true, responseStatus: 'declined'}]}, 'UTC')).toBeNull();
    expect(busyOf({id: 'a', ...at, attendees: [{self: true, responseStatus: 'accepted'}]}, 'UTC')).not.toBeNull();
    expect(busyOf({id: 'a', start: {}, end: {}}, 'UTC')).toBeNull();
  });
  it('a whole day is that day where the calendar is', () => {
    const day = busyOf({id: 'a', start: {date: '2027-01-10'}, end: {date: '2027-01-11'}}, 'America/New_York')!;
    expect([day.start.toISOString(), day.end.toISOString()]).toEqual(['2027-01-10T05:00:00.000Z', '2027-01-11T05:00:00.000Z']);
  });
  it('joined where they touch', () => {
    const e = (a: string, b: string) => ({start: new Date(`2027-01-10T${a}:00Z`), end: new Date(`2027-01-10T${b}:00Z`)});
    expect(mergeBusy([e('12:00', '13:00'), e('09:00', '10:00'), e('10:00', '11:00'), e('09:15', '09:30')]).map(s => new Date(s.from).toISOString().slice(11, 16) + '-' + new Date(s.to).toISOString().slice(11, 16))).toEqual(['09:00-11:00', '12:00-13:00']);
  });
});

describe('the calls', () => {
  it('asks only for times, follows pages, says whether it may write', async () => {
    answer = (_m, url) =>
      url.searchParams.get('pageToken')
        ? json({accessRole: 'reader', timeZone: 'UTC', items: [{id: 'b', start: {dateTime: '2027-01-10T12:00:00Z'}, end: {dateTime: '2027-01-10T13:00:00Z'}}]})
        : json({accessRole: 'reader', timeZone: 'UTC', nextPageToken: 'p2', items: [{id: 'a', start: {dateTime: '2027-01-10T10:00:00Z'}, end: {dateTime: '2027-01-10T11:00:00Z'}}]});
    const read = await listEvents('ana@gmail.com', from, to);
    expect(read).toMatchObject({ok: true, data: {canWrite: false}});
    expect(read.ok && read.data.busy.map(b => b.id)).toEqual(['a', 'b']);
    const url = calls.find(c => c.url.hostname === 'www.googleapis.com')!.url;
    expect(url.pathname).toBe('/calendar/v3/calendars/ana%40gmail.com/events');
    expect(url.searchParams.get('fields')).not.toMatch(/summary|description|email|location/);
  });

  it('writes again under the same id instead of twice; gone already is done', async () => {
    const e = {summary: 'Cut', description: '', location: null, start: from, end: to};
    answer = method => (method === 'POST' ? refuse(409, 'duplicate') : json({id: 'x'}));
    expect((await putEvent('ana@gmail.com', 'abc12', e)).ok).toBe(true);
    expect(calls.map(c => c.method)).toEqual(['POST', 'POST', 'PUT']);
    expect(calls.at(-1)!.url.pathname).toBe('/calendar/v3/calendars/ana%40gmail.com/events/abc12');
    answer = () => refuse(410, 'deleted');
    expect((await deleteEvent('ana@gmail.com', 'abc12')).ok).toBe(true);
  });

  it('tells the owner’s problems from the host’s, and from Google being busy', async () => {
    const said = async (r: Response) => {
      answer = () => r;
      const read = await listEvents('ana@gmail.com', from, to);
      return read.ok ? 'ok' : problemOf(read);
    };
    expect(await said(refuse(404, 'notFound'))).toBe('not_shared');
    expect(await said(refuse(403, 'accessNotConfigured'))).toBe('api_off');
    expect(await said(refuse(403, 'rateLimitExceeded'))).toBeNull();
    expect(await said(refuse(503, 'backendError'))).toBeNull();
    calendarDeps.fetch = async () => json({error: 'invalid_grant'}, 400);
    resetCalendarTokenForTests();
    expect(await said(json({}))).toBe('key');
    calendarDeps.fetch = async () => {
      throw new Error('away');
    };
    expect(await said(json({}))).toBeNull();
  });
});
