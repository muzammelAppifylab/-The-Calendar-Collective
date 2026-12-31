import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';

import {rules} from '../../lib/rules';
import type {PermissionRow, RoleRow} from '../../lib/types';
import {api, ApiError, read} from '../api';
import {permissionsQuery, rolesQuery} from '../queries';
import {RolePeople} from './role-people';
import {useMe} from '../shared';
import {
  Badge,
  Icon,
  Button,
  Card,
  Checkbox,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  LoadingBlock,
  Menu,
  Notice,
  PageHeader,
  useConfirm,
  useForm,
  useToast,
} from '../ui';

/** The role form's rules: the SAME limits `src/platform/auth/admin.ts` enforces. */
/** A role's id, made from its name: "Front desk" is `front-desk`; one that starts with no letter of ours gets `role-`. */
export const roleId = (name: string, taken: readonly string[]): string => {
  const plain = name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const base = (/^[a-z][a-z0-9-]/.test(plain) ? plain : `role-${plain}`).slice(0, 44).replace(/-+$/, '');
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (!taken.includes(id)) return id;
  }
};

const ROLE_RULES = {
  name: [rules.required('Enter a name.'), rules.maxLength(80)],
  description: [rules.maxLength(255)],
};

const OWNER = 'owner';

/** Permissions the template came with that nothing here asks for (no job board): never shown, and left as they are on a role. */
const RETIRED = new Set(['site:job:manage']);

/**
 * `/roles` (site:role:read): what each role allows. Editing needs
 * site:role:update, and you can only grant permissions you hold yourself.
 * `owner` is fixed; built-in roles cannot be deleted.
 */
export function Roles() {
  const me = useMe();
  const canEdit = Boolean(me.data?.abilities.editRoles);
  const canChangePeople = Boolean(me.data?.abilities.updateUsers);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [editing, setEditing] = useState<RoleRow | 'new' | null>(null);
  const [people, setPeople] = useState<RoleRow | null>(null);

  const roles = useQuery(rolesQuery);
  const catalogue = useQuery(permissionsQuery);
  const remove = useMutation({
    mutationFn: (slug: string) => read(api.admin.roles[':slug'].$delete({param: {slug}})),
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['roles']}),
  });

  const askDelete = async (role: RoleRow) => {
    const done = await confirm({
      title: `Delete the “${role.name}” role?`,
      body: 'Everyone who has it loses what it allowed at once, and this cannot be undone.',
      confirmLabel: 'Remove from everyone and delete',
      pendingLabel: 'Deleting…',
      action: () => remove.mutateAsync(role.slug),
    });
    if (done) toast.success(`The “${role.name}” role is deleted.`);
  };

  return (
    <div className="app-page app-page-medium screen-roles">
      <PageHeader
        title="Roles"
        description="What each group of people may do here. Give someone a role with “Invite & assign”, or on their page in People."
        actions={
          canEdit && (
            <Button icon="plus" onClick={() => setEditing('new')}>
              New role
            </Button>
          )
        }
      />

      {roles.error ? (
        <ErrorNote error={roles.error} />
      ) : roles.isPending ? (
        <div className="grid-2 roles-grid">
          {[0, 1, 2, 3].map(i => (
            <Card key={i}>
              <LoadingBlock rows={2} />
            </Card>
          ))}
        </div>
      ) : roles.data.roles.length === 0 ? (
        <Card>
          <EmptyState
            icon="shield"
            title="No roles yet"
            action={
              canEdit && (
                <Button variant="secondary" icon="plus" onClick={() => setEditing('new')}>
                  New role
                </Button>
              )
            }>
            A role groups permissions you can give to people.
          </EmptyState>
        </Card>
      ) : (
        <div className="grid-2 roles-grid">
          {roles.data.roles.map(role => {
            const fixed = role.slug === OWNER;
            const busy = remove.isPending && remove.variables === role.slug;
            return (
              <Card
                key={role.slug}
                className="roles-card"
                title={
                  <span className="roles-title">
                    {role.name}
                    {fixed ? (
                      <Badge tone="brand" icon="lock">
                        Fixed
                      </Badge>
                    ) : (
                      role.isSystem && <Badge>Built-in</Badge>
                    )}
                  </span>
                }
                footer={
                  role.members && (
                    <div className="roles-footer">
                      <p className="roles-members">
                        <Icon name="users" size={14} />
                        {role.members.count === 0
                          ? 'Nobody has this role yet'
                          : `${role.members.count}${role.members.more ? '+' : ''} ${role.members.count === 1 && !role.members.more ? 'person' : 'people'}`}
                      </p>
                      {!fixed && (
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={canChangePeople ? 'user-plus' : 'users'}
                          onClick={() => setPeople(role)}>
                          {canChangePeople ? 'Invite & assign' : 'People'}
                        </Button>
                      )}
                    </div>
                  )
                }
                actions={
                  canEdit &&
                  !fixed && (
                    <Menu
                      label={`Actions for the ${role.name} role`}
                      disabled={busy}
                      items={[
                        {label: 'Edit', icon: 'pencil', onSelect: () => setEditing(role)},
                        ...(role.isSystem
                          ? []
                          : [
                              'separator' as const,
                              {
                                label: 'Delete',
                                icon: 'trash' as const,
                                danger: true,
                                onSelect: () => void askDelete(role),
                              },
                            ]),
                      ]}
                    />
                  )
                }>
                <div className="roles-body" aria-busy={busy || undefined}>
                  {role.description && (
                    <p className="roles-description">{role.description}</p>
                  )}
                  {fixed ? (
                    <p className="muted">
                      Everything, always. The owner role cannot be changed.
                    </p>
                  ) : role.permissions.length ? (
                    <RoleAllows codenames={role.permissions} catalogue={catalogue.data?.permissions ?? []} />
                  ) : (
                    <p className="muted">Books and sees their own bookings, nothing more.</p>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {people && (
        <RolePeople
          key={people.slug}
          role={people}
          canChange={canChangePeople}
          onClose={() => setPeople(null)}
        />
      )}

      {editing !== null && (
        <RoleForm
          key={editing === 'new' ? 'new' : editing.slug}
          role={editing === 'new' ? null : editing}
          taken={(roles.data?.roles ?? []).map(r => r.slug)}
          catalogue={catalogue.data?.permissions ?? []}
          catalogueError={catalogue.error}
          catalogueLoading={catalogue.isPending}
          onClose={() => setEditing(null)}
          onSaved={name => {
            toast.success(
              editing === 'new'
                ? `The “${name}” role is created.`
                : `The “${name}” role is saved.`
            );
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

/** What a role allows, folded: how many things, then their names by area. */
function RoleAllows({codenames: held, catalogue}: {codenames: string[]; catalogue: PermissionRow[]}) {
  const codenames = held.filter(c => !RETIRED.has(c));
  const known = catalogue.filter(p => codenames.includes(p.codename));
  const areas = [...new Set(known.map(p => p.group))];
  const unknown = codenames.filter(c => !known.some(p => p.codename === c));
  return (
    <details className="roles-allows">
      <summary>
        {`${codenames.length} ${codenames.length === 1 ? 'permission' : 'permissions'}`}
        <Icon name="chevron-down" size={16} />
      </summary>
      <dl>
        {areas.map(area => (
          <div key={area}>
            <dt>{area}</dt>
            <dd>
              {known
                .filter(p => p.group === area)
                .map(p => p.title)
                .join(', ')}
            </dd>
          </div>
        ))}
        {unknown.length > 0 && (
          <div>
            <dt>Other</dt>
            <dd>{unknown.join(', ')}</dd>
          </div>
        )}
      </dl>
    </details>
  );
}

function RoleForm({
  role,
  taken,
  catalogue,
  catalogueError,
  catalogueLoading,
  onClose,
  onSaved,
}: {
  role: RoleRow | null;
  /** The ids there are: a new role gets another. */
  taken: string[];
  catalogue: PermissionRow[];
  catalogueError: Error | null;
  catalogueLoading: boolean;
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const queryClient = useQueryClient();
  const form = useForm(
    {
      slug: role?.slug ?? '',
      name: role?.name ?? '',
      description: role?.description ?? '',
    },
    ROLE_RULES
  );
  const [picked, setPicked] = useState<string[]>(role?.permissions ?? []);
  const save = useMutation({
    mutationFn: (values: {slug: string; name: string; description: string}) =>
      role
        ? read(
            api.admin.roles[':slug'].$patch({
              param: {slug: role.slug},
              json: {
                name: values.name,
                description: values.description,
                permissions: picked,
              },
            })
          )
        : read(api.admin.roles.$post({json: {...values, slug: roleId(values.name, taken), permissions: picked}})),
    onSuccess: async (_data, values) => {
      await queryClient.invalidateQueries({queryKey: ['roles']});
      onSaved(values.name.trim());
    },
    onError: err => err instanceof ApiError && form.setServerErrors(err.fields),
  });
  const offered = catalogue.filter(p => !RETIRED.has(p.codename));
  const groups = [...new Set(offered.map(p => p.group))];
  const fieldErrors = save.error instanceof ApiError ? save.error.fields : {};
  const onField = ['slug', 'name', 'description'].some(name => fieldErrors[name]);

  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      title={role ? `Edit ${role.name}` : 'New role'}
      description="You can only give a role permissions you hold yourself."
      onSubmit={form.submit(values => save.mutate(values))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            {role ? 'Save changes' : 'Create role'}
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-name" label="Name" error={form.error('name') ?? form.error('slug')}>
          <input {...form.field('name')} autoComplete="off" maxLength={80} />
        </Field>
        <Field
          id="f-description"
          label="Description"
          optional
          error={form.error('description')}>
          <textarea {...form.field('description')} rows={2} maxLength={255} />
        </Field>

        {catalogueError && <ErrorNote error={catalogueError} />}
        {catalogueLoading ? (
          <LoadingBlock rows={3} />
        ) : (
          groups.map(group => (
            <fieldset className="checkbox-group" key={group}>
              <legend>{group}</legend>
              {catalogue
                .filter(p => p.group === group)
                .map(permission => (
                  <Checkbox
                    key={permission.codename}
                    label={permission.title}
                    description={permission.description ?? undefined}
                    checked={picked.includes(permission.codename)}
                    disabled={save.isPending}
                    onChange={checked =>
                      setPicked(current =>
                        checked
                          ? [...current, permission.codename]
                          : current.filter(codename => codename !== permission.codename)
                      )
                    }
                  />
                ))}
            </fieldset>
          ))
        )}
        {fieldErrors.permissions && (
          <Notice tone="danger">{fieldErrors.permissions}</Notice>
        )}
        {save.error && !onField && !fieldErrors.permissions && (
          <ErrorNote error={save.error} />
        )}
      </div>
    </Drawer>
  );
}
