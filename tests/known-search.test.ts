import {createMemoryHistory, createRootRoute, createRoute, createRouter} from '@tanstack/react-router';
import {describe, expect, it} from 'vitest';

import {onlyKnown} from '../src/portal/known-search';

describe('onlyKnown', () => {
  const rootRoute = createRootRoute();
  const bookings = createRoute({
    getParentRoute: () => rootRoute,
    path: '/bookings',
    validateSearch: onlyKnown((search: Record<string, unknown>): {tab?: 'past'; booking?: number} => ({...(search.tab === 'past' ? {tab: 'past' as const} : {}), ...(Number(search.booking) > 0 ? {booking: Number(search.booking)} : {})})),
  });
  const searchOf = (address: string) => {
    const router = createRouter({routeTree: rootRoute.addChildren([bookings]), history: createMemoryHistory({initialEntries: [address]})});
    return router.matchRoutes(router.latestLocation).at(-1)!.search as Record<string, unknown>;
  };

  it('keeps an unknown value in the address from the screen', () => {
    expect(searchOf('/bookings?tab=nonsense&booking=12')).toEqual({booking: 12});
    expect(searchOf('/bookings?tab=nonsense').tab).toBeUndefined();
    expect(searchOf('/bookings?tab=past')).toEqual({tab: 'past'});
  });
});
