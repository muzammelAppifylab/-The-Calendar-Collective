import {SOURCE} from './languages';
import type {BrowserSay} from './translate';

/** Times as the booking emails write them (`2:30 PM` in English, `14:30` in German), so a page and its email say the same. */
export const clockTag = (t?: Pick<BrowserSay, 'lang' | 'tag'>): string => (!t || t.lang === SOURCE ? 'en-US' : t.tag);
export const CLOCK = {hour: 'numeric', minute: '2-digit'} as const;

/** For the pages that always wrote their dates the British way in English, whatever the browser: they still do. */
export const dateTag = (t?: Pick<BrowserSay, 'lang' | 'tag'>): string => (!t || t.lang === SOURCE ? 'en-GB' : t.tag);
