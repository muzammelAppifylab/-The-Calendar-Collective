import {describe, expect, it} from 'vitest';

import {
  belowShare,
  computePoolSlots,
  countingHosts,
  EQUAL_AHEAD,
  freeHostsAt,
  freeRotatingAt,
  type Interval,
  poolChanged,
  rankHosts,
  type RrStanding,
  type SlotRules,
} from '../src/server/slots';

/** Round robin and collective (src/server/slots.ts): pure, no database. */

const MIN = 60_000;
const at = (iso: string) => new Date(iso);
const starts = (slots: {start: Date}[]) => slots.map(s => s.start.toISOString().slice(11, 16));

/** Mondays 09:00–11:00 UTC, 30-minute slots. */
const rules: SlotRules = {
  appointmentId: 1,
  durationMin: 30,
  slotStepMin: null,
  bufferBeforeMin: 0,
  bufferAfterMin: 0,
  capacity: 1,
  minNoticeMin: 0,
  bookingWindowDays: 60,
  timezone: 'UTC',
  weekly: [{weekday: 1, startMin: 9 * 60, endMin: 11 * 60}],
  overrides: [],
};
const NOW = at('2026-11-01T12:00:00Z');
const MONDAY = {start: at('2026-11-02T00:00:00Z'), end: at('2026-11-03T00:00:00Z')};
const booked = (iso: string, minutes = 30): Interval => {
  const start = at(iso).getTime();
  return {appointmentId: 9, startMs: start, from: start, to: start + minutes * MIN};
};
const host = (userId: number, over: Partial<RrStanding> = {}): RrStanding => ({
  userId,
  priority: 3,
  rrCount: 0,
  lastAssignedAt: null,
  ...over,
});
const members = [1, 2, 3].map(key => ({key, hostLimits: null}));

describe('countingHosts (equal distribution)', () => {
  it('keeps every host in availability mode', () => {
    const all = [host(1, {rrCount: 10}), host(2)];
    expect([...countingHosts('AVAILABILITY', all)]).toEqual([1, 2]);
  });

  it('hides a host 3 meetings ahead of the host with the fewest, and only then', () => {
    expect(EQUAL_AHEAD).toBe(3);
    const two = [host(1, {rrCount: 2}), host(2, {rrCount: 0}), host(3, {rrCount: 1})];
    expect([...countingHosts('EQUAL', two)].sort()).toEqual([1, 2, 3]);
    const three = [host(1, {rrCount: 3}), host(2, {rrCount: 0}), host(3, {rrCount: 2})];
    expect([...countingHosts('EQUAL', three)].sort()).toEqual([2, 3]);
  });

  it('measures from the lowest count, not from zero', () => {
    const all = [host(1, {rrCount: 7}), host(2, {rrCount: 5}), host(3, {rrCount: 8})];
    expect([...countingHosts('EQUAL', all)].sort()).toEqual([1, 2]);
  });

  it('is empty for an empty pool', () => {
    expect(countingHosts('EQUAL', []).size).toBe(0);
  });
});

describe('rankHosts', () => {
  it('puts the highest priority first', () => {
    const ranked = rankHosts([host(1, {priority: 2}), host(2, {priority: 5}), host(3, {priority: 3})]);
    expect(ranked.map(h => h.userId)).toEqual([2, 3, 1]);
  });

  it('then the host given a meeting least recently, never first', () => {
    const ranked = rankHosts([
      host(1, {lastAssignedAt: 2_000}),
      host(2, {lastAssignedAt: 1_000}),
      host(3, {lastAssignedAt: null}),
    ]);
    expect(ranked.map(h => h.userId)).toEqual([3, 2, 1]);
  });

  it('breaks a full tie at random', () => {
    const draws = [0.9, 0.1, 0.5];
    const ranked = rankHosts([host(1), host(2), host(3)], () => draws.shift()!);
    expect(ranked.map(h => h.userId)).toEqual([2, 3, 1]);
  });

  it('lets priority beat recency', () => {
    const ranked = rankHosts([host(1, {lastAssignedAt: null}), host(2, {priority: 4, lastAssignedAt: 5_000})]);
    expect(ranked.map(h => h.userId)).toEqual([2, 1]);
  });
});

describe('poolChanged (when counts reset)', () => {
  const pool = [
    {userId: 1, active: true},
    {userId: 2, active: true},
  ];

  it('keeps counts when nothing but priority changes', () => {
    expect(poolChanged(pool, [...pool].reverse(), 'EQUAL', 'EQUAL')).toBe(false);
  });

  it('resets when a host joins, leaves or is swapped', () => {
    expect(poolChanged(pool, [...pool, {userId: 3, active: true}], 'EQUAL', 'EQUAL')).toBe(true);
    expect(poolChanged(pool, [pool[0]!], 'EQUAL', 'EQUAL')).toBe(true);
    expect(poolChanged(pool, [pool[0]!, {userId: 3, active: true}], 'EQUAL', 'EQUAL')).toBe(true);
  });

  it('resets when a host is switched off or the mode changes', () => {
    expect(poolChanged(pool, [pool[0]!, {userId: 2, active: false}], 'EQUAL', 'EQUAL')).toBe(true);
    expect(poolChanged(pool, pool, 'AVAILABILITY', 'EQUAL')).toBe(true);
  });
});

describe('computePoolSlots', () => {
  const busy = new Map<number, Interval[]>([
    [1, [booked('2026-11-02T09:00:00Z')]],
    [2, [booked('2026-11-02T09:30:00Z')]],
    [3, [booked('2026-11-02T10:00:00Z')]],
  ]);

  it('collective offers only the time every host is free (intersection)', () => {
    expect(starts(computePoolSlots(rules, 'COLLECTIVE', members, busy, MONDAY, NOW))).toEqual(['10:30']);
  });

  it('round robin offers the time any host is free (union), one seat each', () => {
    const slots = computePoolSlots(rules, 'ROUND_ROBIN', members, busy, MONDAY, NOW);
    expect(starts(slots)).toEqual(['09:00', '09:30', '10:00', '10:30']);
    expect(slots.every(s => s.remaining === 1)).toBe(true);
  });

  it('round robin hides a time only when every host is taken', () => {
    const allTaken = new Map(members.map(m => [m.key, [booked('2026-11-02T09:00:00Z')]]));
    expect(starts(computePoolSlots(rules, 'ROUND_ROBIN', members, allTaken, MONDAY, NOW))).not.toContain('09:00');
  });

  it('applies each host’s own meeting limits', () => {
    const capped = [{key: 1, hostLimits: {day: 1, week: null, month: null}}, {key: 2, hostLimits: null}];
    const ones = new Map<number, Interval[]>([[1, [booked('2026-11-02T09:00:00Z')]]]);
    expect(computePoolSlots(rules, 'COLLECTIVE', capped, ones, MONDAY, NOW)).toEqual([]);
  });

  it('offers nothing with no hosts', () => {
    expect(computePoolSlots(rules, 'ROUND_ROBIN', [], new Map(), MONDAY, NOW)).toEqual([]);
  });
});

describe('freeHostsAt', () => {
  it('lists the hosts free at one start', () => {
    const busy = new Map<number, Interval[]>([[2, [booked('2026-11-02T09:00:00Z')]]]);
    expect(freeHostsAt(rules, members, busy, at('2026-11-02T09:00:00Z'), NOW)).toEqual([1, 3]);
  });

  it('is empty off the hours', () => {
    expect(freeHostsAt(rules, members, new Map(), at('2026-11-02T08:00:00Z'), NOW)).toEqual([]);
    expect(freeHostsAt(rules, members, new Map(), at('2026-11-02T09:10:00Z'), NOW)).toEqual([]);
  });
});

describe('by share (rankHosts with the pool)', () => {
  const order = (hosts: RrStanding[], free = hosts) => rankHosts(free, () => 0, hosts).map(h => h.userId);

  it('70/30 over 100 meetings comes out at 70 and 30, whatever the total of the shares is', () => {
    for (const [a, b] of [[70, 30], [35, 15]]) {
      const hosts = [host(1, {share: a}), host(2, {share: b})];
      for (let n = 0; n < 100; n++) hosts.find(h => h.userId === order(hosts)[0])!.rrCount++;
      expect(hosts.map(h => h.rrCount)).toEqual([70, 30]);
    }
  });

  it('a host who was not free catches up; nobody free further behind is skipped', () => {
    const hosts = [host(1, {share: 50, rrCount: 6}), host(2, {share: 50, rrCount: 2})];
    expect(order(hosts)).toEqual([2, 1]);
    // Only the one ahead is free: they get it.
    expect(order(hosts, [hosts[0]!])).toEqual([1]);
  });

  it('equally far below: priority, then the one booked least recently', () => {
    expect(order([host(1, {share: 50}), host(2, {share: 50, priority: 5})])).toEqual([2, 1]);
    expect(order([host(1, {share: 50, lastAssignedAt: 9}), host(2, {share: 50, lastAssignedAt: 3})])).toEqual([2, 1]);
    expect([...belowShare([host(1, {share: 1}), host(2, {share: 3})]).values()]).toEqual([1, 3]);
  });
});

describe('fixed hosts and one who takes turns', () => {
  const team = [{key: 1, hostLimits: null, fixed: true}, {key: 2, hostLimits: null}, {key: 3, hostLimits: null}];
  const slots = (busy: Record<number, Interval[]>, over: Partial<SlotRules> = {}) =>
    starts(computePoolSlots({...rules, ...over}, 'FIXED_ROTATING', team, new Map([1, 2, 3].map(k => [k, busy[k] ?? []])), MONDAY, NOW));

  it('needs the fixed host and any one of the others', () => {
    expect(slots({})).toEqual(['09:00', '09:30', '10:00', '10:30']);
    expect(slots({1: [booked('2026-11-02T09:00:00Z')], 2: [booked('2026-11-02T09:30:00Z')], 3: [booked('2026-11-02T10:00:00Z')]})).toEqual(['09:30', '10:00', '10:30']);
    expect(slots({2: [booked('2026-11-02T09:30:00Z')], 3: [booked('2026-11-02T09:30:00Z')]})).toEqual(['09:00', '10:00', '10:30']);
  });

  it('nobody to take a turn, no times; `freeRotatingAt` agrees with the sweep, start times that fit included', () => {
    expect(computePoolSlots(rules, 'FIXED_ROTATING', team.slice(0, 1), new Map([[1, []]]), MONDAY, NOW)).toEqual([]);
    const busy: Record<number, Interval[]> = {1: [booked('2026-11-02T09:10:00Z', 20)], 2: [booked('2026-11-02T10:05:00Z', 25)]};
    const fit = {...rules, startTimes: 'FIT' as const};
    const map = new Map([1, 2, 3].map(k => [k, busy[k] ?? []]));
    const found = computePoolSlots(fit, 'FIXED_ROTATING', team, map, MONDAY, NOW);
    expect(found.length).toBeGreaterThan(0);
    for (const s of found) expect(freeRotatingAt(fit, team, map, s.start, NOW).length).toBeGreaterThan(0);
    expect(freeRotatingAt(rules, team, map, at('2026-11-02T10:00:00Z'), NOW)).toEqual([3]);
    expect(freeRotatingAt(rules, team, map, at('2026-11-02T09:00:00Z'), NOW)).toEqual([]);
  });

  it('counts start over when a host becomes fixed', () => {
    const pool = [{userId: 1, active: true, fixed: false}, {userId: 2, active: true, fixed: false}];
    expect(poolChanged(pool, [{...pool[0]!, fixed: true}, pool[1]!], 'EQUAL', 'EQUAL')).toBe(true);
    expect(poolChanged(pool, pool, 'EQUAL', 'EQUAL')).toBe(false);
  });
});
