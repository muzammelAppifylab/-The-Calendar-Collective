import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {useState} from 'react';

import type {HostLeaving} from '../../lib/booking';
import type {AdminUser} from '../../lib/types';
import {api, read} from '../api';
import {extrasQuery, leavingQuery, rolesQuery, STAFF_FILTER, usersQuery} from '../queries';
import {formatWhen} from '../booking-shared';
import {allInvitesQuery, type OpenInviteRow} from '../role-queries';
import {ago, useMe, useSearchBox, when} from '../shared';
import {InviteUser} from './invite-user';
import {HostTags} from './host-tags';
import {Teams} from './teams';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  type Column,
  DataTable,
  Drawer,
  EmptyState,
  ErrorNote,
  LoadingBlock,
  LoadMore,
  Menu,
  type MenuItem,
  Notice,
  PageHeader,
  Person,
  SearchInput,
  StatusBadge,
  Tabs,
  useConfirm,
  useToast,
} from '../ui';

type StatusFilter = '' | 'active' | 'suspended';

type StatusTab = 'staff' | 'all' | 'active' | 'suspended' | 'invites' | 'teams';

/** The status filter as underline tabs over the table (Zapier's "Members · Invites"). */
const STATUS_TABS: {value: StatusTab; label: string}[] = [
  {value: 'staff', label: 'Staff'},
  {value: 'all', label: 'Everyone'},
  {value: 'active', label: 'Active'},
  {value: 'suspended', label: 'Suspended'},
  {value: 'invites', label: 'Invitations'},
  {value: 'teams', label: 'Teams'},
];

const dateOf = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'});

/** Before a host is suspended: the bookings and services that lose them. */
function Leaving({left}: {left: HostLeaving}) {
  const more = left.upcoming - left.next.length;
  return (
    <>
      {left.upcoming > 0 && (
        <span className="users-leaving">
          <strong>{left.upcoming >= 100 ? '100 or more' : left.upcoming} upcoming booking{left.upcoming === 1 ? '' : 's'} with them</strong>
          {left.next.map(b => (
            <span key={b.id}>{`${formatWhen(b.startsAt)}, ${b.name}, ${b.title}`}</span>
          ))}
          {more > 0 && <span>{`and ${more} more.`}</span>}
          {left.upcoming > left.requests && <span>{left.requests ? 'The booked ones stay booked.' : 'These stay booked.'} Next, you choose who takes them over.</span>}
          {left.requests > 0 && <span>{`${left.requests === left.upcoming ? (left.requests === 1 ? 'This is a request' : 'These are requests') : left.requests === 1 ? '1 is a request' : `${left.requests} are requests`} nobody answered yet: give the service another host, then answer.`}</span>}
        </span>
      )}
      {left.services.length > 0 && (
        <span className="users-leaving">
          <strong>{left.services.length === 1 ? 'This service stops' : 'These services stop'} taking bookings</strong>
          <span>{left.services.map(s => s.title).join(', ')}. Choose another host in Services to open {left.services.length === 1 ? 'it' : 'them'} again.</span>
        </span>
      )}
    </>
  );
}

/** Open invitations across roles: who was invited to what, when it lapses, and revoke. */
function Invitations({canChange, onInvite}: {canChange: boolean; onInvite?: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const invites = useQuery(allInvitesQuery);
  const revoke = useMutation({
    mutationFn: (id: number) => read(api['role-access'].invites[':id'].$delete({param: {id: String(id)}})),
    onSuccess: async () => {
      await queryClient.invalidateQueries({queryKey: ['roles']});
      toast.success('The invitation is revoked.');
    },
    onError: err => toast.danger(err instanceof Error ? err.message : 'Could not revoke the invitation.'),
  });
  const columns: Column<OpenInviteRow>[] = [
    {key: 'email', header: 'Invited', cell: row => <Person name={row.email} detail={`Sent ${dateOf(row.createdAt)}`} />},
    {key: 'role', header: 'Role', cell: row => <Badge tone="info">{row.role.name}</Badge>},
    {
      key: 'expires',
      header: 'Expires',
      width: 'shrink',
      cell: row => <span className="muted">{dateOf(row.expiresAt)}</span>,
    },
  ];
  if (canChange)
    columns.push({
      key: 'actions',
      header: 'Actions',
      actions: true,
      cell: row => (
        <Button
          variant="ghost"
          size="sm"
          pending={revoke.isPending && revoke.variables === row.id}
          pendingLabel="Revoking…"
          disabled={revoke.isPending}
          onClick={() => revoke.mutate(row.id)}
          aria-label={`Revoke the invitation for ${row.email}`}>
          Revoke
        </Button>
      ),
    });
  return (
    <Card flush>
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
            action={onInvite && <Button icon="user-plus" onClick={onInvite}>Invite someone</Button>}>
            Invite someone by email, give them a role, and they show here until they accept.
          </EmptyState>
        }
      />
    </Card>
  );
}

/**
 * `/users` (site:user:read): every account, newest first, keyset-paged.
 * Found by part of a name (the owner: by a whole address too). Actions need site:user:update; the server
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
  const [filter, setFilter] = useState<{find: string; status: StatusFilter; staff: boolean}>(STAFF_FILTER);
  const box = useSearchBox(filter.find, find => setFilter(current => ({...current, find})));
  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [inviting, setInviting] = useState(false);
  const [tab, setTab] = useState<StatusTab>('staff');
  // Inviting hands out a role: it needs both abilities, and the server checks again.
  const canInvite = Boolean(abilities?.updateUsers && abilities?.manageRoles);

  // Only the owner may look somebody up by their address; everyone else is told so instead of refused.
  const owner = Boolean(me.data?.viewer.platformOwner);
  const byAddress = filter.find.includes('@') && !owner;
  const users = useInfiniteQuery({...usersQuery(filter), enabled: !byAddress});
  // Role names for the badges; only people who may see roles can read them.
  const roles = useQuery({...rolesQuery, enabled: Boolean(abilities?.manageRoles)});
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
  const rows = byAddress ? [] : users.data?.pages.flatMap(page => page.users);

  const askEndSessions = async (user: AdminUser) => {
    const done = await confirm({
      title: `Sign ${user.name} out everywhere?`,
      body: 'Every device they use is signed out now; they can sign in again whenever they like.',
      confirmLabel: 'Sign out everywhere',
      pendingLabel: 'Ending…',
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
            body: 'They can sign in again with their usual details.',
            confirmLabel: 'Let them sign in',
            pendingLabel: 'Reactivating…',
            tone: 'primary',
            action: () => setUserStatus.mutateAsync({id: user.id, status: 'active'}),
          }
    );
    if (done && left?.upcoming) {
      const booked = left.upcoming > left.requests;
      toast.success(`${user.name} is suspended. ${booked ? 'Hand over or cancel their bookings here.' : 'Give the service another host, then answer the requests here.'}`);
      return void navigate({to: '/bookings', search: {needs: booked ? 'host' : 'answer'}});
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
          <Person name={user.name} detail={user.platformOwner ? 'Comes from the dashboard' : user.email} />
          {!user.emailVerified && <Badge tone="warning">Unconfirmed</Badge>}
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
                {roleNames.get(slug) ?? slug}
              </Badge>
            ))}
          </span>
        ) : (
          <span className="muted">None</span>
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
            title={when(user.lastLoginAt)}>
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
        if (user.platformOwner) return null;
        const self = user.id === viewerId;
        const items: MenuItem[] = [];
        if (abilities.manageRoles)
          items.push({
            label: 'Edit roles',
            icon: 'shield',
            onSelect: () => setEditing(user),
          });
        items.push({
          label: 'End sessions',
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
          items.push('separator');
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

  const filtered = Boolean(filter.find || filter.status || filter.staff);
  const extras = useQuery(extrasQuery).data?.on ?? [];

  return (
    <div className="app-page screen-users">
      <PageHeader
        title="People"
        description="Everyone with an account on this site, their roles and when they last signed in."
        actions={
          canInvite && tab !== 'teams' && (
            <Button icon="user-plus" onClick={() => setInviting(true)}>
              Invite someone
            </Button>
          )
        }
      />

      <Tabs
        label="Users by status"
        items={STATUS_TABS.filter(t => (t.value === 'invites' ? abilities?.manageRoles : t.value === 'teams' ? extras.includes('teams') && (abilities?.manageGroups || abilities?.manageHostProfiles || abilities?.seeSetup) : true))}
        value={tab}
        onChange={next => {
          setTab(next);
          if (next !== 'invites' && next !== 'teams')
            setFilter(current => ({...current, status: next === 'active' || next === 'suspended' ? next : '', staff: next === 'staff'}));
        }}>
        {tab === 'teams' ? (
          <>
            {(abilities?.manageGroups || abilities?.seeSetup) && <Teams />}
            {(abilities?.manageHostProfiles || abilities?.seeSetup) && <HostTags />}
          </>
        ) : tab === 'invites' ? (
          <div className="users-panel">
            <Invitations canChange={canInvite} onInvite={canInvite ? () => setInviting(true) : undefined} />
          </div>
        ) : (
        <div className="users-panel">
          <div className="toolbar admin-toolbar">
            <form className="users-search" role="search" onSubmit={box.onSubmit} noValidate>
              <SearchInput
                label={owner ? 'Search people by name, or a whole email address' : 'Search people by name'}
                placeholder={owner ? 'Name or whole email' : 'Name'}
                value={box.text}
                maxLength={254}
                autoComplete="off"
                onChange={event => box.setText(event.target.value)}
              />
            </form>
          </div>

          <Card flush>
            <DataTable
              caption="People"
              columns={columns}
              rows={rows}
              rowKey={user => user.id}
              loading={users.isPending && !byAddress}
              error={byAddress ? null : users.error}
              busyKey={busyId}
              empty={
                filtered ? (
                  <EmptyState
                    icon="search"
                    title={byAddress ? 'Search by name' : filter.find ? 'Nobody matches' : 'Nobody here'}
                    action={
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setTab('all');
                          setFilter({find: '', status: '', staff: false});
                        }}>
                        Show everyone
                      </Button>
                    }>
                    {byAddress
                      ? 'Only the site owner can look somebody up by their email address.'
                      : filter.find
                        ? 'Try another part of the name.'
                        : filter.status === 'suspended'
                        ? 'No account is suspended right now.'
                        : 'No account matches this status.'}
                  </EmptyState>
                ) : (
                  <EmptyState
                    icon="users"
                    title="Nobody yet"
                    action={
                      canInvite && (
                        <Button icon="user-plus" onClick={() => setInviting(true)}>
                          Invite someone
                        </Button>
                      )
                    }>
                    People show here once they sign up, or invite them with a role.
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
          checksBookings={Boolean(abilities?.manageBookings)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            toast.success(`Roles saved for ${editing.name}.`);
            setEditing(null);
            void refresh();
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
  checksBookings,
  onClose,
  onSaved,
}: {
  user: AdminUser;
  self: boolean;
  /** Whoever edits may see everyone's bookings: told what is left when somebody stops being a host. */
  checksBookings: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const roles = useQuery(rolesQuery);
  const [picked, setPicked] = useState<string[]>(user.roles);
  const save = useMutation({
    mutationFn: () =>
      read<{user: AdminUser}>(
        api.admin.users[':id'].roles.$put({
          param: {id: String(user.id)},
          json: {roles: picked},
        })
      ),
    onSuccess: onSaved,
  });
  const changed = picked.slice().sort().join() !== user.roles.slice().sort().join();
  const hosts = (slugs: string[]) => Boolean(roles.data?.roles.some(r => slugs.includes(r.slug) && r.permissions.some(p => p === 'site:booking:manage_own' || p === 'site:booking:manage')));
  const stops = checksBookings && hosts(user.roles) && !hosts(picked);
  const left = useQuery({...leavingQuery(user.id), enabled: stops}).data;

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
        if (changed) save.mutate();
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button
            type="submit"
            pending={save.isPending}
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
            <legend>Roles</legend>
            {/* The owner comes from the dashboard where the site is managed: nobody can give that role here. */}
            {roles.data?.roles.filter(role => role.slug !== 'owner').map(role => (
              <Checkbox
                key={role.slug}
                label={role.name}
                description={role.description ?? undefined}
                checked={picked.includes(role.slug)}
                disabled={save.isPending}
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
        {stops && left && (left.upcoming > 0 || left.services.length > 0) && (
          <Notice tone="warning" title={`${user.name} will no longer see their bookings`}>
            {[
              left.upcoming > 0 && `${left.upcoming >= 100 ? '100 or more' : left.upcoming} upcoming booking${left.upcoming === 1 ? ' stays' : 's stay'} with them: hand ${left.upcoming === 1 ? 'it' : 'them'} over in Bookings.`,
              left.services.length > 0 && `Clients can still book ${left.services.map(s => s.title).join(', ')} with them: choose another host in Services.`,
            ].filter(Boolean).join(' ')}
          </Notice>
        )}
        {save.error && <ErrorNote error={save.error} />}
      </div>
    </Drawer>
  );
}
