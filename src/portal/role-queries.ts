import {infiniteQueryOptions, queryOptions} from '@tanstack/react-query';

import {api, read} from './api';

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
