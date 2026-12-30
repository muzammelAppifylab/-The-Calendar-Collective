import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi} from 'vitest';

import '../../src/server/background';
import {app} from '../../src/server/app';
import {builtInPrices} from '../../src/server/payments/settings';
import {addDays} from '../../src/server/slots';
import {Browser, configureEnv, DATABASE_URL, db, ORIGIN, ownerSignedIn, resetDatabase, signedIn} from './support/harness';
import {money, resetMoney} from './support/money';

/**
 * Prices are made OUTSIDE this site, and nothing tells it. The list is kept for a minute for visitors: the owner must
 * see a new one at once all the same, and a client must be able to pay it.
 */
const NEW = {key: 'colour-60', name: 'Hair colour', amountCents: 6000, currency: 'GBP'};
const slot = `${addDays(new Date().toISOString().slice(0, 10), 2)}T10:00:00.000Z`;

describe.skipIf(!DATABASE_URL)('a price made a moment ago (integration, real Postgres)', () => {
  let owner: Browser;
  let member: Browser;
  let later = 0;
  beforeAll(configureEnv);
  afterAll(() => db.$disconnect());
  beforeEach(async () => {
    await resetDatabase();
    resetMoney();
    owner = await ownerSignedIn(app, undefined, '203.0.113.1');
    member = await signedIn(app, 'member@example.test', undefined, '203.0.113.3');
    await builtInPrices(ORIGIN, {now: true}); // the list is kept, without the new price
    money.prices.push(NEW);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    later = 0;
  });
  const wait = (ms: number) => {
    later += ms;
    const now = performance.timeOrigin + performance.now();
    vi.spyOn(Date, 'now').mockImplementation(() => Math.round(now + later));
  };
  const keys = async (need?: string[]) => {
    const read = await builtInPrices(ORIGIN, {need});
    return read.ok ? read.data.prices.map(p => p.key) : [];
  };

  it('is in the owner’s list, and a service can be saved with it', async () => {
    const list = await owner.get('/site-api/appointments/prices');
    expect((list.json.prices as {key: string}[]).map(p => p.key)).toContain(NEW.key);

    money.prices.push({...NEW, key: 'colour-70', amountCents: 7000});
    const made = await owner.post('/site-api/appointments/manage', {
      title: 'Hair', durationMin: 30, timezone: 'UTC', minNoticeMin: 0, status: 'LIVE', meetingUrl: 'https://meet.example.test/room',
      weeklyHours: Array.from({length: 7}, (_, weekday) => ({weekday, start: '00:00', end: '24:00'})), priceKeys: ['colour-70'],
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const booked = await member.post('/site-api/bookings', {appointment: 'hair', start: slot, timezone: 'UTC', answers: {}});
    expect(booked.status, JSON.stringify(booked.json)).toBe(201);
    expect(money.checkouts.get((booked.json.checkout as {id: string}).id)).toMatchObject({price: 'colour-70', amountCents: 7000});
  });

  it('one taken off sale is gone from the owner’s list at once', async () => {
    money.prices = money.prices.filter(p => p.key !== 'short-20');
    const list = await owner.get('/site-api/appointments/prices');
    expect((list.json.prices as {key: string}[]).map(p => p.key)).not.toContain('short-20');
  });

  it('a client’s page asks again for a price it misses, at most every 5 seconds', async () => {
    const calls = vi.spyOn(globalThis, 'fetch');
    expect(await keys(['short-20'])).not.toContain(NEW.key); // it has what it needs: the kept list
    expect(await keys([NEW.key])).not.toContain(NEW.key); // asked a moment ago
    expect(calls).toHaveBeenCalledTimes(0);
    wait(6000);
    expect(await keys([NEW.key])).toContain(NEW.key);
    expect(calls).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 5; i++) await keys(['no-such-price']);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it('keeps the kept list when asking again fails', async () => {
    wait(6000);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('down'));
    expect(await keys([NEW.key])).toContain('short-20');
  });
});
