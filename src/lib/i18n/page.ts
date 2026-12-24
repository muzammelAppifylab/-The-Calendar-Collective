import {LANG_HEADER, languageOf, type Lang} from './languages';
import {type BrowserKey, type BrowserSay, type Catalogue, cut, type Roles, translator} from './translate';

export {SLOT} from './translate';

/**
 * BROWSER: the texts of the language the page is shown in. A site in English only loads them as a script (`english.ts`); any
 * other page has them in itself (`ClientTexts.astro`), so nobody downloads a language they don't read. Looked up when a text
 * is said, never when a script loads: the same scripts serve the next page, which may be in another language.
 */

/** `<script type="application/json" id="client-texts">`. */
export interface PageTexts {
  lang: Lang;
  texts: Catalogue;
  roles?: Roles;
}
export const TEXTS_ID = 'client-texts';

let english: BrowserSay | null = null;
let englishTexts: Catalogue = {};
/** The English texts, with dates as the visitor's browser writes them. Added to what an earlier page loaded: a script runs once. */
export function useEnglish(texts: Catalogue): void {
  englishTexts = {...englishTexts, ...texts};
  english = translator<BrowserKey>('en', englishTexts, null, {tag: ''});
}

let shown: {from: Element; say: BrowserSay} | null = null;

/** How this visitor's browser writes dates in that language (`es-MX`), else the language's own way. */
function tagOf(lang: Lang): string {
  const {tag, ext} = languageOf(lang);
  const theirs = navigator.languages?.find(l => l.split('-')[0]!.toLowerCase() === lang);
  return !theirs ? tag : ext ? `${theirs.split('-u-')[0]}-${ext}` : theirs;
}

function words(): BrowserSay | null {
  const from = document.getElementById(TEXTS_ID);
  if (!from) return english;
  if (shown?.from !== from) {
    const page = JSON.parse(from.textContent ?? '') as PageTexts;
    shown = {from, say: translator<BrowserKey>(page.lang, page.texts, null, {tag: tagOf(page.lang), ...(page.roles ? {roles: page.roles} : {})})};
  }
  return shown.say;
}

/** Whether this page has its texts (a page that isn't translated yet may not). */
export const hasTexts = (): boolean => words() !== null;

const none = translator<BrowserKey>('en', {}, null, {tag: ''});
const pageSay = (): BrowserSay => words() ?? none;
/** Says a text in the page's language. Its `lang` and `tag` are the page's too, so it can be handed to the shared helpers. */
export const t: BrowserSay = Object.defineProperties((key: BrowserKey, vars?: Record<string, string | number>) => (pageSay() as unknown as (key: string, vars?: Record<string, string | number>) => string)(key, vars), {
  lang: {get: () => pageSay().lang},
  tag: {get: () => pageSay().tag},
}) as unknown as BrowserSay;

/** For Intl; undefined = the browser's own. */
export const pageTag = (): string | undefined => pageSay().tag || undefined;
export const isRtl = (): boolean => document.documentElement.dir === 'rtl';

/** Sent with a page's requests where clients can choose a language: the answer's words, and what the booking keeps. */
export const languageHeader = (): Record<string, string> => (document.getElementById(TEXTS_ID) ? {[LANG_HEADER]: pageSay().lang} : {});

/** The text with each `SLOT` replaced by the next node. */
export function withNodes(text: string, ...nodes: Node[]): (string | Node)[] {
  return cut(text).flatMap((part, i) => [...(i ? [nodes[i - 1] ?? ''] : []), ...(part ? [part] : [])]);
}
