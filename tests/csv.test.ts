import {describe, expect, it} from 'vitest';

import {CSV_BOM, csvEscape, csvRow} from '../src/server/csv';

/** The CSV writer of the exports (step 2.9): RFC 4180 quoting and the formula-injection guard. */
describe('csv', () => {
  it('quotes only where needed, doubling quotes', () => {
    expect(csvEscape('plain')).toBe('plain');
    expect(csvEscape('a,b')).toBe('"a,b"');
    expect(csvEscape('say "hi"')).toBe('"say ""hi"""');
    expect(csvEscape('two\nlines')).toBe('"two\nlines"');
    expect(csvEscape('cr\r\nlf')).toBe('"cr\r\nlf"');
    expect(csvEscape('Zoë ✓')).toBe('Zoë ✓');
  });

  it('a text cell that a spreadsheet would run as a formula starts with a quote', () => {
    for (const formula of ['=HYPERLINK("http://x","y")', '+1+1', '-2+3', '@SUM(A1)', '\tTAB', '\rCR']) {
      expect(csvEscape(formula).replace(/^"/, '')).toMatch(/^'/);
    }
    expect(csvEscape('=1,2')).toBe(`"'=1,2"`);
    expect(csvEscape('a=b')).toBe('a=b');
  });

  it('a plain phone number keeps its + (no quote); anything more after the + is still escaped', () => {
    for (const phone of ['+44 20 7946 0000', '+1 (555) 010-0000', '+1.555.010.0000', '+15550100000']) expect(csvEscape(phone)).toBe(phone);
    for (const formula of ['+1+1', '+1*2', '+A1', '+SUM(1)', '+', '+ ', '+1\t2', '+1 555,0000', '-555 0100']) {
      expect(csvEscape(formula).replace(/^"/, '')).toMatch(/^'/);
    }
  });

  it('numbers, booleans and dates are never escaped; empty values are empty', () => {
    expect(csvEscape(-5)).toBe('-5');
    expect(csvEscape(1.5)).toBe('1.5');
    expect(csvEscape(Number.NaN)).toBe('');
    expect(csvEscape(true)).toBe('true');
    expect(csvEscape(new Date('2026-12-18T10:00:00Z'))).toBe('2026-12-18T10:00:00.000Z');
    expect(csvEscape(null)).toBe('');
    expect(csvEscape(undefined)).toBe('');
  });

  it('a row ends with CRLF; the file starts with a BOM', () => {
    expect(csvRow(['a', 1, null, '=x'])).toBe("a,1,,'=x\r\n");
    expect(CSV_BOM).toBe('﻿');
  });
});
