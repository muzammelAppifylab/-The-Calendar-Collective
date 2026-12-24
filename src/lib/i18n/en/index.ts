import {plural} from '../../booking-page';
import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {pages} from './pages';

export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors},
  browser,
  many: plural,
};
