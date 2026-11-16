import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {buttonTextError, DEFAULT_BUTTON_TEXT, embedPath, embedSnippet} from '../src/portal/screens/embeds';

describe('Magic Slot embed code', () => {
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
  });
});
