import {SOURCE} from './languages';
import type {BrowserSay} from './translate';

/** For the pages that always wrote their dates the British way in English, whatever the browser: they still do. */
export const dateTag = (t?: Pick<BrowserSay, 'lang' | 'tag'>): string => (!t || t.lang === SOURCE ? 'en-GB' : t.tag);
