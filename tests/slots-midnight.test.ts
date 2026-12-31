import {describe, expect, it} from 'vitest';

import {
  computePoolSlots,
  computeSlots,
  dateIn,
  explainStart,
  freeHostsAt,
  type Interval,
  isStart,
  type SlotRules,
  timeIn,
  zonedToUtc,
} from '../src/server/slots';

/** Hours that go on over midnight, and the hour the clocks skip in spring (src/server/slots.ts): pure, no database. */

const MIN = 60_000;
const at = (iso: string) => new Date(iso);
const starts = (slots: {start: Date}[]) => slots.map(s => s.start.toISOString().slice(5, 16));
const NOW = at('2026-01-01T00:00:00Z');
const day = (date: string, days = 1) => ({start: at(`${date}T00:00:00Z`), end: new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)});
const booked = (iso: string, minutes: number, over: Partial<Interval> = {}): Interval => {
  const start = Date.parse(iso);
  return {appointmentId: 1, startMs: start, from: start, to: start + minutes * MIN, ...over};
};
const rules = (over: Partial<SlotRules>): SlotRules => ({
  appointmentId: 1,
  durationMin: 30,
  slotStepMin: null,
  bufferBeforeMin: 0,
  bufferAfterMin: 0,
  capacity: 1,
  minNoticeMin: 0,
  bookingWindowDays: 365,
  timezone: 'UTC',
  weekly: [],
  overrides: [],
  ...over,
});

describe('hours over midnight: 22:00 to 24:00, then 00:00 to 02:00', () => {
  // Tuesday 3 February 2026 is the evening; the night after it is Wednesday's.
  const night = (over: Partial<SlotRules> = {}) => rules({durationMin: 90, slotStepMin: 30, weekly: [{weekday: 2, startMin: 1320, endMin: 1440}, {weekday: 3, startMin: 0, endMin: 120}], ...over});
  const all = ['02-03T22:00', '02-03T22:30', '02-03T23:00', '02-03T23:30', '02-04T00:00', '02-04T00:30'];
  const closed = (date: string) => ({date, startMin: null, endMin: null});
  /** What is offered; and a booking of each is let through while every other time is refused, with a reason. */
  const offered = (r: SlotRules, intervals: Interval[] = [], range = day('2026-02-03', 2), now = NOW) => {
    const found = computeSlots(r, intervals, range, now);
    const free = new Set(found.map(s => s.start.getTime()));
    for (let t = range.start.getTime(); t < range.end.getTime(); t += 15 * MIN) {
      const one = new Date(t);
      expect([one, explainStart(r, intervals, one, now).length === 0]).toEqual([one, free.has(t)]);
      expect(freeHostsAt(r, [{key: 1, hostLimits: null}], new Map([[1, intervals]]), one, now)).toEqual(free.has(t) ? [1] : []);
      if (free.has(t)) expect(isStart(r, intervals, one, now)).toBe(true);
    }
    return starts(found);
  };

  it('a meeting may cross midnight, on the evening’s own steps', () => {
    expect(offered(night())).toEqual(all);
    expect(offered(night({slotStepMin: null}))).toEqual(['02-03T22:00', '02-03T23:30', '02-04T00:00']);
    expect(offered(night({durationMin: 240}))).toEqual(['02-03T22:00']);
    expect(offered(night({durationMin: 270}))).toEqual([]);
    // Asked for one of the two days: the other one's hours are known all the same.
    expect(offered(night(), [], day('2026-02-03'))).toEqual(all.slice(0, 4));
    expect(offered(night(), [], day('2026-02-04'))).toEqual(all.slice(4));
  });

  it('not when the next date is closed, has other hours, or doesn’t start at midnight; its own hours do count', () => {
    const evening = ['02-03T22:00', '02-03T22:30'];
    expect(offered(night({overrides: [closed('2026-02-04')]}))).toEqual(evening);
    expect(offered(night({overrides: [{date: '2026-02-04', startMin: 600, endMin: 690}]}))).toEqual([...evening, '02-04T10:00']);
    expect(offered(night({weekly: [{weekday: 2, startMin: 1320, endMin: 1440}, {weekday: 3, startMin: 15, endMin: 135}]}))).toEqual([...evening, '02-04T00:15', '02-04T00:45']);
    expect(offered(night({weekly: [{weekday: 2, startMin: 1320, endMin: 1435}, {weekday: 3, startMin: 0, endMin: 120}]}))).toEqual(['02-03T22:00', '02-04T00:00', '02-04T00:30']);
    expect(offered(night({overrides: [{date: '2026-02-04', startMin: 0, endMin: 60}]}))).toEqual([...evening, '02-03T23:00', '02-03T23:30']);
    // The evening closed: the night stays, on its own.
    expect(offered(night({overrides: [closed('2026-02-03')]}))).toEqual(all.slice(4));
  });

  it('the last day it can be booked still knows the hours after it', () => {
    expect(offered(night({bookingFrom: '2026-02-01', bookingUntil: '2026-02-03'}))).toEqual(all.slice(0, 4));
    // By the hour: the last start is inside, its end need not be.
    expect(offered(night({bookingWindowDays: 1}), [], undefined, at('2026-02-02T23:30:00Z'))).toEqual(all.slice(0, 4));
  });

  it('bookings, buffers and time off on either side of midnight are in the way', () => {
    expect(offered(night(), [booked('2026-02-04T00:30:00Z', 30, {appointmentId: 5})])).toEqual(['02-03T22:00', '02-03T22:30', '02-03T23:00']);
    expect(offered(night({bufferAfterMin: 10}), [booked('2026-02-04T00:30:00Z', 30, {busy: true})])).toEqual(['02-03T22:00', '02-03T22:30']);
    expect(offered(night(), [booked('2026-02-03T22:00:00Z', 60, {busy: true})])).toEqual(['02-03T23:00', '02-03T23:30', '02-04T00:00', '02-04T00:30']);
  });

  it('a meeting counts on the day it starts', () => {
    const limits = {day: 1, week: null, month: null};
    expect(offered(night({limits}), [booked('2026-02-03T12:00:00Z', 30)])).toEqual(all.slice(4));
    expect(offered(night({limits}), [booked('2026-02-04T12:00:00Z', 30)])).toEqual(all.slice(0, 4));
  });

  it('round the clock: every step of every day, each once', () => {
    const weekly = Array.from({length: 7}, (_, weekday) => ({weekday, startMin: 0, endMin: 1440}));
    const found = offered(rules({weekly, durationMin: 90, slotStepMin: 30}));
    expect(found).toHaveLength(96);
    expect(new Set(found).size).toBe(96);
    // A step that doesn't divide the day starts again at midnight.
    const odd = offered(rules({weekly, durationMin: 50}), [], day('2026-02-03'));
    expect([odd.length, odd[0], odd.at(-1)]).toEqual([29, '02-03T00:00', '02-03T23:20']);
    // One closed day in it.
    expect(offered(rules({weekly, durationMin: 90, slotStepMin: 30, overrides: [closed('2026-02-04')]})).at(-1)).toBe('02-03T22:30');
  });

  it('in its own zone, over a clock change at midnight, and on a trip only where the hours really touch', () => {
    // Kathmandu is UTC+5:45.
    expect(offered(night({timezone: 'Asia/Kathmandu'}), [], day('2026-02-03'))).toEqual(['02-03T16:15', '02-03T16:45', '02-03T17:15', '02-03T17:45', '02-03T18:15', '02-03T18:45']);
    // Cairo skips 00:00 to 01:00 on Friday 24 April 2026: 22:00 to 02:00 is three real hours.
    const cairo = night({timezone: 'Africa/Cairo', weekly: [{weekday: 4, startMin: 1320, endMin: 1440}, {weekday: 5, startMin: 0, endMin: 120}]});
    expect(offered(cairo, [], day('2026-04-23', 2))).toEqual(['04-23T20:00', '04-23T20:30', '04-23T21:00', '04-23T21:30']);
    // The next day is read in New York: its midnight is five hours after the evening's end.
    expect(offered(night({trips: [{from: '2026-02-04', until: '2026-02-04', timezone: 'America/New_York'}]}))).toEqual(['02-03T22:00', '02-03T22:30', '02-04T05:00', '02-04T05:30']);
    // Both days on one trip.
    expect(offered(night({trips: [{from: '2026-02-03', until: '2026-02-04', timezone: 'Asia/Dhaka'}]}))).toEqual(['02-03T16:00', '02-03T16:30', '02-03T17:00', '02-03T17:30', '02-03T18:00', '02-03T18:30']);
  });

  it('extra hours of a team join over midnight too, with each other and with the usual ones', () => {
    const [evening, early] = [{date: '2026-02-03', startMin: 1320, endMin: 1440}, {date: '2026-02-04', startMin: 0, endMin: 120}];
    expect(offered(night({weekly: [], extra: [evening, early]}))).toEqual(all);
    expect(offered(night({weekly: [{weekday: 2, startMin: 1320, endMin: 1440}], extra: [early]}))).toEqual(all);
  });

  it('hosts together and in turns', () => {
    const members = [{key: 1, hostLimits: null}, {key: 2, hostLimits: null}];
    const intervals = new Map([[1, [booked('2026-02-04T00:00:00Z', 30, {appointmentId: 5})]], [2, []]]);
    expect(starts(computePoolSlots(night(), 'ROUND_ROBIN', members, intervals, day('2026-02-03', 2), NOW))).toEqual(all);
    expect(starts(computePoolSlots(night(), 'COLLECTIVE', members, intervals, day('2026-02-03', 2), NOW))).toEqual(['02-03T22:00', '02-03T22:30', '02-04T00:30']);
    expect(freeHostsAt(night(), members, intervals, at('2026-02-03T23:30:00Z'), NOW)).toEqual([2]);
  });

  it('start times close to other meetings: a free stretch goes on after midnight', () => {
    const fit = night({startTimes: 'FIT', durationMin: 60});
    expect(offered(fit, [booked('2026-02-03T22:00:00Z', 75, {appointmentId: 5})])).toEqual(['02-03T23:15', '02-04T00:00', '02-04T00:30', '02-04T01:00']);
    expect(offered(fit, [booked('2026-02-03T22:00:00Z', 30, {appointmentId: 5}), booked('2026-02-04T00:45:00Z', 75, {appointmentId: 5})])).toEqual(['02-03T22:30', '02-03T23:00', '02-03T23:45']);
  });

  it('why not: the closed night is what a late start doesn’t fit in', () => {
    const why = (r: SlotRules, iso: string) => explainStart(r, [], at(iso), NOW).map(b => b.kind);
    const shut = night({overrides: [closed('2026-02-04')]});
    expect(why(night(), '2026-02-03T23:30:00Z')).toEqual([]);
    expect(why(night(), '2026-02-03T23:45:00Z')).toEqual(['start_times']);
    expect(why(night(), '2026-02-04T01:00:00Z')).toEqual(['hours']);
    expect(why(shut, '2026-02-03T23:30:00Z')).toEqual(['hours']);
    expect(why(shut, '2026-02-04T00:00:00Z')).toEqual(['day_off']);
  });
});

describe('the hour the clocks skip', () => {
  const NY = 'America/New_York';

  it('a time in it is the hour after, as a browser and Postgres read it, never before', () => {
    expect(zonedToUtc('2027-03-14', 119, NY).toISOString()).toBe('2027-03-14T06:59:00.000Z'); // 01:59 EST
    expect(zonedToUtc('2027-03-14', 120, NY).toISOString()).toBe('2027-03-14T07:00:00.000Z'); // 02:00 → 03:00 EDT
    expect(zonedToUtc('2027-03-14', 150, NY).toISOString()).toBe('2027-03-14T07:30:00.000Z'); // 02:30 → 03:30 EDT
    expect(zonedToUtc('2027-03-14', 180, NY).toISOString()).toBe('2027-03-14T07:00:00.000Z'); // 03:00 EDT
    expect(timeIn(zonedToUtc('2027-03-28', 90, 'Europe/London'), 'Europe/London')).toBe('02:30');
    expect(timeIn(zonedToUtc('2027-09-26', 150, 'Pacific/Auckland'), 'Pacific/Auckland')).toBe('03:30');
    // Half an hour there.
    expect(timeIn(zonedToUtc('2026-10-04', 135, 'Australia/Lord_Howe'), 'Australia/Lord_Howe')).toBe('02:45');
    // Midnight itself in Cairo: the day begins at 01:00, on its own date.
    const cairo = zonedToUtc('2026-04-24', 0, 'Africa/Cairo');
    expect([dateIn(cairo, 'Africa/Cairo'), timeIn(cairo, 'Africa/Cairo')]).toEqual(['2026-04-24', '01:00']);
    expect(zonedToUtc('2026-04-23', 1440, 'Africa/Cairo')).toEqual(cairo);
  });

  it('a time that comes twice in autumn is the one it always was', () => {
    expect(zonedToUtc('2026-11-01', 90, NY).toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(zonedToUtc('2026-10-25', 90, 'Europe/London').toISOString()).toBe('2026-10-25T01:30:00.000Z');
  });

  it('hours in it or over it: only what is left of them, each time once', () => {
    const local = (weekly: [number, number][], over: Partial<SlotRules> = {}) =>
      computeSlots(rules({timezone: NY, weekly: weekly.map(([startMin, endMin]) => ({weekday: 0, startMin, endMin})), ...over}), [], {start: at('2027-03-14T05:00:00Z'), end: at('2027-03-15T04:00:00Z')}, at('2027-03-01T00:00:00Z')).map(s => timeIn(s.start, NY));
    expect(local([[120, 300]])).toEqual(['03:00', '03:30', '04:00', '04:30']);
    expect(local([[120, 300]], {durationMin: 60, slotStepMin: 30})).toEqual(['03:00', '03:30', '04:00']);
    // They end inside it: over when the clocks change.
    expect(local([[60, 150]])).toEqual(['01:00', '01:30']);
    expect(local([[60, 150], [180, 240]])).toEqual(['01:00', '01:30', '03:00', '03:30']);
    // Nothing of them is left.
    expect(local([[120, 180]])).toEqual([]);
    expect(local([[135, 165]], {durationMin: 15})).toEqual([]);
  });
});
