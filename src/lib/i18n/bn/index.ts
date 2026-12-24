import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {pages} from './pages';

/** Numbers in the texts, clocks, prices and dates are all in 0 to 9 (`ext` in languages.ts), as in Arabic. */
export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors},
  browser,
  roles: {host: 'হোস্ট', guest: 'অতিথি', guests: 'অতিথি', appointment: 'অ্যাপয়েন্টমেন্ট'},
  // The texts say "several" around the word, so it stays as it is.
  many: word => word,
};
