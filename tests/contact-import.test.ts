import {describe, expect, it} from 'vitest';

import {columnNames, IMPORT_LIMITS, importCell, importParts, mapColumns, parseCsv, readImportFile, sampleFile, splitName, sumResults} from '../src/lib/contact-import';
import {cleanFieldValue, CONTACT_ID_RE, dealMoney, isDay, parseDealAmount} from '../src/lib/contacts';
import {csvRow} from '../src/server/csv';
import {planRows, readRows} from '../src/server/contact-import';

const cells = (text: string) => parseCsv(text)?.map(r => r.cells);

describe('reading a CSV file', () => {
  it('quotes, doubled quotes, line breaks in a cell, CRLF, a BOM, blank lines; each record knows its line', () => {
    expect(parseCsv('\uFEFFName,Email\r\n"Lopez, ""Ana""",a@x.test\r\n\r\n"two\nlines",b@x.test\nlast,c@x.test')).toEqual([
      {line: 1, cells: ['Name', 'Email']},
      {line: 2, cells: ['Lopez, "Ana"', 'a@x.test']},
      {line: 4, cells: ['two\nlines', 'b@x.test']},
      {line: 6, cells: ['last', 'c@x.test']},
    ]);
    expect(cells('a;b\n1;2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(cells('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a,b\n"never closed')).toBeNull();
    expect(parseCsv('')).toEqual([]);
  });

  it('what our own export writes reads back as it was, formula signs included', () => {
    for (const value of ['=HYPERLINK("x")', '+cmd', '-5 people', '@all', "it's", '+44 20 7946 0000', 'a, "b"']) {
      expect(importCell(parseCsv(`X\r\n${csvRow([value])}`)![1]!.cells[0]), value).toBe(value);
    }
  });

  it('columns by name, in any capitals; the owner’s own fields; the rest is reported', () => {
    const plan = {id: 7, name: 'Plan'};
    expect(mapColumns(['E-Mail', 'FULL NAME', 'plan', 'Bookings', '', 'Organisation'], [plan])).toEqual({
      columns: {email: 0, name: 1, company: 5},
      own: [{field: plan, at: 2}],
      unused: ['Bookings'],
    });
  });

  it('Calendly’s file of meetings: the client’s name, email and number, never the host’s', () => {
    const questions = Array.from({length: 10}, (_, i) => [`Question ${i + 1}`, `Response ${i + 1}`]).flat();
    const header = ['Team', 'User Name', 'User Email', 'Invitee Name', 'Invitee First Name', 'Invitee Last Name', 'Invitee Email', 'Invitee Time Zone', 'Text Reminder Number', 'Event Type Name', ...questions, ...Array.from({length: 25}, (_, i) => `More ${i}`)];
    const cells = header.map(name => ({'User Name': 'Sam Host', 'User Email': 'sam@x.test', 'Invitee Name': 'Ana Lopez', 'Invitee First Name': 'Ana', 'Invitee Last Name': 'Lopez', 'Invitee Email': 'ana@x.test', 'Text Reminder Number': '+1 555-010-0199'})[name] ?? '');
    const file = readImportFile(`${header.join(',')}\n${cells.join(',')}`);
    if ('error' in file) throw new Error(file.error);
    const read = readRows({header: file.header, rows: file.rows}, []);
    expect(read).toMatchObject({rows: [{email: 'ana@x.test', first: 'Ana', last: 'Lopez', phone: '+15550100199'}], skipped: []});
    expect(mapColumns(['Invitee Name', 'Invitee Email'], []).columns).toEqual({name: 0, email: 1});
  });

  it('a file that can’t be used says why; an address twice counts once', () => {
    const wrong = (text: string) => (readImportFile(text) as {error?: string}).error;
    expect(wrong('')).toMatch(/empty/);
    expect(wrong('Name,Phone\nAna,1')).toMatch(/Email/);
    expect(wrong('Email')).toMatch(/no people/);
    expect(wrong(`Email\n${'a@x.test\n'.repeat(IMPORT_LIMITS.rows + 1)}`)).toMatch(/at most 5,000/);
    expect(wrong(`${Array.from({length: 81}, (_, i) => `c${i}`).join(',')}\n1`)).toMatch(/80 columns/);
    const file = readImportFile('Name,Email\nAna,A@x.test\nBen,b@x.test\nAna again,a@x.test');
    expect(file).toMatchObject({rows: [{line: 2}, {line: 3}], skipped: [{line: 4, reason: 'Same email as line 2.'}]});
  });

  it('a file with other column names: it says so, and is read again with the names somebody chose', () => {
    const text = 'Nom,Courriel,Ville\nAna,a@x.test,Paris\nBen,b@x.test,Lyon';
    expect(readImportFile(text)).toMatchObject({error: expect.stringMatching(/which column/), columns: ['Nom', 'Courriel', 'Ville']});
    expect(columnNames(['Nom', 'E-Mail', 'plan', 'Ville'], [{id: 7, name: 'Plan'}])).toEqual(['', 'Email', 'Plan', '']);
    const file = readImportFile(text, ['Name', 'Email', '']);
    expect(file).toMatchObject({header: ['Name', 'Email', ''], rows: [{line: 2, cells: ['Ana', 'a@x.test', 'Paris']}, {line: 3}]});
    expect(mapColumns((file as {header: string[]}).header, [])).toEqual({columns: {name: 0, email: 1}, own: [], unused: []});
  });

  it('the example file reads back, the owner’s own fields included', () => {
    const file = readImportFile(sampleFile([{name: 'Size, "EU"'}]));
    expect(file).toMatchObject({header: ['Name', 'Email', 'Phone', 'Company', 'Size, "EU"'], rows: [{cells: ['Maria Lopez', 'maria@example.com', '+44 20 7946 0000', 'Acme Ltd', '']}], skipped: []});
  });

  it('parts fit a request, in order, nobody lost', () => {
    const rows = Array.from({length: 1000}, (_, i) => ({line: i + 2, cells: [`Zoë ${i}`, `z${i}@x.test`, 'é'.repeat(300)]}));
    const parts = importParts({header: ['Name', 'Email', 'Note'], rows});
    expect(parts.flatMap(p => p.rows)).toEqual(rows);
    for (const part of parts) {
      expect(part.rows.length).toBeLessThanOrEqual(IMPORT_LIMITS.partRows);
      expect(new TextEncoder().encode(JSON.stringify(part)).byteLength).toBeLessThan(60_000);
    }
  });

  it('names split once; results add up in line order', () => {
    expect(splitName('Ana Maria Lopez')).toEqual({firstName: 'Ana', lastName: 'Maria Lopez'});
    expect(splitName('Cher')).toEqual({firstName: 'Cher', lastName: ''});
    const one = {added: 1, updated: 2, same: 3, skipped: [{line: 9, reason: 'x'}], unused: ['A']};
    expect(sumResults([one, one], [{line: 2, reason: 'y'}])).toEqual({added: 2, updated: 4, same: 6, skipped: [{line: 2, reason: 'y'}, {line: 9, reason: 'x'}, {line: 9, reason: 'x'}], unused: ['A']});
  });
});

describe('checking the lines on the server', () => {
  const fields = [
    {id: 1, name: 'Seats', kind: 'number' as const, options: []},
    {id: 2, name: 'Plan', kind: 'choice' as const, options: ['Gold', 'Silver']},
  ];
  const header = ['Name', 'Email', 'Phone', 'Company', 'Seats', 'Plan'];
  const read = (...rows: string[][]) => readRows({header, rows: rows.map((c, i) => ({line: i + 2, cells: c}))}, fields) as Exclude<ReturnType<typeof readRows>, {error: string}>;

  it('each bad line is skipped with its reason; the good ones stay', () => {
    const {rows, skipped} = read(
      ['Ana Lopez', ' ANA@x.test ', '+44 20 7946 0000', 'Acme', '12', 'gold'],
      ['No address', '', '', '', '', ''],
      ['Hidden', 'm•••@x.test', '', '', '', ''],
      ['Wrong', 'nope', '', '', '', ''],
      ['Twice', 'ana@x.test', '', '', '', ''],
      ['Phone', 'p@x.test', '020 7946', '', '', ''],
      ['Field', 'f@x.test', '', '', 'lots', ''],
      ['x'.repeat(61), 'n@x.test', '', '', '', ''],
      ['Owner', 'owner-1@owner.invalid', '', '', '', '']
    );
    expect(rows).toEqual([{line: 2, email: 'ana@x.test', whole: 'Ana Lopez', first: 'Ana', last: 'Lopez', phone: '+442079460000', company: 'Acme', values: {1: '12', 2: 'Gold'}}]);
    expect(skipped.map(s => s.line)).toEqual([3, 4, 5, 6, 7, 8, 9, 10]);
    expect(skipped.map(s => s.reason).join(' ')).not.toContain('@');
  });

  it('new, updated, the same; an empty cell changes nothing', () => {
    const {rows} = read(['Ana Lopez', 'ana@x.test', '', 'Acme', '', ''], ['', 'ben@x.test', '', '', '', ''], ['Cy', 'cy@x.test', '', '', '', ''], ['Di', 'di@x.test', '', '', '', '']);
    const known = (email: string, o: object) => ({email, id: 1, booked: false, first_name: null, last_name: null, phone: null, company: null, values: null, listed: false, ...o});
    const all = [known('ana@x.test', {first_name: 'Ana', last_name: 'Lopez', company: 'Acme', phone: '+4412345678'}), known('ben@x.test', {first_name: 'Ben'}), known('cy@x.test', {id: null, booked: true})];
    const plan = planRows(rows, all, null);
    expect([plan.added.map(r => r.email), plan.updated.map(r => r.email), plan.same]).toEqual([['di@x.test'], ['cy@x.test'], 2]);
    // Into a list they aren't in yet: that is a change.
    expect(planRows(rows, all, 5).same).toBe(0);
  });
});

describe('own fields, days and amounts', () => {
  it('each kind keeps only what fits it', () => {
    const f = (kind: 'text' | 'number' | 'date' | 'choice', raw: unknown) => cleanFieldValue({kind, options: ['Gold']}, raw);
    expect(f('text', '  two   words ')).toEqual({value: 'two words'});
    expect(f('number', '12.5')).toEqual({value: '12.5'});
    expect(f('number', '1,5')).toHaveProperty('error');
    expect(f('date', '2026-02-29')).toHaveProperty('error');
    expect(f('date', '2028-02-29')).toEqual({value: '2028-02-29'});
    expect(f('choice', 'GOLD')).toEqual({value: 'Gold'});
    expect(f('choice', 'Lead')).toHaveProperty('error');
    expect(f('number', '')).toEqual({value: ''});
    expect(f('text', 'x'.repeat(501))).toHaveProperty('error');
    expect(isDay('2026-13-01')).toBe(false);
  });

  it('amounts in the currency’s own units', () => {
    expect(parseDealAmount('1,400.5', 'USD')).toEqual({minor: 140050});
    expect(parseDealAmount('1400', 'JPY')).toEqual({minor: 1400});
    expect(parseDealAmount('1400.5', 'JPY')).toHaveProperty('error');
    expect(parseDealAmount('-1', 'USD')).toHaveProperty('error');
    expect(parseDealAmount('99999999', 'USD')).toHaveProperty('error');
    expect(dealMoney(140050, 'USD', 'en-US')).toBe('$1,400.50');
    expect(dealMoney(1400, 'JPY', 'en-US')).toBe('¥1,400');
  });

  it('handles', () => {
    for (const ok of ['u1', 'g12', 'c999999999']) expect(CONTACT_ID_RE.test(ok)).toBe(true);
    for (const bad of ['x1', 'c0', 'c9999999999', 'c', '1']) expect(CONTACT_ID_RE.test(bad)).toBe(false);
  });

  it('an amount with a decimal comma is refused, never read as a hundred times more', () => {
    expect(parseDealAmount('1,400', 'EUR')).toEqual({minor: 140_000});
    expect(parseDealAmount('1,234,567.50', 'EUR')).toEqual({minor: 123_456_750});
    expect(parseDealAmount('1400,50', 'EUR')).toHaveProperty('error');
    expect(parseDealAmount('14,00', 'EUR')).toHaveProperty('error');
  });

  it('our own export read again: a name in one column isn’t split another way, "Unknown" is no name', () => {
    const part = {header: ['Email', 'Name'], rows: [{line: 2, cells: ['a@x.test', 'Mary Ann Smith']}, {line: 3, cells: ['b@x.test', 'Unknown']}]};
    const read = readRows(part, []);
    if ('error' in read) throw new Error(read.error);
    const saved = {id: 1, email: 'a@x.test', booked: false, first_name: 'Mary Ann', last_name: 'Smith', phone: null, company: null, values: null, listed: false};
    const nameless = {...saved, id: 2, email: 'b@x.test', first_name: null, last_name: null};
    expect(planRows(read.rows, [saved, nameless], null)).toMatchObject({added: [], updated: [], same: 2});
  });
});
