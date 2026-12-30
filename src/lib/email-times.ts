import {BOOKING_LIMITS as L} from './booking';

/**
 * Free times written into an email by hand (`src/portal/screens/email-times.tsx`): each a link that opens the booking page
 * on that time. Nothing is kept: a time somebody else took by then opens the calendar instead. Pure.
 */
export interface EmailTimesInput {
  /** `https://example.com`. */
  origin: string;
  slug: string;
  title: string;
  /** The chosen starts (ISO), in any order. */
  starts: readonly string[];
  /** The client's zone: what the times are written in. */
  timezone: string;
  /** Minutes, when the service has several lengths; null = its own. */
  duration: number | null;
  /** A single-use link's token: it stays after the `#`, which browsers never send to a server. */
  token: string | null;
}

/** The booking page opened on one time (`start`), or on its calendar. */
export function timeLink(p: Pick<EmailTimesInput, 'origin' | 'slug' | 'duration' | 'token'>, start: string | null): string {
  const query = [
    ...(p.token ? ['link'] : []),
    ...(start ? [`time=${new Date(start).toISOString().replace('.000Z', 'Z')}`] : []),
    ...(p.duration ? [`duration=${p.duration}`] : []),
  ].join('&');
  return `${p.origin}/book/${encodeURIComponent(p.slug)}/${query ? `?${query}` : ''}${p.token ? `#${p.token}` : ''}`;
}

/** "2:00 PM", in the client's zone. */
export const clockLabel = (start: string, timezone: string): string =>
  new Intl.DateTimeFormat('en-US', {hour: 'numeric', minute: '2-digit', timeZone: timezone}).format(new Date(start)).replace(/\s/g, ' ');

/** "Tue, Dec 29, 2:00 PM", in the client's zone. */
export function timeLabel(start: string, timezone: string): string {
  const day = new Intl.DateTimeFormat('en-US', {weekday: 'short', day: 'numeric', month: 'short', timeZone: timezone}).format(new Date(start));
  return `${day}, ${clockLabel(start, timezone)}`;
}

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export interface EmailTimes {
  lines: {start: string; label: string; url: string}[];
  /** "See all times": the calendar. */
  all: string;
  text: string;
  html: string;
}

export function emailTimes(p: EmailTimesInput): EmailTimes {
  const starts = [...new Set(p.starts)].sort((a, b) => Date.parse(a) - Date.parse(b)).slice(0, L.emailTimes);
  const lines = starts.map(start => ({start, label: timeLabel(start, p.timezone), url: timeLink(p, start)}));
  const all = timeLink(p, null);
  const zone = p.timezone.replaceAll('_', ' ');
  const intro = `Times for ${p.title} (time zone: ${zone}):`;
  return {
    lines,
    all,
    text: [intro, '', ...lines.map(l => `${l.label}\n${l.url}\n`), `See all times\n${all}`].join('\n'),
    html: [`<p>${escape(intro)}</p>`, '<ul>', ...lines.map(l => `<li><a href="${escape(l.url)}">${escape(l.label)}</a></li>`), '</ul>', `<p><a href="${escape(all)}">See all times</a></p>`].join(''),
  };
}
