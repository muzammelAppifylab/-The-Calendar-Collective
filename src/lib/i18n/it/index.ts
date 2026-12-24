import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {otherEmails} from './other-emails';
import {otherErrors} from './other-errors';
import {otherPages} from './other-pages';
import {pages} from './pages';
import {scripts} from './scripts';

/** `ospite` → `ospiti`, `accompagnatrice` → `accompagnatrici`, `amica` → `amiche`. One word; several stay as they are. */
function many(word: string): string {
  if (/\s/.test(word)) return word;
  if (/(?:ista|io)$/i.test(word)) return word.slice(0, -1).replace(/ist$/i, 'isti');
  if (/[cg]a$/i.test(word)) return `${word.slice(0, -1)}he`;
  if (/a$/i.test(word)) return `${word.slice(0, -1)}e`;
  return /[eo]$/i.test(word) ? `${word.slice(0, -1)}i` : word;
}

/**
 * Italian has no "your" or "the" that fits a word whose gender is not known, so `{@host}` stands only where it needs neither;
 * elsewhere the sentence says "we", or what happens to the client.
 */
export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors, ...scripts, ...otherPages, ...otherEmails, ...otherErrors},
  browser,
  scripts,
  roles: {host: 'organizzatore', guest: 'invitato', guests: 'invitati', appointment: 'appuntamento'},
  many,
};
