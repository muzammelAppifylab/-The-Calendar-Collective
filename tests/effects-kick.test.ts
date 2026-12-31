import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

/**
 * When the booking outbox runs, against a stand-in for the platform's queue with its written rules
 * (docs/agent/background-jobs.md): a job due less than 60 s ahead runs NOW, and a key it has seen is not
 * run again. Every change must get a run AFTER it: its email never waits for the 15-minute cleanup.
 */
type Effects = typeof import('../src/server/effects');
type Send = Effects['kickDeps']['send'];

const SITE = 'https://app.example.test';
const T0 = Date.parse('2026-12-31T06:38:00.000Z');
/** The longest a change may wait for its run. */
const LONGEST_MS = 2 * 60_000 + 15_000;

/** Runs asked for, by when they start. */
let runs: number[];
/** Jobs made, by the minute they were sent in (the platform takes 10 a minute from a site). */
let made: Map<number, number>;
let keys: Set<string>;

const queue: Send = async (_url, _list, _data, opts = {}) => {
  await new Promise(resolve => setTimeout(resolve, 300)); // on its way there
  const now = Date.now();
  const at = opts.at ? new Date(opts.at).getTime() : now;
  const runAt = at - now < 60_000 ? now : at;
  const job = {id: `job_${runs.length}`, list: 'booking-effects', runAt: new Date(runAt).toISOString(), local: false};
  if (opts.key && keys.has(opts.key)) return {...job, deduplicated: true};
  if (opts.key) keys.add(opts.key);
  runs.push(runAt);
  made.set(Math.floor(now / 60_000), (made.get(Math.floor(now / 60_000)) ?? 0) + 1);
  return {...job, deduplicated: false};
};

/** One Worker: its own copy of the module, so its own memory of what it asked for. */
async function worker(): Promise<Effects> {
  vi.resetModules();
  const effects = await import('../src/server/effects');
  effects.kickDeps.local = () => false;
  effects.kickDeps.send = queue;
  return effects;
}

/** Changes saved `at` these seconds, each followed by its kick, by these Workers in turn. */
async function changes(seconds: number[], workers: Effects[]) {
  const asked: Promise<void>[] = [];
  for (const [i, s] of seconds.entries()) {
    await vi.advanceTimersByTimeAsync(T0 + s * 1000 - Date.now());
    asked.push(workers[i % workers.length]!.kickEffects(SITE));
  }
  await vi.advanceTimersByTimeAsync(5_000);
  await Promise.all(asked);
}
/** How long each change waited for the first run at or after it. */
const waits = (seconds: number[]) => seconds.map(s => Math.min(...runs.filter(r => r >= T0 + s * 1000)) - (T0 + s * 1000));

describe('when booking emails go', () => {
  beforeEach(() => {
    vi.useFakeTimers({now: T0});
    [runs, made, keys] = [[], new Map(), new Set()];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
  });

  it('booked, moved and cancelled within half a minute: a run at once after each', async () => {
    const at = [11, 24, 30];
    await changes(at, [await worker()]);
    for (const wait of waits(at)) expect(wait).toBeLessThan(2_000);
  });

  it.each([
    ['one Worker', 1],
    ['three Workers', 3],
  ])('many changes, at any second of the minute, by %s: none waits for the cleanup, and few jobs are made', async (_, n) => {
    const at = Array.from({length: 90}, (_, i) => i * 2 + (i % 3) * 0.4);
    await changes(at, await Promise.all(Array.from({length: n}, worker)));
    expect(Math.max(...waits(at))).toBeLessThanOrEqual(LONGEST_MS);
    expect(Math.max(...made.values())).toBeLessThanOrEqual(5);
  });

  it('one change after another, a minute edge between them', async () => {
    const at = [58, 59.5, 59.9, 60, 60.1, 61, 119.8];
    await changes(at, [await worker()]);
    expect(Math.max(...waits(at))).toBeLessThanOrEqual(LONGEST_MS);
  });

  it('what is due in a few seconds, or in under a minute: the run asked for is not before it', async () => {
    for (const s of [0, 1, 20, 45, 59, 61, 90, 300]) {
      const effects = await worker();
      [runs, keys] = [[], new Set()];
      const due = Date.now() + s * 1000;
      const db = {$queryRaw: async () => [{at: new Date(due)}]} as unknown as Parameters<Effects['scheduleNextRun']>[0];
      const asked = effects.scheduleNextRun(db, SITE);
      await vi.advanceTimersByTimeAsync(1_000);
      await asked;
      expect(runs).toHaveLength(1);
      expect(runs[0]).toBeGreaterThanOrEqual(due);
      expect(runs[0]! - due).toBeLessThanOrEqual(LONGEST_MS);
    }
  });
});
