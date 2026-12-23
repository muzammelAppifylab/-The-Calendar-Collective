import {queryOptions} from '@tanstack/react-query';

import type {Colleagues, HolidayCountries, HolidayList, HolidaysAdded, LimitGroup, LimitGroups, WhyNot, WhyServices} from '../lib/booking';
import {siteFetch} from '../platform/browser';
import {read} from './api';
import {BASE, json, qs} from './booking-api';

/** What Availability asks the Site API beyond schedules and time off themselves (docs/API.md). */

const DAY_MS = 86_400_000;

export const hoursApi = {
  addHolidays: (scheduleId: number, dates: string[]) => read<HolidaysAdded>(siteFetch(`${BASE}/schedules/${scheduleId}/holidays`, json('POST', {dates}))),
  /** `id` null: a new one. */
  saveLimitGroup: (id: number | null, body: {hostId?: number; services: number[]} & Pick<LimitGroup, 'maxPerDay' | 'maxPerWeek' | 'maxPerMonth'>) =>
    read<{group: LimitGroup}>(siteFetch(`${BASE}/limit-groups${id ? `/${id}` : ''}`, json(id ? 'PUT' : 'POST', body))),
  deleteLimitGroup: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/limit-groups/${id}`, json('DELETE'))),
};

/** A host's limits over several services (`null` = the viewer's own). */
export const limitGroupsQuery = (hostId: number | null) =>
  queryOptions({
    queryKey: ['limit-groups', hostId ?? 'me'],
    queryFn: () => read<LimitGroups>(siteFetch(`${BASE}/limit-groups${qs({hostId: hostId ? String(hostId) : undefined})}`)),
  });

/** Who clients could be sent to while this host is away. */
export const colleaguesQuery = (hostId: number | null) =>
  queryOptions({
    queryKey: ['time-off', 'colleagues', hostId ?? 'me'],
    queryFn: () => read<Colleagues>(siteFetch(`${BASE}/time-off/colleagues${qs({hostId: hostId ? String(hostId) : undefined})}`)),
  });

/** The countries with holiday dates, and the years. The same for everybody. */
export const holidayCountriesQuery = queryOptions({
  queryKey: ['holidays'],
  queryFn: () => read<HolidayCountries>(siteFetch(`${BASE}/schedules/holidays`)),
  staleTime: DAY_MS,
});

export const holidaysQuery = (country: string, years: number[]) =>
  queryOptions({
    queryKey: ['holidays', country, years.join()],
    queryFn: () => read<HolidayList>(siteFetch(`${BASE}/schedules/holidays${qs({country, years: years.join()})}`)),
    staleTime: DAY_MS,
  });

export const whyServicesQuery = queryOptions({queryKey: ['why-not', 'services'], queryFn: () => read<WhyServices>(siteFetch(`${BASE}/why-not/services`))});

/** Asked again every time: the answer is about right now. */
export const whyNotQuery = (q: {service: number; start: string; duration: number | null; hostId: number | null}) =>
  queryOptions({
    queryKey: ['why-not', q],
    queryFn: () => read<WhyNot>(siteFetch(`${BASE}/why-not${qs({service: String(q.service), start: q.start, duration: q.duration ? String(q.duration) : undefined, hostId: q.hostId ? String(q.hostId) : undefined})}`)),
    gcTime: 0,
  });
