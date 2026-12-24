import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {otherEmails} from './other-emails';
import {otherErrors} from './other-errors';
import {otherPages} from './other-pages';
import {pages} from './pages';
import {scripts} from './scripts';

/** `ayudante` → `ayudantes`, `familiar` → `familiares`, `vez` → `veces`, `anfitrión` → `anfitriones`, `invitado de honor` → `invitados de honor`. */
function many(word: string): string {
  const [head = '', ...rest] = word.split(/(?= (?:de|del|con|en|a|para|sin) )/i);
  const one = (w: string) => {
    if (/z$/i.test(w)) return `${w.slice(0, -1)}ces`;
    if (/[aeo][íú][ns]$/i.test(w)) return `${w}es`;
    if (/[áéíóú][ns]$/i.test(w)) return `${w.slice(0, -2)}${'aeiou'['áéíóú'.indexOf(w.at(-2)!.toLowerCase())]}${w.at(-1)}es`;
    return /[sx]$/i.test(w) ? w : /[aeiouáéó]$/i.test(w) ? `${w}s` : `${w}es`;
  };
  return head.replace(/\S+/g, one) + rest.join('');
}

export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors, ...scripts, ...otherPages, ...otherEmails, ...otherErrors},
  browser,
  scripts,
  roles: {host: 'anfitrión', guest: 'invitado', guests: 'invitados', appointment: 'cita'},
  many,
};
