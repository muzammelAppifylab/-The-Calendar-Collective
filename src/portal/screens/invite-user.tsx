import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {rules} from '../../lib/rules';
import {api, ApiError, read} from '../api';
import {rolesQuery} from '../queries';
import {Button, Drawer, ErrorNote, Field, LoadingBlock, Notice, Select, useForm} from '../ui';

const RULES = {
  email: [rules.required('Enter an email address.'), rules.maxLength(254)],
  role: [rules.required('Choose a role for them.')],
};

/**
 * Users › "Invite user": email + the role they get. The server answers with a one-time link (shown
 * once) to send them; they sign up or sign in with that address, open it and accept. The server
 * refuses roles you could not hand out yourself, and `owner` is never offered.
 */
export function InviteUser({onClose}: {onClose: () => void}) {
  const queryClient = useQueryClient();
  const roles = useQuery(rolesQuery);
  const choices = (roles.data?.roles ?? []).filter(role => role.slug !== 'owner');
  const form = useForm({email: '', role: ''}, RULES);
  const [link, setLink] = useState<{url: string; to: string; role: string} | null>(null);
  const [copied, setCopied] = useState(false);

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
      setCopied(false);
      form.reset();
      await queryClient.invalidateQueries({queryKey: ['roles']});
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
    <Drawer
      open
      onClose={onClose}
      dismissible={!create.isPending}
      title="Invite a user"
      description="Choose their role and send them the link. You can give more roles later."
      onSubmit={form.submit(values => create.mutate(values))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={create.isPending}>
            {link ? 'Done' : 'Cancel'}
          </Button>
          <Button type="submit" icon="user-plus" pending={create.isPending} pendingLabel="Creating…" disabled={roles.isPending}>
            {link ? 'Invite someone else' : 'Create invite link'}
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-email" label="Email address" error={form.error('email')} hint="They must sign up or sign in with this address to accept.">
          <input {...form.field('email')} type="email" autoComplete="off" maxLength={254} placeholder="maya@example.com" />
        </Field>
        {roles.error && <ErrorNote error={roles.error} />}
        {roles.isPending ? (
          <LoadingBlock rows={1} />
        ) : (
          <Field id="f-role" label="Role" error={form.error('role')}>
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
        {link && (
          <Notice tone="success" title={`Invitation for ${link.to} · ${link.role}`}>
            <p>Send them this link. It works once, for 7 days, and is not shown again.</p>
            <div className="role-people-link">
              <input readOnly value={link.url} aria-label="Invitation link" onFocus={e => e.currentTarget.select()} />
              <Button variant="secondary" icon={copied ? 'check-circle' : 'copy'} onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy link'}
              </Button>
            </div>
          </Notice>
        )}
      </div>
    </Drawer>
  );
}
