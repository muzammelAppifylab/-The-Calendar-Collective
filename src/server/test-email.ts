import {answersIn, answerTag, type Recipient, VARIABLES} from '../lib/automations';
import {newsProblem} from '../lib/news';
import {SiteKeyMissing} from '../platform/api';
import {sha256Hex} from '../platform/auth/encoding';
import {sendEmail} from '../platform/email';
import {baseUrl, noticeHtml, siteLink} from './booking-notices';
import {filled} from './email-values';

/** A booking email's text as it is in the form now: nothing here is saved. */
export interface DraftEmail {
  subject: string;
  body: string;
  recipient: Recipient;
  answerFallback: string;
}

/** The draft with the sample values: what "Preview" shows and "Send me a test" sends. */
export function sampleEmail({subject, body, recipient, answerFallback}: DraftEmail, ref: string) {
  const link = recipient === 'host' ? siteLink('/dashboard/bookings') : null;
  const answers = answersIn(`${subject}\n${body}`).map(answerTag);
  return {
    subject,
    text: link ? `${body}\n\n${link}` : body,
    html: noticeHtml(body, [], link),
    template: {ref, variables: [...VARIABLES.map(v => v.name), ...answers].map(name => ({name}))},
    variables: Object.fromEntries([...VARIABLES.map(v => [v.name, v.sample]), ...answers.map(name => [name, answerFallback || '(their answer)'])]) as Record<string, string>,
  };
}

/** Where a test differs from news, which goes on by itself later. */
const TEST_PROBLEMS: Record<string, string> = {
  daily_limit: 'Today’s sending limit is reached. Try again tomorrow.',
  try_later: 'The email service is busy. Try again in a minute.',
  trial_recipient: 'During the free trial, emails only reach your account’s own team, and this address isn’t in it.',
};

export type TestOutcome = {ok: true; test: boolean} | {ok: false; message: string; status: 409 | 503};

/** One test to `to`, the asker's own address. It is no booking's email, so no log of sent emails and no problem notice changes. */
export async function sendTestEmail(userId: number, to: string, draft: DraftEmail): Promise<TestOutcome> {
  const content = sampleEmail(draft, 'automation-test');
  // Pressed twice in the same minute: one email. Later it goes again, as they asked.
  const print = await sha256Hex(JSON.stringify([to, draft.subject, draft.body, draft.recipient, draft.answerFallback]));
  try {
    const sent = await sendEmail(baseUrl(), {
      ...content,
      subject: `[Test] ${content.subject}`,
      variables: filled(content.variables),
      to,
      idempotencyKey: `automation-test-${userId}-${print.slice(0, 24)}-${Math.floor(Date.now() / 60_000)}`,
    });
    if (!sent.ok) return {ok: false, message: TEST_PROBLEMS[sent.problem] ?? newsProblem(sent.problem)!, status: sent.problem === 'try_later' ? 503 : 409};
    if (sent.messages.some(m => m.status === 'suppressed')) return {ok: false, message: 'Your own address can’t be reached: an earlier email to it came back.', status: 409};
    return {ok: true, test: sent.test};
  } catch (error) {
    if (error instanceof SiteKeyMissing) return {ok: false, message: 'Email isn’t connected here.', status: 503};
    throw error;
  }
}
