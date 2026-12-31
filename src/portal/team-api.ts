import {queryOptions, useQuery} from '@tanstack/react-query';

import type {GroupDetail, GroupInput, GroupPerson, GroupSummary, MyGroups} from '../lib/groups';
import type {TemplateDetail, TemplateInput, TemplateSummary} from '../lib/managed';
import {siteFetch} from '../platform/browser';
import {read} from './api';
import {BASE, json} from './booking-api';
import {hostsQuery} from './queries';
import {useMe} from './shared';

/** Teams of hosts (`/site-api/groups`, docs/API.md): the Teams tab on Users, and whom an admin of a team may choose. */

export const teamApi = {
  /** `id` null: a new one. */
  save: (id: number | null, body: GroupInput) => read<{group: GroupDetail}>(siteFetch(`${BASE}/groups${id ? `/${id}` : ''}`, json(id ? 'PUT' : 'POST', body))),
  remove: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/groups/${id}`, json('DELETE'))),
  shareTemplate: (id: number, body: TemplateInput) => read<{template: TemplateDetail}>(siteFetch(`${BASE}/templates/${id}`, json('PUT', body))),
  removeTemplate: (id: number) => read<{ok: true}>(siteFetch(`${BASE}/templates/${id}`, json('DELETE'))),
};

export const groupsQuery = queryOptions({
  queryKey: ['groups', 'list'],
  queryFn: () => read<{items: GroupSummary[]}>(siteFetch(`${BASE}/groups`)),
  staleTime: 60_000,
});
export const groupQuery = (id: number) => queryOptions({queryKey: ['groups', 'one', id], queryFn: () => read<{group: GroupDetail}>(siteFetch(`${BASE}/groups/${id}`))});
export const groupPeopleQuery = queryOptions({queryKey: ['groups', 'people'], queryFn: () => read<{items: GroupPerson[]}>(siteFetch(`${BASE}/groups/people`)), staleTime: 60_000});
/** The teams the viewer is an admin of, with their people. */
export const myGroupsQuery = queryOptions({queryKey: ['groups', 'mine'], queryFn: () => read<MyGroups>(siteFetch(`${BASE}/groups/mine`)), staleTime: 60_000});

/** Services an admin makes once, and hosts have a copy of. */
export const templatesQuery = queryOptions({queryKey: ['templates', 'list'], queryFn: () => read<{items: TemplateSummary[]}>(siteFetch(`${BASE}/templates`))});
export const templateQuery = (id: number) => queryOptions({queryKey: ['templates', 'one', id], queryFn: () => read<{template: TemplateDetail}>(siteFetch(`${BASE}/templates/${id}`))});

/** The page of a team, for a link to share. */
export const teamUrl = (slug: string) => `${window.location.origin}/team/${encodeURIComponent(slug)}/`;

/**
 * Whom the viewer may choose as a host. `all`: they may pick any host (everybody with a role that takes bookings). Otherwise the people
 * of the teams they are an admin of; no team = nobody to choose, and `canPick` is false. `data.users` has the shape the
 * pickers read. The server checks every choice again.
 */
export function useHostChoices(all: boolean, enabled = true) {
  const me = useMe();
  const everyone = useQuery({...hostsQuery, enabled: enabled && all});
  const mine = useQuery({...myGroupsQuery, enabled: enabled && !all && Boolean(me.data)});
  if (all) return {canPick: true, teams: [] as MyGroups['items'], data: everyone.data as {users: {id: number; name: string; canHost?: boolean}[]} | undefined, error: everyone.error, isPending: everyone.isPending};
  const teams = mine.data?.items ?? [];
  const people = new Map(teams.flatMap(t => t.members).map((m): [number, {id: number; name: string; canHost?: boolean}] => [m.id, m]));
  return {canPick: teams.length > 0, teams, data: {users: [...people.values()].sort((a, b) => a.name.localeCompare(b.name))}, error: null, isPending: false};
}
