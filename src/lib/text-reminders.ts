/** Text reminders (`/site-api/text-reminders`): what the dashboard and the Site API share. Browser-safe. */
export type TextKey = 'TWILIO_ACCOUNT_SID' | 'TWILIO_AUTH_TOKEN' | 'TWILIO_FROM';
export type TextsState = 'ready' | 'missing' | 'invalid';

export interface TextReminders {
  on: boolean;
  /** The site secrets, never their values. */
  keys: {name: TextKey; state: TextsState}[];
  /** Clients get at least one reminder email: a text goes with it. */
  reminds: boolean;
  /** The newest text that didn't go out, in the last 30 days, when none went out since; `code`: Twilio's own number for it, or ours. */
  problem: {code: string; at: string} | null;
}

/** What went wrong, for the owner. Codes: https://www.twilio.com/docs/api/errors */
const PROBLEMS: Record<string, string> = {
  '20003': 'Twilio refused the keys. Copy them again from your Twilio account.',
  '21408': 'Twilio may not send to that country yet. Allow it in Twilio, under Geo permissions.',
  '21608': 'Your Twilio account is a trial: it only sends to numbers you confirmed there.',
  '21606': 'The number in TWILIO_FROM can’t send texts.',
  '21659': 'The number in TWILIO_FROM isn’t in your Twilio account.',
  no_keys: 'A Twilio key is missing on the Secrets page.',
  timeout: 'Twilio did not answer.',
  network: 'Twilio could not be reached.',
};
/** The client's own doing, or their number's: nothing for the owner to fix. */
export const CLIENT_CODES = ['21610', '21211', '21614'];
export const textProblem = (code: string): string => PROBLEMS[code] ?? `Twilio refused a text (${code.replace('http_', 'answer ')}).`;
