import {queryOptions} from '@tanstack/react-query';

import type {GroupPerson} from '../lib/groups';
import type {HostTag, MatchDetail, MatchSettings, TagInput, TagUses} from '../lib/host-tags';
import {siteFetch} from '../platform/browser';
import {read} from './api';
import {BASE, json} from './booking-api';

/** What hosts speak or know (`/site-api/host-tags`, docs/API.md), and the services that match their clients by it. */
export const tagApi = {
  /** `id` null: a new one. */
  save: (id: number | null, body: TagInput) => read<{tag: HostTag; automationsOff?: number}>(siteFetch(`${BASE}/host-tags${id ? `/${id}` : ''}`, json(id ? 'PUT' : 'POST', body))),
  /** What deleting it would change. */
  uses: (id: number) => read<TagUses>(siteFetch(`${BASE}/host-tags/${id}/uses`)),
  remove: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/host-tags/${id}`, json('DELETE'))),
  /** Makes the question from the list, and matches by it. */
  askMatch: (serviceId: number, kind: string) => read<MatchDetail>(siteFetch(`${BASE}/host-tags/match/${serviceId}/ask`, json('POST', {kind}))),
  saveMatch: (serviceId: number, match: MatchSettings | null) => read<MatchDetail>(siteFetch(`${BASE}/host-tags/match/${serviceId}`, json('PUT', {match}))),
};

export const tagsQuery = queryOptions({queryKey: ['host-tags', 'list'], queryFn: () => read<{items: HostTag[]}>(siteFetch(`${BASE}/host-tags`)), staleTime: 60_000});
export const tagPeopleQuery = queryOptions({queryKey: ['host-tags', 'people'], queryFn: () => read<{items: GroupPerson[]}>(siteFetch(`${BASE}/host-tags/people`)), staleTime: 60_000});
export const matchQuery = (serviceId: number) => queryOptions({queryKey: ['host-tags', 'match', serviceId], queryFn: () => read<MatchDetail>(siteFetch(`${BASE}/host-tags/match/${serviceId}`))});
