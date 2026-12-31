import {describe, expect, it} from 'vitest';

import {changesAllowed, entryNote} from '../src/lib/booking';
import {bookingsFor, bulkChoices, toldOfCancel} from '../src/lib/bulk-bookings';
import {emailTimes, timeLabel, timeLink} from '../src/lib/email-times';
import {linkCookieOf} from '../src/lib/one-off-link';
import {guestPlaces} from '../src/server/booking-guests';
import {clientLanguage} from '../src/server/client-language';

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
    expect(timeLabel('2026-12-29T14:00:00Z', 'Europe/London')).toBe('Tue, Dec 29, 2:00 PM');
    expect(timeLabel('2026-12-29T20:30:00Z', 'Asia/Dhaka')).toBe('Wed, Dec 30, 2:30 AM');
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

it('many bookings: each action is for those it fits', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');
  const row = (status: 'CONFIRMED' | 'PENDING_APPROVAL' | 'CANCELLED' | 'PENDING_PAYMENT', from: number, toPay = false) => ({status, toPay, startsAt: new Date(now + from * 3_600_000).toISOString(), endsAt: new Date(now + (from + 1) * 3_600_000).toISOString()});
  expect(bulkChoices([], now)).toEqual([]);
  expect(bulkChoices([row('CONFIRMED', 2), row('CONFIRMED', 5)], now)).toEqual(['cancel']);
  expect(bulkChoices([row('CONFIRMED', -3)], now)).toEqual(['no_show']);
  expect(bulkChoices([row('PENDING_APPROVAL', 2)], now)).toEqual(['approve', 'decline']);
  // This morning's and this afternoon's, a cancelled one among them.
  const day = [row('CONFIRMED', 2), row('CONFIRMED', -3), row('CANCELLED', 2)];
  expect(bulkChoices(day, now)).toEqual(['cancel', 'no_show']);
  expect([bookingsFor(day, 'cancel', now), bookingsFor(day, 'no_show', now), bookingsFor(day, 'approve', now)]).toEqual([[day[0]], [day[1]], []]);
  // At the checkout: it frees itself. Approved and not paid yet: staff may call it off.
  expect(bulkChoices([row('CANCELLED', 2), row('PENDING_PAYMENT', 2)], now)).toEqual([]);
  expect(bulkChoices([row('PENDING_PAYMENT', 2, true)], now)).toEqual(['cancel']);
});

it('cancelling many: who is emailed while nobody touches the box', () => {
  const row = (notifyCancelled: boolean, set: number | null = null, toPay = false, email: string | null = 'm•••@example.test') => ({toPay, set: set ? {id: set, position: 1} : null, invitee: {email}, appointment: {notifyCancelled}});
  const rows = [row(true), row(false), row(false, null, true), row(false, 7), row(true, 7), row(false, 8), row(true, null, false, null)];
  expect(toldOfCancel(rows).map(b => rows.indexOf(b))).toEqual([0, 2, 3, 4]);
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
  // In person or by phone: nothing to join.
  const say = clientLanguage('en').t;
  expect(entryNote({allowCancel: true, allowMove: true}, say, false)).toBe('Change or cancel this booking from your confirmation email.');
  expect(entryNote({allowCancel: false, allowMove: false}, say, false)).toBe('See this booking in your confirmation email.');
});

it('a one-off meeting’s cookie: only a whole token', () => {
  expect(linkCookieOf(`a=1; booking_link=${TOKEN}; b=2`)).toBe(TOKEN);
  expect(linkCookieOf(`booking_link=${TOKEN}x`)).toBeNull();
  expect(linkCookieOf(`not_booking_link=${TOKEN}`)).toBeNull();
  expect(linkCookieOf(null)).toBeNull();
});
