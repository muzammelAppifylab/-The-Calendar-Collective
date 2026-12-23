import {PLATFORM_HEADERS, platformOrigin, SiteKeyMissing} from './api';
import {config} from './config';

/**
 * This app's own email (`docs/agent/email.md`): receipts, reminders, notices, newsletters. Server
 * code only: every call carries the Site Key, which never reaches the browser. The owner sets it
 * up in the dashboard (Plugins → Email): emails on the account, a sending domain, and the address
 * this app sends as. Sign-in and account emails are not sent here (`auth/email.ts` sends those).
 *
 *   sendEmail()        one email; every address in `to`, `cc` and `bcc` gets a message of its own
 *   sendEmailBatch()   the same email to up to 1,000 recipients, each addressed alone
 *   previewEmail()     a template email as one recipient would get it, without sending
 *   emailStatus()      where one message stands (from a background job, never a loop in a request)
 *
 * A template email (`template`) has `{{name}}` tags in its subject, html and text, and each
 * recipient brings its own values ("Hi {{firstName}}"). The platform fills them in for each
 * recipient and escapes every value in the html, so a value never adds markup. Never build one
 * html per person yourself.
 *
 * `stream`: `transactional` (the default) is an email a person's own action caused (a receipt, a
 * booking, a reminder they asked for). `marketing` is anything sent to a list (a newsletter, an
 * offer): the platform adds the owner's postal address and the recipient's own unsubscribe link.
 *
 * `idempotencyKey` is required: build it from YOUR record's id and what the email is
 * (`order-1042-receipt`). A retry with the same key and the same email sends nothing new.
 *
 * Every function resolves to `{ok: true, test, …}` or `{ok: false, problem, code, status, message}`;
 * it never throws into a page (except SiteKeyMissing: no Site Key on this machine, outside local
 * development). Branch on `problem`. `test: true` means nothing was sent: the editor's Preview, a
 * staging copy and local development never email anyone.
 */

export type EmailStream = 'transactional' | 'marketing';

export type EmailStatus =
  | 'scheduled'
  | 'held'
  | 'queued'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'bounced'
  | 'complained'
  | 'suppressed'
  | 'rejected'
  | 'failed'
  | 'cancelled';

export interface EmailMessage {
  id: string;
  /** Empty when a test message is read back with emailStatus(). */
  to: string;
  kind: 'to' | 'cc' | 'bcc';
  stream: EmailStream;
  status: EmailStatus;
  /** Why it ended so: `suppressed_bounce`, `suppressed_unsubscribe`, `bounced_hard`, … */
  reason: string | null;
  createdAt: string;
  scheduledAt: string | null;
  sentAt: string | null;
  updatedAt: string;
}

export interface EmailBatch {
  id: string;
  stream: EmailStream;
  status: 'scheduled' | 'held' | 'queued' | 'sending' | 'finished' | 'cancelled';
  /** Distinct recipients. */
  total: number;
  createdAt: string;
  scheduledAt: string | null;
}

/**
 * Why an email was not accepted. What to do with each: `docs/agent/email.md` "Problems to handle".
 *
 *   not_set_up              the owner hasn't set this app's sender (or has no sending domain)
 *   marketing_not_set_up    a newsletter needs the sender's postal address
 *   no_emails               the account has no emails, or this month's are used up
 *   marketing_not_included  the account's emails don't include newsletters
 *   domain_not_verified     the sending domain isn't verified (yet, or any more)
 *   paused                  sending is paused for the account
 *   daily_limit             today's sending limit is reached: `retryAfter` is the next day
 *   trial_recipient         during the free trial, the app emails only the account's own team
 *   try_later               busy or not answering: send again with the SAME key (`retryAfter` seconds)
 *   invalid                 the email itself can't be sent: an address, the subject, the body, the date
 *   conflict                this key was already used for a different email
 *   not_found               emailStatus(): not one of this app's messages
 */
export type EmailProblem =
  | 'not_set_up'
  | 'marketing_not_set_up'
  | 'no_emails'
  | 'marketing_not_included'
  | 'domain_not_verified'
  | 'paused'
  | 'daily_limit'
  | 'trial_recipient'
  | 'try_later'
  | 'invalid'
  | 'conflict'
  | 'not_found';

export interface EmailFailure {
  ok: false;
  problem: EmailProblem;
  /** The platform's code (`E_EMAIL_…`), for a log line. Branch on `problem`. */
  code: string;
  /** 0: the platform did not answer, or the email was refused here before any call. */
  status: number;
  /** For the owner or a log, never for a visitor. */
  message: string;
  /** Seconds to wait before sending again. */
  retryAfter?: number;
}

export type EmailResult<T> = ({ok: true; test: boolean} & T) | EmailFailure;

/** One `{{name}}` an email's template may hold. */
export interface EmailTemplateVariable {
  /** 1 to 64 letters, digits and `_`. */
  name: string;
  /** Refused without a value or a `default`. */
  required?: boolean;
  /** Used when a recipient's value is missing or empty. */
  default?: string;
  /** A link: the whole `href="{{name}}"`, with an absolute https, http or mailto value. */
  url?: boolean;
}

/**
 * Makes `subject`, `html` and `text` a template, filled per recipient. At most 50 variables. `ref`
 * is your own name for the email (`newsletter-42`), up to 128 letters, digits, `.`, `_`, `:`, `-`.
 */
export interface EmailTemplate {
  ref?: string;
  variables: EmailTemplateVariable[];
}

/** One recipient's values, by variable name: strings, at most 8 KB as JSON. */
export type EmailVariables = Record<string, string>;

interface EmailContent {
  subject: string;
  /** With `{{name}}` tags in subject, html and text: filled per recipient (above). */
  template?: EmailTemplate;
  /** `html`, `text` or both: 500,000 characters together at most, and the whole call 1 MB. */
  html?: string;
  text?: string;
  stream?: EmailStream;
  /** Where replies go, when not the sender's own reply address. */
  replyTo?: string;
  /** Up to 10 short labels of your own (`receipt`, `reminder`). */
  tags?: string[];
  /** Your own keys and values, kept with each message. Never a secret. */
  metadata?: Record<string, string>;
  /** Send it later: at most 30 days ahead. */
  scheduledAt?: Date | string;
  /** YOUR id for this email, 1 to 128 characters: a retry with it sends nothing new. */
  idempotencyKey: string;
}

export interface SendEmailInput extends EmailContent {
  /** 50 addresses at most across `to`, `cc` and `bcc`. */
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  /** With `template`: the values, the same for every address. */
  variables?: EmailVariables;
}

export interface SendEmailBatchInput extends EmailContent {
  /** 1 to 1,000. An address named twice gets one copy. `metadata` is added to the batch's own. */
  recipients: Array<
    string | {email: string; metadata?: Record<string, string>; variables?: EmailVariables}
  >;
}

export interface EmailPreviewInput {
  subject: string;
  html?: string;
  text?: string;
  template: EmailTemplate;
  /** One recipient's values. */
  variables?: EmailVariables;
}

export interface EmailPreview {
  subject: string;
  html: string | null;
  text: string | null;
}

/** The platform's ceilings for one call. */
export const MAX_EMAIL_RECIPIENTS = 50;
export const MAX_EMAIL_BATCH = 1000;
/** `html` and `text` together, in characters. */
export const MAX_EMAIL_BODY = 500_000;
/** One call's JSON, in bytes: the platform refuses a bigger request whole. */
const MAX_REQUEST_BYTES = 1024 * 1024;

const PROBLEMS: Record<string, EmailProblem> = {
  E_EMAIL_NOT_SET_UP: 'not_set_up',
  E_EMAIL_MARKETING_NOT_SET_UP: 'marketing_not_set_up',
  E_EMAIL_NO_PLAN: 'no_emails',
  E_EMAIL_LIMIT_REACHED: 'no_emails',
  E_EMAIL_MARKETING_NOT_INCLUDED: 'marketing_not_included',
  E_EMAIL_DOMAIN_NOT_VERIFIED: 'domain_not_verified',
  E_EMAIL_PAUSED: 'paused',
  E_EMAIL_DAILY_LIMIT: 'daily_limit',
  E_EMAIL_TRIAL_RECIPIENT: 'trial_recipient',
  E_EMAIL_RATE_LIMITED: 'try_later',
  E_EMAIL_UNAVAILABLE: 'try_later',
  E_EMAIL_INVALID: 'invalid',
  E_EMAIL_IDEMPOTENCY_KEY: 'invalid',
  E_EMAIL_IDEMPOTENCY_CONFLICT: 'conflict',
  E_EMAIL_NOT_FOUND: 'not_found',
};

/** A status the platform's own code doesn't explain (a validation error, a rate limit, an outage). */
const problemOf = (status: number): EmailProblem =>
  status === 422 || status === 413 || status === 400 ? 'invalid' : status === 404 ? 'not_found' : 'try_later';

const TIMEOUT_MS = 20000;

const invalid = (message: string): EmailFailure => ({
  ok: false,
  problem: 'invalid',
  code: 'E_EMAIL_INVALID',
  status: 0,
  message,
});

async function call<T>(
  requestUrl: string | URL,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  idempotencyKey?: string
): Promise<EmailResult<T>> {
  const key = config.siteKey;
  if (!key) throw new SiteKeyMissing();
  const json = method === 'POST' ? JSON.stringify(body) : undefined;
  if (json && new TextEncoder().encode(json).length > MAX_REQUEST_BYTES) {
    return invalid('The email is over 1 MB with its recipients and metadata. Send a smaller body, or fewer recipients a call.');
  }
  let res: Response;
  try {
    res = await fetch(`${platformOrigin(requestUrl)}/api/site/v1/email${path}`, {
      method,
      headers: {
        ...PLATFORM_HEADERS,
        authorization: `Bearer ${key}`,
        ...(method === 'POST' ? {'content-type': 'application/json'} : {}),
        ...(idempotencyKey ? {'idempotency-key': idempotencyKey} : {}),
      },
      ...(json ? {body: json} : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return {
      ok: false,
      problem: 'try_later',
      code: 'E_PLATFORM_UNREACHABLE',
      status: 0,
      message: 'Email did not answer. Send again with the same key.',
    };
  }
  const answer = (await res.json().catch(() => null)) as
    | {data?: {test?: boolean} & T; errors?: Array<{code?: string; message?: string; retryAfter?: number}>}
    | null;
  if (res.ok && answer?.data) return {...answer.data, ok: true, test: answer.data.test === true};
  const error = answer?.errors?.[0];
  const code = error?.code ?? `HTTP_${res.status}`;
  const wait = Number(res.headers.get('retry-after') ?? error?.retryAfter);
  return {
    ok: false,
    problem: PROBLEMS[code] ?? problemOf(res.status),
    code,
    status: res.status,
    message: error?.message ?? 'The email could not be sent.',
    ...(Number.isFinite(wait) && wait > 0 ? {retryAfter: Math.ceil(wait)} : {}),
  };
}

const list = (value: string | string[] | undefined): string[] =>
  (value === undefined ? [] : Array.isArray(value) ? value : [value]).map(a => String(a).trim());

/** What every send shares, as the platform reads it; or what is wrong with it. */
function contentOf(input: EmailContent): {content: Record<string, unknown>} | EmailFailure {
  const key = input.idempotencyKey?.trim();
  if (!key || key.length > 128 || !/^[\x21-\x7e]+$/.test(key)) {
    return invalid('idempotencyKey: 1 to 128 characters, no spaces. Build it from your own record id.');
  }
  if (!input.subject?.trim()) return invalid('subject is empty.');
  if (!input.html?.trim() && !input.text?.trim()) return invalid('html or text is required.');
  if ((input.html?.length ?? 0) + (input.text?.length ?? 0) > MAX_EMAIL_BODY) {
    return invalid(`html and text together: at most ${MAX_EMAIL_BODY.toLocaleString('en')} characters.`);
  }
  const at = input.scheduledAt === undefined ? null : new Date(input.scheduledAt);
  if (at && Number.isNaN(at.getTime())) return invalid('scheduledAt is not a date.');
  return {
    content: {
      subject: input.subject.trim(),
      ...(input.html?.trim() ? {html: input.html} : {}),
      ...(input.text?.trim() ? {text: input.text} : {}),
      ...(input.template ? {template: input.template} : {}),
      ...(input.stream ? {stream: input.stream} : {}),
      ...(input.replyTo ? {replyTo: input.replyTo.trim()} : {}),
      ...(input.tags?.length ? {tags: input.tags} : {}),
      ...(input.metadata && Object.keys(input.metadata).length ? {metadata: input.metadata} : {}),
      ...(at ? {scheduledAt: at.toISOString()} : {}),
    },
  };
}

const now = () => new Date().toISOString();

/** Local development (no Site Key on your own machine): the terminal shows what would have gone. */
function localMessage(to: string, kind: EmailMessage['kind'], input: EmailContent): EmailMessage {
  const at = now();
  return {
    id: `test_local_${crypto.randomUUID().replace(/-/g, '')}`,
    to,
    kind,
    stream: input.stream ?? 'transactional',
    status: 'delivered',
    reason: null,
    createdAt: at,
    scheduledAt: null,
    sentAt: at,
    updatedAt: at,
  };
}

function printLocal(input: EmailContent, recipients: number): void {
  console.log(
    [
      '────────── LOCAL DEVELOPMENT ONLY: this email was not sent ──────────',
      `  ${input.stream ?? 'transactional'} → ${recipients} recipient${recipients === 1 ? '' : 's'}`,
      `  subject: ${input.subject}`,
      '  (no Site Key on this machine, so nothing is emailed; a hosted site sends it)',
      '─────────────────────────────────────────────────────────────────────',
    ].join('\n')
  );
}

/**
 * Send one email. Call it AFTER your own record is saved (the order, the booking), with that
 * record's id in `idempotencyKey`, and never make the visitor's request fail because an email
 * didn't go: keep the record, tell the owner (`docs/agent/email.md`).
 */
export async function sendEmail(
  requestUrl: string | URL,
  input: SendEmailInput
): Promise<EmailResult<{messages: EmailMessage[]}>> {
  const to = list(input.to);
  const cc = list(input.cc);
  const bcc = list(input.bcc);
  if (!to.length || to.some(a => !a)) return invalid('to is empty.');
  if (to.length + cc.length + bcc.length > MAX_EMAIL_RECIPIENTS) {
    return invalid(`At most ${MAX_EMAIL_RECIPIENTS} addresses across to, cc and bcc. Use sendEmailBatch() for a list.`);
  }
  const made = contentOf(input);
  if ('ok' in made) return made;
  if (config.localDev) {
    printLocal(input, to.length + cc.length + bcc.length);
    return {
      ok: true,
      test: true,
      messages: [
        ...to.map(a => localMessage(a, 'to', input)),
        ...cc.map(a => localMessage(a, 'cc', input)),
        ...bcc.map(a => localMessage(a, 'bcc', input)),
      ],
    };
  }
  return call<{messages: EmailMessage[]}>(
    requestUrl,
    'POST',
    '/messages',
    {
      ...made.content,
      to,
      ...(cc.length ? {cc} : {}),
      ...(bcc.length ? {bcc} : {}),
      ...(input.variables ? {variables: input.variables} : {}),
    },
    input.idempotencyKey.trim()
  );
}

/**
 * Send the same email to many people, each addressed alone. From a background job
 * (`background-jobs.md`), never from a visitor's request. A list over 1,000 is several calls, each
 * with its own key (`news-42-part-3`); a refused batch sends nothing.
 */
export async function sendEmailBatch(
  requestUrl: string | URL,
  input: SendEmailBatchInput
): Promise<EmailResult<{batch: EmailBatch}>> {
  const recipients = (input.recipients ?? []).map(r =>
    typeof r === 'string'
      ? {email: r.trim()}
      : {
          email: String(r.email).trim(),
          ...(r.metadata ? {metadata: r.metadata} : {}),
          ...(r.variables ? {variables: r.variables} : {}),
        }
  );
  if (!recipients.length || recipients.some(r => !r.email)) return invalid('recipients is empty.');
  if (recipients.length > MAX_EMAIL_BATCH) {
    return invalid(`At most ${MAX_EMAIL_BATCH} recipients a call. Send the rest in further calls, each with its own key.`);
  }
  const made = contentOf(input);
  if ('ok' in made) return made;
  if (config.localDev) {
    printLocal(input, recipients.length);
    return {
      ok: true,
      test: true,
      batch: {
        id: `test_local_${crypto.randomUUID().replace(/-/g, '')}`,
        stream: input.stream ?? 'transactional',
        status: 'finished',
        total: new Set(recipients.map(r => r.email.toLowerCase())).size,
        createdAt: now(),
        scheduledAt: null,
      },
    };
  }
  return call<{batch: EmailBatch}>(
    requestUrl,
    'POST',
    '/batches',
    {...made.content, recipients},
    input.idempotencyKey.trim()
  );
}

/** Local development: the values filled in, as the platform would roughly fill them. */
function localPreview(input: EmailPreviewInput): EmailPreview {
  const byName = new Map(input.template.variables.map(v => [v.name, v]));
  const value = (name: string) => input.variables?.[name] || byName.get(name)?.default || '';
  const escape = (v: string) =>
    v.replace(/[&<>"'`]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&#34;', "'": '&#39;', '`': '&#96;'})[c]!);
  const fill = (source: string | undefined, as: (v: string) => string) =>
    source === undefined ? null : source.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => as(value(name)));
  return {
    subject: fill(input.subject, v => v.replace(/[\r\n]+/g, ' ')) ?? '',
    html: fill(input.html, escape),
    text: fill(input.text, v => v),
  };
}

/**
 * A template email as one recipient would get it, without the newsletter footer, or the problem
 * a send would have (`invalid`, with the field and rule in `message`). Sends nothing and costs no
 * email. For an admin's "Preview" button and before saving a template; a few a minute per site.
 */
export async function previewEmail(
  requestUrl: string | URL,
  input: EmailPreviewInput
): Promise<EmailResult<{preview: EmailPreview}>> {
  if (!input.subject?.trim()) return invalid('subject is empty.');
  if (!input.html?.trim() && !input.text?.trim()) return invalid('html or text is required.');
  if (!input.template) return invalid('template is required.');
  if (config.localDev) return {ok: true, test: true, preview: localPreview(input)};
  return call<{preview: EmailPreview}>(requestUrl, 'POST', '/previews', {
    subject: input.subject,
    ...(input.html?.trim() ? {html: input.html} : {}),
    ...(input.text?.trim() ? {text: input.text} : {}),
    template: input.template,
    ...(input.variables ? {variables: input.variables} : {}),
  });
}

/** Where one message stands. `id` is a message id that sendEmail() answered. */
export async function emailStatus(
  requestUrl: string | URL,
  id: string
): Promise<EmailResult<{message: EmailMessage}>> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return {ok: false, problem: 'not_found', code: 'E_EMAIL_NOT_FOUND', status: 0, message: 'Not a message id.'};
  }
  if (config.localDev) {
    if (!id.startsWith('test_local_')) {
      return {ok: false, problem: 'not_found', code: 'E_EMAIL_NOT_FOUND', status: 0, message: 'Not a message of this machine.'};
    }
    return {ok: true, test: true, message: {...localMessage('', 'to', {subject: '', idempotencyKey: id}), id}};
  }
  return call<{message: EmailMessage}>(requestUrl, 'GET', `/messages/${id}`);
}
