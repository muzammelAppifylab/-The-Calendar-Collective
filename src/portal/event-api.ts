import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';

import type {EventDetail, EventInput, EventPerson, EventRow, PeopleFilter} from '../lib/events';
import {siteFetch} from '../platform/browser';
import {read} from './api';

/** Events, for staff (`src/server/routes/event-admin.ts`): the calls and their queries. */

const BASE = '/site-api/events/admin';
const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  siteFetch(`${BASE}${path}`, {method, ...(body === undefined ? {headers} : {headers: {'content-type': 'application/json', ...headers}, body: JSON.stringify(body)})});
const send = <T>(method: string, path: string, body?: unknown, headers?: Record<string, string>) => read<T>(call(method, path, body, headers));
const query = (params: Record<string, string | undefined>) => new URLSearchParams(Object.entries(params).filter((p): p is [string, string] => Boolean(p[1]))).toString();

type One = {event: EventDetail};

export const eventApi = {
  list: (past: boolean, after?: string) => read<{items: EventRow[]; next: string | null}>(siteFetch(`${BASE}?${query({past: past ? '1' : undefined, after})}`)),
  one: (id: number) => read<One>(siteFetch(`${BASE}/${id}`)),
  create: (body: EventInput, key: string) => send<One>('POST', '', body, {'idempotency-key': key}),
  /** `{ask}`: this many people have tickets and would be emailed the new time or place; send it again with `tell`. */
  save: async (id: number, body: EventInput & {seen: string; tell?: boolean}): Promise<One | {ask: number}> => {
    const res = await call('PUT', `/${id}`, body);
    if (res.status === 409) {
      const answer = (await res.clone().json().catch(() => null)) as {error?: unknown; people?: unknown} | null;
      if (answer?.error === 'confirm_move' && typeof answer.people === 'number') return {ask: answer.people};
    }
    return read<One>(Promise.resolve(res));
  },
  remove: (id: number) => send<{ok: true}>('DELETE', `/${id}`),
  cancel: (id: number) => send<One>('POST', `/${id}/cancel`, {}),
  sendAgain: (id: number) => send<One>('POST', `/${id}/notice/again`, {}),
  openRoom: (id: number) => send<{url: string}>('POST', `/${id}/room`, {}),
  people: (id: number, show: PeopleFilter, search: string, before?: string) => read<{items: EventPerson[]; next: number | null}>(siteFetch(`${BASE}/${id}/people?${query({show, search, before})}`)),
  /** `again`: they were in already. */
  checkIn: (id: number, code: string) => send<{person: EventPerson; again: boolean}>('POST', `/${id}/check-in`, {code}),
  arrived: (id: number, person: number, arrived: number) => send<{person: EventPerson}>('PUT', `/${id}/people/${person}/arrived`, {arrived}),
  sendTicket: (id: number, person: number) => send<{ok: true}>('POST', `/${id}/people/${person}/send`, {}),
  cancelTicket: (id: number, person: number) => send<{person: EventPerson}>('POST', `/${id}/people/${person}/cancel`, {}),
};

export const eventsQuery = (past: boolean) =>
  infiniteQueryOptions({
    queryKey: ['events', 'list', past],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => eventApi.list(past, pageParam),
    getNextPageParam: last => last.next ?? undefined,
  });
export const eventQuery = (id: number) => queryOptions({queryKey: ['events', 'one', id], queryFn: () => eventApi.one(id), staleTime: 0});
export const eventPeopleQuery = (id: number, show: PeopleFilter, search: string) =>
  infiniteQueryOptions({
    queryKey: ['events', 'people', id, show, search],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) => eventApi.people(id, show, search, pageParam),
    getNextPageParam: last => (last.next ? String(last.next) : undefined),
  });
