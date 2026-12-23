import {createHmac} from 'node:crypto';

import {describe, expect, it} from 'vitest';

import {eventMask, eventsOfMask, WEBHOOK_EVENTS} from '../src/lib/webhooks';
import {parseMark, planWebhook, type PlanBooking} from '../src/server/webhooks/deliver';
import {newWebhookSecret, secretKey, signWebhook, ulid} from '../src/server/webhooks/sign';
import {webhookUrlProblem} from '../src/server/webhooks/url';
import {parseWebhook} from '../src/server/routes/webhooks';

/** Outgoing webhooks (step 2.6): Standard Webhooks signatures, the URL checks, what each booking change announces. */

describe('Standard Webhooks signature', () => {
  // The specification's own PUBLIC test vector (standard-webhooks/standard-webhooks, libraries' tests),
  // joined at run time so the store's secret scan doesn't take it for a real key.
  const secret = ['whsec', 'MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'].join('_');
  const id = 'msg_p5jXN8AQM9LWM0D4loKWxJek';
  const timestamp = 1614265330;
  const body = '{"test": 2432232314}';

  it('matches the specification vector', async () => {
    expect(await signWebhook(secret, id, timestamp, body)).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });

  it('a bare base64 secret signs the same; another id, time or body does not', async () => {
    const signed = await signWebhook(secret, id, timestamp, body);
    expect(await signWebhook(secret.slice(6), id, timestamp, body)).toBe(signed);
    expect(await signWebhook(secret, 'msg_other', timestamp, body)).not.toBe(signed);
    expect(await signWebhook(secret, id, timestamp + 1, body)).not.toBe(signed);
    expect(await signWebhook(secret, id, timestamp, `${body} `)).not.toBe(signed);
  });

  it('agrees with an HMAC computed independently (node:crypto), on a new secret', async () => {
    const fresh = newWebhookSecret();
    expect(fresh).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(secretKey(fresh)).toHaveLength(32);
    const expected = createHmac('sha256', Buffer.from(fresh.slice(6), 'base64')).update(`01ARZ3NDEKTSV4RRFFQ69G5FAV.1700000000.{"a":"é"}`).digest('base64');
    expect(await signWebhook(fresh, '01ARZ3NDEKTSV4RRFFQ69G5FAV', 1700000000, '{"a":"é"}')).toBe(`v1,${expected}`);
    expect(newWebhookSecret()).not.toBe(fresh);
  });

  it('a ULID is 26 Crockford characters, its time first', () => {
    const a = ulid(1_700_000_000_000);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a.slice(0, 10)).toBe(ulid(1_700_000_000_000).slice(0, 10));
    expect(ulid(1_700_000_000_001).slice(0, 10) > a.slice(0, 10)).toBe(true);
    expect(ulid()).not.toBe(ulid());
  });
});

describe('webhook URL checks', () => {
  it.each([
    'https://hooks.example.com/bookings',
    'https://hooks.zapier.com/hooks/catch/123/abc/',
    'https://api.my-crm.io:443/in?x=1',
    'https://xn--bcher-kva.de/hook',
  ])('accepts %s', url => {
    expect(webhookUrlProblem(url)).toBeNull();
  });

  it.each([
    ['http://hooks.example.com/x', 'https://'],
    ['ftp://hooks.example.com/x', 'https://'],
    ['https://user:pw@hooks.example.com/x', 'user name'],
    ['https://hooks.example.com:8443/x', 'port'],
    // IPv4 in every notation
    ['https://127.0.0.1/x', 'IP address'],
    ['https://10.0.0.5/x', 'IP address'],
    ['https://8.8.8.8/x', 'IP address'],
    ['https://2130706433/x', 'IP address'],
    ['https://0x7f.1/x', 'IP address'],
    ['https://0177.0.0.1/x', 'IP address'],
    ['https://127.1/x', 'IP address'],
    ['https://169.254.169.254/latest/meta-data', 'IP address'],
    ['https://127.0.0.1.attacker.com/x', 'IP address'],
    // IPv6
    ['https://[::1]/x', 'IP address'],
    ['https://[fe80::1]/x', 'IP address'],
    ['https://[::ffff:127.0.0.1]/x', 'IP address'],
    ['https://[2606:4700:4700::1111]/x', 'IP address'],
    // local and private names
    ['https://localhost/x', 'public domain'],
    ['https://localhost./x', 'public domain'],
    ['https://api.localhost/x', 'public domain'],
    ['https://intranet/x', 'public domain'],
    ['https://db.internal/x', 'public domain'],
    ['https://printer.local/x', 'public domain'],
    ['https://nas.lan/x', 'public domain'],
    ['https://router.home.arpa/x', 'public domain'],
    ['https://svc.corp/x', 'public domain'],
    ['https://hooks.example/x', 'public domain'],
    ['https://site.test/x', 'public domain'],
    // IP-echo names
    ['https://127.0.0.1.nip.io/x', 'IP address'],
    ['https://10-0-0-1.sslip.io/x', 'public domain'],
    ['https://anything.nip.io/x', 'public domain'],
    ['https://sslip.io/x', 'public domain'],
    ['https://lvh.me/x', 'public domain'],
    ['https://app.localtest.me/x', 'public domain'],
    ['https://x.traefik.me/x', 'public domain'],
  ])('refuses %s', (url, words) => {
    expect(webhookUrlProblem(url)).toContain(words);
  });

  it('refuses empty, malformed and too long addresses', () => {
    expect(webhookUrlProblem('')).toBeTruthy();
    expect(webhookUrlProblem('not a url')).toBeTruthy();
    expect(webhookUrlProblem(`https://hooks.example.com/${'a'.repeat(500)}`)).toContain('under 500');
    expect(webhookUrlProblem(42)).toBeTruthy();
  });
});

describe('the webhook form (parseWebhook)', () => {
  it('needs a good address and at least one known event on create; keeps the list order', () => {
    expect(parseWebhook({url: 'https://hooks.example.com/a', events: ['booking.no_show', 'booking.created']}, false)).toEqual({
      input: {url: 'https://hooks.example.com/a', events: ['booking.created', 'booking.no_show']},
      fields: {},
    });
    expect(parseWebhook({}, false).fields).toMatchObject({url: expect.any(String), events: 'Choose at least one event.'});
    expect(parseWebhook({url: 'https://hooks.example.com/a', events: ['invitee.created']}, false).fields.events).toBe('Choose events from the list.');
    expect(parseWebhook({url: 'http://10.0.0.1/', events: ['booking.created']}, false).fields.url).toBeTruthy();
  });

  it('an edit takes any field; a notice address is an email or empty', () => {
    expect(parseWebhook({enabled: false}, true)).toEqual({input: {enabled: false}, fields: {}});
    expect(parseWebhook({notifyEmail: ' Ops@Example.com '}, true).input.notifyEmail).toBe('ops@example.com');
    expect(parseWebhook({notifyEmail: ''}, true).input.notifyEmail).toBeNull();
    expect(parseWebhook({notifyEmail: null}, true).input.notifyEmail).toBeNull();
    expect(parseWebhook({notifyEmail: 'nope'}, true).fields.notifyEmail).toBeTruthy();
    expect(parseWebhook({enabled: 'yes'}, true).fields.enabled).toBeTruthy();
  });

  it('events round trip through the bitmask', () => {
    expect(eventsOfMask(eventMask([...WEBHOOK_EVENTS]))).toEqual([...WEBHOOK_EVENTS]);
    expect(eventMask(['booking.created'])).toBe(1);
    expect(eventsOfMask(2 | 8)).toEqual(['booking.cancelled', 'booking.no_show']);
  });
});

describe('what a booking change announces (planWebhook)', () => {
  const start = new Date('2027-01-05T10:00:00Z');
  const end = new Date('2027-01-05T11:00:00Z');
  const booking = (over: Partial<PlanBooking> = {}): PlanBooking => ({
    status: 'CONFIRMED',
    startsAt: start,
    endsAt: end,
    effectsVersion: 0,
    confirmationSentAt: null,
    cancelReason: null,
    ...over,
  });
  const mark = (kind: string, s = start, e = end) => parseMark(`${kind}:${s.getTime()}:${e.getTime()}`);

  it('confirmed: created once, then nothing until it moves; a move is ONE rescheduled with the old times', () => {
    expect(planWebhook(booking(), null)).toMatchObject({event: 'booking.created', previous: null});
    expect(planWebhook(booking(), mark('created'))).toBeNull();
    const moved = planWebhook(booking({startsAt: new Date('2027-01-06T10:00:00Z'), endsAt: new Date('2027-01-06T11:00:00Z')}), mark('created'));
    expect(moved).toMatchObject({event: 'booking.rescheduled', previous: {startMs: start.getTime(), endMs: end.getTime()}});
    expect(planWebhook(booking({startsAt: new Date('2027-01-06T10:00:00Z'), endsAt: new Date('2027-01-06T11:00:00Z')}), moved!.mark)).toBeNull();
  });

  it('cancelled and no-show: once each, never for a hold nobody was told of', () => {
    expect(planWebhook(booking({status: 'CANCELLED', cancelReason: 'invitee'}), mark('created'))).toMatchObject({event: 'booking.cancelled'});
    expect(planWebhook(booking({status: 'CANCELLED'}), mark('cancelled'))).toBeNull();
    expect(planWebhook(booking({status: 'CANCELLED', cancelReason: 'payment_timeout', effectsVersion: 1}), null)).toBeNull();
    expect(planWebhook(booking({status: 'CANCELLED', cancelReason: 'invitee', effectsVersion: 0}), null)).toBeNull();
    expect(planWebhook(booking({status: 'CANCELLED', cancelReason: 'host', effectsVersion: 2}), null)).toMatchObject({event: 'booking.cancelled'});
    expect(planWebhook(booking({status: 'NO_SHOW'}), mark('rescheduled'))).toMatchObject({event: 'booking.no_show'});
    expect(planWebhook(booking({status: 'NO_SHOW'}), mark('no_show'))).toBeNull();
    expect(planWebhook(booking({status: 'PENDING_PAYMENT'}), null)).toBeNull();
  });

  it('reads only well-formed marks', () => {
    expect(parseMark('created:1:2')).toEqual({kind: 'created', startMs: 1, endMs: 2});
    expect(parseMark('confirmed:1:2')).toBeNull();
    expect(parseMark(null)).toBeNull();
  });
});
