import {describe, expect, it} from 'vitest';

import {filterOfSearch, readServiceSearch} from '../src/portal/service-list-filters';

describe('the services list filters in the address', () => {
  it('keeps what it knows, leaves out junk, and comes back the same', () => {
    const search = {status: 'LIVE', type: 'ONE_OFF', hostId: 12, length: 'SHORT', place: 'PHONE', search: 'cut'} as const;
    expect(readServiceSearch({...search, other: 1})).toEqual(search);
    expect(readServiceSearch({...filterOfSearch(search)})).toEqual(search);
    expect(readServiceSearch({status: 'PAUSED'})).toEqual({status: 'PAUSED'});
    expect(readServiceSearch({status: 'X', type: '', hostId: 'abc', length: 'toString', place: null, search: '  '})).toEqual({});
    expect(readServiceSearch({hostId: -1, search: 2026})).toEqual({search: '2026'});
  });
});
