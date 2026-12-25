import {cleanLine, CONTACT_LIMITS as L} from './contacts';

/**
 * Importing contacts from a CSV file (`POST /site-api/contacts/import`). The browser reads the file into rows
 * with these helpers and sends them in parts that fit a request (64 KB); the server checks every part itself
 * (`src/server/contact-import.ts`) and saves nothing until asked to. Browser-safe, pure.
 */

export const IMPORT_LIMITS = {
  /** The file. */
  bytes: 2 * 1024 * 1024,
  rows: 5000,
  /** Calendly's list of meetings has over 50: ten questions with their answers alone are 20. */
  columns: 80,
  /** One part: rows, and characters of its JSON in UTF-8 bytes. */
  partRows: 200,
  partBytes: 48 * 1024,
  /** One cell as it is sent; longer ones are cut one character past it, so the server says it is too long. */
  cell: L.fieldValue,
  /** Skipped rows listed with their reason. */
  reasons: 100,
} as const;

export interface ImportPart {
  header: string[];
  rows: {line: number; cells: string[]}[];
}

/** What a part would do, or did. */
export interface ImportResult {
  added: number;
  updated: number;
  /** Already there, nothing to change. */
  same: number;
  skipped: {line: number; reason: string}[];
  /** Columns of the file that aren't used. */
  unused: string[];
}

/** `columns`: the file is fine, but which column holds the email address has to be told (`readImportFile`'s `names`). */
export type CsvFile = {header: string[]; rows: {line: number; cells: string[]}[]; skipped: {line: number; reason: string}[]} | {error: string; columns?: string[]};

/** The records of a CSV text (RFC 4180: quotes, line breaks in them), with the line each starts on. `,`, `;` or tab. */
export function parseCsv(text: string): {line: number; cells: string[]}[] | null {
  const source = text.replace(/^\uFEFF/, '');
  const firstLine = source.slice(0, source.search(/[\r\n]|$/));
  const separator = [',', ';', '\t'].map(s => ({s, n: firstLine.split(s).length})).sort((a, b) => b.n - a.n)[0]!.s;
  const records: {line: number; cells: string[]}[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRecord = () => {
    cells.push(cell);
    if (cells.some(value => value.trim())) records.push({line: start, cells});
    cells = [];
    cell = '';
  };
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (char === '\n') line++;
        cell += char;
      }
    } else if (char === '"' && !cell.trim()) {
      cell = '';
      quoted = true;
    } else if (char === separator) {
      cells.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++;
      endRecord();
      line++;
      start = line;
    } else cell += char;
  }
  // A quote never closed: the rest of the file would silently be one cell.
  if (quoted) return null;
  endRecord();
  return records;
}

/** A cell as our own CSV export wrote it: the `'` it puts before a formula sign comes off. */
export const importCell = (value: unknown): string => cleanLine(cleanLine(value).replace(/^'(?=[=+\-@])/, ''));

export type ImportColumn = 'name' | 'firstName' | 'lastName' | 'email' | 'phone' | 'company';

/**
 * "Invitee …" and "Text Reminder Number" are Calendly's names in its file of meetings
 * (calendly.com/help/how-to-import-missing-data-from-calendly-into-salesforce); "Invitee Phone…" is a guess. Its "User Name"
 * and "User Email" are the host's: never a contact.
 */
const NAMES: Record<ImportColumn, string[]> = {
  name: ['name', 'full name', 'contact name', 'invitee name', 'invitee full name'],
  firstName: ['first name', 'firstname', 'given name', 'invitee first name'],
  lastName: ['last name', 'lastname', 'surname', 'family name', 'invitee last name'],
  email: ['email', 'e-mail', 'email address', 'e-mail address', 'mail', 'invitee email', 'invitee email address'],
  phone: ['phone', 'phone number', 'mobile', 'mobile phone', 'telephone', 'tel', 'text reminder number', 'invitee phone', 'invitee phone number'],
  company: ['company', 'company name', 'organisation', 'organization', 'business'],
};

/** Which column of the file is what: one of ours, or one of the owner's fields (by its name). A name used twice counts once. */
export function mapColumns<F extends {id: number; name: string}>(header: string[], fields: F[]): {columns: Partial<Record<ImportColumn, number>>; own: {field: F; at: number}[]; unused: string[]} {
  const columns: Partial<Record<ImportColumn, number>> = {};
  const own: {field: F; at: number}[] = [];
  const unused: string[] = [];
  header.forEach((raw, at) => {
    const name = importCell(raw).toLowerCase();
    if (!name) return;
    const field = fields.find(f => f.name.toLowerCase() === name);
    const known = (Object.keys(NAMES) as ImportColumn[]).find(key => NAMES[key].includes(name));
    if (known && columns[known] === undefined) columns[known] = at;
    else if (field && !own.some(o => o.field.id === field.id)) own.push({field, at});
    else unused.push(importCell(raw).slice(0, L.label));
  });
  return {columns, own, unused};
}

/** The names a column can be given on the screen, for a file that calls them something else. */
export const COLUMN_NAMES = ['Email', 'Name', 'First name', 'Last name', 'Phone', 'Company'] as const;

/** What each column is taken for, as a name of ours or of an own field; '' = not used. */
export function columnNames(header: string[], fields: {id: number; name: string}[]): string[] {
  const {columns, own} = mapColumns(header, fields);
  const ours: Record<ImportColumn, string> = {email: 'Email', name: 'Name', firstName: 'First name', lastName: 'Last name', phone: 'Phone', company: 'Company'};
  return header.map((_, at) => {
    const known = (Object.keys(columns) as ImportColumn[]).find(key => columns[key] === at);
    return known ? ours[known] : (own.find(o => o.at === at)?.field.name ?? '');
  });
}

/** A file to start from: the columns, the owner's fields too, and one person. */
export function sampleFile(fields: {name: string}[]): string {
  const cell = (value: string) => (/[",\n;\t]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
  const row = (cells: string[]) => cells.map(cell).join(',');
  const none = fields.map(() => '');
  // The mark in front makes Excel read it as UTF-8.
  return `\uFEFF${row(['Name', 'Email', 'Phone', 'Company', ...fields.map(f => f.name)])}\r\n${row(['Maria Lopez', 'maria@example.com', '+44 20 7946 0000', 'Acme Ltd', ...none])}\r\n`;
}

const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/**
 * The file as rows to send, or why it can't be used. An address that comes twice counts once: the first row.
 * `names`: what somebody said each column is, instead of the names in the file ('' = leave it out).
 */
export function readImportFile(text: string, names?: string[]): CsvFile {
  const records = parseCsv(text);
  if (!records) return {error: 'This file has a quote that is never closed. Save it again as CSV and retry.'};
  if (!records.length) return {error: 'This file is empty.'};
  const [first, ...rest] = records;
  const called = first!.cells.map(cell => importCell(cell).slice(0, L.fieldValue));
  const header = names ? called.map((_, at) => names[at] ?? '') : called;
  if (header.length > IMPORT_LIMITS.columns) return {error: `This file has more than ${IMPORT_LIMITS.columns} columns. Remove the ones you don’t need.`};
  const emailAt = mapColumns(header, []).columns.email;
  if (emailAt === undefined) return {error: 'This file has no “Email” column. Say which column holds the email addresses.', columns: called};
  if (!rest.length) return {error: 'This file has column names but no people.'};
  if (rest.length > IMPORT_LIMITS.rows) return {error: `This file has ${rest.length.toLocaleString('en')} people. Import at most ${IMPORT_LIMITS.rows.toLocaleString('en')} at a time.`};
  const seen = new Map<string, number>();
  const rows: {line: number; cells: string[]}[] = [];
  const skipped: {line: number; reason: string}[] = [];
  for (const record of rest) {
    const email = importCell(record.cells[emailAt]).toLowerCase();
    const before = email ? seen.get(email) : undefined;
    if (before !== undefined) {
      skipped.push({line: record.line, reason: `Same email as line ${before}.`});
      continue;
    }
    if (email) seen.set(email, record.line);
    const row = {line: record.line, cells: header.map((_, i) => importCell(record.cells[i]).slice(0, IMPORT_LIMITS.cell + 1))};
    // Too big for a request on its own (dozens of very long cells).
    if (jsonBytes(row) > IMPORT_LIMITS.partBytes / 2) skipped.push({line: record.line, reason: 'This line is too long.'});
    else rows.push(row);
  }
  return {header, rows, skipped};
}

/** The rows in parts, each small enough for one request. */
export function importParts(file: {header: string[]; rows: ImportPart['rows']}): ImportPart[] {
  const base = jsonBytes(file.header) + 100;
  const parts: ImportPart[] = [];
  let rows: ImportPart['rows'] = [];
  let bytes = base;
  for (const row of file.rows) {
    const add = jsonBytes(row) + 1;
    if (rows.length && (rows.length >= IMPORT_LIMITS.partRows || bytes + add > IMPORT_LIMITS.partBytes)) {
      parts.push({header: file.header, rows});
      rows = [];
      bytes = base;
    }
    rows.push(row);
    bytes += add;
  }
  if (rows.length) parts.push({header: file.header, rows});
  return parts;
}

/** Several parts' answers as one. */
export function sumResults(results: ImportResult[], before: ImportResult['skipped'] = []): ImportResult {
  const sum: ImportResult = {added: 0, updated: 0, same: 0, skipped: [...before], unused: results[0]?.unused ?? []};
  for (const r of results) {
    sum.added += r.added;
    sum.updated += r.updated;
    sum.same += r.same;
    sum.skipped.push(...r.skipped);
  }
  sum.skipped.sort((a, b) => a.line - b.line);
  return sum;
}

/** "Ana Maria Lopez" → first "Ana", last "Maria Lopez". */
export function splitName(name: string): {firstName: string; lastName: string} {
  const at = name.indexOf(' ');
  return at < 0 ? {firstName: name, lastName: ''} : {firstName: name.slice(0, at), lastName: name.slice(at + 1)};
}
