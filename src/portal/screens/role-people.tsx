import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {rules} from '../../lib/rules';
import type {RoleRow} from '../../lib/types';
import {api, ApiError, read} from '../api';
import {usersQuery} from '../queries';
import {roleInvitesQuery, roleMembersQuery, type RoleMember} from '../role-queries';
import {inviteEmail} from './invite-user';
import {
  Button,
  buttonClass,
  Card,
  CloseButton,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  LoadingBlock,
  Notice,
  Person,
  Select,
  StatusBadge,
  useConfirm,
  useForm,
  useToast,
  useUnsaved,
} from '../ui';

const EMAIL_RULES = {email: [rules.required('Enter an email address.'), rules.maxLength(254)]};
const dateOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric'});

/**
 * One role's people: who has it (add / remove), and invitations (create, copy the one-time link,
 * revoke). Changing people needs `site:user:update` (`canChange`); every route checks again.
 */
export function RolePeople({role, canChange, onClose}: {role: RoleRow; canChange: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const members = useInfiniteQuery(roleMembersQuery(role.slug));
  const invites = useQuery(roleInvitesQuery(role.slug));
  const [removing, setRemoving] = useState<number | null>(null);
  const [revoking, setRevoking] = useState<number | null>(null);

  const refresh = () => queryClient.invalidateQueries({queryKey: ['roles']});
  const people = members.data?.pages.flatMap(page => page.members) ?? [];

  const remove = async (person: RoleMember) => {
    const done = await confirm({
      title: `Remove ${person.self ? 'yourself' : person.name} from “${role.name}”?`,
      body: 'They lose what this role allowed on their next request. You can add them again later.',
      confirmLabel: 'Remove',
      pendingLabel: 'Removing…',
      action: async () => {
        setRemoving(person.id);
        try {
          await read(api['role-access'][':slug'].members[':userId'].$delete({param: {slug: role.slug, userId: String(person.id)}}));
          await Promise.all([refresh(), queryClient.invalidateQueries({queryKey: ['users']})]);
        } finally {
          setRemoving(null);
        }
      },
    });
    if (done) toast.success(`${person.name} no longer has the “${role.name}” role.`);
  };

  const revoke = async (id: number) => {
    setRevoking(id);
    try {
      await read(api['role-access'].invites[':id'].$delete({param: {id: String(id)}}));
      await refresh();
      toast.success('The invitation is revoked.');
    } catch (err) {
      toast.danger(err instanceof Error ? err.message : 'Could not revoke the invitation.');
    } finally {
      setRevoking(null);
    }
  };

  return (
    <Drawer
      open
      onClose={onClose}
      title={`${role.name} · People`}
      description="Who has this role, and who is invited to it."
      footer={
        <CloseButton>Done</CloseButton>
      }>
      <div className="form-stack role-people">
        {canChange && <InviteForm role={role} onCreated={refresh} />}
        {canChange && <AddPerson role={role} memberIds={new Set(people.map(p => p.id))} />}

        <section aria-labelledby="rp-invites">
          <h3 id="rp-invites" className="role-people-heading">
            Open invitations
          </h3>
          {invites.error ? (
            <ErrorNote error={invites.error} />
          ) : invites.isPending ? (
            <LoadingBlock rows={1} />
          ) : invites.data.invites.length === 0 ? (
            <p className="muted">No open invitations.</p>
          ) : (
            <ul className="role-people-list">
              {invites.data.invites.map(invite => (
                <li key={invite.id} aria-busy={revoking === invite.id || undefined}>
                  <Person name={invite.email} detail={`Expires ${dateOf(invite.expiresAt)}`} />
                  {canChange && (
                    <Button
                      variant="ghost"
                      size="sm"
                      pending={revoking === invite.id}
                      pendingLabel="Revoking…"
                      disabled={revoking !== null}
                      onClick={() => void revoke(invite.id)}>
                      Revoke
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-labelledby="rp-members">
          <h3 id="rp-members" className="role-people-heading">
            People with this role
          </h3>
          {members.error ? (
            <ErrorNote error={members.error} />
          ) : members.isPending ? (
            <LoadingBlock rows={3} />
          ) : people.length === 0 ? (
            <Card>
              <EmptyState icon="users" title="Nobody yet">
                Add someone above, or invite somebody new.
              </EmptyState>
            </Card>
          ) : (
            <ul className="role-people-list">
              {people.map(person => (
                <li key={person.id} aria-busy={removing === person.id || undefined}>
                  <Person
                    name={person.name}
                    detail={person.self ? `You · since ${dateOf(person.since)}` : `Since ${dateOf(person.since)}`}
                  />
                  {person.suspended && <StatusBadge tone="warning">Suspended</StatusBadge>}
                  {canChange && !person.platformOwner && (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon="trash"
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
      </div>
    </Drawer>
  );
}

/** Invite somebody new: the server answers with a one-time link, shown once to copy and send. */
function InviteForm({role, onCreated}: {role: RoleRow; onCreated: () => unknown}) {
  const form = useForm({email: ''}, EMAIL_RULES);
  useUnsaved(form.values.email.trim() !== '');
  const [link, setLink] = useState<{url: string; to: string} | null>(null);
  const [copied, setCopied] = useState(false);
  const create = useMutation({
    mutationFn: (values: {email: string}) =>
      read<{path: string}>(
        api['role-access'][':slug'].invites.$post({param: {slug: role.slug}, json: {email: values.email.trim()}})
      ),
    onSuccess: async (data, values) => {
      // As typed: the answer's address is masked for most roles, and this one is written to.
      setLink({url: `${window.location.origin}${data.path}`, to: values.email.trim()});
      setCopied(false);
      form.reset();
      await onCreated();
    },
    onError: err => err instanceof ApiError && form.setServerErrors(err.fields),
  });
  const fieldFailed = create.error instanceof ApiError && Object.keys(create.error.fields).length > 0;

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section aria-labelledby="rp-invite">
      <h3 id="rp-invite" className="role-people-heading">
        Invite somebody new
      </h3>
      <form noValidate onSubmit={form.submit(values => create.mutate(values))} className="role-people-new">
        <Field
          id="f-email"
          label="Email address"
          error={form.error('email')}
          hint="We don’t email them: you get a link to send. It only works for somebody who signs in with this address.">
          <input {...form.field('email')} type="email" autoComplete="off" maxLength={254} placeholder="maya@example.com" />
        </Field>
        <Button type="submit" icon="user-plus" pending={create.isPending} pendingLabel="Creating…">
          Create invite link
        </Button>
      </form>
      {create.error && !fieldFailed && <ErrorNote error={create.error} />}
      {link && (
        <Notice tone="success" title={`Invitation for ${link.to}`}>
          <p>Now send them this link. It works once, for 7 days, and is not shown again.</p>
          <div className="role-people-link">
            <input readOnly value={link.url} aria-label="Invitation link" onFocus={e => e.currentTarget.select()} />
            <Button variant="secondary" icon={copied ? 'check-circle' : 'copy'} onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy link'}
            </Button>
            <a className={buttonClass({variant: 'secondary'})} href={inviteEmail(link.to, role.name, link.url)}>
              Open in your email
            </a>
          </div>
        </Notice>
      )}
    </section>
  );
}

/** Give the role to an existing account, picked from the users list (the server masks emails). */
function AddPerson({role, memberIds}: {role: RoleRow; memberIds: Set<number>}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const users = useInfiniteQuery(usersQuery({find: '', status: 'active'}));
  const [picked, setPicked] = useState('');
  const candidates = (users.data?.pages.flatMap(page => page.users) ?? []).filter(
    u => !memberIds.has(u.id) && !u.platformOwner && !u.roles.includes(role.slug)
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
      {users.error ? (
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
                {value: '', label: users.isPending ? 'Loading…' : candidates.length ? 'Choose a person' : 'Everyone already has it'},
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
        <Button variant="link" onClick={() => void users.fetchNextPage()}>
          Show more people
        </Button>
      )}
      {add.error && <ErrorNote error={add.error} />}
      <p className="muted">
        You can only give a role whose permissions you hold, and never to yourself.
      </p>
    </section>
  );
}
