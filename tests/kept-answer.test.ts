import {describe, expect, it, vi} from 'vitest';

import {keptAnswer} from '../src/lib/kept-answer';

describe('keptAnswer (a client’s slots, before they are sent to pay)', () => {
  it('waits for the answer on its way, and asks only once', async () => {
    let answer!: (ok: boolean) => void;
    const read = vi.fn(() => new Promise<boolean>(resolve => (answer = resolve)));
    const slots = keptAnswer(read);
    const first = slots.ask();
    const submit = slots.sure();
    let sent = false;
    void submit.then(() => (sent = true));
    await Promise.resolve();
    expect(sent).toBe(false);
    answer(true);
    expect(await Promise.all([first, submit])).toEqual([true, true]);
    expect(await slots.ask()).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('a failed answer is never “known”: tried once more, and again the next time', async () => {
    const read = vi.fn<() => Promise<boolean>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(true);
    expect(await keptAnswer(read).sure()).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);

    const down = vi.fn(async () => false);
    const slots = keptAnswer(down);
    expect(await slots.sure()).toBe(false);
    expect(await slots.sure()).toBe(false);
    expect(down).toHaveBeenCalledTimes(4);
  });

  it('asked again on purpose, a failure makes it unknown', async () => {
    const read = vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const slots = keptAnswer(read);
    await slots.ask();
    expect(await slots.ask(true)).toBe(false);
    expect(await slots.sure()).toBe(true);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
