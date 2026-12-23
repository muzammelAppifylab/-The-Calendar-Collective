/**
 * CSV for Excel, Numbers and Google Sheets (the booking and contact exports, step 2.9), as the sibling apps
 * write it (IntelForm `responses/csv-text.ts`, Event `server/csv.ts`): a UTF-8 BOM (so Excel doesn't read
 * "Zoë" as Windows-1252), CRLF line ends, RFC 4180 quoting only where needed, and formula-injection escaping
 * (OWASP) for TEXT cells only: a cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return gets a
 * leading `'`, so a guest named `=HYPERLINK(…)` can't run in the spreadsheet of the person who opens it.
 * One exception: a plain phone number (`+`, then only digits, spaces, dashes, parentheses and dots, as
 * `+1 (555) 010-0000`) keeps its `+`: it can't call a function or reach a cell, and a quote in front would
 * show in the spreadsheet. Numbers and dates are never escaped (a negative number stays a number). Pure.
 */
export const CSV_BOM = '﻿';
export const CSV_EOL = '\r\n';

/** A cell value. Numbers, booleans and dates are never formula-escaped. */
export type CsvCell = string | number | boolean | Date | null | undefined;

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_PHONE = /^\+[0-9 ().-]*[0-9][0-9 ().-]*$/;
const NEEDS_QUOTES = /[",\r\n]/;

export function csvEscape(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  let s = String(value);
  if (FORMULA_START.test(s) && !PLAIN_PHONE.test(s)) s = `'${s}`;
  return NEEDS_QUOTES.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One line, CRLF included. */
export function csvRow(cells: readonly CsvCell[]): string {
  return cells.map(csvEscape).join(',') + CSV_EOL;
}
