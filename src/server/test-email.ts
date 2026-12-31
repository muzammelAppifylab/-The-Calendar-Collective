import {answersIn, answerTag, type Recipient, TEMPLATE_VARIABLES, VARIABLES} from '../lib/automations';
import type {BookingSettings} from '../lib/booking';
import {offered, offeredOne, SOURCE} from '../lib/i18n/languages';
import {newsProblem} from '../lib/news';
import {type OwnTexts, ownText} from '../lib/own-texts';
import {SiteKeyMissing} from '../platform/api';
import {sha256Hex} from '../platform/auth/encoding';
import {type EmailTemplate, sendEmail} from '../platform/email';
import {ruleText} from './automations';
import {baseUrl, bookLinkHtml, formatWhen, noticeHtml, SEE_BOOKING, siteLink, whenTag} from './booking-notices';
import {type ClientLanguage, clientLanguage} from './client-language';
import {noteEmailSent} from './email-status';
import {filled} from './email-values';
import {whereLine} from './locations';

/** A booking email's text as it is in the form now: nothing here is saved. */
export interface DraftEmail {
  subject: string;
  body: string;
  recipient: Recipient;
  answerFallback: string;
  /** Its texts in other languages, and which one to see: one clients are offered, else their first. */
  texts?: OwnTexts;
  language?: string;
  /** A client's email with a button: "Yes, I'm coming", or "Rate your appointment". */
  askAttending?: boolean;
  askRating?: boolean;
  /** It brings the client back, so the real one goes as news (`bringsBack`). */
  news?: boolean;
}

/** Maria's booking, in the language of who reads it. */
const samples = (language: ClientLanguage): Record<string, string> => ({
  ...Object.fromEntries(VARIABLES.map(v => [v.name, v.sample])),
  // A link that opens: which service it would be isn't known here.
  booking_url: siteLink('/'),
  ...(language.lang === SOURCE
    ? {}
    : {
        when: formatWhen(new Date('2026-11-02T09:30:00Z'), 'Europe/London', whenTag(language)),
        duration: language.t('mail.duration', {count: 30}),
        location: whereLine({kind: 'PLATFORM_MEETING', value: null}, {platform: true}, false, undefined, language.own),
      }),
});

/**
 * The draft with the sample values, as `sendRuleEmail` makes the real one: what "Preview" shows and "Send me a test" sends. Its
 * button opens this site's home page: there is no booking to answer about.
 */
export function sampleEmail(draft: DraftEmail, ref: string, settings: BookingSettings) {
  const {recipient} = draft;
  const toClient = recipient === 'guest';
  const langs = offered(settings);
  const language = clientLanguage(toClient ? (offeredOne(draft.language, langs) ?? langs[0]!) : SOURCE, settings);
  const {subject, body, written} = ruleText({rule: draft, booking: {firstName: 'Maria', lastName: 'Lopez'}}, language, langs[0]);
  const ask = !toClient ? null : draft.askAttending ? {name: 'coming', label: language.t('coming.yes')} : draft.askRating ? {name: 'rating', label: language.t('mail.rate.open')} : null;
  const link = recipient === 'host' ? siteLink('/dashboard/bookings') : ask ? `{{${ask.name}_url}}` : null;
  const answers = answersIn(`${subject}\n${body}`).map(answerTag);
  const fallback = (toClient && ownText(draft.texts, 'answerFallback', language.lang)) || draft.answerFallback;
  const template: EmailTemplate = {
    ref: `${ref}${language.lang === SOURCE ? '' : `-${language.lang}`}${ask ? `-${ask.name}` : ''}`,
    variables: [...TEMPLATE_VARIABLES, ...answers.map(name => ({name})), ...(ask ? [{name: `${ask.name}_url`, url: true}] : [])],
  };
  return {
    subject,
    text: link ? `${body}\n\n${ask ? `${ask.label}: ` : ''}${link}` : body,
    html: bookLinkHtml(noticeHtml(body, [], link, ask?.label ?? SEE_BOOKING, written, language.lang), written === language.lang ? language.t : clientLanguage(written, settings).t),
    template,
    variables: {...samples(language), ...Object.fromEntries(answers.map(name => [name, fallback || '(their answer)'])), ...(ask ? {[`${ask.name}_url`]: siteLink('/')} : {})} as Record<string, string>,
  };
}

/** Where a test differs from news, which goes on by itself later. */
const TEST_PROBLEMS: Record<string, string> = {
  daily_limit: 'Today’s sending limit is reached. Try again tomorrow.',
  try_later: 'The email service is busy. Try again in a minute.',
  trial_recipient: 'During the free trial, emails only reach your account’s own team, and this address isn’t in it.',
};

/** Without an address of their own (the site's owner): the dashboard adds the way there (`no_address`). */
export const NO_ADDRESS = 'Add the owner’s email in Booking settings first: your account has none here.';
export const NOT_CONNECTED = 'Email isn’t connected here.';

/** For a call to the email service that throws without a Site Key: null then. */
export const noKey = (error: unknown): null => {
  if (error instanceof SiteKeyMissing) return null;
  throw error;
};

export type TestOutcome = {ok: true; test: boolean} | {ok: false; message: string; status: 409 | 503};

interface TestContent {
  subject: string;
  text: string;
  html: string;
  template: EmailTemplate;
  variables: Record<string, string>;
}

/** One test to `to`, the asker's own address. It is no booking's email, so no log of sent emails and no problem changes for it. */
export async function sendTest(kind: string, userId: number, to: string, content: TestContent, news: boolean): Promise<TestOutcome> {
  // Pressed twice in the same minute: one email. Later it goes again, as they asked.
  const print = await sha256Hex(JSON.stringify([to, news, content]));
  try {
    const sent = await sendEmail(baseUrl(), {
      ...content,
      ...(news ? {stream: 'marketing' as const} : {}),
      variables: filled(content.variables),
      to,
      idempotencyKey: `${kind}-${userId}-${print.slice(0, 24)}-${Math.floor(Date.now() / 60_000)}`,
    });
    if (!sent.ok) return {ok: false, message: TEST_PROBLEMS[sent.problem] ?? newsProblem(sent.problem)!, status: sent.problem === 'try_later' ? 503 : 409};
    if (sent.messages.some(m => m.status === 'suppressed')) {
      return {ok: false, message: news ? 'Your own address unsubscribed from these emails, or can’t be reached.' : 'Your own address can’t be reached: an earlier email to it came back.', status: 409};
    }
    // News goes out again: a notice that it doesn't would stay until the next real one.
    if (news && !sent.test) await noteEmailSent(true);
    return {ok: true, test: sent.test};
  } catch (error) {
    if (error instanceof SiteKeyMissing) return {ok: false, message: NOT_CONNECTED, status: 503};
    throw error;
  }
}

export function sendTestEmail(userId: number, to: string, draft: DraftEmail, settings: BookingSettings): Promise<TestOutcome> {
  const content = sampleEmail(draft, 'automation-test', settings);
  return sendTest('automation-test', userId, to, {...content, subject: `[Test] ${content.subject}`}, draft.news === true);
}
