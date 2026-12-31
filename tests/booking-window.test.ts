import {afterEach, describe, expect, it, vi} from 'vitest';

import {BOOKING_LIMITS} from '../src/lib/booking';
import {bookableDays, type PickerOptions} from '../src/lib/booking-picker';
import {weekdaySpan, weekendNeeds} from '../src/lib/booking-window';
import {forStaff} from '../src/server/staff-bookings';
import type {LiveAppointment} from '../src/server/routes/appointments';
import {addDays, bookingSpan, computeSlots, type SlotRules, weekdayOf, zonedToUtc} from '../src/server/slots';

/** "The next N weekdays" (src/lib/booking-window.ts), and the window it gives a service (`bookingSpan`). */

const DAY = 86_400_000;
const rules = (over: Partial<SlotRules> = {}): SlotRules => ({
  appointmentId: 1, durationMin: 60, slotStepMin: null, bufferBeforeMin: 0, bufferAfterMin: 0, capacity: 1, minNoticeMin: 0, bookingWindowDays: 1, windowWeekdays: true, timezone: 'UTC',
  weekly: Array.from({length: 7}, (_, weekday) => ({weekday, startMin: 0, endMin: 1440})), overrides: [], ...over,
});
const days = (r: SlotRules, now: Date) => [...new Set(computeSlots(r, [], {start: now, end: new Date(now.getTime() + 60 * DAY)}, now).map(s => s.start.toISOString().slice(0, 10)))];

describe('weekdaySpan', () => {
  // Monday 4 to Sunday 10 January 2027.
  it.each([
    ['2027-01-04', 1, '2027-01-05'],
    ['2027-01-04', 5, '2027-01-11'],
    ['2027-01-07', 1, '2027-01-08'],
    ['2027-01-08', 1, '2027-01-11'],
    ['2027-01-08', 5, '2027-01-15'],
    ['2027-01-08', 6, '2027-01-18'],
    ['2027-01-09', 1, '2027-01-11'],
    ['2027-01-09', 5, '2027-01-15'],
    ['2027-01-10', 1, '2027-01-11'],
    ['2027-01-10', 6, '2027-01-18'],
  ])('from %s, %i weekdays reach %s', (today, count, last) => {
    expect(addDays(today, weekdaySpan(today, count))).toBe(last);
  });

  it('is what counting day by day gives, and never more than the most days ahead', () => {
    for (let i = 0; i < 7; i++) {
      const today = addDays('2028-02-24', i);
      let day = today;
      for (let count = 1; count <= BOOKING_LIMITS.windowWeekdays; count++) {
        do day = addDays(day, 1);
        while (weekdayOf(day) % 6 === 0);
        expect(addDays(today, weekdaySpan(today, count))).toBe(day);
      }
      expect(weekdaySpan(today, BOOKING_LIMITS.windowWeekdays)).toBeLessThanOrEqual(BOOKING_LIMITS.bookingWindowDays.max);
    }
  });
});

describe('weekendNeeds', () => {
  it('says how far ahead weekend hours need, and nothing where a weekday is open or it is far enough', () => {
    expect(weekendNeeds([6], 1, true)).toBe(6);
    expect(weekendNeeds([6], 6, true)).toBeNull();
    expect(weekendNeeds([0, 6], 5, true)).toBe(6);
    expect(weekendNeeds([6], 3, false)).toBe(7);
    expect(weekendNeeds([0, 6], 3, false)).toBe(6);
    expect(weekendNeeds([0, 6], 60, false)).toBeNull();
    expect(weekendNeeds([1, 6], 1, true)).toBeNull();
    expect(weekendNeeds([], 1, true)).toBeNull();
  });
});

describe('the window of a service that counts weekdays', () => {
  it('ends with the last weekday; the weekend before it is bookable', () => {
    const friday = new Date('2027-01-08T10:00:00Z');
    expect(bookingSpan(rules(), friday).closes).toBe(Date.parse('2027-01-12T00:00:00Z'));
    expect(days(rules(), friday)).toEqual(['2027-01-08', '2027-01-09', '2027-01-10', '2027-01-11']);
    expect(days(rules({windowWeekdays: false}), friday)).toEqual(['2027-01-08', '2027-01-09']);
  });

  it('never closes again a time that was open: Friday evening, Saturday and Sunday all reach the end of Monday', () => {
    for (const now of ['2027-01-08T17:00:00Z', '2027-01-09T00:01:00Z', '2027-01-10T08:00:00Z']) {
      expect(bookingSpan(rules(), new Date(now)).closes).toBe(Date.parse('2027-01-12T00:00:00Z'));
    }
  });

  it('reads today in the service’s own zone', () => {
    // Friday 20:00 in London, already Saturday in Tokyo, still Friday in New York.
    const now = new Date('2027-01-08T20:00:00Z');
    const ends = (timezone: string, at = now) => new Date(bookingSpan(rules({timezone}), at).closes).toISOString();
    // The end of Monday the 11th, there.
    expect([ends('Asia/Tokyo'), ends('America/New_York')]).toEqual(['2027-01-11T15:00:00.000Z', '2027-01-12T05:00:00.000Z']);
    // Thursday evening in New York is Friday in London.
    const late = new Date('2027-01-08T02:00:00Z');
    expect(ends('America/New_York', late)).toBe('2027-01-09T05:00:00.000Z');
    expect(ends('Europe/London', late)).toBe('2027-01-12T00:00:00.000Z');
  });

  it('counts the same days across summer time', () => {
    // The clocks change on Sunday 28 March 2027 in London and on 7 November 2027 in New York.
    for (const [timezone, friday, monday] of [['Europe/London', '2027-03-26T12:00:00Z', '2027-03-29'], ['America/New_York', '2027-11-05T16:00:00Z', '2027-11-08']] as const) {
      expect(new Date(bookingSpan(rules({timezone}), new Date(friday)).closes).toISOString()).toBe(zonedToUtc(addDays(monday, 1), 0, timezone).toISOString());
    }
  });

  it('its own dates win, and staff are not bound by it', () => {
    const now = new Date('2027-01-08T10:00:00Z');
    expect(bookingSpan(rules({bookingFrom: '2027-01-20', bookingUntil: '2027-01-21'}), now).closes).toBe(Date.parse('2027-01-22T00:00:00Z'));
    const staff = forStaff({...rules({bookingWindowDays: 5}), bookingFrom: null, bookingUntil: null} as unknown as LiveAppointment);
    expect(bookingSpan(staff, now).closes).toBe(now.getTime() + 365 * DAY + 1);
  });
});

describe('the calendar on the page', () => {
  afterEach(() => void vi.useRealTimers());

  it('stops where the server does, for a visitor in another zone too', () => {
    // Friday 20:00 in London, Saturday morning in Tokyo.
    vi.useFakeTimers({now: new Date('2027-01-08T20:00:00Z')});
    const last = (weekdaysIn: string | undefined, tz: string) => bookableDays({windowDays: 1, weekdaysIn} as PickerOptions, tz).lastDay;
    expect(last('Europe/London', 'Europe/London')).toBe('2027-01-11');
    // Monday 20:00 in London is Tuesday there.
    expect(last('Europe/London', 'Asia/Tokyo')).toBe('2027-01-12');
    expect(last(undefined, 'Europe/London')).toBe('2027-01-09');
    // A move ends with the membership: the day of its last moment, in the zone shown.
    const move = (endsAt: string, tz: string) => bookableDays({windowDays: 60, endsAt} as PickerOptions, tz).lastDay;
    expect(move('2027-01-20T00:00:00Z', 'Europe/London')).toBe('2027-01-19');
    expect(move('2027-01-20T00:00:00Z', 'Asia/Tokyo')).toBe('2027-01-20');
    expect(move('2027-06-01T00:00:00Z', 'Europe/London')).toBe('2027-03-09');
  });
});
