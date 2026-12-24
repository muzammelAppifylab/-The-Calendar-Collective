import {describe, expect, it} from 'vitest';

import {asReach, handsOver, peopleOf, type Reach, reachesBooking, reachesHost, reachesService, reachKey, servicesOfWho} from '../src/server/reach';
import {parseGroup} from '../src/server/routes/groups';

/** What a team's admin reaches, in memory (src/server/reach.ts): the queries say the same (tests/integration/groups.test.ts). */
const lena: Reach = {all: false, me: 1, groups: [10], hosts: [2]};
const all: Reach = {all: true, me: 1, groups: [], hosts: []};

describe('reach', () => {
  it('a bare id is that person’s own things and nothing more', () => {
    expect(asReach(7)).toEqual({all: false, me: 7, groups: [], hosts: []});
    expect(servicesOfWho(7)).toEqual({hostId: 7});
    expect(reachesService(7, {hostId: 7, groupId: 99})).toBe(true);
    expect(reachesService(7, {hostId: null, groupId: null})).toBe(false);
    expect(handsOver(asReach(7))).toBe(false);
  });

  it('a team’s admin: the team’s services, its people’s loose ones, never another team’s', () => {
    expect(peopleOf(lena)).toEqual([1, 2]);
    const reached = (hostId: number | null, groupId: number | null) => reachesService(lena, {hostId, groupId});
    expect([reached(2, null), reached(2, 10), reached(9, 10), reached(null, 10), reached(1, 20)]).toEqual([true, true, true, true, true]);
    expect([reached(2, 20), reached(9, null), reached(null, null), reached(9, 20)]).toEqual([false, false, false, false]);
    expect([reachesHost(lena, 2), reachesHost(lena, 9), reachesHost(lena, null), reachesHost(all, null)]).toEqual([true, false, false, true]);
  });

  it('a booking: with one of its people on a loose service, not on another team’s', () => {
    expect(reachesBooking(lena, {hostId: null, groupId: null}, [2, 9])).toBe(true);
    expect(reachesBooking(lena, {hostId: null, groupId: 20}, [2, 9])).toBe(false);
    expect(reachesBooking(lena, {hostId: null, groupId: 20}, [1, 9])).toBe(true);
    expect(reachesBooking(lena, {hostId: null, groupId: null}, [9])).toBe(false);
  });

  it('the mark of a team changes with who is in it, and nobody without one has a mark', async () => {
    expect(await reachKey(7)).toBe('');
    expect(await reachKey(all)).toBe('');
    const key = await reachKey(lena);
    expect(key).toHaveLength(64);
    expect(await reachKey({...lena, hosts: [2, 3]})).not.toBe(key);
  });
});

describe('parseGroup', () => {
  it('cleans what is right and names what is not', () => {
    expect(parseGroup({name: ' Sales ', slug: 'Sales-Team', text: ' Hi ', pageOn: true, members: [{userId: 3, isAdmin: true}, {userId: 4}]})).toEqual({
      fields: {},
      input: {name: 'Sales', slug: 'sales-team', text: 'Hi', pageOn: true, members: [{userId: 3, isAdmin: true}, {userId: 4, isAdmin: false}]},
    });
    expect(Object.keys(parseGroup({name: 'x'.repeat(61), slug: 'a b', text: 5, pageOn: 'yes', members: [{userId: '3'}]}).fields).sort()).toEqual(['members', 'name', 'pageOn', 'slug', 'text']);
    expect(parseGroup({name: 'A', members: Array.from({length: 101}, (_, i) => ({userId: i + 1}))}).fields).toHaveProperty('members');
    expect(Object.keys(parseGroup(null).fields)).toEqual(['name']);
  });
});
