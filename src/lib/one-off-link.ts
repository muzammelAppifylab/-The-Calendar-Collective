import {LINK_TOKEN_RE} from './booking';

/**
 * A single-use link's token in the browser. It comes in the address's fragment (never sent to a server), is kept for this
 * tab, and goes out only in a header or a JSON body.
 */

/** The header a link's token is sent in (a one-off meeting's page and times). */
export const LINK_HEADER = 'x-booking-link';
/** The cookie a one-off meeting's own page is opened with: for that page's address only. */
export const LINK_COOKIE = 'booking_link';

/** Answers that end a link for good. */
export const LINK_CODES: ReadonlySet<string> = new Set(['link_not_found', 'link_used', 'link_expired']);

const linkKey = (slug: string) => `one-off-link:${slug}`;

/** From the address fragment (then kept for this tab and stripped from the address, so it is never copied, bookmarked or shared from here), else the one this tab kept. */
export function takeLinkToken(slug: string): string | null {
  const fromHash = window.location.hash.slice(1);
  try {
    if (LINK_TOKEN_RE.test(fromHash)) {
      sessionStorage.setItem(linkKey(slug), fromHash);
      // Keep `history.state`: the client router keeps its own entry data there.
      history.replaceState(history.state, '', `${window.location.pathname}${window.location.search}`);
      return fromHash;
    }
    const kept = sessionStorage.getItem(linkKey(slug));
    return kept && LINK_TOKEN_RE.test(kept) ? kept : null;
  } catch {
    return LINK_TOKEN_RE.test(fromHash) ? fromHash : null;
  }
}

export function forgetLinkToken(slug: string): void {
  try {
    sessionStorage.removeItem(linkKey(slug));
  } catch {
    // Nothing kept.
  }
}

/** The token a page request's cookies hold; null = none. */
export function linkCookieOf(cookies: string | null): string | null {
  const token = /(?:^|;\s*)booking_link=([^;]*)/.exec(cookies ?? '')?.[1] ?? '';
  return LINK_TOKEN_RE.test(token) ? token : null;
}
