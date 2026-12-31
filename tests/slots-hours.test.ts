import {describe, expect, it} from 'vitest';

import {
  computePoolSlots,
  computeSlots,
  dateIn,
  explainStart,
  type Interval,
  intervalWindow,
  rangesFor,
  type SlotRules,
  timeIn,
  zoneOn,
} from '../src/server/slots';

/**
 * Trips, a team service's extra hours, start times close to other meetings, limits in minutes, a year and over several
 * services, and the answer to "why can't people book this time?" (src/server/slots.ts): pure, no database.
 */

const MIN = 60_000;
const at = (iso: string) => new Date(iso);
const starts = (slots: {start: Date}[]) => slots.map(s => s.start.toISOString().slice(5, 16));

function rules(over: Partial<SlotRules> = {}): SlotRules {
  return {
    appointmentId: 1,
    durationMin: 60,
    slotStepMin: null,
    bufferBeforeMin: 0,
    bufferAfterMin: 0,
    capacity: 1,
    minNoticeMin: 0,
    bookingWindowDays: 365,
    timezone: 'UTC',
    weekly: Array.from({length: 7}, (_, weekday) => ({weekday, startMin: 9 * 60, endMin: 12 * 60})),
    overrides: [],
    ...over,
  };
}
const NOW = at('2026-01-01T00:00:00Z');
const day = (date: string, days = 1) => ({start: at(`${date}T00:00:00Z`), end: new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)});
const booked = (iso: string, minutes: number, over: Partial<Interval> = {}): Interval => {
  const start = Date.parse(iso);
  return {appointmentId: 1, startMs: start, from: start, to: start + minutes * MIN, ...over};
};

describe('a trip: the hours are read in another zone', () => {
  it('only on its days, both ends included', () => {
    const r = rules({timezone: 'Europe/London', trips: [{from: '2026-02-03', until: '2026-02-04', timezone: 'Asia/Dhaka'}]});
    // London in February is UTC; 09:00 in Dhaka is 03:00 UTC.
    expect(starts(computeSlots(r, [], day('2026-02-02', 4), NOW)).filter(s => s.endsWith('09:00') || s.endsWith('03:00'))).toEqual(['02-02T09:00', '02-03T03:00', '02-04T03:00', '02-05T09:00']);
    expect(computeSlots(r, [], day('2026-02-03'), NOW)).toHaveLength(3);
  });

  it('follows the trip zone over its own clock change', () => {
    // New York springs forward on 8 March 2026: 09:00 is 14:00 UTC before and 13:00 UTC after.
    const r = rules({trips: [{from: '2026-03-07', until: '2026-03-08', timezone: 'America/New_York'}]});
    expect(starts(computeSlots(r, [], day('2026-03-07', 2), NOW))).toEqual(['03-07T14:00', '03-07T15:00', '03-07T16:00', '03-08T13:00', '03-08T14:00', '03-08T15:00']);
  });

  it('a date’s own hours are read there too, and a day far east or west is not lost or doubled', () => {
    const east = rules({trips: [{from: '2026-02-03', until: '2026-02-03', timezone: 'Pacific/Kiritimati'}], weekly: [], overrides: [{date: '2026-02-03', startMin: 0, endMin: 120}]});
    // UTC+14: midnight on the 3rd is 10:00 UTC on the 2nd.
    expect(starts(computeSlots(east, [], day('2026-02-01', 5), NOW))).toEqual(['02-02T10:00', '02-02T11:00']);
    const west = rules({trips: [{from: '2026-02-03', until: '2026-02-03', timezone: 'Pacific/Pago_Pago'}], weekly: [{weekday: 2, startMin: 1320, endMin: 1440}]});
    // UTC-11: 22:00 on Tuesday the 3rd is 09:00 UTC on the 4th.
    expect(starts(computeSlots(west, [], day('2026-02-01', 5), NOW))).toEqual(['02-04T09:00', '02-04T10:00']);
  });

  it('limits still count days in the service’s own zone', () => {
    const r = rules({trips: [{from: '2026-02-03', until: '2026-02-03', timezone: 'Pacific/Kiritimati'}], limits: {day: 1, week: null, month: null}});
    // 09:00–12:00 on the 3rd there is 19:00–22:00 UTC on the 2nd: a meeting on the 2nd uses that day up.
    const taken = [booked('2026-02-02T09:00:00Z', 60)];
    expect(starts(computeSlots(r, taken, day('2026-02-02', 2), NOW))).toEqual([]);
  });
});

describe('extra hours of a team service', () => {
  it('add to the day, join hours they touch, and open a closed one', () => {
    const r = rules({overrides: [{date: '2026-02-04', startMin: null, endMin: null}], extra: [{date: '2026-02-03', startMin: 720, endMin: 840}, {date: '2026-02-04', startMin: 600, endMin: 660}]});
    expect(starts(computeSlots(r, [], day('2026-02-03', 3), NOW))).toEqual(['02-03T09:00', '02-03T10:00', '02-03T11:00', '02-03T12:00', '02-03T13:00', '02-04T10:00', '02-05T09:00', '02-05T10:00', '02-05T11:00']);
  });

  it('clashes and time off still apply', () => {
    const r = rules({weekly: [], extra: [{date: '2026-02-03', startMin: 540, endMin: 720}]});
    expect(starts(computeSlots(r, [booked('2026-02-03T10:00:00Z', 60, {busy: true})], day('2026-02-03'), NOW))).toEqual(['02-03T09:00', '02-03T11:00']);
  });

  it('are in the service’s zone, also on a trip', () => {
    const r = rules({weekly: [], trips: [{from: '2026-02-03', until: '2026-02-03', timezone: 'Asia/Dhaka'}], extra: [{date: '2026-02-03', startMin: 540, endMin: 600}]});
    expect(starts(computeSlots(r, [], day('2026-02-03'), NOW))).toEqual(['02-03T09:00']);
  });
});

describe('start times close to other meetings', () => {
  const fit = (over: Partial<SlotRules> = {}) => rules({startTimes: 'FIT', slotStepMin: 15, durationMin: 30, weekly: Array.from({length: 7}, (_, weekday) => ({weekday, startMin: 540, endMin: 1020})), ...over});

  it('an empty day keeps its usual times', () => {
    expect(computeSlots(fit(), [], day('2026-02-03'), NOW)).toEqual(computeSlots(fit({startTimes: 'STEP'}), [], day('2026-02-03'), NOW));
  });

  it('a day with a meeting offers the edges of the hours and of the meeting', () => {
    const taken = [booked('2026-02-03T11:00:00Z', 60, {appointmentId: 9})];
    expect(starts(computeSlots(fit(), taken, day('2026-02-03'), NOW))).toEqual(['02-03T09:00', '02-03T10:30', '02-03T12:00', '02-03T16:30']);
    // Another day is not touched by it.
    expect(computeSlots(fit(), taken, day('2026-02-04'), NOW).length).toBe(31);
  });

  it('buffers move the starts, to five minutes, and every offered start is free', () => {
    const taken = [booked('2026-02-03T11:02:00Z', 41, {busy: true})];
    const found = computeSlots(fit({bufferBeforeMin: 10, bufferAfterMin: 5}), taken, day('2026-02-03'), NOW);
    // 11:02–11:43: the last start before ends (with 5 after) by 11:02, the first after starts 10 later.
    expect(starts(found)).toEqual(['02-03T09:00', '02-03T10:25', '02-03T11:55', '02-03T16:30']);
  });

  it('a gap the meeting only just fits is offered once, a smaller one not at all', () => {
    const taken = [booked('2026-02-03T09:00:00Z', 60), booked('2026-02-03T10:30:00Z', 60), booked('2026-02-03T11:50:00Z', 310)];
    expect(starts(computeSlots(fit(), taken, day('2026-02-03'), NOW))).toEqual(['02-03T10:00']);
  });

  it('a held time blocks but moves nothing; a group session that began to fill stays open', () => {
    const held = [booked('2026-02-03T10:00:00Z', 30, {held: true})];
    expect(computeSlots(fit(), held, day('2026-02-03'), NOW).length).toBeGreaterThan(20);
    const group = computeSlots(fit({capacity: 5}), [booked('2026-02-03T13:05:00Z', 30)], day('2026-02-03'), NOW);
    expect(starts(group)).toEqual(['02-03T09:00', '02-03T12:35', '02-03T13:05', '02-03T13:35', '02-03T16:30']);
  });

  it('a collective fits around everybody’s meetings', () => {
    const intervals = new Map([
      [1, [booked('2026-02-03T11:00:00Z', 60, {appointmentId: 8})]],
      [2, [booked('2026-02-03T13:00:00Z', 60, {appointmentId: 9})]],
    ]);
    const members = [{key: 1, hostLimits: null}, {key: 2, hostLimits: null}];
    expect(starts(computePoolSlots(fit(), 'COLLECTIVE', members, intervals, day('2026-02-03'), NOW))).toEqual(['02-03T09:00', '02-03T10:30', '02-03T12:00', '02-03T12:30', '02-03T14:00', '02-03T16:30']);
  });
});

describe('limits', () => {
  const none = {day: null, week: null, month: null};
  it('minutes a day: the new meeting has to fit in what is left', () => {
    const r = rules({limits: {...none, dayMinutes: 120}, durationMin: 60});
    const one = booked('2026-02-03T09:00:00Z', 60, {minutes: 60, to: Date.parse('2026-02-03T10:15:00Z')});
    expect(computeSlots(r, [one], day('2026-02-03'), NOW).length).toBe(1);
    expect(computeSlots({...r, limits: {...none, dayMinutes: 119}}, [one], day('2026-02-03'), NOW)).toEqual([]);
    // Two people in one group session: its minutes count once.
    expect(computeSlots({...r, capacity: 3, limits: {...none, dayMinutes: 120}}, [one, one], day('2026-02-03'), NOW).length).toBe(2);
  });

  it('minutes a week and a month, for the host too', () => {
    const monday = booked('2026-02-02T09:00:00Z', 60, {appointmentId: 5, minutes: 60});
    expect(computeSlots(rules({hostLimits: {...none, weekMinutes: 100}}), [monday], day('2026-02-08'), NOW)).toEqual([]);
    expect(computeSlots(rules({hostLimits: {...none, weekMinutes: 100}}), [monday], day('2026-02-09'), NOW).length).toBe(3);
    expect(computeSlots(rules({hostLimits: {...none, monthMinutes: 100}}), [monday], day('2026-02-28', 2), NOW).length).toBe(3);
  });

  it('a year, from the counts the database gives', () => {
    const r = rules({limits: {...none, year: 3}, years: {2026: {own: 3, all: 9}}, bookingWindowDays: 400});
    expect(computeSlots(r, [], day('2026-12-31', 2), at('2026-12-01T00:00:00Z')).map(s => s.start.getUTCFullYear())).toEqual([2027, 2027, 2027]);
    expect(computeSlots({...r, limits: none, hostLimits: {...none, year: 10}}, [], day('2026-12-31'), NOW).length).toBe(3);
    expect(computeSlots({...r, limits: none, hostLimits: {...none, year: 9}}, [], day('2026-12-31'), NOW)).toEqual([]);
  });

  it('one limit over several services counts only those', () => {
    const r = rules({groups: [{id: 7, services: [1, 2], limits: {...none, day: 1}}]});
    expect(computeSlots(r, [booked('2026-02-03T09:00:00Z', 60, {appointmentId: 3})], day('2026-02-03'), NOW).length).toBe(2);
    expect(computeSlots(r, [booked('2026-02-03T09:00:00Z', 60, {appointmentId: 2})], day('2026-02-03'), NOW)).toEqual([]);
  });

  it('the reads cover the whole week or month a minutes or group limit counts', () => {
    const range = day('2026-02-11');
    expect(intervalWindow(rules({limits: {...none, monthMinutes: 60}}), range).start.toISOString()).toBe('2026-02-01T00:00:00.000Z');
    expect(intervalWindow(rules({groups: [{id: 1, services: [1], limits: {...none, week: 2}}]}), range).start.toISOString()).toBe('2026-02-09T00:00:00.000Z');
    expect(intervalWindow(rules(), range, [{...none, month: 4}]).end.toISOString()).toBe('2026-03-01T00:00:00.000Z');
  });
});

describe('why a time is not offered', () => {
  const why = (r: SlotRules, intervals: Interval[], iso: string, now = NOW) => explainStart(r, intervals, at(iso), now).map(b => b.kind);

  it('says each reason', () => {
    const r = rules({minNoticeMin: 60, bookingWindowDays: 30, overrides: [{date: '2026-01-10', startMin: null, endMin: null}]});
    expect(why(r, [], '2026-01-05T09:00:00Z')).toEqual([]);
    expect(why(r, [], '2026-01-05T07:00:00Z')).toEqual(['hours']);
    expect(why(r, [], '2026-01-05T09:30:00Z')).toEqual(['start_times']);
    expect(why(r, [], '2026-01-10T09:00:00Z')).toEqual(['day_off']);
    expect(why(r, [], '2026-03-05T09:00:00Z')).toEqual(['too_late']);
    expect(why(r, [], '2026-01-05T09:00:00Z', at('2026-01-05T08:30:00Z'))).toEqual(['too_soon']);
    expect(why(r, [booked('2026-01-05T09:00:00Z', 60)], '2026-01-05T09:00:00Z')).toEqual(['full']);
    expect(why(r, [booked('2026-01-05T09:30:00Z', 60, {appointmentId: 4})], '2026-01-05T09:00:00Z')).toEqual(['clash']);
    expect(explainStart(rules({hostLimits: {day: 1, week: null, month: null}}), [booked('2026-01-05T11:00:00Z', 60, {appointmentId: 4})], at('2026-01-05T09:00:00Z'), NOW)).toEqual([
      {kind: 'limit', hits: [{who: 'host', period: 'day', unit: 'meetings', max: 1}]},
    ]);
    expect(explainStart(rules({startTimes: 'FIT'}), [booked('2026-01-05T09:00:00Z', 45, {appointmentId: 4})], at('2026-01-05T10:00:00Z'), NOW)).toEqual([{kind: 'start_times', fit: true}]);
  });

  /** A small, repeatable random source (mulberry32). */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('never disagrees with the slots themselves, and those keep to the hours (45 random calendars, every 5 minutes)', () => {
    const next = random(20261223);
    const int = (n: number) => Math.floor(next() * n);
    const maybe = (n: number) => (next() < 0.35 ? n : null);
    const zones = ['UTC', 'Europe/London', 'America/New_York', 'Asia/Kathmandu', 'Pacific/Auckland'];
    for (let round = 0; round < 45; round++) {
      const base = Date.parse('2026-03-26T00:00:00Z');
      const r = rules({
        durationMin: [15, 30, 45, 60, 90][int(5)]!,
        slotStepMin: [null, 15, 20, 60][int(4)]!,
        bufferBeforeMin: [0, 5, 10][int(3)]!,
        bufferAfterMin: [0, 7, 15][int(3)]!,
        capacity: next() < 0.3 ? 3 : 1,
        minNoticeMin: int(3) * 300,
        bookingWindowDays: 1 + int(6),
        timezone: zones[int(5)]!,
        startTimes: next() < 0.5 ? 'FIT' : 'STEP',
        // Every third: an evening that goes on after midnight, also over the clock change.
        ...(round % 3 ? {} : {weekly: Array.from({length: 7}, (_, weekday) => [{weekday, startMin: 0, endMin: 150}, {weekday, startMin: 1200, endMin: 1440}]).flat()}),
        overrides: next() < 0.4 ? [{date: '2026-03-28', startMin: next() < 0.5 ? null : 600, endMin: null}].map(o => ({...o, endMin: o.startMin === null ? null : 900})) : [],
        trips: next() < 0.4 ? [{from: '2026-03-28', until: '2026-03-29', timezone: zones[int(5)]!}] : [],
        extra: next() < 0.3 ? [{date: '2026-03-28', startMin: 480, endMin: 700}] : [],
        limits: {day: maybe(2), week: maybe(4), month: maybe(5), dayMinutes: maybe(120), weekMinutes: maybe(300)},
        hostLimits: {day: maybe(3), week: null, month: null, monthMinutes: maybe(400)},
        groups: next() < 0.3 ? [{id: 3, services: [1, 2], limits: {day: 2, week: null, month: null}}] : [],
      });
      const intervals: Interval[] = Array.from({length: int(8)}, () => {
        const start = base + int(4 * 288) * 5 * MIN;
        const minutes = 15 * (1 + int(6));
        const kind = next();
        return booked(new Date(start).toISOString(), minutes, {appointmentId: kind < 0.25 ? 0 : 1 + int(3), minutes, ...(kind < 0.25 ? {busy: true} : kind < 0.4 ? {held: true} : {})});
      });
      const now = new Date(base);
      const range = {start: new Date(base), end: new Date(base + 4 * 86_400_000)};
      const offered = new Set(computeSlots(r, intervals, range, now).map(s => s.start.getTime()));
      // Read off the wall clock: a meeting's first minute, last and two between are inside the hours of their own date.
      const open = (t: number) =>
        [r.timezone, ...r.trips!.map(p => p.timezone)].some(zone => {
          const [date, [h, m]] = [dateIn(t, zone), timeIn(t, zone).split(':').map(Number) as [number, number]];
          const hours = [...(zoneOn(r, date) === zone ? rangesFor(r, date) : []), ...(zone === r.timezone ? r.extra!.filter(e => e.date === date).map(e => [e.startMin, e.endMin] as const) : [])];
          return hours.some(([from, to]) => h * 60 + m >= from && h * 60 + m < to);
        });
      for (const t of offered) for (const m of [0, r.durationMin / 3, (2 * r.durationMin) / 3, r.durationMin - 1].map(Math.floor)) if (!open(t + m * MIN)) throw new Error(`round ${round}: ${new Date(t).toISOString()} is outside the hours after ${m} minutes`);
      for (let t = base; t < range.end.getTime(); t += 5 * MIN) {
        const reasons = explainStart(r, intervals, new Date(t), now);
        if ((reasons.length === 0) !== offered.has(t)) throw new Error(`round ${round}, ${new Date(t).toISOString()}: ${JSON.stringify({offered: offered.has(t), reasons, r, intervals})}`);
      }
    }
  }, 120_000);
});
