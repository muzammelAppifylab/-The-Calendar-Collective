import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {otherEmails} from './other-emails';
import {otherErrors} from './other-errors';
import {otherPages} from './other-pages';
import {pages} from './pages';
import {scripts} from './scripts';

/** `acompanhante` → `acompanhantes`, `familiar` → `familiares`, `jovem` → `jovens`, `casal` → `casais`. One word; several stay as they are. */
function many(word: string): string {
  if (/\s/.test(word) || /s$/i.test(word)) return word;
  if (/ão$/i.test(word)) return `${word.slice(0, -2)}ões`;
  if (/m$/i.test(word)) return `${word.slice(0, -1)}ns`;
  if (/[aou]l$/i.test(word)) return `${word.slice(0, -1)}is`;
  return /[rz]$/i.test(word) ? `${word}es` : `${word}s`;
}

/**
 * Portuguese has no "your" or "the" that fits a word whose gender is not known, so `{@host}` stands only where it needs
 * neither; elsewhere the sentence says "we", or what happens to the client.
 */
export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors, ...scripts, ...otherPages, ...otherEmails, ...otherErrors},
  browser,
  scripts,
  roles: {host: 'anfitrião', guest: 'convidado', guests: 'convidados', appointment: 'atendimento'},
  many,
};
