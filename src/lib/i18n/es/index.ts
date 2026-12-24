import {plural} from '../../booking-page';
import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {pages} from './pages';

export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors},
  browser,
  roles: {host: 'anfitrión', guest: 'invitado', guests: 'invitados', appointment: 'cita'},
  // The owner's word is in the language they chose it in.
  many: plural,
};
