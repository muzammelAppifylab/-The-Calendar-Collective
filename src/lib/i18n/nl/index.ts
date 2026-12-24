import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {otherEmails} from './other-emails';
import {otherErrors} from './other-errors';
import {otherPages} from './other-pages';
import {pages} from './pages';
import {scripts} from './scripts';

/** The endings that take an `s` (`bezoeker` → `bezoekers`, `introducé` → `introducés`); else the word as it is. */
const many = (word: string): string => (/(?:e[lmnr]|aar|eur|ie|[eé])$/i.test(word) ? `${word}s` : word);

export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors, ...scripts, ...otherPages, ...otherEmails, ...otherErrors},
  browser,
  scripts,
  roles: {host: 'host', guest: 'gast', guests: 'gasten', appointment: 'afspraak'},
  many,
};
