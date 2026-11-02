import {describe, expect, it} from 'vitest';

import {
  addDays,
  type BusyBooking,
  computeSlots,
  dateIn,
  groupByDate,
  isCalendarDate,
  isTimeZone,
  rangesFor,
  type SlotRules,
  timeIn,
  weekdayOf,
  zonedToUtc,
} from '../src/server/slots';

/** Slot computation (src/server/slots.ts): pure, no database. */

const MIN = 60_000;
const at = (iso: string) => new Date(iso);
const starts = (slots: {start: Date}[]) => slots.map(s => s.start.toISOString());

/** Mondays 09:00–12:00 UTC, 30-minute one-to-one slots, no notice, a long window. */
function rules(over: Partial<SlotRules> = {}): SlotRules {
  return {
    appointmentId: 1,
    durationMin: 30,
    slotStepMin: null,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    capacity: 1,
    minNoticeMin: 0,
    bookingWindowDays: 60,
    timezone: 'UTC',
    weekly: [{weekday: 1, startMin: 9 * 60, endMin: 12 * 60}],
    overrides: [],
    ...over,
  };
}

// Monday 2 November 2026, and the week after.
const NOW = at('2026-11-01T12:00:00Z');
const MONDAY = {start: at('2026-11-02T00:00:00Z'), end: at('2026-11-03T00:00:00Z')};
const busy = (startIso: string, minutes: number, extra: Partial<BusyBooking> = {}): BusyBooking => ({
  appointmentId: 1,
  startsAt: at(startIso),
  endsAt: new Date(at(startIso).getTime() + minutes * MIN),
  bufferBeforeMin: 0,
  bufferAfterMin: 0,
  ...extra,
});

describe('time zone helpers', () => {
  it('knows real zones and refuses junk', () => {
    expect(isTimeZone('Europe/London')).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(isTimeZone('')).toBe(false);
    expect(isTimeZone('Europe/London; DROP TABLE')).toBe(false);
  });

  it('turns a wall-clock time into the right instant, across summer time', () => {
    expect(zonedToUtc('2026-11-02', 9 * 60, 'America/New_York').toISOString()).toBe('2026-11-02T14:00:00.000Z'); // EST
    expect(zonedToUtc('2026-10-30', 9 * 60, 'America/New_York').toISOString()).toBe('2026-10-30T13:00:00.000Z'); // EDT
    expect(zonedToUtc('2026-03-27', 9 * 60, 'Europe/London').toISOString()).toBe('2026-03-27T09:00:00.000Z'); // GMT
    expect(zonedToUtc('2026-03-30', 9 * 60, 'Europe/London').toISOString()).toBe('2026-03-30T08:00:00.000Z'); // BST
    expect(zonedToUtc('2026-11-02', 0, 'Asia/Kolkata').toISOString()).toBe('2026-11-01T18:30:00.000Z');
  });

  it('reads dates and times in a zone, and does calendar arithmetic', () => {
    expect(dateIn(at('2026-11-01T23:30:00Z'), 'Asia/Tokyo')).toBe('2026-11-02');
    expect(timeIn(at('2026-11-01T23:30:00Z'), 'Asia/Tokyo')).toBe('08:30');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(weekdayOf('2026-11-02')).toBe(1);
    expect(isCalendarDate('2026-02-30')).toBe(false);
    expect(isCalendarDate('2026-02-28')).toBe(true);
  });
});

describe('computeSlots', () => {
  it('steps through the weekly hours; the last slot ends inside them', () => {
    const slots = computeSlots(rules(), [], MONDAY, NOW);
    expect(starts(slots)).toEqual([
      '2026-11-02T09:00:00.000Z',
      '2026-11-02T09:30:00.000Z',
      '2026-11-02T10:00:00.000Z',
      '2026-11-02T10:30:00.000Z',
      '2026-11-02T11:00:00.000Z',
      '2026-11-02T11:30:00.000Z',
    ]);
    expect(slots.every(s => s.remaining === 1)).toBe(true);
    expect(slots[0]!.end.toISOString()).toBe('2026-11-02T09:30:00.000Z');
  });

  it('uses a custom step and a custom duration', () => {
    const slots = computeSlots(rules({durationMin: 45, slotStepMin: 15}), [], MONDAY, NOW);
    expect(starts(slots).at(0)).toBe('2026-11-02T09:00:00.000Z');
    expect(starts(slots).at(-1)).toBe('2026-11-02T11:15:00.000Z'); // 11:15 + 45 = 12:00
    expect(slots).toHaveLength(10);
  });

  it('writes hours in the appointment zone and answers instants', () => {
    const slots = computeSlots(rules({timezone: 'America/New_York'}), [], {start: MONDAY.start, end: at('2026-11-03T12:00:00Z')}, NOW);
    expect(starts(slots)[0]).toBe('2026-11-02T14:00:00.000Z');
    expect(starts(slots).at(-1)).toBe('2026-11-02T16:30:00.000Z');
  });

  it('nothing outside the requested range', () => {
    expect(computeSlots(rules(), [], {start: at('2026-11-03T00:00:00Z'), end: at('2026-11-09T00:00:00Z')}, NOW)).toEqual([]);
    const half = computeSlots(rules(), [], {start: at('2026-11-02T10:00:00Z'), end: at('2026-11-02T11:00:00Z')}, NOW);
    expect(starts(half)).toEqual(['2026-11-02T10:00:00.000Z', '2026-11-02T10:30:00.000Z']);
  });

  it('a closed date override removes the day; an hours override replaces the weekly hours', () => {
    expect(computeSlots(rules({overrides: [{date: '2026-11-02', startMin: null, endMin: null}]}), [], MONDAY, NOW)).toEqual([]);
    const special = computeSlots(rules({overrides: [{date: '2026-11-02', startMin: 14 * 60, endMin: 15 * 60}]}), [], MONDAY, NOW);
    expect(starts(special)).toEqual(['2026-11-02T14:00:00.000Z', '2026-11-02T14:30:00.000Z']);
    // An override on a day with no weekly hours opens it.
    const sunday = computeSlots(
      rules({overrides: [{date: '2026-11-08', startMin: 10 * 60, endMin: 11 * 60}]}),
      [],
      {start: at('2026-11-08T00:00:00Z'), end: at('2026-11-09T00:00:00Z')},
      NOW
    );
    expect(starts(sunday)).toEqual(['2026-11-08T10:00:00.000Z', '2026-11-08T10:30:00.000Z']);
  });

  it('respects the minimum notice', () => {
    const now = at('2026-11-02T06:00:00Z');
    const slots = computeSlots(rules({minNoticeMin: 240}), [], MONDAY, now); // nothing before 10:00
    expect(starts(slots)[0]).toBe('2026-11-02T10:00:00.000Z');
  });

  it('respects the booking window', () => {
    const range = {start: at('2026-11-01T00:00:00Z'), end: at('2026-11-20T00:00:00Z')};
    const slots = computeSlots(rules({bookingWindowDays: 8}), [], range, NOW); // until 2026-11-09 12:00
    const days = new Set(slots.map(s => s.start.toISOString().slice(0, 10)));
    expect([...days]).toEqual(['2026-11-02', '2026-11-09']);
    expect(starts(slots).at(-1)).toBe('2026-11-09T11:30:00.000Z');
  });

  it('a full one-to-one slot is gone; others stay', () => {
    const slots = computeSlots(rules(), [busy('2026-11-02T10:00:00Z', 30)], MONDAY, NOW);
    expect(starts(slots)).not.toContain('2026-11-02T10:00:00.000Z');
    expect(slots).toHaveLength(5);
  });

  it('group slots count the seats left', () => {
    const two = [busy('2026-11-02T10:00:00Z', 30), busy('2026-11-02T10:00:00Z', 30)];
    const slots = computeSlots(rules({capacity: 3}), two, MONDAY, NOW);
    expect(slots.find(s => s.start.toISOString() === '2026-11-02T10:00:00.000Z')?.remaining).toBe(1);
    expect(slots.find(s => s.start.toISOString() === '2026-11-02T09:00:00.000Z')?.remaining).toBe(3);
    const full = computeSlots(rules({capacity: 3}), [...two, busy('2026-11-02T10:00:00Z', 30)], MONDAY, NOW);
    expect(starts(full)).not.toContain('2026-11-02T10:00:00.000Z');
  });

  it("another appointment of the host blocks overlapping slots, with this appointment's buffers", () => {
    const other = busy('2026-11-02T11:00:00Z', 30, {appointmentId: 2});
    const slots = computeSlots(rules({bufferAfterMin: 15}), [other], MONDAY, NOW);
    // 10:30–11:00 + 15 min after reaches into 11:00: gone. 11:30 starts after it: fine.
    expect(starts(slots)).toEqual(['2026-11-02T09:00:00.000Z', '2026-11-02T09:30:00.000Z', '2026-11-02T10:00:00.000Z', '2026-11-02T11:30:00.000Z']);
  });

  it("a booking's own buffers block too", () => {
    const other = busy('2026-11-02T10:00:00Z', 30, {appointmentId: 2, bufferBeforeMin: 30});
    const slots = computeSlots(rules(), [other], MONDAY, NOW);
    expect(starts(slots)).not.toContain('2026-11-02T09:30:00.000Z'); // its 30 min before
    expect(starts(slots)).not.toContain('2026-11-02T10:00:00.000Z');
    expect(starts(slots)).toContain('2026-11-02T09:00:00.000Z');
  });

  it('a booking of this appointment at another start blocks overlapping starts', () => {
    const slots = computeSlots(rules({slotStepMin: 15, capacity: 5}), [busy('2026-11-02T10:00:00Z', 30)], MONDAY, NOW);
    expect(starts(slots)).not.toContain('2026-11-02T09:45:00.000Z');
    expect(starts(slots)).not.toContain('2026-11-02T10:15:00.000Z');
    expect(slots.find(s => s.start.toISOString() === '2026-11-02T10:00:00.000Z')?.remaining).toBe(4);
    expect(starts(slots)).toContain('2026-11-02T10:30:00.000Z');
  });

  it('caps the answer', () => {
    expect(computeSlots(rules(), [], MONDAY, NOW, 2)).toHaveLength(2);
  });
});

describe('rangesFor and groupByDate', () => {
  it('sorts the ranges of a day', () => {
    const r = rules({weekly: [{weekday: 1, startMin: 600, endMin: 660}, {weekday: 1, startMin: 540, endMin: 570}]});
    expect(rangesFor(r, '2026-11-02')).toEqual([
      [540, 570],
      [600, 660],
    ]);
    expect(rangesFor(r, '2026-11-03')).toEqual([]);
  });

  it("groups by the visitor's own date", () => {
    const slots = computeSlots(rules({weekly: [{weekday: 1, startMin: 23 * 60, endMin: 24 * 60}]}), [], MONDAY, NOW);
    const days = groupByDate(slots, 'Asia/Tokyo');
    expect(days).toEqual([
      {
        date: '2026-11-03',
        slots: [
          {start: '2026-11-02T23:00:00.000Z', end: '2026-11-02T23:30:00.000Z', time: '08:00', remaining: 1},
          {start: '2026-11-02T23:30:00.000Z', end: '2026-11-03T00:00:00.000Z', time: '08:30', remaining: 1},
        ],
      },
    ]);
  });
});
