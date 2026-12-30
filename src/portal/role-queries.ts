import {infiniteQueryOptions, queryOptions, useQuery} from '@tanstack/react-query';

import type {RoleRow} from '../lib/types';
import {canDelegate, SYSTEM_ROLES} from '../platform/auth/codenames';
import {api, read} from './api';
import {rolesQuery} from './queries';
import {useMe} from './shared';

/** What the built-in roles were first described as, and what is true here. An owner's own words are never replaced. */
const FIRST_WORDS: Record<string, [seeded: string, ours: string]> = {
  owner: ['Full control of the site. Cannot be edited.', 'Can do everything. This role can’t be changed.'],
  admin: ['Manages users, jobs and reads the activity log.', 'Helps the owner run the site.'],
  member: ['A signed-in user. Every new account gets this role.', 'Everybody with an account has this role. They see their own bookings and account.'],
};
export const roleText = (role: Pick<RoleRow, 'slug' | 'description'>): string => {
  const words = FIRST_WORDS[role.slug];
  return words && role.description === words[0] ? words[1] : (role.description ?? '');
};

/**
 * May the viewer give, take or change what allows `codenames`? The server's own rule (nobody hands out more than they
 * have), so a choice it would refuse isn't offered. While the viewer's roles aren't known: yes, and the server says no.
 */
export function useMayGive(): (codenames: readonly string[]) => boolean {
  const me = useMe().data;
  const roles = useQuery({...rolesQuery, enabled: Boolean(me?.abilities.manageRoles)}).data?.roles;
  if (!me || !roles) return () => true;
  const held = new Set(roles.filter(role => me.roles.includes(role.slug)).flatMap(role => role.permissions));
  return codenames => me.roles.includes(SYSTEM_ROLES.OWNER) || canDelegate(held, codenames);
}

export const inviteDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'});

/** Who has a role (names only), newest id first: the Roles screen's "People" drawer. */
export type RoleMember = {id: number; name: string; suspended: boolean; platformOwner: boolean; self: boolean; since: string};
export const roleMembersQuery = (slug: string) =>
  infiniteQueryOptions({
    queryKey: ['roles', slug, 'members'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({pageParam}) =>
      read<{members: RoleMember[]; nextBefore: number | null}>(
        api['role-access'][':slug'].members.$get({param: {slug}, query: {before: pageParam ?? ''}})
      ),
    getNextPageParam: last => (last.nextBefore ? String(last.nextBefore) : undefined),
  });

/** Every open invitation across roles (the Users screen's Invitations tab). */
export type OpenInviteRow = RoleInviteRow & {role: {slug: string; name: string}};
export const allInvitesQuery = queryOptions({
  queryKey: ['roles', 'invites'],
  queryFn: () => read<{invites: OpenInviteRow[]}>(api['role-access'].invites.$get()),
});

/** Open invitations to a role (the address is masked). */
export type RoleInviteRow = {id: number; email: string; expiresAt: string; createdAt: string};
export const roleInvitesQuery = (slug: string) =>
  queryOptions({
    queryKey: ['roles', slug, 'invites'],
    queryFn: () => read<{invites: RoleInviteRow[]}>(api['role-access'][':slug'].invites.$get({param: {slug}})),
  });
