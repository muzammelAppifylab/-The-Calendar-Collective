import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe, expect, it} from 'vitest';

import {listTexts} from '../src/lib/own-texts';
import {type Inline, linkAddress, parseRich, plainText, putLink, safeHref, SHOWN_PARAGRAPHS, toggleList, toggleMark} from '../src/lib/rich-text';
import {FormattedText, FormattedTextarea} from '../src/portal/ui';

/** A service's description: what its marks become, what stays as typed, and that nothing in it can do harm. */

const html = (text: string) => renderToStaticMarkup(createElement(FormattedText, {text})).replace(/^<div class="rich-text">|<\/div>$/g, '');
/** How a description was drawn before it could be formatted. */
const before = (text: string) => text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean).slice(0, 6);
const depth = (nodes: readonly Inline[]): number => Math.max(0, ...nodes.map(n => (typeof n === 'string' ? 0 : 1 + depth(n.children))));

describe('a formatted text', () => {
  it('has bold, italic, lists and links', () => {
    expect(html('A **bold** and *italic* word')).toBe('<p>A <strong>bold</strong> and <em>italic</em> word</p>');
    expect(html('***both*** **a *b* c** *a **b***')).toBe('<p><strong><em>both</em></strong> <strong>a <em>b</em> c</strong> <em>a <strong>b</strong></em></p>');
    expect(html('***a** b* ***a* b**')).toBe('<p><em><strong>a</strong> b</em> <strong><em>a</em> b</strong></p>');
    expect(html('Bring:\n- shoes\n- **water**\n\n1. Warm up\n2. Run\nSee you')).toBe('<p>Bring:</p><ul><li>shoes</li><li><strong>water</strong></li></ul><ol><li>Warm up</li><li>Run</li></ol><p>See you</p>');
    expect(html('1. a\n\n2. b\n\n1. c')).toBe('<ol><li>a</li><li>b</li><li>c</li></ol>');
    expect(html('**[our *page*](https://example.com/a_(b))**.')).toBe('<p><strong><a href="https://example.com/a_(b)" target="_blank" rel="noopener noreferrer nofollow">our <em>page</em></a></strong>.</p>');
    expect(html('[Write](mailto:me@example.com)')).toContain('href="mailto:me@example.com"');
    expect(html('**重要**な')).toBe('<p><strong>重要</strong>な</p>');
  });

  it('without marks is drawn as it always was', () => {
    for (const text of ['Hello\nyou\n\nSecond\r\n\r\nThird  ', '', '  \n\n ', Array.from({length: 9}, (_, i) => `P${i}`).join('\n\n'), 'one\n \t\n\n\ntwo\n']) {
      expect(parseRich(text, SHOWN_PARAGRAPHS)).toEqual(before(text).map(p => ({type: 'text', children: [p]})));
      expect(plainText(text)).toBe(text);
    }
  });

  it('a mark that is not complete stays as typed', () => {
    for (const text of ['5 * 3 * 2', '2*3*4 cm', 'Price* applies', '*Terms apply. *Not on Sundays', '**open', 'a ** b **', '****', '*****a*****', '[a', '[a] (https://x.test)', 'a [1] b', '[](https://x.test)', '[a](', '[a](https://x.test', '3. May is closed', '-5 degrees', '-', '1.', '2024. A year', 'snake_case_name'])
      expect(parseRich(text), text).toEqual([{type: 'text', children: [text]}]);
    expect(html('*a **b* c**')).toBe('<p><em>a **b</em> c**</p>');
  });

  it('a link goes to https or an email address only, and nothing typed becomes HTML', () => {
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'http://x.test', '//x.test', '/book/', 'https:x.test', 'https://', 'https://me:secret@x.test/', 'vbscript:x', '\u0001javascript:alert(1)', 'java\tscript:x', 'mailto:']) {
      expect(safeHref(bad), bad).toBeNull();
      expect(html(`[a](${bad})`), bad).not.toContain('<a');
    }
    expect(html('<img src=x onerror=alert(1)> **<b>**')).toBe('<p>&lt;img src=x onerror=alert(1)&gt; <strong>&lt;b&gt;</strong></p>');
    expect(html('[x](https://x.test/"onclick="a)')).not.toContain('"onclick');
  });

  it('a huge or hostile text takes a moment, and its tree is never deep', () => {
    const n = 200_000;
    for (const piece of ['*', '**a ', '*a ', '*a **b ', 'a* ', '***a', '[', '[a](', '[a](https://x', '[a](https://x(', '(a)', '[a](https://x.test/(b)', ' ', '\n', '- ', '- a\n', '1. a\n', '**a** ', '[a](https://x.test) ']) {
      const text = piece.repeat(n / piece.length);
      const at = performance.now();
      const blocks = parseRich(text);
      plainText(text, 200);
      plainText(`${text}*b*`, 200);
      expect(performance.now() - at, piece).toBeLessThan(3000);
      for (const b of blocks.slice(0, 50)) expect(depth(b.type === 'text' ? b.children : b.items.flat()), piece).toBeLessThanOrEqual(4);
    }
    expect(() => parseRich(`[a](https://x.test/${'(b)'.repeat(300_000)}`)).not.toThrow();
  });
});

describe('as plain words', () => {
  it('has no marks', () => {
    expect(plainText('A **bold** [page](https://x.test/very/long)\n\nBring:\n- *shoes*\n- water\n1. go')).toBe('A bold page\nBring:\n• shoes\n• water\n1. go');
    expect(plainText('5 * 3 [a]')).toBe('5 * 3 [a]');
  });

  it('is cut after the marks are gone, by whole characters', () => {
    expect(plainText(`**${'a'.repeat(300)}** b`, 200)).toBe('a'.repeat(200));
    expect(plainText(`${'a'.repeat(195)} [our page](https://x.test/${'y'.repeat(900)})`, 200)).toBe(`${'a'.repeat(195)} our `);
    expect(plainText('😀'.repeat(300), 200)).toBe('😀'.repeat(200));
    expect(plainText(`a${'😀'.repeat(300)}`, 200)).toBe(`a${'😀'.repeat(199)}`);
    expect(listTexts({title: {es: '*Hola*'}, description: {es: `${'a'.repeat(198)}**bcd**`}}).texts).toEqual({title: {es: '*Hola*'}, description: {es: `${'a'.repeat(198)}bc`}});
  });
});

it('the box has named buttons, one of them a Tab stop, and shows what clients see', () => {
  const box = renderToStaticMarkup(createElement(FormattedTextarea, {id: 'f-description', value: '**Hi**', onChange: () => {}}));
  for (const part of ['role="toolbar"', 'aria-label="Bold"', 'aria-label="Italic"', 'aria-label="List"', 'aria-label="Numbered list"', 'aria-label="Link"', '>**Hi**</textarea>', '<strong>Hi</strong>']) expect(box).toContain(part);
  expect(box.match(/tabindex="0"/gi)).toHaveLength(1);
});

describe('the buttons above the box', () => {
  const on = (text: string, part = text) => ({text, start: text.indexOf(part), end: text.indexOf(part) + part.length});
  const picked = (e: {text: string; start: number; end: number}) => e.text.slice(e.start, e.end);

  it('bold and italic go on, and off again', () => {
    const bold = toggleMark(on('Bring warm clothes', 'warm '), 'bold', 'x');
    expect([bold.text, picked(bold)]).toEqual(['Bring **warm** clothes', 'warm']);
    const both = toggleMark(bold, 'italic', 'x');
    expect([both.text, picked(both)]).toEqual(['Bring ***warm*** clothes', 'warm']);
    expect(toggleMark(both, 'bold', 'x').text).toBe('Bring *warm* clothes');
    expect(toggleMark(bold, 'bold', 'x').text).toBe('Bring warm clothes');
    expect(toggleMark(on('Bring **warm** clothes', '**warm**'), 'bold', 'x').text).toBe('Bring warm clothes');
    const empty = toggleMark({text: 'Hi ', start: 3, end: 3}, 'bold', 'bold text');
    expect([empty.text, picked(empty)]).toEqual(['Hi **bold text**', 'bold text']);
    const lines = toggleMark(on('- a\n\nb'), 'bold', 'x');
    expect(lines.text).toBe('- **a**\n\n**b**');
    expect(toggleMark(lines, 'bold', 'x').text).toBe('- a\n\nb');
  });

  it('whole lines become a list, another list, and lines again', () => {
    const list = toggleList(on('Bring\nshoes\nwater', 'oes\nwa'), false);
    expect(list.text).toBe('Bring\n- shoes\n- water');
    const numbers = toggleList(list, true);
    expect(numbers.text).toBe('Bring\n1. shoes\n2. water');
    expect(toggleList(numbers, true).text).toBe('Bring\nshoes\nwater');
    expect(toggleList({text: '', start: 0, end: 0}, false)).toEqual({text: '- ', start: 2, end: 2});
    expect(toggleList({text: 'a\n', start: 2, end: 2}, false).text).toBe('a\n- ');
    expect(toggleList({text: '\na', start: 0, end: 0}, false).text).toBe('- \na');
  });

  it('a link is what somebody would type', () => {
    expect(['example.com', ' https://example.com/a ', 'me@example.com', 'https://example.com/a_(b)', 'example.com:8080/x'].map(linkAddress)).toEqual(['https://example.com/', 'https://example.com/a', 'mailto:me@example.com', 'https://example.com/a_%28b%29', 'https://example.com:8080/x']);
    for (const bad of ['', 'hello', 'javascript:alert(1)', 'http://example.com', 'two words.com']) expect(linkAddress(bad), bad).toBeNull();
    expect(putLink(on('See our [page] now', 'our [page]'), 'https://x.test/').text).toBe('See [our page](https://x.test/) now');
    expect(putLink({text: '', start: 0, end: 0}, 'https://x.test/').text).toBe('[x.test](https://x.test/)');
  });
});
