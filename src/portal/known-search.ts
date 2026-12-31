/**
 * A route's `validateSearch`, and nothing else from the address: the router lays its answer OVER the raw params, so a
 * value it left out (`?tab=nonsense`) would still reach the screen. Named as undefined, it doesn't.
 */
export const onlyKnown = <F extends (search: Record<string, unknown>) => object>(read: F): F =>
  ((search: Record<string, unknown>) => ({...Object.fromEntries(Object.keys(search).map(key => [key, undefined])), ...read(search)})) as F;
