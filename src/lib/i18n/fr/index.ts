import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {pages} from './pages';

/** `coach` → `coachs`, `neveu` → `neveux`, `compagnon de voyage` → `compagnons de voyage`. */
function many(word: string): string {
  const [head = '', ...rest] = word.split(/(?= (?:(?:de|du|des|à|au|aux|en|avec) |d[’']))/);
  return head.replace(/\S+/g, w => (/[sxz]$/i.test(w) ? w : /(?:eau|eu)$/i.test(w) ? `${w}x` : `${w}s`)) + rest.join('');
}

export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors},
  browser,
  roles: {host: 'hôte', guest: 'invité', guests: 'invités', appointment: 'rendez-vous'},
  many,
};
