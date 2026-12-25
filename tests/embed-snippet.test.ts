import {readFileSync} from 'node:fs';

import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {filledLink} from '../src/portal/screens/one-off-links';
import {buttonTextError, DEFAULT_BUTTON_TEXT, embedPath, embedSnippet} from '../src/portal/screens/embeds';

describe('embed code', () => {
  beforeEach(() => vi.stubGlobal('window', {location: {origin: 'https://example.test'}}));
  afterEach(() => vi.unstubAllGlobals());

  it('checks the button text', () => {
    expect(buttonTextError('Book a time')).toBeNull();
    expect(buttonTextError('   ')).toMatch(/Write the words/);
    expect(buttonTextError('x'.repeat(41))).toMatch(/40 characters/);
  });

  it('builds the embed page address the page reads', () => {
    expect(embedPath('intro call', '3', 'dark')).toBe('/embed/intro%20call/?accent=3&theme=dark');
    expect(embedPath('a', 'default', 'auto', {text: DEFAULT_BUTTON_TEXT})).toBe('/embed/a/?mode=pill&theme=auto');
    expect(embedPath('a', '6', 'light', {text: ' Talk to us '})).toBe('/embed/a/?mode=pill&accent=6&theme=light&text=Talk+to+us');
  });

  it('inline is an iframe, floating is the embed.js script, both escaped', () => {
    const appt = {slug: 'a', title: 'Say "hi" <now>'};
    const inline = embedSnippet(appt, 'inline', '2', 'auto', 'x');
    expect(inline).toContain('<iframe src="https://example.test/embed/a/?accent=2&amp;theme=auto"');
    expect(inline).toContain('title="Book: Say &quot;hi&quot; &lt;now&gt;"');

    const pill = embedSnippet(appt, 'pill', 'default', 'light', ' Let\'s "talk" ');
    expect(pill).toContain('<script src="https://example.test/embed.js"');
    expect(pill).toContain('data-text="Let\'s &quot;talk&quot;"');
    expect(pill).not.toContain('data-accent');
    // The site's own colour, unless another was picked.
    expect(embedSnippet(appt, 'pill', 'default', 'light', 'x', 4)).toContain('data-accent="4"');
    expect(embedSnippet(appt, 'pill', '2', 'light', 'x', 4)).toContain('data-accent="2"');
  });
});

describe('link for one client', () => {
  it('fills the link in before its token, and leaves out what is empty', () => {
    const who = {name: 'Ana Pérez', email: 'ana+1@example.test', utm_source: ' ', utm_campaign: 'summer'};
    expect(filledLink('/book/intro/?link#tok', who)).toBe('/book/intro/?link&name=Ana+P%C3%A9rez&email=ana%2B1%40example.test&utm_campaign=summer#tok');
    expect(filledLink('https://example.test/book/intro/', {name: 'Ana', email: ''})).toBe('https://example.test/book/intro/?name=Ana');
    expect(filledLink('/book/intro/?link#tok', {name: ''})).toBe('/book/intro/?link#tok');
  });
});

describe('the pages other websites show in a frame', () => {
  it('add it to Astro’s own policy: a header of theirs would be replaced by it, and every browser would refuse the frame', () => {
    for (const page of ['[slug]', 'start/[slug]']) {
      const source = readFileSync(new URL(`../src/pages/embed/${page}.astro`, import.meta.url), 'utf8');
      expect(source).toContain("Astro.csp?.insertDirective('frame-ancestors *')");
      expect(source).not.toContain("headers.set('Content-Security-Policy'");
    }
  });
});
