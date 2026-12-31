import {describe, expect, it} from 'vitest';

import {cleanLink} from '../src/server/calendar-links';
import {readIcs} from '../src/server/ics-read';

/**
 * Reading calendar links (K25): files in the form Google, iCloud and Outlook write them, repeating events against dates
 * worked out by hand from RFC 5545's own examples, and which links are read at all.
 */

const file = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Test//EN', ...lines, 'END:VCALENDAR'].join('\r\n');
const event = (...lines: string[]) => ['BEGIN:VEVENT', 'UID:one@example.test', 'DTSTAMP:20270101T000000Z', ...lines, 'END:VEVENT'];
const read = (text: string, from = '2027-01-01', to = '2028-01-01', zone = 'Europe/London') => {
  const r = readIcs(text, new Date(`${from}T00:00:00Z`), new Date(`${to}T00:00:00Z`), zone);
  if (!r.ok) throw new Error(r.why);
  return {unread: r.unread, times: r.events.map(e => `${e.start.toISOString().slice(0, 16)}/${e.end.toISOString().slice(0, 16)}`).sort()};
};
const starts = (text: string, from?: string, to?: string, zone?: string) => read(text, from, to, zone).times.map(t => t.slice(0, 16));

describe('readIcs', () => {
  it('a Google file: folded lines, a zone, a cancelled and a free event', () => {
    const text = file(
      'X-WR-CALNAME:Ana',
      'X-WR-TIMEZONE:Asia/Dhaka',
      ...event('DTSTART:20270310T090000Z', 'DTEND:20270310T100000Z', 'STATUS:CONFIRMED', 'SUMMARY:A long title that is', '  folded; with: signs', 'DESCRIPTION:DTSTART:20270101T000000Z\\nBEGIN:VEVENT', 'TRANSP:OPAQUE'),
      ...event('DTSTART;TZID=America/New_York:20270315T090000', 'DTEND;TZID=America/New_York:20270315T093000'),
      ...event('DTSTART:20270311T090000Z', 'DTEND:20270311T100000Z', 'STATUS:CANCELLED'),
      ...event('DTSTART:20270312T090000Z', 'DTEND:20270312T100000Z', 'TRANSP:TRANSPARENT'),
      // A whole day, in the calendar's own zone (UTC+6).
      ...event('DTSTART;VALUE=DATE:20270320', 'DTEND;VALUE=DATE:20270322')
    );
    expect(read(text)).toEqual({unread: 0, times: ['2027-03-10T09:00/2027-03-10T10:00', '2027-03-15T13:00/2027-03-15T13:30', '2027-03-19T18:00/2027-03-21T18:00']});
  });

  it('an Outlook file: its own zone, by the rules in the file, over both changes of the clock', () => {
    const text = file(
      'METHOD:PUBLISH',
      'BEGIN:VTIMEZONE',
      'TZID:W. Europe Standard Time',
      'BEGIN:STANDARD',
      'DTSTART:16010101T030000',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:16010101T020000',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0200',
      'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3',
      'END:DAYLIGHT',
      'END:VTIMEZONE',
      ...event('RRULE:FREQ=MONTHLY;UNTIL=20271201T090000Z;INTERVAL=1;BYDAY=2TU', 'SUMMARY:Busy', 'DTSTART;TZID=W. Europe Standard Time:20270112T100000', 'DTEND;TZID=W. Europe Standard Time:20270112T110000', 'CLASS:PUBLIC', 'X-MICROSOFT-CDO-BUSYSTATUS:BUSY'),
      ...event('DTSTART;TZID=W. Europe Standard Time:20270113T100000', 'DTEND;TZID=W. Europe Standard Time:20270113T110000', 'X-MICROSOFT-CDO-BUSYSTATUS:FREE')
    );
    expect(starts(text)).toEqual(['01-12T09', '02-09T09', '03-09T09', '04-13T08', '05-11T08', '06-08T08', '07-13T08', '08-10T08', '09-14T08', '10-12T08', '11-09T09'].map(t => `2027-${t}:00`));
  });

  it('an iCloud file: its own VTIMEZONE beside a known name, floating times and a duration', () => {
    const text = file(
      'BEGIN:VTIMEZONE',
      'TZID:Europe/Berlin',
      'BEGIN:DAYLIGHT',
      'TZOFFSETFROM:+0100',
      'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
      'DTSTART:19810329T020000',
      'TZNAME:CEST',
      'TZOFFSETTO:+0200',
      'END:DAYLIGHT',
      'END:VTIMEZONE',
      ...event('DTSTART;TZID=Europe/Berlin:20270701T090000', 'DURATION:PT1H30M'),
      ...event('DTSTART:20270702T090000', 'DTEND:20270702T100000')
    );
    // Floating: the host's own zone (London, summer time).
    expect(read(text).times).toEqual(['2027-07-01T07:00/2027-07-01T08:30', '2027-07-02T08:00/2027-07-02T09:00']);
  });

  it('a repeating event keeps its wall-clock hour when the clocks change', () => {
    const text = file(...event('DTSTART;TZID=America/New_York:20270308T090000', 'DTEND;TZID=America/New_York:20270308T100000', 'RRULE:FREQ=WEEKLY;COUNT=2'));
    expect(starts(text)).toEqual(['2027-03-08T14:00', '2027-03-15T13:00']);
  });

  it('left out, moved, cancelled and added dates of a repeating event', () => {
    const text = file(
      ...event('DTSTART:20270301T090000Z', 'DTEND:20270301T100000Z', 'RRULE:FREQ=DAILY;COUNT=6', 'EXDATE:20270302T090000Z', 'RDATE:20270320T120000Z'),
      ...event('RECURRENCE-ID:20270303T090000Z', 'DTSTART:20270303T150000Z', 'DTEND:20270303T160000Z'),
      ...event('RECURRENCE-ID:20270304T090000Z', 'DTSTART:20270304T090000Z', 'DTEND:20270304T100000Z', 'STATUS:CANCELLED')
    );
    expect(starts(text)).toEqual(['2027-03-01T09:00', '2027-03-03T15:00', '2027-03-05T09:00', '2027-03-06T09:00', '2027-03-20T12:00']);
  });

  it.each([
    // The examples of RFC 5545, 3.8.5.3 (moved to 2027 where the pattern allows), from midnight UTC.
    ['every other day', 'FREQ=DAILY;INTERVAL=2;COUNT=3', '20270104', ['0104', '0106', '0108']],
    ['weekdays, by week from Sunday', 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;WKST=SU;BYDAY=TU,TH', '20270105', ['0105', '0107', '0119', '0121']],
    ['the week start matters: Monday', 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=MO', '20270105', ['0105', '0110', '0119', '0124']],
    ['the week start matters: Sunday', 'FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=SU', '20270105', ['0105', '0117', '0119', '0131']],
    ['first Friday', 'FREQ=MONTHLY;COUNT=3;BYDAY=1FR', '20270101', ['0101', '0205', '0305']],
    ['second to last Monday', 'FREQ=MONTHLY;COUNT=3;BYDAY=-2MO', '20270118', ['0118', '0215', '0322']],
    ['last day of the month', 'FREQ=MONTHLY;COUNT=3;BYMONTHDAY=-1', '20270131', ['0131', '0228', '0331']],
    ['the 31st, in months that have it', 'FREQ=MONTHLY;COUNT=3', '20270131', ['0131', '0331', '0531']],
    ['Friday the 13th', 'FREQ=MONTHLY;COUNT=1;BYDAY=FR;BYMONTHDAY=13', '20270813', ['0813']],
    ['last working day', 'FREQ=MONTHLY;COUNT=3;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1', '20270129', ['0129', '0226', '0331']],
    ['until a day', 'FREQ=DAILY;UNTIL=20270106', '20270104', ['0104', '0105', '0106']],
    ['the 4th Thursday of November', 'FREQ=YEARLY;BYMONTH=11;BYDAY=4TH', '20201126', ['1125']],
    ['the 20th Monday of the year', 'FREQ=YEARLY;BYDAY=20MO', '20210517', ['0517']],
    ['a birthday from long ago', 'FREQ=YEARLY', '19600704', ['0704']],
    ['every four weeks since years ago', 'FREQ=WEEKLY;INTERVAL=4;UNTIL=20270301', '20200106', ['0125', '0222']],
    ['29 February, only in leap years', 'FREQ=YEARLY', '20240229', []],
  ])('%s', (_name, rule, start, days) => {
    const text = file(...event(`DTSTART:${start}T000000Z`, `DTEND:${start}T010000Z`, `RRULE:${rule}`));
    expect(starts(text)).toEqual((days as string[]).map(d => `2027-${d.slice(0, 2)}-${d.slice(2)}T00:00`));
  });

  it('what it can’t work out is counted, not guessed', () => {
    const text = file(
      ...event('DTSTART;TZID=Nowhere Time:20270310T090000', 'DTEND;TZID=Nowhere Time:20270310T100000'),
      ...event('DTSTART:20270311T090000Z', 'DTEND:20270311T100000Z', 'RRULE:FREQ=HOURLY'),
      ...event('SUMMARY:no start')
    );
    expect(read(text)).toEqual({unread: 3, times: ['2027-03-11T09:00/2027-03-11T10:00']});
  });

  it('a page, and a file cut off on the way, are not calendars', () => {
    const at = [new Date('2027-01-01T00:00:00Z'), new Date('2028-01-01T00:00:00Z'), 'UTC'] as const;
    expect(readIcs('<!doctype html><title>Sign in</title>', ...at)).toEqual({ok: false, why: 'not_a_calendar'});
    const whole = file(...event('DTSTART:20270310T090000Z', 'DTEND:20270310T100000Z'));
    expect(readIcs(whole.slice(0, whole.indexOf('END:VCALENDAR')), ...at)).toEqual({ok: false, why: 'cut_off'});
    expect(readIcs(whole.slice(0, whole.indexOf('DTEND')), ...at)).toEqual({ok: false, why: 'cut_off'});
    expect(readIcs(file(), ...at)).toEqual({ok: true, events: [], unread: 0});
  });

  it('a year of a daily event in a file’s own zone is quick', () => {
    const zone = ['BEGIN:VTIMEZONE', 'TZID:Mine', 'BEGIN:STANDARD', 'DTSTART:16010101T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10', 'END:STANDARD', 'END:VTIMEZONE'];
    const many = Array.from({length: 50}, () => event('DTSTART;TZID=Mine:20200101T100000', 'DTEND;TZID=Mine:20200101T110000', 'RRULE:FREQ=DAILY')).flat();
    const began = Date.now();
    expect(read(file(...zone, ...many)).times).toHaveLength(50 * 365);
    expect(Date.now() - began).toBeLessThan(3000);
  });
});

describe('cleanLink', () => {
  const token = 'abc123DEF456ghi789';
  it.each([
    [`https://calendar.google.com/calendar/ical/ana%40gmail.com/private-0123456789abcdef0123456789abcdef/basic.ics`, 'google'],
    [`webcal://p42-caldav.icloud.com/published/2/${token}`, 'icloud'],
    [`https://outlook.live.com/owa/calendar/00000000-0000-0000-0000-000000000000/${token}/cid-0123456789ABCDEF/calendar.ics`, 'outlook'],
    [`https://outlook.office365.com/owa/calendar/0123456789@example.test/${token}/calendar.ics`, 'outlook'],
    [`https://user.fm/calendar/v1-${token}/Ana.ics`, 'fastmail'],
    [`https://calendar.proton.me/api/calendar/v1/url/${token}/calendar.ics?CacheKey=a%2Bb%3D&PassphraseKey=cd`, 'proton'],
  ])('reads %s', (link, provider) => {
    const clean = cleanLink(` ${link} `)!;
    expect(clean.provider).toBe(provider);
    expect(clean.url.startsWith('https://')).toBe(true);
    // Built again it is the same: it is checked again before every read.
    expect(cleanLink(clean.url)).toEqual(clean);
  });

  it.each([
    'http://calendar.google.com/calendar/ical/a/public/basic.ics',
    'https://calendar.google.com.evil.test/calendar/ical/a/public/basic.ics',
    'https://evil.test/calendar/ical/a/public/basic.ics',
    'https://calendar.google.com:8443/calendar/ical/a/public/basic.ics',
    'https://user:pass@calendar.google.com/calendar/ical/a/public/basic.ics',
    'https://calendar.google.com@evil.test/calendar/ical/a/public/basic.ics',
    'https://calendar.google.com/calendar/ical/../../o/oauth2/basic.ics',
    'https://calendar.google.com/calendar/ical/%2e%2e/public/basic.ics',
    'https://calendar.google.com/calendar/ical/a%2Fb/public/basic.ics',
    'https://calendar.google.com/calendar/embed?src=a',
    'https://outlook.office365.com/owa/calendar/a/b/calendar.html',
    'https://127.0.0.1/published/2/abc',
    'https://p42-caldav.icloud.com.evil.test/published/2/abc',
    'https://calendar.proton.me/api/calendar/v1/url/abc/calendar.ics',
    'file:///calendars/work.ics',
    'calendar',
    '',
  ])('never reads %s', link => expect(cleanLink(link)).toBeNull());

  it('drops a query and a fragment it doesn’t know', () => {
    expect(cleanLink('https://calendar.google.com/calendar/ical/a/public/basic.ics?next=https://evil.test#x')?.url).toBe('https://calendar.google.com/calendar/ical/a/public/basic.ics');
  });

  it('many small events that together take too long to work out: the file is too big; as many everyday ones are not', () => {
    const file = (n: number, start: string, rule: string) =>
      ['BEGIN:VCALENDAR', ...Array.from({length: n}, (_, i) => `BEGIN:VEVENT\r\nUID:e${i}\r\nDTSTART:${start}\r\nDURATION:PT30M\r\nRRULE:${rule}\r\nEND:VEVENT`), 'END:VCALENDAR', ''].join('\r\n');
    const span = [new Date('2027-03-01T00:00:00Z'), new Date('2027-04-01T00:00:00Z'), 'UTC'] as const;
    expect(readIcs(file(300, '19750101T090000Z', 'FREQ=DAILY;COUNT=19500'), ...span)).toEqual({ok: false, why: 'too_big'});
    expect(readIcs(file(300, '20200106T090000Z', 'FREQ=WEEKLY'), ...span)).toMatchObject({ok: true, unread: 0});
    expect(readIcs(file(300, '19800310T090000Z', 'FREQ=YEARLY'), ...span)).toMatchObject({ok: true, unread: 0});
  });
});

describe('a file made to keep the server busy', () => {
  it('a rule that names the same days a hundred thousand times is read like one that names them once', () => {
    const rule = (days: string) => file(...event('DTSTART:20270104T090000Z', 'DTEND:20270104T100000Z', `RRULE:FREQ=MONTHLY;BYDAY=${days};COUNT=4`));
    const began = Date.now();
    expect(read(rule(Array(100_000).fill('1MO').join(',')))).toEqual(read(rule('1MO')));
    expect(Date.now() - began).toBeLessThan(2_000);
  });

  it('a rule that names too many different days is not worked out: its first date blocks, the rest is counted', () => {
    const days = Array.from({length: 53}, (_, i) => [`${i + 1}MO`, `-${i + 1}TU`]).flat();
    expect(read(file(...event('DTSTART:20270104T090000Z', 'DTEND:20270104T100000Z', `RRULE:FREQ=YEARLY;BYDAY=${days.join(',')}`)))).toEqual({unread: 1, times: ['2027-01-04T09:00/2027-01-04T10:00']});
  });

  it('thousands of costly events: refused as too big, in time, never read in part', () => {
    const days = Array.from({length: 53}, (_, i) => `${i + 1}MO`).join(',');
    const costly = Array.from({length: 3000}, () => event('DTSTART:19000101T090000Z', 'DTEND:19000101T100000Z', `RRULE:FREQ=YEARLY;BYDAY=${days};COUNT=1000000`)).flat();
    const began = Date.now();
    expect(readIcs(file(...event('DTSTART:20270310T090000Z', 'DTEND:20270310T100000Z'), ...costly), new Date('2027-03-01T00:00:00Z'), new Date('2027-04-01T00:00:00Z'), 'UTC')).toEqual({ok: false, why: 'too_big'});
    expect(Date.now() - began).toBeLessThan(2_000);
  });
});
