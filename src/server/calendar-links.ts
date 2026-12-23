import {calendarDeps} from './google-calendar';

/**
 * Calendar links (`.ics`) a host pastes: the private address Google, iCloud, Outlook, Fastmail or Proton gives for one
 * calendar. Reading them is the one place this site fetches an address a person typed, so (docs/agent/security.md):
 *
 *   - never the text as typed: it must match one provider's own form exactly, and the address is built again from the
 *     parts that matched (`cleanLink`), again before every read;
 *   - https, no port, no user, no other query, a fixed list of hosts;
 *   - a redirect is followed only to an address that passes the same test, twice at most;
 *   - a timeout, at most LINK_BYTES read, and the answer must be a calendar (src/server/ics-read.ts).
 *
 * A link opens the calendar for whoever has it: it is kept on the server only, never sent to a browser, logged or audited.
 */

export type LinkProvider = 'google' | 'icloud' | 'outlook' | 'fastmail' | 'proton';
export interface CalendarLink {
  url: string;
  provider: LinkProvider;
}

export const LINK_TIMEOUT_MS = 10_000;
const LINK_BYTES = 5 * 1024 * 1024;
const REDIRECTS_MAX = 2;
const LINK_LENGTH = 1000;

/** One path segment, still encoded as it came: no `/`, `\`, `..`, and nothing that isn't plain in an address. */
const SEG = "(?:[A-Za-z0-9._~@!$&'()*+,;=:-]|%[0-9A-Fa-f]{2}){1,500}";
const FORMS: {provider: LinkProvider; host: RegExp; path: RegExp; query?: readonly string[]}[] = [
  {provider: 'google', host: /^calendar\.google\.com$/, path: new RegExp(`^/calendar/ical/${SEG}/(?:public|private-[A-Za-z0-9]{8,80})/(?:basic|full)\\.ics$`)},
  {provider: 'icloud', host: /^p\d{1,4}-caldav\.icloud\.com$/, path: new RegExp(`^/published/2/${SEG}$`)},
  {provider: 'outlook', host: /^outlook\.(?:live|office|office365)\.com$/, path: new RegExp(`^/owa/calendar/${SEG}(?:/${SEG}){1,3}/calendar\\.ics$`)},
  {provider: 'fastmail', host: /^user\.fm$/, path: new RegExp(`^/calendar/v1-${SEG}(?:/${SEG})?$`)},
  {provider: 'proton', host: /^calendar\.proton\.me$/, path: new RegExp(`^/api/calendar/v1/url/${SEG}/calendar\\.ics$`), query: ['CacheKey', 'PassphraseKey']},
];

/** The link as one of the providers gives it, built again from its parts; null = not one of theirs. Pure. */
export function cleanLink(raw: string): CalendarLink | null {
  const typed = raw.trim();
  if (!typed || typed.length > LINK_LENGTH || /[\s\\]/.test(typed)) return null;
  let url: URL;
  try {
    url = new URL(typed.replace(/^webcals?:\/\//i, 'https://'));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
  const form = FORMS.find(f => f.host.test(url.hostname));
  if (!form || !form.path.test(url.pathname) || /%2e|%2f|%5c|%00/i.test(url.pathname) || url.pathname.split('/').some(s => s === '.' || s === '..')) return null;
  const query = new URLSearchParams();
  for (const key of form.query ?? []) {
    const value = url.searchParams.get(key);
    if (!value || value.length > 300 || !/^[A-Za-z0-9+/=_-]+$/.test(value)) return null;
    query.set(key, value);
  }
  const clean = `https://${url.hostname}${url.pathname}${query.size ? `?${query}` : ''}`;
  return clean.length <= LINK_LENGTH ? {url: clean, provider: form.provider} : null;
}

export type LinkProblem = 'link_gone' | 'link_bad' | 'link_big';
/** `problem: null` = passing: tried again at the next read. */
export type LinkAnswer = {ok: true; text: string} | {ok: false; problem: LinkProblem | null};
const no = (problem: LinkProblem | null): LinkAnswer => ({ok: false, problem});

async function textOf(res: Response): Promise<string | null> {
  if (Number(res.headers.get('content-length') ?? 0) > LINK_BYTES) return null;
  const reader = res.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let [size, text] = [0, ''];
  for (;;) {
    const {done, value} = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > LINK_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    text += decoder.decode(value, {stream: true});
  }
}

/** The calendar's text. Never a throw, and nothing about the link in an answer or a log. */
export async function readLink(link: string, timeoutMs = LINK_TIMEOUT_MS): Promise<LinkAnswer> {
  let at = cleanLink(link);
  if (!at) return no('link_gone');
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    for (let hop = 0; ; hop++) {
      const res = await calendarDeps.fetch(at.url, {method: 'GET', headers: {accept: 'text/calendar'}, redirect: 'manual', signal});
      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => undefined);
        const to: string | null = res.headers.get('location');
        // Sent somewhere else (a sign-in page): it isn't shared any more.
        const next: CalendarLink | null = to && URL.canParse(to, at.url) ? cleanLink(new URL(to, at.url).href) : null;
        if (!next || hop >= REDIRECTS_MAX) return no('link_gone');
        at = next;
        continue;
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return no(res.status === 429 || res.status >= 500 || res.status === 408 ? null : 'link_gone');
      }
      const text = await textOf(res);
      return text === null ? no('link_big') : {ok: true, text};
    }
  } catch {
    console.error(`[calendar] ${at.provider} link: unreachable`);
    return no(null);
  }
}
