import {isLengthFilter, isPlaceFilter, type LengthFilter, type PlaceFilter} from '../lib/service-filters';
import type {AppointmentFilter} from './booking-api';

/** The services list's filters in the address bar (`/dashboard/appointments?status=LIVE&length=SHORT`): only the ones chosen. */
export interface ServiceSearch {
  status?: 'LIVE' | 'DRAFT' | 'PAUSED';
  type?: 'ONE_OFF';
  hostId?: number;
  length?: LengthFilter;
  place?: PlaceFilter;
  search?: string;
}

/** What the address says, junk left out. The router reads `search=2026` as a number: a title may be one. */
export function readServiceSearch(search: Record<string, unknown>): ServiceSearch {
  const hostId = Number(search.hostId);
  const words = typeof search.search === 'string' || typeof search.search === 'number' ? String(search.search).trim().slice(0, 80) : '';
  return {
    ...(search.status === 'LIVE' || search.status === 'DRAFT' || search.status === 'PAUSED' ? {status: search.status} : {}),
    ...(search.type === 'ONE_OFF' ? {type: search.type} : {}),
    ...(Number.isSafeInteger(hostId) && hostId > 0 ? {hostId} : {}),
    ...(isLengthFilter(search.length) ? {length: search.length} : {}),
    ...(isPlaceFilter(search.place) ? {place: search.place} : {}),
    ...(words ? {search: words} : {}),
  };
}

export const filterOfSearch = (s: ServiceSearch): AppointmentFilter => ({
  status: s.status ?? '',
  type: s.type ?? '',
  hostId: s.hostId ? String(s.hostId) : '',
  length: s.length ?? '',
  place: s.place ?? '',
  search: s.search ?? '',
});
