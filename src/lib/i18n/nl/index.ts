import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {pages} from './pages';

/** The endings that take an `s` (`bezoeker` → `bezoekers`, `introducé` → `introducés`); else the word as it is. */
const many = (word: string): string => (/(?:e[lmnr]|aar|eur|ie|[eé])$/i.test(word) ? `${word}s` : word);

export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors},
  browser,
  roles: {host: 'host', guest: 'gast', guests: 'gasten', appointment: 'afspraak'},
  many,
};
