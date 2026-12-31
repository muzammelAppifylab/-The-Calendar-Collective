import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

import {describe, expect, it} from 'vitest';

import {bookingIcs, type BookingIcsInput, foldLine, googleCalendarUrl} from '../src/domain/ics';

/**
 * The booking calendar file (src/domain/ics.ts) against golden files in `tests/golden/`: UTC times
 * whatever the zone (X-WR-TIMEZONE is only a hint), PUBLISH / CANCEL, the UID that never changes and
 * SEQUENCE = the booking's version. `UPDATE_GOLDEN=1` rewrites them (then read the diff). Lines end in CRLF
 * in the file (RFC 5545); the golden copies keep LF, as every text file here.
 */

/** The golden files are kept with LF ends (the repo's rule); the file itself must end every line in CRLF. */
const golden = (name: string, actual: string) => {
  const path = fileURLToPath(new URL(`./golden/${name}`, import.meta.url));
  const lf = actual.replace(/\r\n/g, '\n');
  if (process.env.UPDATE_GOLDEN) writeFileSync(path, lf);
  expect(lf).toBe(readFileSync(path, 'utf8'));
  expect(actual.endsWith('\r\n')).toBe(true);
  expect(actual.split('\n').slice(0, -1).every(line => line.endsWith('\r'))).toBe(true);
};

const base: BookingIcsInput = {
  id: 42,
  status: 'CONFIRMED',
  // 10:30 in London in summer time (BST, UTC+1) is 09:30Z.
  startsAt: new Date('2026-07-06T09:30:00.000Z'),
  endsAt: new Date('2026-07-06T10:00:00.000Z'),
  timezone: 'Europe/London',
  version: 1,
  title: 'Intro call',
  location: 'https://bookings.example.com/b/TOKEN/join',
  joinUrl: 'https://bookings.example.com/b/TOKEN/join',
  manageUrl: 'https://bookings.example.com/book/manage/TOKEN/',
  siteHost: 'Bookings.Example.com',
  now: new Date('2026-07-01T12:00:00.000Z'),
};

describe('booking calendar file', () => {
  it('a confirmed booking in summer time: UTC times, the zone as a hint, PUBLISH, SEQUENCE 1', () => {
    const ics = bookingIcs(base);
    golden('booking-confirmed-london.ics', ics);
    expect(ics).toContain('DTSTART:20260706T093000Z\r\n');
    expect(ics).toContain('UID:booking-42@bookings.example.com\r\n');
  });

  it('a half-hour zone, in person: the same instant in UTC, text escaped', () => {
    // 07:00 on 9 March in Kolkata (UTC+05:30) is 01:30Z: the file holds the instant, the zone is only a hint.
    golden(
      'booking-kolkata-in-person.ics',
      bookingIcs({
        ...base,
        id: 7,
        startsAt: new Date('2026-03-09T01:30:00.000Z'),
        endsAt: new Date('2026-03-09T02:30:00.000Z'),
        timezone: 'Asia/Kolkata',
        title: 'Office visit; floor 2, room "B"',
        location: '1 Example Street, Mumbai\nGate 3',
        joinUrl: null,
      })
    );
  });

  it('a reschedule: same UID, new times, SEQUENCE = version', () => {
    const moved = bookingIcs({...base, version: 3, startsAt: new Date('2026-07-08T13:00:00.000Z'), endsAt: new Date('2026-07-08T13:30:00.000Z')});
    golden('booking-rescheduled.ics', moved);
    expect(moved).toContain('SEQUENCE:3\r\n');
    expect(moved).toContain('UID:booking-42@bookings.example.com\r\n');
  });

  it('a cancel: METHOD:CANCEL, STATUS:CANCELLED, the next SEQUENCE, no join line', () => {
    const cancelled = bookingIcs({...base, status: 'CANCELLED', version: 2});
    golden('booking-cancelled.ics', cancelled);
    expect(cancelled).toContain('METHOD:CANCEL\r\n');
    expect(cancelled).not.toContain('Join:');
  });

  it('its link is called what can still be done there', () => {
    const said = (changes: BookingIcsInput['changes']) => bookingIcs({...base, changes}).replaceAll('\r\n ', '');
    expect(said('move')).toContain('Change: https');
    expect(said(null)).toContain('See your booking: https');
    expect(said(null)).not.toContain('cancel');
  });

  it('folds long lines at 75 octets without splitting a character', () => {
    const line = `SUMMARY:${'Café 🎉 '.repeat(12)}`;
    const folded = foldLine(line);
    for (const physical of folded.split('\r\n')) expect(new TextEncoder().encode(physical).length).toBeLessThanOrEqual(75);
    expect(folded.split('\r\n').map((part, i) => (i ? part.slice(1) : part)).join('')).toBe(line);
  });

  it('the Google Calendar add link: UTC dates, the zone, every value encoded', () => {
    expect(
      googleCalendarUrl({title: 'Intro call & more', startAt: base.startsAt, endAt: base.endsAt, timezone: 'Europe/London', details: 'See you'})
    ).toBe(
      'https://calendar.google.com/calendar/render?action=TEMPLATE&text=Intro%20call%20%26%20more&dates=20260706T093000Z/20260706T100000Z&details=See%20you&ctz=Europe%2FLondon'
    );
  });
});

describe('guests in the calendar file (step 2.5)', () => {
  it('the invitee’s file lists each guest as an ATTENDEE; a guest’s file has no manage link', () => {
    const ics = bookingIcs({...base, attendees: [{email: 'ana@example.com'}, {email: 'ben@example.com', name: 'Ben "B"; Smith, Jr'}]});
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain('\r\nATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;CN="ana@example.com":mailto:ana@example.com\r\n');
    // A name can't break out of its quoted parameter value (no `"` inside).
    expect(unfolded).toContain('CN="Ben  B ; Smith, Jr":mailto:ben@example.com\r\n');
    expect(unfolded).toContain('Change or cancel');
    const guest = bookingIcs({...base, manageUrl: null, attendees: [{email: 'ana@example.com'}]});
    expect(guest).not.toContain('manage');
    expect(guest).not.toContain('URL:');
    expect(guest).toContain('DESCRIPTION:Join: https://bookings.example.com/b/TOKEN/join');
    // No attendees: the file is as before (the golden files above).
    expect(bookingIcs(base)).not.toContain('ATTENDEE');
  });
});
