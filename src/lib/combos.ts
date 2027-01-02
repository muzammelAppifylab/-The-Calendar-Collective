/** Services a client may add to a booking, done one after the other. Shared by the booking page, the dashboard and the server. */

import type {OwnTexts} from './own-texts';

/** Other services one service may be combined with. */
export const COMBOS_MAX = 5;

/** One of them, as the booking page offers it. */
export interface ComboService {
  slug: string;
  title: string;
  durationMin: number;
  /** Its title in other languages (src/lib/own-texts.ts). */
  texts?: OwnTexts;
}

/** `GET /site-api/combos`: a service the owner may pick, for the form. */
export interface ComboChoice {
  id: number;
  title: string;
  durationMin: number;
  /** Not published yet: clients can't add it until it is. */
  live: boolean;
  /** Waits for the host's answer (approval, or several offered times): clients can't add it. */
  asks: boolean;
  /** "Clients sign in to book": only with a service that has it the same. */
  requireAccount: boolean;
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** `['…']` in a body, or `a,b` in a query: none = []; undefined = not a list of them. */
export function parseExtras(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null || raw === '') return [];
  const list = typeof raw === 'string' ? raw.split(',') : raw;
  if (!Array.isArray(list) || list.length > COMBOS_MAX || !list.every(s => typeof s === 'string' && s.length <= 100 && SLUG_RE.test(s))) return undefined;
  return [...new Set(list as string[])];
}
