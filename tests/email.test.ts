import {env} from 'cloudflare:workers';
import {afterEach, describe, expect, it, vi} from 'vitest';

import {emailStatus, MAX_EMAIL_BATCH, previewEmail, sendEmail, sendEmailBatch} from '../src/platform/email';

const KEY = 'stk_0123456789abcdef_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
const URL_ = 'https://shop.example/site-api/orders';
const vars = env as Record<string, string | undefined>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete vars.SITE_KEY;
  delete vars.SITE_URL;
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {status, headers: {'content-type': 'application/json', ...headers}});

const lastCall = (fetch: ReturnType<typeof vi.fn>) => fetch.mock.calls.at(-1) as unknown as [string, RequestInit];

const MESSAGE = {
  id: 'msg_5d2a9c1e7b3f4a6d8c0e2b4f6a8c0e1d',
  to: 'maya@customer.example',
  kind: 'to',
  stream: 'transactional',
  status: 'queued',
  reason: null,
  createdAt: '2026-11-24T09:00:00.000Z',
  scheduledAt: null,
  sentAt: null,
  updatedAt: '2026-11-24T09:00:00.000Z',
};
const RECEIPT = {
  to: 'maya@customer.example',
  subject: 'Your receipt',
  html: '<p>Thanks.</p>',
  idempotencyKey: 'order-1042-receipt',
};

function platform(answer: () => Response) {
  vars.SITE_KEY = KEY;
  vars.SITE_URL = 'https://shop.example';
  const fetch = vi.fn(async () => answer());
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('email: sendEmail', () => {
  it('sends with the Site Key and the idempotency key, on the platform origin', async () => {
    const fetch = platform(() => json(202, {data: {test: false, messages: [MESSAGE]}}));
    const res = await sendEmail(URL_, {
      ...RECEIPT,
      cc: ['front-desk@customer.example'],
      replyTo: ' care@shop.example ',
      tags: ['receipt'],
      metadata: {orderId: '1042'},
      scheduledAt: new Date('2026-12-01T10:00:00Z'),
    });
    expect(res).toEqual({ok: true, test: false, messages: [MESSAGE]});
    const [url, init] = lastCall(fetch);
    expect(url).toBe('https://shop.example/api/site/v1/email/messages');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    expect(headers['idempotency-key']).toBe('order-1042-receipt');
    expect(JSON.parse(String(init.body))).toEqual({
      to: ['maya@customer.example'],
      cc: ['front-desk@customer.example'],
      subject: 'Your receipt',
      html: '<p>Thanks.</p>',
      replyTo: 'care@shop.example',
      tags: ['receipt'],
      metadata: {orderId: '1042'},
      scheduledAt: '2026-12-01T10:00:00.000Z',
    });
  });

  it('says a Preview send was a test', async () => {
    platform(() => json(202, {data: {test: true, messages: [{...MESSAGE, id: 'test_abc', status: 'delivered'}]}}));
    const res = await sendEmail(URL_, RECEIPT);
    expect(res.ok && res.test).toBe(true);
  });

  it.each([
    ['E_EMAIL_NOT_SET_UP', 409, 'not_set_up'],
    ['E_EMAIL_MARKETING_NOT_SET_UP', 409, 'marketing_not_set_up'],
    ['E_EMAIL_NO_PLAN', 403, 'no_emails'],
    ['E_EMAIL_LIMIT_REACHED', 403, 'no_emails'],
    ['E_EMAIL_MARKETING_NOT_INCLUDED', 403, 'marketing_not_included'],
    ['E_EMAIL_DOMAIN_NOT_VERIFIED', 409, 'domain_not_verified'],
    ['E_EMAIL_PAUSED', 403, 'paused'],
    ['E_EMAIL_DAILY_LIMIT', 429, 'daily_limit'],
    ['E_EMAIL_TRIAL_RECIPIENT', 403, 'trial_recipient'],
    ['E_EMAIL_RATE_LIMITED', 429, 'try_later'],
    ['E_EMAIL_UNAVAILABLE', 503, 'try_later'],
    ['E_EMAIL_INVALID', 422, 'invalid'],
    ['E_EMAIL_IDEMPOTENCY_CONFLICT', 409, 'conflict'],
    // Codes that aren't email's own: the status decides.
    ['E_TOO_MANY_REQUESTS', 429, 'try_later'],
    ['E_VALIDATION_ERROR', 422, 'invalid'],
    ['E_INVALID_SITE_KEY', 401, 'try_later'],
  ])('%s is the problem %s', async (code, status, problem) => {
    platform(() => json(status, {errors: [{code, message: 'Why.'}]}, status === 429 ? {'retry-after': '12'} : {}));
    const res = await sendEmail(URL_, RECEIPT);
    expect(res).toMatchObject({ok: false, problem, code, status, message: 'Why.'});
    if (status === 429) expect(res).toMatchObject({retryAfter: 12});
  });

  it('no answer is try_later, and never throws', async () => {
    vars.SITE_KEY = KEY;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network');
      })
    );
    expect(await sendEmail(URL_, RECEIPT)).toMatchObject({ok: false, problem: 'try_later', status: 0});
  });

  it('refuses an email that can never be sent, before any call', async () => {
    const fetch = platform(() => json(202, {data: {test: false, messages: []}}));
    const bad = [
      {...RECEIPT, idempotencyKey: ''},
      {...RECEIPT, idempotencyKey: 'has a space'},
      {...RECEIPT, idempotencyKey: 'k'.repeat(129)},
      {...RECEIPT, to: []},
      {...RECEIPT, subject: '  '},
      {...RECEIPT, html: '', text: ' '},
      {...RECEIPT, scheduledAt: 'next tuesday'},
      {...RECEIPT, to: Array.from({length: 51}, (_, i) => `p${i}@customer.example`)},
      // html and text count together.
      {...RECEIPT, html: 'a'.repeat(300_000), text: 'b'.repeat(300_000)},
      // Within the characters, past 1 MB as bytes.
      {...RECEIPT, html: 'あ'.repeat(499_000)},
    ];
    for (const input of bad) expect(await sendEmail(URL_, input)).toMatchObject({ok: false, problem: 'invalid', status: 0});
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('email: sendEmailBatch', () => {
  it('sends the recipients, each a string or its own metadata', async () => {
    const batch = {id: 'bat_1', stream: 'marketing', status: 'queued', total: 2, createdAt: 'x', scheduledAt: null};
    const fetch = platform(() => json(202, {data: {test: false, batch}}));
    const res = await sendEmailBatch(URL_, {
      stream: 'marketing',
      subject: 'November news',
      text: 'Hello.',
      idempotencyKey: 'news-42-part-1',
      recipients: ['maya@customer.example', {email: ' ravi@customer.example ', metadata: {memberId: '7'}}],
    });
    expect(res).toEqual({ok: true, test: false, batch});
    const [url, init] = lastCall(fetch);
    expect(url).toBe('https://shop.example/api/site/v1/email/batches');
    expect((init.headers as Record<string, string>)['idempotency-key']).toBe('news-42-part-1');
    expect(JSON.parse(String(init.body))).toEqual({
      stream: 'marketing',
      subject: 'November news',
      text: 'Hello.',
      recipients: [{email: 'maya@customer.example'}, {email: 'ravi@customer.example', metadata: {memberId: '7'}}],
    });
  });

  it('refuses an empty list and one over the ceiling, before any call', async () => {
    const fetch = platform(() => json(202, {data: {}}));
    const base = {subject: 'Hi', text: 'Hi', idempotencyKey: 'k'};
    expect(await sendEmailBatch(URL_, {...base, recipients: []})).toMatchObject({problem: 'invalid'});
    const many = Array.from({length: MAX_EMAIL_BATCH + 1}, (_, i) => `p${i}@customer.example`);
    expect(await sendEmailBatch(URL_, {...base, recipients: many})).toMatchObject({problem: 'invalid'});
    expect(fetch).not.toHaveBeenCalled();
  });
});

const OFFER = {
  subject: 'Your offer, {{firstName}}',
  html: '<p>Hi {{firstName}}</p><a href="{{offerUrl}}">See it</a>',
  template: {
    ref: 'november-offer',
    variables: [
      {name: 'firstName', default: 'there'},
      {name: 'offerUrl', required: true, url: true},
    ],
  },
};

describe('email: templates', () => {
  it('a batch sends the template once, each recipient with its own values', async () => {
    const batch = {id: 'bat_1', stream: 'marketing', status: 'queued', total: 2, createdAt: 'x', scheduledAt: null};
    const fetch = platform(() => json(202, {data: {test: false, batch}}));
    const recipients: Array<{email: string; variables: Record<string, string>}> = [
      {email: 'maya@customer.example', variables: {firstName: 'Maya', offerUrl: 'https://shop.example/o/7'}},
      {email: 'ravi@customer.example', variables: {offerUrl: 'https://shop.example/o/8'}},
    ];
    const res = await sendEmailBatch(URL_, {...OFFER, stream: 'marketing', idempotencyKey: 'news-42-part-1', recipients});
    expect(res).toEqual({ok: true, test: false, batch});
    expect(JSON.parse(String(lastCall(fetch)[1].body))).toEqual({
      stream: 'marketing',
      subject: OFFER.subject,
      html: OFFER.html,
      template: OFFER.template,
      recipients,
    });
  });

  it('one email carries one set of values for all its addresses', async () => {
    const fetch = platform(() => json(202, {data: {test: false, messages: [MESSAGE]}}));
    const variables = {firstName: 'Maya', offerUrl: 'https://shop.example/o/7'};
    await sendEmail(URL_, {...OFFER, to: 'maya@customer.example', variables, idempotencyKey: 'offer-7'});
    expect(JSON.parse(String(lastCall(fetch)[1].body))).toMatchObject({template: OFFER.template, variables});
  });

  it('previews one recipient’s copy, and a fault comes back as invalid with its field', async () => {
    const preview = {subject: 'Your offer, Maya', html: '<p>Hi Maya</p><a href="https://shop.example/o/7">See it</a>', text: null};
    const fetch = platform(() => json(200, {data: {preview}}));
    const variables = {firstName: 'Maya', offerUrl: 'https://shop.example/o/7'};
    expect(await previewEmail(URL_, {...OFFER, variables})).toEqual({ok: true, test: false, preview});
    const [url, init] = lastCall(fetch);
    expect(url).toBe('https://shop.example/api/site/v1/email/previews');
    expect((init.headers as Record<string, string>)['idempotency-key']).toBeUndefined();
    expect(JSON.parse(String(init.body))).toEqual({subject: OFFER.subject, html: OFFER.html, template: OFFER.template, variables});

    platform(() =>
      json(422, {errors: [{code: 'E_EMAIL_INVALID', message: 'This email can’t be sent as it is. Check variables.offerUrl: message.template_required.'}]})
    );
    const wrong = await previewEmail(URL_, {...OFFER, variables: {firstName: 'Maya'}});
    expect(wrong).toMatchObject({ok: false, problem: 'invalid', status: 422});
    expect(!wrong.ok && wrong.message).toContain('variables.offerUrl');
  });

  it('in local development a preview fills the values in, escaped in the html, and calls nothing', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const res = await previewEmail(URL_, {...OFFER, text: 'Hi {{ firstName }}', variables: {firstName: '<b>Maya</b>', offerUrl: 'https://shop.example/o/7'}});
    expect(res).toEqual({
      ok: true,
      test: true,
      preview: {
        subject: 'Your offer, <b>Maya</b>',
        html: '<p>Hi &lt;b&gt;Maya&lt;/b&gt;</p><a href="https://shop.example/o/7">See it</a>',
        text: 'Hi <b>Maya</b>',
      },
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('email: emailStatus', () => {
  it('reads one message', async () => {
    const fetch = platform(() => json(200, {data: {test: false, message: {...MESSAGE, status: 'delivered'}}}));
    const res = await emailStatus(URL_, MESSAGE.id);
    expect(res).toMatchObject({ok: true, test: false, message: {status: 'delivered'}});
    const [url, init] = lastCall(fetch);
    expect(url).toBe(`https://shop.example/api/site/v1/email/messages/${MESSAGE.id}`);
    expect(init.method).toBe('GET');
  });

  it('a message of another app is not_found; a bad id never calls', async () => {
    const fetch = platform(() => json(404, {errors: [{code: 'E_EMAIL_NOT_FOUND', message: 'No.'}]}));
    expect(await emailStatus(URL_, MESSAGE.id)).toMatchObject({ok: false, problem: 'not_found'});
    expect(await emailStatus(URL_, '../files')).toMatchObject({ok: false, problem: 'not_found', status: 0});
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('email: local development (no Site Key on this machine)', () => {
  it('sends nothing, says so in the terminal without the body or an address, and answers a test', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const res = await sendEmail(URL_, {...RECEIPT, cc: 'ravi@customer.example'});
    expect(res).toMatchObject({ok: true, test: true});
    expect(res.ok && res.messages.map(m => [m.to, m.kind, m.status])).toEqual([
      ['maya@customer.example', 'to', 'delivered'],
      ['ravi@customer.example', 'cc', 'delivered'],
    ]);
    const printed = log.mock.calls.flat().join('\n');
    expect(printed).toContain('LOCAL DEVELOPMENT ONLY');
    expect(printed).toContain('Your receipt');
    expect(printed).not.toContain('customer.example');
    expect(printed).not.toContain('Thanks.');

    const batch = await sendEmailBatch(URL_, {subject: 'Hi', text: 'Hi', idempotencyKey: 'k', recipients: ['a@b.example', 'A@b.example']});
    expect(batch).toMatchObject({ok: true, test: true, batch: {total: 1, status: 'finished'}});
    const id = res.ok ? res.messages[0].id : '';
    expect(await emailStatus(URL_, id)).toMatchObject({ok: true, test: true, message: {id, status: 'delivered'}});
    expect(await emailStatus(URL_, MESSAGE.id)).toMatchObject({ok: false, problem: 'not_found'});
    expect(fetch).not.toHaveBeenCalled();
  });
});
