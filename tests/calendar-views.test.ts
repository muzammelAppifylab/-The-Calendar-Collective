import {describe, expect, it} from 'vitest';

import type {PublicAppointment, SlotDay} from '../src/lib/booking';
import {bookingData} from '../src/lib/booking-page';
import {busiest, hoursOf, levelOf} from '../src/lib/popular-times';
import {weekdayName, weekdaysFrom, weekStartOf} from '../src/lib/week';
import {hoursOfWeek, moveTime, slotsAt} from '../src/lib/week-view';
import {localDateKey} from '../src/portal/booking-shared';
import {calendarTitle, stepAnchor, visibleDays, visibleRange} from '../src/portal/calendar-dates';
import {dropTime} from '../src/portal/drag-time';
import {filterWindow} from '../src/server/booking-queries';

/** The first day of the week, the week and column views' rules, dragging, and the words of "Popular times". */

describe('the first day of the week', () => {
  it('starts the week holding a day, over a month and a year end', () => {
    expect(weekStartOf('2026-12-23', 1)).toBe('2026-12-21');
    expect(weekStartOf('2026-12-23', 0)).toBe('2026-12-20');
    expect(weekStartOf('2026-12-23', 6)).toBe('2026-12-19');
    expect(weekStartOf('2026-12-23', 3)).toBe('2026-12-23');
    expect(weekStartOf('2027-01-01', 1)).toBe('2026-12-28');
    expect(weekdaysFrom(6)).toEqual([6, 0, 1, 2, 3, 4, 5]);
    expect([weekdayName(0), weekdayName(6)]).toEqual(['Sunday', 'Saturday']);
  });

  it('"This week" runs from it, Monday unless told otherwise, in the zone asked for', () => {
    const now = new Date('2026-11-04T15:30:00Z'); // a Wednesday
    const days = (w: {start?: Date; end?: Date}) => [w.start?.toISOString(), w.end?.toISOString()];
    expect(days(filterWindow('week', 'UTC', now))).toEqual(['2026-11-02T00:00:00.000Z', '2026-11-09T00:00:00.000Z']);
    expect(days(filterWindow('week', 'UTC', now, undefined, undefined, 0))).toEqual(['2026-11-01T00:00:00.000Z', '2026-11-08T00:00:00.000Z']);
    expect(days(filterWindow('week', 'UTC', now, undefined, undefined, 6))).toEqual(['2026-10-31T00:00:00.000Z', '2026-11-07T00:00:00.000Z']);
    // Thursday in Tokyo already: a week that starts on Thursday starts now.
    expect(days(filterWindow('week', 'Asia/Tokyo', now, undefined, undefined, 4))).toEqual(['2026-11-04T15:00:00.000Z', '2026-11-11T15:00:00.000Z']);
    // A week with a clock change is an hour longer.
    expect(days(filterWindow('week', 'Europe/London', new Date('2026-10-21T12:00:00Z'), undefined, undefined, 1))).toEqual(['2026-10-18T23:00:00.000Z', '2026-10-26T00:00:00.000Z']);
  });

  it("the staff calendar's weeks and months start on it", () => {
    const day = new Date(2026, 11, 23);
    expect(visibleRange('week', day)).toEqual({from: '2026-12-21', to: '2026-12-27'});
    expect(visibleRange('week', day, 0)).toEqual({from: '2026-12-20', to: '2026-12-26'});
    expect(visibleRange('month', day)).toEqual({from: '2026-11-30', to: '2027-01-10'});
    expect(visibleRange('month', day, 0)).toEqual({from: '2026-11-29', to: '2027-01-09'});
    expect(visibleDays('month', day, 6)).toHaveLength(42);
    // The month's first day is always on the first row.
    for (let first = 0; first < 7; first++) expect(visibleDays('month', day, first).slice(0, 7).map(localDateKey)).toContain('2026-12-01');
    expect(visibleRange('day', day, 0)).toEqual({from: '2026-12-23', to: '2026-12-23'});
    expect(calendarTitle('week', day, 0)).toContain('20');
    // Another month opens on today when it holds it, else on its first day.
    expect(localDateKey(stepAnchor('month', new Date(2027, 0, 1), -1, day))).toBe('2026-12-23');
    expect(localDateKey(stepAnchor('month', day, 1, day))).toBe('2027-01-01');
    expect(localDateKey(stepAnchor('week', day, 1, day))).toBe('2026-12-30');
  });

  it('reaches the booking pages with the layout; a page rendered without settings starts on Monday', () => {
    const a = {slug: 'x', title: 'X', host: null, capacity: 1, bookingWindowDays: 60, bookingFrom: null, bookingUntil: null, lockTimezone: false, locations: [], free: true, bookingLayout: 'WEEK'} as unknown as PublicAppointment;
    expect(bookingData(a, {wordHost: null, wordGuest: null, wordEvent: null, weekStartsOn: 0})).toMatchObject({'data-layout': 'WEEK', 'data-week-start': 0});
    expect(bookingData(a, null)).toMatchObject({'data-week-start': 1});
  });
});

const day = (date: string, ...times: string[]): SlotDay => ({date, slots: times.map(time => ({start: `${date}T${time}:00.000Z`, end: `${date}T${time}:30.000Z`, time, remaining: 1}))});

describe('the week and column views', () => {
  const days = [day('2026-12-21', '09:00', '09:30', '14:00'), day('2026-12-23', '09:15', '16:00')];

  it('has a row for each hour with a time, and only those', () => {
    expect(hoursOfWeek(days)).toEqual([9, 14, 16]);
    expect(hoursOfWeek([])).toEqual([]);
    expect(slotsAt(days[0], 9).map(s => s.time)).toEqual(['09:00', '09:30']);
    expect(slotsAt(undefined, 9)).toEqual([]);
  });

  it('arrow keys move within a day and to the nearest time of the next day with times', () => {
    const at = (d: number, i: number) => days[d]!.slots[i]!.start;
    expect(moveTime(days, at(0, 0), 'ArrowDown')).toBe(at(0, 1));
    expect(moveTime(days, at(0, 0), 'ArrowUp')).toBeNull();
    expect(moveTime(days, at(0, 2), 'ArrowDown')).toBeNull();
    expect(moveTime(days, at(0, 2), 'ArrowRight')).toBe(at(1, 1));
    expect(moveTime(days, at(0, 1), 'ArrowRight')).toBe(at(1, 0));
    expect(moveTime(days, at(1, 0), 'ArrowLeft')).toBe(at(0, 0)); // as near to 9:30: the earlier one
    expect(moveTime(days, at(1, 0), 'ArrowRight')).toBeNull();
    expect(moveTime(days, at(0, 1), 'Home')).toBe(at(0, 0));
    expect(moveTime(days, at(0, 1), 'End')).toBe(at(0, 2));
    expect(moveTime(days, 'gone', 'ArrowDown')).toBeNull();
    expect(moveTime(days, at(0, 0), 'x')).toBeNull();
  });
});

describe('dragging a booking', () => {
  const free = [day('2026-12-29', '09:00', '09:45', '14:00')];

  it('lands on the nearest free time of the day', () => {
    expect(dropTime(free, '2026-12-29', 9 * 60 + 40)).toEqual({day: '2026-12-29', minute: 585, start: free[0]!.slots[1]!.start, state: 'free'});
    expect(dropTime(free, '2026-12-29', 14 * 60 + 30).state).toBe('free');
  });

  it('says a time or a day with nothing free near is taken', () => {
    expect(dropTime(free, '2026-12-29', 12 * 60 + 4)).toMatchObject({minute: 720, state: 'taken'});
    expect(dropTime(free, '2026-12-30', 9 * 60)).toMatchObject({day: '2026-12-30', minute: 540, state: 'taken'});
  });

  it('before the free times are known: a quarter of an hour, inside the day', () => {
    const at = dropTime(null, '2026-12-29', 10 * 60 + 8);
    expect(at).toEqual({day: '2026-12-29', minute: 615, start: new Date(2026, 11, 29, 10, 15).toISOString(), state: 'unknown'});
    expect(dropTime(null, '2026-12-29', -50).minute).toBe(0);
    expect(dropTime(null, '2026-12-29', 5000).minute).toBe(1425);
  });
});

describe('popular times', () => {
  const t = (weekday: number, hour: number, meetings: number) => ({weekday, hour, meetings});

  it('names the busiest hour, or a few equal ones in the order of the week', () => {
    expect(busiest([t(2, 14, 5), t(1, 9, 3)], weekdaysFrom(1))).toEqual([t(2, 14, 5)]);
    expect(busiest([t(0, 9, 2), t(1, 9, 2)], weekdaysFrom(1))).toEqual([t(1, 9, 2), t(0, 9, 2)]);
    expect(busiest([t(0, 9, 2), t(1, 9, 2)], weekdaysFrom(0))).toEqual([t(0, 9, 2), t(1, 9, 2)]);
    expect(busiest([1, 2, 3, 4].map(d => t(d, 9, 1)), weekdaysFrom(1))).toEqual([]);
    expect(busiest([], weekdaysFrom(1))).toEqual([]);
  });

  it('draws every hour between the first and the last, fuller for more meetings', () => {
    expect(hoursOf([t(1, 9, 1), t(3, 12, 1)])).toEqual([9, 10, 11, 12]);
    expect(hoursOf([])).toEqual([]);
    expect([0, 1, 25, 26, 100].map(n => levelOf(n, 100))).toEqual([0, 1, 1, 2, 4]);
    expect(levelOf(0, 0)).toBe(0);
  });
});
