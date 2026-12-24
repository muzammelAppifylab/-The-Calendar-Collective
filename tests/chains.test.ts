import {describe, expect, it} from 'vitest';

import {parseExtras} from '../src/lib/combos';
import {isPlain} from '../src/server/booking-sets';
import {chainMin, joined, type Link, linksOf, visitsAt, wholeOf} from '../src/server/chains';
import type {LiveAppointment} from '../src/server/routes/appointments';

const service = (id: number, durationMin: number, before = 10, after = 5) => ({id, hostId: 1, durationMin, bufferBeforeMin: before, bufferAfterMin: after}) as unknown as LiveAppointment;
const buffers = (links: Link[]) => links.map(l => [l.offsetMin, l.a.bufferBeforeMin, l.a.bufferAfterMin]);

describe('services back to back', () => {
  it('follow each other at once, with room only before the first and after the last', () => {
    const links = linksOf(service(1, 60), 30, [service(2, 45), service(3, 15, 0, 20)]);
    expect(buffers(links)).toEqual([[0, 10, 0], [30, 0, 0], [75, 0, 20]]);
    expect(chainMin(links)).toBe(90);
    expect(wholeOf(links)).toMatchObject({id: 1, bufferBeforeMin: 10, bufferAfterMin: 80});
    const start = new Date('2027-01-04T09:00:00Z');
    expect(visitsAt(links, start).map(v => [v.a.id, v.start.toISOString().slice(11, 16), v.end.toISOString().slice(11, 16)])).toEqual([[1, '09:00', '09:30'], [2, '09:30', '10:15'], [3, '10:15', '10:30']]);
  });

  it('keep their own room where one between them was cancelled', () => {
    const [first, , last] = linksOf(service(1, 30), 30, [service(2, 45), service(3, 15)]);
    expect(buffers(joined([{...first!, a: service(1, 30)}, {...last!, a: service(3, 15)}]))).toEqual([[0, 10, 5], [75, 10, 5]]);
  });

  it('and repeats are for free services only, a price for one length counted too', () => {
    const free = {priceKeys: [], lengthPrices: [], capacity: 1, approval: 'OFF', offerTimes: 0, oneOff: false} as unknown as LiveAppointment;
    expect(isPlain(free)).toBe(true);
    expect(isPlain({...free, priceKeys: ['consult-50']})).toBe(false);
    expect(isPlain({...free, lengthPrices: [{minutes: 60, priceKey: 'consult-80'}]} as unknown as LiveAppointment)).toBe(false);
  });

  it('are named by their addresses, each once, five at most', () => {
    expect(parseExtras(undefined)).toEqual([]);
    expect(parseExtras('a,b,a')).toEqual(['a', 'b']);
    expect(parseExtras(['a-b'])).toEqual(['a-b']);
    for (const bad of [['A b'], [1], {}, 'a,b,c,d,e,f', 'x,']) expect(parseExtras(bad)).toBeUndefined();
  });
});
