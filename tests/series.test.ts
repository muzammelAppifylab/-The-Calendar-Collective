import {describe, expect, it} from 'vitest';

import {joinIcs, bookingIcs} from '../src/domain/ics';
import {seriesDates} from '../src/lib/series';
import {parseRepeat, repeatStarts} from '../src/server/booking-sets';

describe('the days of a repeat', () => {
  it('goes by weeks, over months and years', () => {
    expect(seriesDates('2026-12-21', 'WEEK', 3)).toEqual(['2026-12-21', '2026-12-28', '2027-01-04']);
    expect(seriesDates('2026-12-21', 'TWO_WEEKS', 3)).toEqual(['2026-12-21', '2027-01-04', '2027-01-18']);
  });

  it('keeps the day of the month, and uses the last day of a shorter one', () => {
    expect(seriesDates('2026-10-31', 'MONTH', 6)).toEqual(['2026-10-31', '2026-11-30', '2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31']);
    expect(seriesDates('2028-01-29', 'MONTH', 2)).toEqual(['2028-01-29', '2028-02-29']);
  });

  it('keeps the clock time when summer time begins and ends', () => {
    // London: summer time begins on 28 March 2027.
    const spring = repeatStarts('Europe/London', new Date('2027-03-22T10:00:00Z'), 'WEEK', 3);
    expect(spring.map(d => d.toISOString())).toEqual(['2027-03-22T10:00:00.000Z', '2027-03-29T09:00:00.000Z', '2027-04-05T09:00:00.000Z']);
    // New York: it ends on 7 November 2027.
    const autumn = repeatStarts('America/New_York', new Date('2027-11-01T14:00:00Z'), 'WEEK', 2);
    expect(autumn.map(d => d.toISOString())).toEqual(['2027-11-01T14:00:00.000Z', '2027-11-08T15:00:00.000Z']);
  });
});

describe('a repeat as sent', () => {
  const at = (day: number) => `2027-01-${String(day).padStart(2, '0')}T10:00:00.000Z`;
  it('is sorted, and refused when it is not 2 to 24 different times', () => {
    expect(parseRepeat(undefined)).toBeNull();
    expect(parseRepeat({every: 'WEEK', starts: [at(8), at(1)]})).toEqual({every: 'WEEK', starts: [new Date(at(1)), new Date(at(8))]});
    for (const bad of ['x', {}, {every: 'DAY', starts: [at(1), at(2)]}, {every: 'WEEK', starts: [at(1)]}, {every: 'WEEK', starts: [at(1), at(1)]}, {every: 'WEEK', starts: [at(1), 'soon']}, {every: 'WEEK', starts: Array.from({length: 25}, (_, i) => at(i + 1))}]) {
      expect(parseRepeat(bad)).toBeUndefined();
    }
  });
});

describe('one calendar file for several bookings', () => {
  const file = (id: number, status: string) =>
    bookingIcs({id, status, startsAt: new Date('2027-01-01T10:00:00Z'), endsAt: new Date('2027-01-01T11:00:00Z'), timezone: 'UTC', version: 1, title: 'Yoga', text: null, location: 'Here', joinUrl: null, manageUrl: null, siteHost: 'example.com', now: new Date('2026-12-01T00:00:00Z')} as Parameters<typeof bookingIcs>[0]);
  it('has one header and every event, a cancelled one as cancelled', () => {
    const all = joinIcs([file(1, 'CANCELLED'), file(2, 'CONFIRMED'), file(3, 'CONFIRMED')]);
    expect(all.match(/BEGIN:VCALENDAR/g)).toHaveLength(1);
    expect(all.match(/END:VCALENDAR/g)).toHaveLength(1);
    expect(all.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(all).toContain('METHOD:PUBLISH');
    expect(all.match(/STATUS:CANCELLED/g)).toHaveLength(1);
    expect(all.endsWith('END:VEVENT\r\nEND:VCALENDAR\r\n')).toBe(true);
  });
});
