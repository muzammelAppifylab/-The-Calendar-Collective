import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {useState} from 'react';

import {mayHost} from '../../lib/groups';
import type {AdminUser} from '../../lib/types';
import {api, read} from '../api';
import {leavingQuery, rolesQuery, usersQuery} from '../queries';
import {formatWhen} from '../booking-shared';
import {allInvitesQuery, inviteDate, type OpenInviteRow, roleText, useMayGive} from '../role-queries';
import {ago, useMe} from '../shared';
import {InviteUser} from './invite-user';
import {HostTags} from './host-tags';
import {Leaving, leavesSomething} from './leaving';
import {Teams} from './teams';
import {
  Badge,
  Blank,
  Button,
  Card,
  Checkbox,
  type Column,
  DataTable,
  Drawer,
  EmptyState,
  ErrorNote,
  FilterSelect,
  LoadingBlock,
  LoadMore,
  Menu,
  type MenuItem,
  PageHeader,
  Person,
  SearchBox,
  StatusBadge,
  Tabs,
  Toolbar,
  useConfirm,
  useToast,
} from '../ui';

type StatusFilter = '' | 'active' | 'suspended';

type UsersTab = 'users' | 'invites' | 'teams';

const STATUSES = [
  {value: '', label: 'Everyone'},
  {value: 'active', label: 'Active'},
  {value: 'suspended', label: 'Suspended'},
];

/** Open invitations across roles: who was invited to what, until when, and revoke. */
function Invitations({canChange, onInvite}: {canChange: boolean; onInvite?: () => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const mayGive = useMayGive();
  const roles = useQuery(rolesQuery);
  const invites = useQuery(allInvitesQuery);
  const revoke = useMutation({
    mutationFn: (id: number) => read(api['role-access'].invites[':id'].$delete({param: {id: String(id)}})),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['roles']}),
  });
  const askRevoke = async (row: OpenInviteRow) => {
    const done = await confirm({
      title: `Revoke the invitation for ${row.email}?`,
      body: 'The link you sent stops working. You can invite them again.',
      confirmLabel: 'Revoke invitation',
      pendingLabel: 'Revoking…',
      action: () => revoke.mutateAsync(row.id),
    });
    if (done) toast.success('The invitation is revoked.');
  };
  const canRevoke = (row: OpenInviteRow) => mayGive(roles.data?.roles.find(role => role.slug === row.role.slug)?.permissions ?? []);
  const columns: Column<OpenInviteRow>[] = [
    {key: 'email', header: 'Invited', cell: row => <Person name={row.email} detail={`Sent ${inviteDate(row.createdAt)}`} />},
    {key: 'role', header: 'Role', cell: row => <Badge tone="info">{row.role.name}</Badge>},
    {
      key: 'expires',
      header: 'Expires',
      width: 'shrink',
      cell: row => <span className="muted">{inviteDate(row.expiresAt)}</span>,
    },
  ];
  if (canChange)
    columns.push({
      key: 'actions',
      header: 'Actions',
      actions: true,
      cell: row =>
        canRevoke(row) && (
          <Menu
            label={`Actions for the invitation for ${row.email}`}
            items={[{label: 'Revoke', icon: 'ban', danger: true, onSelect: () => void askRevoke(row)}]}
            disabled={revoke.isPending && revoke.variables === row.id}
          />
        ),
    });
  return (
    <Card
      flush
      footer={
        canChange && Boolean(invites.data?.invites.length) && <p className="muted users-note">Lost a link? Invite the same address again: the new link replaces the old one.</p>
      }>
      <DataTable
        caption="Open invitations"
        columns={columns}
        rows={invites.data?.invites}
        rowKey={row => row.id}
        loading={invites.isPending}
        error={invites.error}
        empty={
          <EmptyState
            icon="user-plus"
            title="No open invitations"
            action={onInvite && <Button icon="user-plus" onClick={onInvite}>Invite user</Button>}>
            Invite someone by email, give them a role, and they show here until they accept.
          </EmptyState>
        }
      />
    </Card>
  );
}

/**
 * `/users` (site:user:read): every account, newest first, keyset-paged.
 * The owner can find one by its exact email (the server refuses it to anybody else). Actions need site:user:update; the server
 * refuses anything that would act on someone with more access than you.
 */
export function Users() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const viewerId = me.data?.viewer.id;
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<{email: string; status: StatusFilter}>({
    email: '',
    status: '',
  });
  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [inviting, setInviting] = useState(false);
  const asked: UsersTab = useSearch({from: '/users'}).tab ?? 'users';
  const setTab = (next: UsersTab) => void navigate({to: '/users', search: next === 'users' ? {} : {tab: next}, replace: true});
  // Inviting hands out a role: it needs both abilities, and the server checks again.
  const canInvite = Boolean(abilities?.updateUsers && abilities?.manageRoles);

  const users = useInfiniteQuery(usersQuery(filter));
  // Role names for the badges; only people who may see roles can read them.
  const roles = useQuery({...rolesQuery, enabled: Boolean(abilities?.manageRoles)});
  const mayGive = useMayGive();
  /** Everything somebody's roles allow: whoever has more than the viewer isn't theirs to change. */
  const allowsOf = (user: AdminUser) => (roles.data?.roles ?? []).filter(role => user.roles.includes(role.slug)).flatMap(role => role.permissions);
  const roleNames = new Map(roles.data?.roles.map(role => [role.slug, role.name]));
  const refresh = () => queryClient.invalidateQueries({queryKey: ['users']});

  const setUserStatus = useMutation({
    mutationFn: ({id, status}: {id: number; status: 'active' | 'suspended'}) =>
      read(api.admin.users[':id'].$patch({param: {id: String(id)}, json: {status}})),
    onSuccess: refresh,
  });
  const endSessions = useMutation({
    mutationFn: (id: number) =>
      read(api.admin.users[':id'].sessions.revoke.$post({param: {id: String(id)}})),
  });
  // Lost phone and recovery codes: the user sets two-step sign-in up again on their next sign-in.
  const disableTwoFactor = useMutation({
    mutationFn: (id: number) =>
      read(api.admin.users[':id']['two-factor'].disable.$post({param: {id: String(id)}})),
    onSuccess: refresh,
  });
  const busyId =
    (setUserStatus.isPending && setUserStatus.variables?.id) ||
    (endSessions.isPending && endSessions.variables) ||
    (disableTwoFactor.isPending && disableTwoFactor.variables) ||
    null;
  const rows = users.data?.pages.flatMap(page => page.users);

  const askEndSessions = async (user: AdminUser) => {
    const done = await confirm({
      title: `Sign ${user.name} out everywhere?`,
      body: 'Every device they use is signed out now. They can sign in again.',
      confirmLabel: 'Sign out everywhere',
      pendingLabel: 'Signing out…',
      tone: 'primary',
      action: () => endSessions.mutateAsync(user.id),
    });
    if (done) toast.success(`${user.name} is signed out everywhere.`);
  };

  const askDisableTwoFactor = async (user: AdminUser) => {
    const done = await confirm({
      title: `Turn off two-step sign-in for ${user.name}?`,
      body: 'For someone who lost their phone and recovery codes: they sign in with a password or an emailed code, then set it up again.',
      confirmLabel: 'Turn off two-step sign-in',
      pendingLabel: 'Turning off…',
      tone: 'danger',
      action: () => disableTwoFactor.mutateAsync(user.id),
    });
    if (done) toast.success(`Two-step sign-in is off for ${user.name}.`);
  };

  const askStatus = async (user: AdminUser) => {
    const suspend = user.status === 'active';
    // What they leave behind, for people who can do something about it. Not known: the dialog says so.
    const asks = suspend && Boolean(abilities?.manageBookings);
    const left = asks ? await queryClient.fetchQuery(leavingQuery(user.id)).catch(() => null) : null;
    const done = await confirm(
      suspend
        ? {
            title: `Suspend ${user.name}?`,
            body: (
              <>
                They are signed out at once and cannot sign in until you reactivate them.
                {left && <Leaving left={left} />}
                {asks && !left && ' Their upcoming bookings could not be checked: look at Bookings first.'}
              </>
            ),
            confirmLabel: 'Suspend and sign out',
            pendingLabel: 'Suspending…',
            tone: 'danger',
            action: () => setUserStatus.mutateAsync({id: user.id, status: 'suspended'}),
          }
        : {
            title: `Reactivate ${user.name}?`,
            body: 'They can sign in again as before, and their services can take bookings again.',
            confirmLabel: 'Reactivate',
            pendingLabel: 'Reactivating…',
            tone: 'primary',
            action: () => setUserStatus.mutateAsync({id: user.id, status: 'active'}),
          }
    );
    if (done && left?.upcoming) {
      toast.success(`${user.name} is suspended. Hand over or cancel their bookings here.`);
      return void navigate({to: '/bookings', search: {needs: 'host'}});
    }
    if (done)
      toast.success(
        suspend ? `${user.name} is suspended.` : `${user.name} can sign in again.`
      );
  };

  const columns: Column<AdminUser>[] = [
    {
      key: 'person',
      header: 'Name',
      cell: user => (
        <span className="users-person">
          <Person name={user.name} detail={user.platformOwner ? 'The site’s owner' : user.id === viewerId ? `${user.email} · You` : user.email} />
          {!user.emailVerified && <Badge tone="warning">Email not confirmed</Badge>}
        </span>
      ),
    },
    {
      key: 'roles',
      header: 'Roles',
      cell: user =>
        user.roles.length ? (
          <span className="badges">
            {user.roles.map(slug => (
              <Badge key={slug} tone={slug === 'owner' ? 'brand' : 'info'}>
                {roleNames.get(slug) ?? (roles.isLoading ? '…' : slug)}
              </Badge>
            ))}
          </span>
        ) : (
          <Blank />
        ),
    },
    {
      key: 'status',
      header: 'Status',
      width: 'shrink',
      cell: user =>
        user.status === 'suspended' ? (
          <StatusBadge tone="danger">Suspended</StatusBadge>
        ) : (
          <StatusBadge tone="success">Active</StatusBadge>
        ),
    },
    {
      key: 'last',
      header: 'Last sign-in',
      width: 'shrink',
      cell: user =>
        user.lastLoginAt ? (
          <time
            className="muted"
            dateTime={user.lastLoginAt}
            title={formatWhen(user.lastLoginAt)}>
            {ago(user.lastLoginAt)}
          </time>
        ) : (
          <span className="muted">Never</span>
        ),
    },
  ];

  if (abilities?.updateUsers) {
    columns.push({
      key: 'actions',
      header: 'Actions',
      actions: true,
      cell: user => {
        const self = user.id === viewerId;
        if (user.platformOwner || (!self && !mayGive(allowsOf(user)))) return null;
        const items: MenuItem[] = [];
        if (abilities.manageRoles)
          items.push({
            label: 'Edit roles',
            icon: 'shield',
            onSelect: () => setEditing(user),
          });
        // Your own devices are in Your account; somebody suspended is signed out already.
        if (!self && user.status === 'active')
          items.push({
            label: 'Sign out everywhere',
            icon: 'log-out',
            onSelect: () => void askEndSessions(user),
          });
        if (user.twoFactor && !self)
          items.push({
            label: 'Turn off two-step sign-in',
            icon: 'lock',
            onSelect: () => void askDisableTwoFactor(user),
          });
        if (!self) {
          if (items.length) items.push('separator');
          items.push(
            user.status === 'active'
              ? {
                  label: 'Suspend',
                  icon: 'ban',
                  danger: true,
                  onSelect: () => void askStatus(user),
                }
              : {
                  label: 'Reactivate',
                  icon: 'refresh',
                  onSelect: () => void askStatus(user),
                }
          );
        }
        if (!items.length) return null;
        return (
          <Menu
            label={`Actions for ${user.name}`}
            items={items}
            disabled={busyId === user.id}
          />
        );
      },
    });
  }

  const filtered = Boolean(filter.email || filter.status);
  const isOwner = Boolean(me.data?.roles.includes('owner'));
  const seesTeams = Boolean(abilities?.manageGroups || abilities?.seeSetup);
  const seesTags = Boolean(abilities?.manageHostProfiles || abilities?.seeSetup);
  const tabs: {value: UsersTab; label: string}[] = [{value: 'users', label: 'Users'}];
  if (abilities?.manageRoles) tabs.push({value: 'invites', label: 'Invitations'});
  if (seesTeams || seesTags) tabs.push({value: 'teams', label: seesTeams ? 'Teams' : 'Skills and languages'});
  // A tab this person doesn't have: the first one.
  const tab = tabs.some(item => item.value === asked) ? asked : 'users';

  return (
    <div className="app-page screen-users">
      <PageHeader
        title="Users"
        description="Everyone with an account here, and what they may do."
        actions={
          canInvite &&
          tab !== 'teams' && (
            <Button icon="user-plus" onClick={() => setInviting(true)}>
              Invite user
            </Button>
          )
        }
      />

      <Tabs label="People" items={tabs} value={tab} onChange={setTab}>
        {tab === 'teams' ? (
          <div className="users-panel">
            {seesTeams && <Teams />}
            {seesTags && <HostTags />}
          </div>
        ) : tab === 'invites' ? (
          <div className="users-panel">
            <Invitations canChange={canInvite} onInvite={canInvite ? () => setInviting(true) : undefined} />
          </div>
        ) : (
        <div className="users-panel">
          <Toolbar filtered={filtered} onClear={() => setFilter({email: '', status: ''})}>
            {isOwner && (
              <SearchBox
                manual
                label="Find a user by their full email address. Press Enter to search."
                placeholder="Full email, then Enter"
                value={filter.email}
                maxLength={254}
                onSearch={email => setFilter(current => ({...current, email}))}
              />
            )}
            <FilterSelect
              label="Status"
              icon="users"
              value={filter.status}
              options={STATUSES}
              onChange={status => setFilter(current => ({...current, status: status as StatusFilter}))}
            />
          </Toolbar>

          <Card flush>
            <DataTable
              caption="Users"
              columns={columns}
              rows={rows}
              rowKey={user => user.id}
              loading={users.isPending}
              error={users.error}
              busyKey={busyId}
              empty={
                filtered ? (
                  <EmptyState
                    icon="search"
                    title={filter.email ? 'No user has that email' : 'Nobody here'}
                    action={
                      <Button
                        variant="secondary"
                        onClick={() => setFilter({email: '', status: ''})}>
                        Show everyone
                      </Button>
                    }>
                    {filter.email
                      ? `Check the spelling: the search needs the whole address.${filter.status ? ' It also looks at the chosen status only.' : ''}`
                      : filter.status === 'suspended'
                        ? 'No account is suspended right now.'
                        : 'No account matches this status.'}
                  </EmptyState>
                ) : (
                  <EmptyState
                    icon="users"
                    title="No users yet"
                    action={
                      canInvite && (
                        <Button icon="user-plus" onClick={() => setInviting(true)}>
                          Invite user
                        </Button>
                      )
                    }>
                    People show here once they sign up. To give somebody a role, invite them.
                  </EmptyState>
                )
              }
            />
          </Card>
          {users.error && rows?.length ? <ErrorNote error={users.error} /> : null}
          <LoadMore query={users} />
        </div>
        )}
      </Tabs>

      {inviting && <InviteUser onClose={() => setInviting(false)} />}

      {editing && (
        <RoleEditor
          key={editing.id}
          user={editing}
          self={editing.id === viewerId}
          onClose={() => setEditing(null)}
          onSaved={toHandOver => {
            toast.success(toHandOver ? `Roles saved for ${editing.name}. Hand over or cancel their bookings here.` : `Roles saved for ${editing.name}.`);
            setEditing(null);
            void refresh();
            void queryClient.invalidateQueries({queryKey: ['roles']});
            if (toHandOver) void navigate({to: '/bookings', search: {needs: 'host'}});
            if (editing.id === viewerId)
              void queryClient.invalidateQueries({queryKey: ['me']});
          }}
        />
      )}
    </div>
  );
}

/** Pick a user's roles in a drawer. The server refuses roles you could not grant yourself. */
function RoleEditor({
  user,
  self,
  onClose,
  onSaved,
}: {
  user: AdminUser;
  self: boolean;
  onClose: () => void;
  /** `toHandOver`: they can't host any more, and still have bookings. */
  onSaved: (toHandOver: boolean) => void;
}) {
  const roles = useQuery(rolesQuery);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const manageBookings = Boolean(useMe().data?.abilities.manageBookings);
  const [checking, setChecking] = useState(false);
  const mayGive = useMayGive();
  // The owner's role comes from "View as admin" alone, so it is no choice here.
  const choices = (roles.data?.roles ?? []).filter(role => role.slug !== 'owner');
  const [picked, setPicked] = useState<string[]>(user.roles);
  const save = useMutation({
    mutationFn: () =>
      read<{user: AdminUser}>(
        api.admin.users[':id'].roles.$put({
          param: {id: String(user.id)},
          json: {roles: picked},
        })
      ),
  });
  const saveNow = () => save.mutate(undefined, {onSuccess: () => onSaved(false)});
  const hostsWith = (slugs: readonly string[]) => mayHost((roles.data?.roles ?? []).filter(role => slugs.includes(role.slug)).flatMap(role => role.permissions));
  /** The last role that lets them host goes: the same question as before somebody is suspended. */
  const submit = async () => {
    if (user.status !== 'active' || !hostsWith(user.roles) || hostsWith(picked)) return saveNow();
    setChecking(true);
    const left = manageBookings ? await queryClient.fetchQuery(leavingQuery(user.id)).catch(() => null) : null;
    setChecking(false);
    if (left && !leavesSomething(left)) return saveNow();
    const done = await confirm({
      title: self ? 'Stop hosting here?' : `${user.name} can’t host any more?`,
      body: (
        <>
          Without this role {self ? 'you' : 'they'} can’t see bookings, and nobody can book {self ? 'you' : 'them'}.
          {left ? <Leaving left={left} /> : ' Their upcoming bookings could not be checked: look at Bookings first.'}
        </>
      ),
      confirmLabel: 'Save roles',
      pendingLabel: 'Saving…',
      tone: 'danger',
      action: () => save.mutateAsync(),
    });
    if (done) onSaved(!self && Boolean(left?.upcoming));
  };
  const changed = picked.slice().sort().join() !== user.roles.slice().sort().join();

  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      title={`Roles for ${user.name}`}
      description={
        self
          ? 'These are your own roles. Removing one takes its access away from you.'
          : user.email
      }
      onSubmit={event => {
        event.preventDefault();
        if (changed && !checking) void submit();
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button
            type="submit"
            pending={save.isPending || checking}
            pendingLabel="Saving…"
            disabled={!changed || roles.isPending}>
            Save roles
          </Button>
        </>
      }>
      <div className="form-stack">
        {roles.error && <ErrorNote error={roles.error} />}
        {roles.isPending ? (
          <LoadingBlock rows={3} />
        ) : (
          <fieldset className="checkbox-group">
            <legend className="visually-hidden">Roles</legend>
            {choices.map(role => (
              <Checkbox
                key={role.slug}
                label={role.name}
                description={mayGive(role.permissions) ? roleText(role) || undefined : 'It allows more than you may do yourself, so you can’t give or remove it.'}
                checked={picked.includes(role.slug)}
                disabled={save.isPending || !mayGive(role.permissions)}
                onChange={checked =>
                  setPicked(current =>
                    checked
                      ? [...current, role.slug]
                      : current.filter(slug => slug !== role.slug)
                  )
                }
              />
            ))}
          </fieldset>
        )}
        {save.error && <ErrorNote error={save.error} />}
      </div>
    </Drawer>
  );
}
