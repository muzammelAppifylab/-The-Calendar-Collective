import {readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

import {ANALYTICS_LIMITS, STATS_TIMEZONE} from '../src/lib/analytics';
import {background} from '../src/server/background';
import {parseAnalyticsQuery} from '../src/server/routes/analytics';

/** Analytics without a database (step 2.7): the schedule agrees with the zone, and the query rules. */

describe('stats-rollup schedule', () => {
  const file = JSON.parse(readFileSync(new URL('../background.json', import.meta.url), 'utf8')) as {
    lists: Record<string, {retries?: number; concurrency?: number}>;
    schedules: Record<string, {every?: string; at?: string; tz?: string}>;
  };

  it('runs daily at 04:00 in the analytics zone, one at a time, with a handler', () => {
    expect(file.schedules['stats-rollup']).toMatchObject({every: 'day', at: '04:00', tz: STATS_TIMEZONE});
    expect(file.lists['stats-rollup']).toEqual({retries: 3, concurrency: 1});
    expect(Object.keys(background.handlers)).toContain('stats-rollup');
  });
});

describe('parseAnalyticsQuery', () => {
  const today = '2026-12-18';

  it('defaults to the last 30 days to today', () => {
    expect(parseAnalyticsQuery({}, today)).toEqual({from: '2026-11-19', to: today, appointmentId: null, hostId: null});
  });

  it('takes a range of up to 366 days and the filters', () => {
    expect(parseAnalyticsQuery({from: '2025-12-18', to: today, appointmentId: '4', hostId: '9'}, today)).toEqual({
      from: '2025-12-18',
      to: today,
      appointmentId: 4,
      hostId: 9,
    });
    expect(ANALYTICS_LIMITS.rangeDays).toBe(366);
  });

  it('refuses a longer range, a range after today, a backwards one, unreal dates and bad ids', () => {
    const fields = (v: Record<string, unknown>) => Object.keys((parseAnalyticsQuery(v, today) as {fields: object}).fields ?? {});
    expect(fields({from: '2025-12-17', to: today})).toEqual(['from']);
    expect(fields({to: '2026-12-19'})).toEqual(['to']);
    expect(fields({from: today, to: '2026-12-17'})).toEqual(['from']);
    expect(fields({from: '2026-02-30', to: today})).toEqual(['from']);
    expect(fields({to: 'yesterday'})).toEqual(['to']);
    expect(fields({appointmentId: '0'})).toEqual(['appointmentId']);
    expect(fields({hostId: '1e3'})).toEqual(['hostId']);
  });
});
