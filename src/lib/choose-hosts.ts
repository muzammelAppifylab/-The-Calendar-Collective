import type {Say} from './i18n/translate';

/** "Clients choose who joins" on a service several hosts give together. */
export interface ChooseHosts {
  min: number;
  max: number;
  /** `key`: what the page sends back for this host. */
  hosts: {key: string; name: string}[];
}

/** "Choose 2 people.", "Choose 1 to 3 people." */
export const joinWords = (min: number, max: number, t?: Say): string => t ? (min === max ? t('choose.exactly', {count: min}) : t('choose.between', {min, count: max})) : (min === max ? `Choose ${min} ${min === 1 ? 'person' : 'people'}.` : `Choose ${min} to ${max} people.`);

const KEY_RE = /^[A-Za-z0-9_-]{16}$/;
/** `['…']` in a body, or `a,b` in a query: null = nothing sent, undefined = not a list of them. */
export function parseHostKeys(raw: unknown): string[] | null | undefined {
  if (raw === undefined || raw === null || raw === '') return null;
  const list = typeof raw === 'string' ? raw.split(',') : raw;
  if (!Array.isArray(list) || list.length > 20 || !list.every(k => typeof k === 'string' && KEY_RE.test(k))) return undefined;
  return [...new Set(list as string[])];
}
