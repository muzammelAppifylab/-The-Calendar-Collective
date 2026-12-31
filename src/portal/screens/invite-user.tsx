import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {rules} from '../../lib/rules';
import {api, ApiError, read} from '../api';
import {rolesQuery} from '../queries';
import {Button, buttonClass, Drawer, ErrorNote, Field, LoadingBlock, Notice, Select, useForm} from '../ui';

const RULES = {
  email: [rules.required('Enter an email address.'), rules.maxLength(254)],
  role: [rules.required('Choose a role for them.')],
};

/** An email with the invitation, in the staff member's own mail app: nothing is sent from here. */
export const inviteEmail = (to: string, role: string, url: string) =>
  `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent('Your invitation')}&body=${encodeURIComponent(`Open this link to join as ${role}. It works once, for 7 days:\n\n${url}`)}`;

/**
 * People › "Invite someone": email + the role they get. The server answers with a one-time link (shown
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
      read<{path: string}>(
        api['role-access'][':slug'].invites.$post({
          param: {slug: values.role},
          json: {email: values.email.trim()},
        })
      ),
    onSuccess: async (data, values) => {
      setLink({
        url: `${window.location.origin}${data.path}`,
        // As typed: the answer's address is masked for most roles, and this one is written to.
        to: values.email.trim(),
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
      // Once the link is made the form is empty again, and there is nothing left to save.
      unsaved={form.values.email.trim() !== ''}
      title="Invite someone"
      description="You get a link to send them yourself: no email goes out from here."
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
        <Field id="f-email" label="Email address" error={form.error('email')} hint="We don’t email them. The link only works for somebody who signs in with this address.">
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
            <p>Now send them this link. It works once, for 7 days, and is not shown again.</p>
            <div className="role-people-link">
              <input readOnly value={link.url} aria-label="Invitation link" onFocus={e => e.currentTarget.select()} />
              <Button variant="secondary" icon={copied ? 'check-circle' : 'copy'} onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy link'}
              </Button>
              <a
                className={buttonClass({variant: 'secondary'})}
                href={inviteEmail(link.to, link.role, link.url)}>
                Open in your email
              </a>
            </div>
          </Notice>
        )}
      </div>
    </Drawer>
  );
}
