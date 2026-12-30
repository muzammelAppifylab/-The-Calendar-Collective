import {SOURCE} from './languages';
import type {BrowserSay} from './translate';

/** Times as the booking emails write them (`2:30 PM` in English, `14:30` in German), so a page and its email say the same. */
export const clockTag = (t?: Pick<BrowserSay, 'lang' | 'tag'>): string => (!t || t.lang === SOURCE ? 'en-US' : t.tag);
export const CLOCK = {hour: 'numeric', minute: '2-digit'} as const;

/** For the pages that always wrote their dates the British way in English, whatever the browser: they still do. */
export const dateTag = (t?: Pick<BrowserSay, 'lang' | 'tag'>): string => (!t || t.lang === SOURCE ? 'en-GB' : t.tag);

type Tongue = Pick<BrowserSay, 'lang' | 'tag'>;
/** "2:30 PM", in a zone. */
export const timeIn = (t: Tongue, at: string | Date, timeZone: string): string => new Intl.DateTimeFormat(clockTag(t), {...CLOCK, timeZone}).format(new Date(at));
/** "Wed 30 Dec, 2:30 PM", in a zone (`long`: "Wednesday 30 December, 2:30 PM"). */
export function momentIn(t: Tongue, at: string | Date, timeZone: string, long = false): string {
  const day = {weekday: long ? 'long' : 'short', day: 'numeric', month: long ? 'long' : 'short'} as const;
  const say = (tag: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(tag, {...options, timeZone}).format(new Date(at));
  // English: the day the British way and the clock as the emails write it, which no one tag does.
  return t.lang === SOURCE ? `${say(t.tag, day)}, ${timeIn(t, at, timeZone)}` : say(t.tag, {...day, ...CLOCK});
}
