import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';

import type {HistoryRow, RoutingChoices, RoutingDetail, RoutingInput, RoutingNumbers, RoutingSummary, TryAnswer} from '../lib/routing';
import {siteFetch} from '../platform/browser';
import {read} from './api';
import {BASE, json, qs} from './booking-api';

/** Forms that send people to the right place (`/site-api/routing`, docs/API.md). */
export const routingApi = {
  /** `id` null: a new one. `version`: as it was read, so two people can't undo each other's work unseen. */
  save: (id: number | null, version: number, body: RoutingInput) => read<{form: RoutingDetail}>(siteFetch(`${BASE}/routing${id ? `/${id}` : ''}`, json(id ? 'PUT' : 'POST', {...body, version}))),
  remove: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/routing/${id}`, json('DELETE'))),
  tryIt: (id: number, answers: Record<string, string | boolean | string[]>) => read<{result: TryAnswer}>(siteFetch(`${BASE}/routing/${id}/try`, json('POST', {answers}))),
  /** The history as a file. */
  async csv(id: number, filter: HistoryFilter): Promise<Blob> {
    const res = await siteFetch(`${BASE}/routing/${id}/history.csv${qs({...filter})}`);
    if (!res.ok) await read(Promise.resolve(res));
    return res.blob();
  },
};

/** `rule`: a rule's id, or `last`; '' = every one. `booked`: '' = both. */
export type HistoryFilter = {rule: string; booked: '' | 'yes' | 'no'};

export const routingFormsQuery = queryOptions({queryKey: ['routing', 'list'], queryFn: () => read<{items: RoutingSummary[]}>(siteFetch(`${BASE}/routing`))});
export const routingChoicesQuery = queryOptions({queryKey: ['routing', 'choices'], queryFn: () => read<RoutingChoices>(siteFetch(`${BASE}/routing/choices`)), staleTime: 30_000});
export const routingFormQuery = (id: number) => queryOptions({queryKey: ['routing', 'one', id], queryFn: () => read<{form: RoutingDetail}>(siteFetch(`${BASE}/routing/${id}`))});
export const routingNumbersQuery = (id: number) => queryOptions({queryKey: ['routing', 'numbers', id], queryFn: () => read<RoutingNumbers>(siteFetch(`${BASE}/routing/${id}/numbers`))});
export const routingHistoryQuery = (id: number, filter: HistoryFilter) =>
  infiniteQueryOptions({
    queryKey: ['routing', 'history', id, filter],
    queryFn: ({pageParam}) => read<{items: HistoryRow[]; nextBefore: string | null}>(siteFetch(`${BASE}/routing/${id}/history${qs({...filter, before: pageParam})}`)),
    initialPageParam: '',
    getNextPageParam: last => last.nextBefore ?? undefined,
  });

export const startUrl = (slug: string) => `${window.location.origin}/start/${encodeURIComponent(slug)}/`;

const attr = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
/** To paste into another website. */
export const startEmbed = (slug: string, title: string) =>
  `<iframe src="${window.location.origin}/embed/start/${encodeURIComponent(slug)}/"\n  title="${attr(title)}" loading="lazy" allow="payment"\n  style="width:100%;max-width:760px;height:640px;border:0;"></iframe>`;
