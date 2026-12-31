import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {rules} from '../../lib/rules';
import {api, ApiError, read} from '../api';
import {copyText} from '../booking-shared';
import {rolesQuery} from '../queries';
import {roleText, useMayGive} from '../role-queries';
import {Button, Drawer, ErrorNote, Field, LoadingBlock, Notice, Select, useForm, useToast} from '../ui';

const RULES = {
  email: [rules.required('Enter an email address.'), rules.email(), rules.maxLength(254)],
  role: [rules.required('Choose a role for them.')],
};

/** The one-time link of an invitation, shown once, to copy and send. */
export function InviteLink({title, url}: {title: string; url: string}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const done = await copyText(url);
    setCopied(done);
    if (!done) toast.danger('Could not copy. Select the link and copy it by hand.');
  };
  return (
    <Notice tone="success" title={title}>
      <p>No email is sent: send them this link yourself. It works once, for 7 days, and is not shown again.</p>
      <div className="role-people-link">
        <input readOnly value={url} aria-label="Invitation link" onFocus={e => e.currentTarget.select()} />
        <Button variant="secondary" icon={copied ? 'check-circle' : 'copy'} onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy link'}
        </Button>
      </div>
    </Notice>
  );
}

/**
 * Users › "Invite user": email + the role they get. The server answers with a one-time link (shown
 * once) to send them; they sign up or sign in with that address, open it and accept. The server
 * refuses roles you could not hand out yourself, and `owner` is never offered.
 */
export function InviteUser({onClose}: {onClose: () => void}) {
  const queryClient = useQueryClient();
  const roles = useQuery(rolesQuery);
  const mayGive = useMayGive();
  // Every account is a Member already, and nobody hands out more than they have.
  const choices = (roles.data?.roles ?? []).filter(role => role.slug !== 'owner' && role.slug !== 'member' && mayGive(role.permissions));
  const form = useForm({email: '', role: ''}, RULES);
  const [link, setLink] = useState<{url: string; to: string; role: string} | null>(null);

  const create = useMutation({
    mutationFn: (values: {email: string; role: string}) =>
      read<{invite: {email: string}; path: string}>(
        api['role-access'][':slug'].invites.$post({
          param: {slug: values.role},
          json: {email: values.email.trim()},
        })
      ),
    onSuccess: async (data, values) => {
      setLink({
        url: `${window.location.origin}${data.path}`,
        to: data.invite.email,
        role: choices.find(role => role.slug === values.role)?.name ?? values.role,
      });
      form.reset();
      await queryClient.invalidateQueries({queryKey: ['roles']});
    },
    onError: err => err instanceof ApiError && form.setServerErrors(err.fields),
  });
  const fieldFailed = create.error instanceof ApiError && Object.keys(create.error.fields).length > 0;

  const chosen = choices.find(role => role.slug === form.values.role);

  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!create.isPending}
      unsaved={link ? false : undefined}
      title="Invite a user"
      description="Choose their role and send them the link. You can give more roles later."
      onSubmit={event => {
        if (link) event.preventDefault();
        else form.submit(values => create.mutate(values))(event);
      }}
      footer={
        link ? (
          <>
            <Button key="another" variant="secondary" icon="user-plus" onClick={() => setLink(null)}>
              Invite someone else
            </Button>
            <Button key="done" onClick={onClose}>
              Done
            </Button>
          </>
        ) : (
          <>
            <Button key="cancel" variant="secondary" onClick={onClose} disabled={create.isPending}>
              Cancel
            </Button>
            <Button key="create" type="submit" icon="user-plus" pending={create.isPending} pendingLabel="Creating…" disabled={!roles.data}>
              Create invite link
            </Button>
          </>
        )
      }>
      {link ? (
        <InviteLink title={`Invitation for ${link.to} · ${link.role}`} url={link.url} />
      ) : (
        <div className="form-stack">
          <Field id="f-email" label="Email address" error={form.error('email')} hint="They sign up or sign in with this address to accept.">
            <input {...form.field('email')} type="email" autoComplete="off" maxLength={254} placeholder="maya@example.com" />
          </Field>
          {roles.error ? (
            <ErrorNote error={roles.error} />
          ) : roles.isPending ? (
            <LoadingBlock rows={1} />
          ) : (
            <Field id="f-role" label="Role" error={form.error('role')} hint={(chosen && roleText(chosen)) || undefined}>
              <Select
                {...form.field('role')}
                options={[
                  {value: '', label: 'Choose a role'},
                  ...choices.map(role => ({value: role.slug, label: role.name})),
                ]}
              />
            </Field>
          )}
          {create.error && !fieldFailed && <ErrorNote error={create.error} />}
        </div>
      )}
    </Drawer>
  );
}
