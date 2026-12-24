import type {LanguageTexts} from '../translate';
import {browser} from './browser';
import {emails} from './emails';
import {errors} from './errors';
import {otherEmails} from './other-emails';
import {otherErrors} from './other-errors';
import {otherPages} from './other-pages';
import {pages} from './pages';
import {scripts} from './scripts';

/** The endings that have one plural (`Klientin` → `Klientinnen`, `Begleitung` → `Begleitungen`, `Kunde` → `Kunden`); else the word as it is. */
const many = (word: string): string => (/in$/.test(word) ? `${word}nen` : /(?:ung|heit|keit|schaft)$/.test(word) ? `${word}en` : /e$/.test(word) ? `${word}n` : word);

/**
 * German has no "your" or "the" that fits a word whose gender is not known, so `{@host}` stands only where it needs neither;
 * elsewhere the sentence says "we", or what happens to the client.
 */
export const texts: LanguageTexts = {
  all: {...browser, ...pages, ...emails, ...errors, ...scripts, ...otherPages, ...otherEmails, ...otherErrors},
  browser,
  scripts,
  roles: {host: 'Gastgeber', guest: 'Gast', guests: 'Gäste', appointment: 'Termin'},
  many,
};
