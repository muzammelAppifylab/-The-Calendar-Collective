import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {pages} from './pages';

export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors},
  browser,
  roles: {host: 'المضيف', guest: 'الضيف', guests: 'الضيوف', appointment: 'الموعد'},
  // No rule of one word fits: the owner's word as it is.
  many: word => word,
};
