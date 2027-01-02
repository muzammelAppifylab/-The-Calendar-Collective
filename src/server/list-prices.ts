import {allPrices, type Priced, type ShownPrice} from '../lib/prices';
import {backend, read} from './backend';
import {builtInPrices} from './payments/settings';

type Listed = Priced & {free: boolean; durationOptions: readonly number[]};
type Selling = {provider: string; prices: ShownPrice[]};

/** What the services of a public list cost, by price key: the owner's own provider's prices, else the built-in catalogue's. Free ones only, or no answer: empty (the row then says "Paid"). */
export async function listPrices(request: Request, url: URL, services: readonly Listed[]): Promise<Map<string, ShownPrice>> {
  if (services.every(s => s.free)) return new Map();
  const selling = await read<Selling>(backend(request).payments.selling.$get()).catch(() => null);
  const prices =
    selling && selling.provider !== 'platform'
      ? selling.prices
      : await builtInPrices(url, {need: services.flatMap(s => allPrices(s, s.durationOptions))})
          .then(c => (c.ok ? c.data.prices : []))
          .catch(() => []);
  return new Map(prices.map(p => [p.key, p]));
}
