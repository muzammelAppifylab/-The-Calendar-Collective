import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {useState} from 'react';

import {mayHost} from '../../lib/groups';
import {rules} from '../../lib/rules';
import type {RoleRow} from '../../lib/types';
import {api, ApiError, read} from '../api';
import {leavingQuery, usersQuery} from '../queries';
import {inviteDate, type RoleInviteRow, roleInvitesQuery, roleMembersQuery, type RoleMember} from '../role-queries';
import {useMe, when} from '../shared';
import {InviteLink} from './invite-user';
import {Leaving} from './leaving';
import {
  Button,
  Drawer,
  ErrorNote,
  Field,
  LoadingBlock,
  Person,
  Select,
  StatusBadge,
  useConfirm,
  useForm,
  useToast,
} from '../ui';

const EMAIL_RULES = {email: [rules.required('Enter an email address.'), rules.email(), rules.maxLength(254)]};

/**
 * One role's people: who has it (add / remove), and invitations (create, copy the one-time link,
 * revoke). Changing people needs `site:user:update` (`canChange`); every route checks again.
 */
export function RolePeople({role, canChange, onClose}: {role: RoleRow; canChange: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const navigate = useNavigate();
  const manageBookings = Boolean(useMe().data?.abilities.manageBookings);
  const members = useInfiniteQuery(roleMembersQuery(role.slug));
  const invites = useQuery(roleInvitesQuery(role.slug));
  const [removing, setRemoving] = useState<number | null>(null);
  const [revoking, setRevoking] = useState<number | null>(null);

  const refresh = () => queryClient.invalidateQueries({queryKey: ['roles']});
  // Every account has it from the start: nobody is invited to it.
  const everyone = role.slug === 'member';
  const people = members.data?.pages.flatMap(page => page.members) ?? [];

  const remove = async (person: RoleMember) => {
    // The last role that lets them host: the same question as before somebody is suspended.
    const asks = mayHost(role.permissions) && !person.suspended && manageBookings;
    setRemoving(person.id);
    const left = asks ? await queryClient.fetchQuery(leavingQuery(person.id, role.slug)).catch(() => null) : null;
    setRemoving(null);
    const done = await confirm({
      title: `Remove ${person.self ? 'yourself' : person.name} from “${role.name}”?`,
      body: (
        <>
          {person.self
            ? 'You lose what this role allows at once, and somebody else has to give it back to you.'
            : 'They lose what this role allows at once. You can add them again later.'}
          {left && <Leaving left={left} />}
          {asks && !left && ' Their upcoming bookings could not be checked: look at Bookings first.'}
        </>
      ),
      confirmLabel: 'Remove',
      pendingLabel: 'Removing…',
      action: async () => {
        setRemoving(person.id);
        try {
          await read(api['role-access'][':slug'].members[':userId'].$delete({param: {slug: role.slug, userId: String(person.id)}}));
          await Promise.all([refresh(), queryClient.invalidateQueries({queryKey: ['users']}), ...(person.self ? [queryClient.invalidateQueries({queryKey: ['me']})] : [])]);
        } finally {
          setRemoving(null);
        }
      },
    });
    if (done && left?.upcoming && !person.self) {
      toast.success(`${person.name} no longer hosts. Hand over or cancel their bookings here.`);
      return void navigate({to: '/bookings', search: {needs: 'host'}});
    }
    if (done) toast.success(person.self ? `You no longer have the “${role.name}” role.` : `${person.name} no longer has the “${role.name}” role.`);
  };

  const revoke = async ({id, email, createdAt}: RoleInviteRow) => {
    const done = await confirm({
      title: `Revoke the invitation for ${email}?`,
      body: `The link made ${when(createdAt)} stops working. You can invite them again.`,
      confirmLabel: 'Revoke invitation',
      pendingLabel: 'Revoking…',
      action: async () => {
        setRevoking(id);
        try {
          await read(api['role-access'].invites[':id'].$delete({param: {id: String(id)}}));
          await refresh();
        } finally {
          setRevoking(null);
        }
      },
    });
    if (done) toast.success('The invitation is revoked.');
  };

  return (
    <Drawer
      open
      onClose={onClose}
      startInField
      title={`People with the ${role.name} role`}
      description={everyone ? 'Everybody with an account has this role from the start.' : undefined}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
      }>
      <div className="form-stack role-people">
        <section aria-labelledby="rp-members">
          <h3 id="rp-members" className="role-people-heading">
            Who has it
          </h3>
          {members.error ? (
            <ErrorNote error={members.error} />
          ) : members.isPending ? (
            <LoadingBlock rows={3} />
          ) : people.length === 0 ? (
            <p className="muted">Nobody yet.</p>
          ) : (
            <ul className="role-people-list">
              {people.map(person => (
                <li key={person.id} aria-busy={removing === person.id || undefined}>
                  <Person
                    name={person.name}
                    detail={person.self ? `You · since ${inviteDate(person.since)}` : `Since ${inviteDate(person.since)}`}
                  />
                  {person.suspended && <StatusBadge tone="danger">Suspended</StatusBadge>}
                  {canChange && !person.platformOwner && (
                    <Button
                      variant="ghost"
                      size="sm"
                      pending={removing === person.id}
                      pendingLabel="Removing…"
                      disabled={removing !== null}
                      onClick={() => void remove(person)}
                      aria-label={`Remove ${person.name} from the ${role.name} role`}>
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {members.hasNextPage && (
            <Button
              variant="secondary"
              size="sm"
              pending={members.isFetchingNextPage}
              pendingLabel="Loading…"
              onClick={() => void members.fetchNextPage()}>
              Load more
            </Button>
          )}
        </section>

        {canChange && <AddPerson role={role} memberIds={new Set(people.map(p => p.id))} />}
        {canChange && !everyone && <InviteForm role={role} onCreated={refresh} />}

        {invites.error ? (
          <ErrorNote error={invites.error} />
        ) : invites.data?.invites.length ? (
          <section aria-labelledby="rp-invites">
            <h3 id="rp-invites" className="role-people-heading">
              Open invitations
            </h3>
            <ul className="role-people-list">
              {invites.data.invites.map(invite => (
                <li key={invite.id} aria-busy={revoking === invite.id || undefined}>
                  <Person name={invite.email} detail={`Made ${when(invite.createdAt)} · works until ${when(invite.expiresAt)}`} />
                  {canChange && (
                    <Button
                      variant="ghost"
                      size="sm"
                      pending={revoking === invite.id}
                      pendingLabel="Revoking…"
                      disabled={revoking !== null}
                      aria-label={`Revoke the invitation for ${invite.email}, made ${when(invite.createdAt)}`}
                      onClick={() => void revoke(invite)}>
                      Revoke
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Drawer>
  );
}

/** Invite by email: the server answers with a one-time link, shown once to copy and send. */
function InviteForm({role, onCreated}: {role: RoleRow; onCreated: () => unknown}) {
  const form = useForm({email: ''}, EMAIL_RULES, {email: 'rp-email'});
  const [link, setLink] = useState<{url: string; to: string} | null>(null);
  const create = useMutation({
    mutationFn: (values: {email: string}) =>
      read<{invite: {email: string}; path: string}>(
        api['role-access'][':slug'].invites.$post({param: {slug: role.slug}, json: {email: values.email.trim()}})
      ),
    onSuccess: async data => {
      setLink({url: `${window.location.origin}${data.path}`, to: data.invite.email});
      form.reset();
      await onCreated();
    },
    onError: err => err instanceof ApiError && form.setServerErrors(err.fields),
  });
  const fieldFailed = create.error instanceof ApiError && Object.keys(create.error.fields).length > 0;

  return (
    <section aria-labelledby="rp-invite">
      <h3 id="rp-invite" className="role-people-heading">
        Invite by email
      </h3>
      <form noValidate onSubmit={form.submit(values => create.mutate(values))} className="role-people-invite">
        <Field
          id="rp-email"
          label="Email address"
          error={form.error('email')}
          hint="They sign up or sign in with this address to accept.">
          <input {...form.field('email')} type="email" autoComplete="off" maxLength={254} placeholder="maya@example.com" />
        </Field>
        <Button type="submit" icon="user-plus" pending={create.isPending} pendingLabel="Creating…">
          Create invite link
        </Button>
      </form>
      {create.error && !fieldFailed && <ErrorNote error={create.error} />}
      {link && <InviteLink key={link.url} title={`Invitation for ${link.to}`} url={link.url} />}
    </section>
  );
}

/** Give the role to an existing account, picked from the users list (the server masks emails). */
function AddPerson({role, memberIds}: {role: RoleRow; memberIds: Set<number>}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const viewerId = useMe().data?.viewer.id;
  const users = useInfiniteQuery(usersQuery({email: '', status: 'active'}));
  const [picked, setPicked] = useState('');
  const candidates = (users.data?.pages.flatMap(page => page.users) ?? []).filter(
    // Nobody gives themselves a role.
    u => u.id !== viewerId && !memberIds.has(u.id) && !u.platformOwner && !u.roles.includes(role.slug)
  );
  const add = useMutation({
    mutationFn: (userId: number) => read(api['role-access'][':slug'].members.$post({param: {slug: role.slug}, json: {userId}})),
    onSuccess: async () => {
      setPicked('');
      await Promise.all([
        queryClient.invalidateQueries({queryKey: ['roles']}),
        queryClient.invalidateQueries({queryKey: ['users']}),
      ]);
      toast.success('Added to the role.');
    },
  });

  return (
    <section aria-labelledby="rp-add">
      <h3 id="rp-add" className="role-people-heading">
        Add someone with an account
      </h3>
      {users.isLoadingError ? (
        <ErrorNote error={users.error} />
      ) : (
        <div className="role-people-invite">
          <Field id="rp-person" label="Person">
            <Select
              id="rp-person"
              value={picked}
              disabled={users.isPending || add.isPending}
              onChange={e => setPicked(e.target.value)}
              options={[
                {value: '', label: users.isPending ? 'Loading…' : candidates.length ? 'Choose a person' : users.hasNextPage ? 'Nobody here yet: show more people' : 'Everyone else has it already'},
                ...candidates.map(u => ({value: String(u.id), label: u.email ? `${u.name} (${u.email})` : u.name})),
              ]}
            />
          </Field>
          <Button icon="plus" disabled={!picked} pending={add.isPending} pendingLabel="Adding…" onClick={() => add.mutate(Number(picked))}>
            Add to role
          </Button>
        </div>
      )}
      {users.hasNextPage && (
        <Button variant="link" pending={users.isFetchingNextPage} pendingLabel="Loading…" onClick={() => void users.fetchNextPage()}>
          Show more people
        </Button>
      )}
      {add.error && <ErrorNote error={add.error} />}
    </section>
  );
}
