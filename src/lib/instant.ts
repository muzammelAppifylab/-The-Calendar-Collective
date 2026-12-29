import type {OwnTexts} from './own-texts';

/** "Connect now" (K5) and the waiting list (K15): what their pages, the Site API and the dashboard share. Browser-safe. */
export const CONNECT_LIMITS = {
  /** Minutes "I'm available now" lasts at most. */
  hostMin: 120,
  /** Seconds a client waits at most. */
  waitSec: 180,
  /** Seconds after which a client's page that stopped asking counts as closed. */
  goneSec: 45,
  /** The same for a host's dashboard: a browser lets a hidden tab ask once a minute. */
  hostGoneSec: 150,
  /** Seconds between two questions of an open page while nothing tells it (the owner has no Realtime pack), and while something does. */
  askSec: 10,
  liveSec: 30,
  name: 80,
} as const;

/** `/connect/<ref>/`: the client's waiting page. */
export interface ConnectPage {
  title: string;
  /** Written in the other languages the owner offers (own-texts.ts); only then. */
  texts?: OwnTexts;
  slug: string;
  state: 'waiting' | 'taken' | 'nobody';
  /** `taken`: the way into the meeting. */
  joinPath: string | null;
  /** The meeting is recorded. */
  recorded?: boolean;
  /** When it stops waiting. */
  until: string;
  /** What they asked in; missing = the site's default. */
  language?: string;
}

/** The host's side: whether they are available, and who asks. */
export interface ConnectMine {
  /** Services of theirs clients may ask for; 0 = nothing to be available for. */
  services: number;
  until: string | null;
  requests: {id: number; name: string; title: string; durationMin: number; since: string}[];
}

export const WAIT_LIMITS = {
  /** Days one entry may span. */
  days: 60,
  /** People waiting for one service. */
  people: 200,
  /** Times offered to one person before they are taken off the list. */
  offers: 3,
} as const;

/** `/waiting/<ref>/`: one person's place on a waiting list. */
export interface WaitingPage {
  title: string;
  /** Written in the other languages the owner offers (own-texts.ts); only then. */
  texts?: OwnTexts;
  from: string;
  until: string;
  /** The time kept for them now. */
  offer: {start: string; until: string; path: string} | null;
  /** What they joined in; missing = the site's default. */
  language?: string;
}

export interface WaitingRow {
  id: number;
  name: string;
  email: string;
  from: string;
  until: string;
  since: string;
  offerStart: string | null;
  offerUntil: string | null;
}
