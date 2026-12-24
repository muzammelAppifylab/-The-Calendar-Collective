import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {otherEmails} from './other-emails';
import {otherErrors} from './other-errors';
import {otherPages} from './other-pages';
import {pages} from './pages';
import {scripts} from './scripts';

/** Numbers in the texts, clocks, prices and dates are all in 0 to 9 (`ext` in languages.ts), as in Arabic. */
export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors, ...scripts, ...otherPages, ...otherEmails, ...otherErrors},
  browser,
  scripts,
  roles: {host: 'হোস্ট', guest: 'অতিথি', guests: 'অতিথি', appointment: 'অ্যাপয়েন্টমেন্ট'},
  // The texts say "several" around the word, so it stays as it is.
  many: word => word,
};
