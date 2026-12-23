import {describe, expect, it} from 'vitest';

import {
  addDays,
  computeSlots,
  dateIn,
  groupByDate,
  type Interval,
  intervalWindow,
  isCalendarDate,
  isTimeZone,
  periodsOf,
  rangesFor,
  type SlotRules,
  timeIn,
  weekdayOf,
  weekOf,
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
/** A booked interval of the host, as `booking_hosts` holds it: the seat (appointment + start) and its time with its buffers. */
const busy = (startIso: string, minutes: number, extra: {appointmentId?: number; bufferBeforeMin?: number; bufferAfterMin?: number} = {}): Interval => {
  const start = at(startIso).getTime();
  return {
    appointmentId: extra.appointmentId ?? 1,
    startMs: start,
    from: start - (extra.bufferBeforeMin ?? 0) * MIN,
    to: start + minutes * MIN + (extra.bufferAfterMin ?? 0) * MIN,
  };
};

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

  it('buffers on both sides: the slot and the booking each keep their own', () => {
    // A booking 10:00–10:30 with 15 min after; this appointment wants 15 min before.
    const other = busy('2026-11-02T10:00:00Z', 30, {appointmentId: 2, bufferAfterMin: 15});
    const slots = computeSlots(rules({slotStepMin: 15, bufferBeforeMin: 15}), [other], MONDAY, NOW);
    // 10:30 – 15 = 10:15 < 10:45: clash. 11:00 – 15 = 10:45: touches, fine. 09:30 ends 10:00: fine.
    expect(starts(slots)).not.toContain('2026-11-02T10:30:00.000Z');
    expect(starts(slots)).not.toContain('2026-11-02T09:45:00.000Z');
    expect(starts(slots)).toContain('2026-11-02T09:30:00.000Z');
    expect(starts(slots)).toContain('2026-11-02T11:00:00.000Z');
  });

  it('many intervals: the sweep gives the same answer as checking each pair', () => {
    const r = rules({weekly: [{weekday: 1, startMin: 0, endMin: 24 * 60}], slotStepMin: 5, durationMin: 25, bufferAfterMin: 5});
    const intervals: Interval[] = [];
    for (let i = 0; i < 60; i++) {
      const start = at('2026-11-02T00:00:00Z').getTime() + ((i * 37) % 280) * 5 * MIN;
      if (intervals.some(x => x.from < start + 20 * MIN && x.to > start)) continue; // the database never holds overlaps
      intervals.push({appointmentId: 2 + (i % 3), startMs: start, from: start, to: start + 20 * MIN});
    }
    const slots = computeSlots(r, intervals, MONDAY, NOW);
    const naive = computeSlots(r, [], MONDAY, NOW).filter(
      s => !intervals.some(x => x.from < s.end.getTime() + 5 * MIN && x.to > s.start.getTime())
    );
    expect(starts(slots)).toEqual(starts(naive));
    expect(slots.length).toBeGreaterThan(0);
  });
});

describe('meeting limits', () => {
  const WEEK = {start: at('2026-11-02T00:00:00Z'), end: at('2026-11-09T00:00:00Z')};
  const everyDay = Array.from({length: 7}, (_, weekday) => ({weekday, startMin: 9 * 60, endMin: 12 * 60}));
  const days = (slots: {start: Date}[]) => [...new Set(slots.map(s => s.start.toISOString().slice(0, 10)))];

  it('a day at its daily limit offers no new meeting; other days do', () => {
    const r = rules({weekly: everyDay, limits: {day: 2, week: null, month: null}});
    const two = [busy('2026-11-02T09:00:00Z', 30), busy('2026-11-02T11:00:00Z', 30)];
    const slots = computeSlots(r, two, WEEK, NOW);
    expect(days(slots)).not.toContain('2026-11-02');
    expect(days(slots)).toContain('2026-11-03');
    // One below the limit: the day stays open.
    expect(days(computeSlots(r, two.slice(0, 1), WEEK, NOW))).toContain('2026-11-02');
  });

  it('weekly limits count Monday to Sunday; monthly limits the calendar month', () => {
    const weekly = rules({weekly: everyDay, limits: {day: null, week: 3, month: null}});
    const three = [busy('2026-11-02T09:00:00Z', 30), busy('2026-11-04T09:00:00Z', 30), busy('2026-11-06T09:00:00Z', 30)];
    expect(computeSlots(weekly, three, WEEK, NOW)).toEqual([]);
    // The next week (from Monday 9 November) is open again.
    const next = {start: at('2026-11-08T00:00:00Z'), end: at('2026-11-10T00:00:00Z')};
    expect(days(computeSlots(weekly, three, next, NOW))).toEqual(['2026-11-09']);

    const monthly = rules({weekly: everyDay, limits: {day: null, week: null, month: 3}, bookingWindowDays: 90});
    const range = {start: at('2026-11-28T00:00:00Z'), end: at('2026-12-02T00:00:00Z')};
    expect(days(computeSlots(monthly, three, range, NOW))).toEqual(['2026-12-01']);
  });

  it("the host's limits count every appointment they host; the appointment's only its own", () => {
    const other = [busy('2026-11-02T09:00:00Z', 30, {appointmentId: 7}), busy('2026-11-02T10:00:00Z', 30, {appointmentId: 8})];
    const own = rules({weekly: everyDay, limits: {day: 2, week: null, month: null}});
    expect(days(computeSlots(own, other, MONDAY, NOW))).toEqual(['2026-11-02']);
    const host = rules({weekly: everyDay, hostLimits: {day: 2, week: null, month: null}});
    expect(computeSlots(host, other, MONDAY, NOW)).toEqual([]);
  });

  it('a group slot is one meeting: its free seats stay bookable at the limit', () => {
    const r = rules({capacity: 3, limits: {day: 1, week: null, month: null}});
    const seats = [busy('2026-11-02T10:00:00Z', 30), busy('2026-11-02T10:00:00Z', 30)];
    const slots = computeSlots(r, seats, MONDAY, NOW);
    expect(slots.map(s => [s.start.toISOString(), s.remaining])).toEqual([['2026-11-02T10:00:00.000Z', 1]]);
  });

  it("days are counted in the appointment's zone", () => {
    // 23:30 UTC on Monday is Tuesday 08:30 in Tokyo.
    const r = rules({timezone: 'Asia/Tokyo', weekly: Array.from({length: 7}, (_, weekday) => ({weekday, startMin: 8 * 60, endMin: 10 * 60})), limits: {day: 1, week: null, month: null}});
    const slots = computeSlots(r, [busy('2026-11-02T23:30:00Z', 30)], {start: at('2026-11-02T00:00:00Z'), end: at('2026-11-04T00:00:00Z')}, NOW);
    expect(slots.map(s => dateIn(s.start, 'Asia/Tokyo'))).not.toContain('2026-11-03');
    expect(slots.map(s => dateIn(s.start, 'Asia/Tokyo'))).toContain('2026-11-04');
  });

  it('the read window widens to whole weeks and months only when such a limit is set', () => {
    const range = {start: at('2026-11-11T00:00:00Z'), end: at('2026-11-12T00:00:00Z')};
    expect(intervalWindow(rules(), range)).toEqual({start: at('2026-11-10T00:00:00Z'), end: at('2026-11-13T00:00:00Z')});
    expect(intervalWindow(rules({limits: {day: null, week: 5, month: null}}), range)).toEqual({start: at('2026-11-09T00:00:00Z'), end: at('2026-11-16T00:00:00Z')});
    expect(intervalWindow(rules({hostLimits: {day: null, week: null, month: 9}}), range)).toEqual({start: at('2026-11-01T00:00:00Z'), end: at('2026-12-01T00:00:00Z')});
  });

  it('periods: Monday weeks and calendar months, at local midnight', () => {
    expect(weekOf('2026-11-08')).toBe('2026-11-02'); // a Sunday belongs to the week before
    const p = periodsOf('2026-03-29', 'Europe/London');
    expect(p.day).toEqual({start: at('2026-03-29T00:00:00Z'), end: at('2026-03-29T23:00:00Z')}); // 23 hours: summer time starts
    expect(p.month.start.toISOString()).toBe('2026-03-01T00:00:00.000Z');
    expect(p.month.end.toISOString()).toBe('2026-03-31T23:00:00.000Z');
  });
});

describe('busy time (host time off)', () => {
  /** Time off as the slot read returns it: no seat, `busy`. */
  const off = (fromIso: string, toIso: string): Interval => ({appointmentId: 0, startMs: at(fromIso).getTime(), from: at(fromIso).getTime(), to: at(toIso).getTime(), busy: true});

  it('blocks every slot it touches, with the appointment’s buffers', () => {
    const slots = computeSlots(rules({bufferAfterMin: 15}), [off('2026-11-02T10:00:00Z', '2026-11-02T11:00:00Z')], MONDAY, NOW);
    // 09:30 + 30 min + 15 min after reaches 10:15; 11:00 is free again.
    expect(starts(slots)).toEqual(['2026-11-02T09:00:00.000Z', '2026-11-02T11:00:00.000Z', '2026-11-02T11:30:00.000Z']);
  });

  it('a whole day off leaves nothing that day, and a group slot with people in it takes no more', () => {
    const day = off('2026-11-02T00:00:00Z', '2026-11-03T00:00:00Z');
    expect(computeSlots(rules(), [day], MONDAY, NOW)).toEqual([]);
    const seat = busy('2026-11-02T10:00:00Z', 30);
    expect(computeSlots(rules({capacity: 5}), [seat, day], MONDAY, NOW)).toEqual([]);
  });

  it('overlapping blocks, and blocks around bookings, all still block', () => {
    const intervals = [
      off('2026-11-02T09:00:00Z', '2026-11-02T10:00:00Z'),
      busy('2026-11-02T10:00:00Z', 30, {appointmentId: 7}),
      off('2026-11-02T09:30:00Z', '2026-11-02T11:00:00Z'),
    ];
    expect(starts(computeSlots(rules(), intervals, MONDAY, NOW))).toEqual(['2026-11-02T11:00:00.000Z', '2026-11-02T11:30:00.000Z']);
  });

  it('is never a meeting: it takes no seat and counts toward no limit', () => {
    const r = rules({capacity: 2, limits: {day: 1, week: 1, month: 1}, hostLimits: {day: 1, week: null, month: null}});
    const slots = computeSlots(r, [off('2026-11-02T09:00:00Z', '2026-11-02T09:30:00Z')], MONDAY, NOW);
    expect(slots.map(s => [s.start.toISOString(), s.remaining])[0]).toEqual(['2026-11-02T09:30:00.000Z', 2]);
  });
});

describe('summer time (DST)', () => {
  const sunday = (zone: string) => rules({timezone: zone, weekly: [{weekday: 0, startMin: 0, endMin: 3 * 60}]});

  it('the night the clocks go forward has an hour less', () => {
    // Europe/London, Sunday 29 March 2026: 01:00 becomes 02:00. 00:00 GMT to 03:00 BST is two real hours.
    const slots = computeSlots(sunday('Europe/London'), [], {start: at('2026-03-28T12:00:00Z'), end: at('2026-03-30T00:00:00Z')}, at('2026-03-01T00:00:00Z'));
    expect(starts(slots)).toEqual(['2026-03-29T00:00:00.000Z', '2026-03-29T00:30:00.000Z', '2026-03-29T01:00:00.000Z', '2026-03-29T01:30:00.000Z']);
  });

  it('the night the clocks go back has an hour more, with no start twice', () => {
    // Sunday 25 October 2026: 02:00 BST becomes 01:00 GMT. 00:00 BST to 03:00 GMT is four real hours.
    const slots = computeSlots(sunday('Europe/London'), [], {start: at('2026-10-24T12:00:00Z'), end: at('2026-10-26T00:00:00Z')}, at('2026-10-01T00:00:00Z'));
    expect(slots).toHaveLength(8);
    expect(starts(slots)[0]).toBe('2026-10-24T23:00:00.000Z');
    expect(new Set(starts(slots)).size).toBe(8);
  });

  it('a weekly 09:00 stays 09:00 local across the change', () => {
    const r = rules({timezone: 'America/New_York', weekly: [{weekday: 5, startMin: 9 * 60, endMin: 9 * 60 + 30}, {weekday: 1, startMin: 9 * 60, endMin: 9 * 60 + 30}]});
    const slots = computeSlots(r, [], {start: at('2026-10-30T00:00:00Z'), end: at('2026-11-03T00:00:00Z')}, at('2026-10-01T00:00:00Z'));
    expect(starts(slots)).toEqual(['2026-10-30T13:00:00.000Z', '2026-11-02T14:00:00.000Z']);
    expect(slots.map(s => timeIn(s.start, 'America/New_York'))).toEqual(['09:00', '09:00']);
  });

  it("a booking's interval blocks the same real time on a DST night", () => {
    const slots = computeSlots(sunday('Europe/London'), [busy('2026-10-25T00:30:00Z', 30, {appointmentId: 2})], {start: at('2026-10-24T12:00:00Z'), end: at('2026-10-26T00:00:00Z')}, at('2026-10-01T00:00:00Z'));
    expect(starts(slots)).not.toContain('2026-10-25T00:30:00.000Z');
    expect(slots).toHaveLength(7);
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
