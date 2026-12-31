/**
 * Emails to contacts who said yes to them (docs/FEATURE-LIST.md C45, C47, C36): the words, limits and checks the Site API
 * (`src/server/campaigns.ts`, `src/server/routes/contact-emails.ts`) and the Contacts screen share. Browser-safe.
 */
export const NEWS_LIMITS = {
  subject: 150,
  body: 8000,
  /** The owner's words beside the tick box. */
  wording: 200,
  /** People picked one by one. */
  people: 100,
  /** Automatic messages a site keeps. */
  messages: 10,
  days: {min: 1, max: 730},
  unfinishedHours: {min: 1, max: 48},
  page: 25,
} as const;

export const DEFAULT_WORDING = 'Email me news and offers. I can stop them at any time.';
export const UNFINISHED_WORDING = 'Email me once if I don’t finish booking.';

export const FIRST_NAME_TAG = '{{first_name}}';

/** A subject or text for reading in a list: `Hi [first name]`. */
export const readableNews = (text: string): string => text.replace(/\{\{\s*first_name\s*\}\}/g, '[first name]');

/** What is wrong with the tags of a subject or text, or null: the first name is the only one. */
export function newsTextProblem(text: string): string | null {
  const rest = text.replace(/\{\{\s*first_name\s*\}\}/g, '');
  return rest.includes('{{') || rest.includes('}}') ? `Only ${FIRST_NAME_TAG} can be filled in.` : null;
}

/** Who an email goes to: always only those who said yes. */
export type Audience = {to: 'all'} | {to: 'list'; listId: number} | {to: 'people'; ids: string[]};

export interface AudienceCount {
  /** They said yes and get it. */
  yes: number;
  /** In the list or picked, without a yes (or without an address); null for everybody. */
  leftOut: number | null;
}

export type CampaignStatus = 'sending' | 'sent' | 'stopped';

export interface CampaignItem {
  id: number;
  subject: string;
  body: string;
  /** Sent by an automatic message. */
  automatic: boolean;
  status: CampaignStatus;
  /** Why it waits or stopped, in words for staff; null = nothing is wrong. */
  problem: string | null;
  total: number;
  sent: number;
  /** They stopped their yes, or were erased, before their turn. */
  leftOut: number;
  by: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export const MOMENTS = ['after_last', 'after_first', 'date_field'] as const;
export type Moment = (typeof MOMENTS)[number];
export const MOMENT_LABELS: Record<Moment, string> = {
  after_last: 'Days after their last appointment',
  after_first: 'Days after their first appointment',
  date_field: 'Every year on a date you keep',
};

/** What a new automatic email starts with. `site`: where clients book. */
export function readyNews(moment: Moment, site: string): {subject: string; body: string} {
  const text = (subject: string, ...paragraphs: string[]) => ({subject, body: [`Hi ${FIRST_NAME_TAG},`, ...paragraphs].join('\n\n')});
  const book = `Choose a time that suits you: ${site}`;
  switch (moment) {
    case 'after_last':
      return text('We would love to see you again', 'It has been a while since your last appointment. We would love to see you again.', book);
    case 'after_first':
      return text('Thank you for your first appointment', 'Thank you for coming to us for the first time. We hope you liked it.', book);
    default:
      return text('Happy birthday', 'Happy birthday from all of us! We wish you a lovely day.');
  }
}

export interface AutoMessage {
  id: number;
  moment: Moment;
  days: number;
  fieldId: number | null;
  /** The date field's name. */
  field: string | null;
  subject: string;
  body: string;
  active: boolean;
  /** Emails it sent so far (of the last 90 days). */
  sent: number;
}

/** `30 days after their last appointment` */
export function describeMoment(m: Pick<AutoMessage, 'moment' | 'days' | 'field'>): string {
  if (m.moment === 'date_field') return `Every year on “${m.field ?? 'a date'}”`;
  return `${m.days} ${m.days === 1 ? 'day' : 'days'} after their ${m.moment === 'after_first' ? 'first' : 'last'} appointment`;
}

/** The news emails' screen in one read. */
export interface NewsOverview {
  /** People with a yes. */
  yes: number;
  messages: AutoMessage[];
}

/** Our words for why a list isn't going out (`docs/agent/email.md` › Problems to handle); never the platform's. */
export const NEWS_PROBLEMS: Record<string, string> = {
  not_set_up: 'Email isn’t set up yet: do it on this app’s Plugins tab in your dashboard, then send again.',
  marketing_not_set_up: 'News emails need your postal address: add it to the sender on the Plugins page, then send again.',
  marketing_not_included: 'Your emails don’t include news emails. The Plugins page of your dashboard has the choices.',
  no_emails: 'Your account has no emails left this month. Add emails on the Plugins page, then send again.',
  domain_not_verified: 'Your sending domain isn’t verified yet: finish it on the Plugins page, then send again.',
  paused: 'Email sending is paused for your account. Your dashboard says why.',
  daily_limit: 'Today’s sending limit is reached. The rest goes out over the next days by itself.',
  trial_recipient: 'During the free trial, emails only reach your own team. Send again once your plan is active.',
  try_later: 'The email service is busy. It goes on by itself in a few minutes.',
};
export const newsProblem = (code: string | null): string | null => (code ? (NEWS_PROBLEMS[code] ?? 'The email service refused this email. Check its text, then send it again.') : null);
