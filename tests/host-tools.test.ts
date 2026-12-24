import {describe, expect, it} from 'vitest';

import {changesAllowed, entryNote} from '../src/lib/booking';
import {bulkChoices} from '../src/lib/bulk-bookings';
import {emailTimes, timeLabel, timeLink} from '../src/lib/email-times';
import {linkCookieOf} from '../src/lib/one-off-link';
import {guestPlaces} from '../src/server/booking-guests';

/** The host tools' own rules: pure, no database. */

const TOKEN = 'a'.repeat(43);

describe('times for an email', () => {
  const base = {origin: 'https://site.test', slug: 'intro-call', title: 'Intro <call>', timezone: 'Asia/Dhaka', duration: null, token: null};

  it('links to one time or the calendar, the token only after the #', () => {
    expect(timeLink(base, '2026-12-29T14:00:00.000Z')).toBe('https://site.test/book/intro-call/?time=2026-12-29T14:00:00Z');
    expect(timeLink({...base, duration: 30, token: TOKEN}, '2026-12-29T14:00:00.000Z')).toBe(`https://site.test/book/intro-call/?link&time=2026-12-29T14:00:00Z&duration=30#${TOKEN}`);
    expect(timeLink({...base, token: TOKEN}, null)).toBe(`https://site.test/book/intro-call/?link#${TOKEN}`);
    expect(timeLink(base, null)).toBe('https://site.test/book/intro-call/');
  });

  it('writes times in the client’s zone, past midnight too', () => {
    expect(timeLabel('2026-12-29T14:00:00Z', 'Europe/London')).toBe('Tue 29 Dec, 14:00');
    expect(timeLabel('2026-12-29T20:30:00Z', 'Asia/Dhaka')).toBe('Wed 30 Dec, 02:30');
  });

  it('each time once, in order, at most ten; the title is escaped in HTML', () => {
    const starts = Array.from({length: 12}, (_, i) => new Date(Date.UTC(2026, 11, 29, 20 - i)).toISOString());
    const made = emailTimes({...base, starts: [...starts, starts[0]!]});
    expect(made.lines).toHaveLength(10);
    expect(made.lines[0]!.start).toBe(starts[11]);
    expect(made.html).toContain('Intro &lt;call&gt;');
    expect(made.html).not.toContain('<call>');
    expect(made.text).toContain('time zone: Asia/Dhaka');
    expect(made.text).toContain(made.lines[0]!.url);
  });
});

it('many bookings: only what fits every one of them', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');
  const row = (status: 'CONFIRMED' | 'PENDING_APPROVAL' | 'CANCELLED', from: number) => ({status, startsAt: new Date(now + from * 3_600_000).toISOString(), endsAt: new Date(now + (from + 1) * 3_600_000).toISOString()});
  expect(bulkChoices([], now)).toEqual([]);
  expect(bulkChoices([row('CONFIRMED', 2), row('CONFIRMED', 5)], now)).toEqual(['cancel']);
  expect(bulkChoices([row('CONFIRMED', -3)], now)).toEqual(['no_show']);
  expect(bulkChoices([row('PENDING_APPROVAL', 2)], now)).toEqual(['approve', 'decline']);
  expect(bulkChoices([row('CONFIRMED', 2), row('CONFIRMED', -3)], now)).toEqual([]);
  expect(bulkChoices([row('CONFIRMED', 2), row('CANCELLED', 2)], now)).toEqual([]);
});

it('guests’ places: free ones before the ones just left, none past the limit', () => {
  expect(guestPlaces([0, 1], [], 2)).toEqual([2, 3]);
  expect(guestPlaces([0, 1], [0], 1)).toEqual([2]);
  const full = Array.from({length: 10}, (_, i) => i);
  expect(guestPlaces(full, [3], 1)).toEqual([3]);
  expect(guestPlaces(full, [], 1)).toBeNull();
});

it('only what clients may do is promised', () => {
  expect([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ].map(([allowCancel, allowMove]) => changesAllowed({allowCancel: allowCancel!, allowMove: allowMove!}))).toEqual(['cancel or reschedule', 'cancel', 'reschedule', null]);
  expect(entryNote({allowCancel: false, allowMove: false})).toBe('Join this booking from your confirmation email.');
});

it('a one-off meeting’s cookie: only a whole token', () => {
  expect(linkCookieOf(`a=1; booking_link=${TOKEN}; b=2`)).toBe(TOKEN);
  expect(linkCookieOf(`booking_link=${TOKEN}x`)).toBeNull();
  expect(linkCookieOf(`not_booking_link=${TOKEN}`)).toBeNull();
  expect(linkCookieOf(null)).toBeNull();
});
