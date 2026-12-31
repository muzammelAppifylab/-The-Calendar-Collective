import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {useState} from 'react';

import {mayHost} from '../../lib/groups';
import {rules} from '../../lib/rules';
import type {PermissionRow, RoleRow} from '../../lib/types';
import {grants, ownCodename} from '../../platform/auth/codenames';
import {CATALOGUE, PERMISSIONS} from '../../server/permissions';
import {api, ApiError, read} from '../api';
import {leavingRoleQuery, permissionsQuery, rolesQuery} from '../queries';
import {roleText, useMayGive} from '../role-queries';
import {Leaving, leavesSomething} from './leaving';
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

/** The role form's rules: the SAME limits `src/platform/auth/admin.ts` enforces. */
const ROLE_RULES = {
  name: [rules.required('Enter a name.'), rules.maxLength(80)],
  description: [rules.maxLength(255)],
};

const OWNER = 'owner';

/** What this site checks: a permission left over from something it doesn't have isn't shown (a role that has it keeps it). */
const USED = new Set<string>(Object.values(CATALOGUE).map(p => p.codename));

/** What comes with a wider permission: "own" with "every", "see" with "manage". */
const COMES_WITH: Record<string, string> = {
  [PERMISSIONS.PAYMENTS_VIEW]: PERMISSIONS.PAYMENTS_MANAGE,
  [PERMISSIONS.WEBHOOK_READ]: PERMISSIONS.WEBHOOK_MANAGE,
};

/** The title of the wider permission among `picked` that already allows `codename`; null when none does. */
function widerOf(codename: string, picked: readonly string[], titles: ReadonlyMap<string, string>): string | null {
  const wide = COMES_WITH[codename] ?? [...USED].find(other => other !== codename && ownCodename(other) === codename);
  const by = picked.find(have => have !== codename && (grants(new Set([have]), codename) || (wide !== undefined && grants(new Set([have]), wide))));
  return by ? (titles.get(by) ?? null) : null;
}

/** What a role allows, by subject, without what a wider permission of it covers. */
function allowed(role: RoleRow, catalogue: PermissionRow[], titles: ReadonlyMap<string, string>): {group: string; titles: string[]}[] {
  const out: {group: string; titles: string[]}[] = [];
  for (const p of catalogue) {
    if (!USED.has(p.codename) || !role.permissions.includes(p.codename) || widerOf(p.codename, role.permissions, titles)) continue;
    const group = out.find(g => g.group === p.group);
    if (group) group.titles.push(p.title);
    else out.push({group: p.group, titles: [p.title]});
  }
  return out;
}

/**
 * `/roles` (site:role:read): what each role allows. Editing needs
 * site:role:update, and you can only grant permissions you hold yourself.
 * `owner` is fixed; built-in roles cannot be deleted.
 */
export function Roles() {
  const me = useMe();
  const canEdit = Boolean(me.data?.abilities.editRoles);
  const canChangePeople = Boolean(me.data?.abilities.updateUsers);
  const manageBookings = Boolean(me.data?.abilities.manageBookings);
  const navigate = useNavigate();
  const mayGive = useMayGive();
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
  const titles = new Map(catalogue.data?.permissions.map(p => [p.codename, p.title]));

  const askDelete = async (role: RoleRow) => {
    const asks = mayHost(role.permissions) && manageBookings;
    const left = asks ? await queryClient.fetchQuery(leavingRoleQuery(role.slug)).catch(() => null) : null;
    const done = await confirm({
      title: `Delete the “${role.name}” role?`,
      body: (
        <>
          {`${role.members?.count ? 'Everyone who has it loses what it allowed at once, and open' : 'Open'} invitations to it stop working. This can’t be undone.`}
          {left && <Leaving left={left} />}
          {asks && !left && ' Their upcoming bookings could not be checked: look at Bookings first.'}
        </>
      ),
      confirmLabel: 'Delete role',
      pendingLabel: 'Deleting…',
      action: () => remove.mutateAsync(role.slug),
    });
    if (done && left?.upcoming) {
      toast.success(`The “${role.name}” role is deleted. Hand over or cancel the bookings here.`);
      return void navigate({to: '/bookings', search: {needs: 'host'}});
    }
    if (done) toast.success(`The “${role.name}” role is deleted.`);
  };

  return (
    <div className="app-page screen-roles">
      <PageHeader
        title="Roles"
        description={canEdit || !me.data ? 'What each role lets people do, and who has it.' : 'What each role lets people do, and who has it. Only the site’s owner can add or change roles.'}
        actions={
          canEdit && (
            <Button icon="plus" onClick={() => setEditing('new')}>
              New role
            </Button>
          )
        }
      />

      {roles.isLoadingError ? (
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
            const text = roleText(role);
            const groups = allowed(role, catalogue.data?.permissions ?? [], titles);
            const mine = mayGive(role.permissions);
            const busy = remove.isPending && remove.variables === role.slug;
            return (
              <Card
                key={role.slug}
                className="roles-card"
                title={
                  <span className="roles-title">
                    {role.name}
                    {role.isSystem && <Badge>Built-in</Badge>}
                  </span>
                }
                description={text || undefined}
                footer={
                  role.members && (
                    <div className="roles-footer">
                      <p className="roles-members">
                        <Icon name="users" size={14} />
                        {fixed
                          ? 'Whoever opens this with “View as admin”'
                          : role.members.count === 0
                            ? 'Nobody has this role yet'
                            : `${role.members.count}${role.members.more ? '+' : ''} ${role.members.count === 1 && !role.members.more ? 'person' : 'people'}`}
                      </p>
                      {!fixed && (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`${canChangePeople && mine ? 'Manage people' : 'See people'} with the ${role.name} role`}
                          onClick={() => setPeople(role)}>
                          {canChangePeople && mine ? 'Manage people' : 'See people'}
                        </Button>
                      )}
                    </div>
                  )
                }
                actions={
                  canEdit &&
                  mine &&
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
                  {fixed ? null : catalogue.error ? (
                    <ErrorNote error={catalogue.error} />
                  ) : catalogue.isPending ? (
                    <LoadingBlock rows={2} />
                  ) : groups.length ? (
                    <dl className="roles-allows">
                      {groups.map(g => (
                        <div key={g.group}>
                          <dt>{g.group}</dt>
                          <dd>{g.titles.join(', ')}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : (
                    <p className="muted">Nothing in this dashboard besides their own account.</p>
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
          canChange={canChangePeople && mayGive(people.permissions)}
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
          onSaved={(name, toHandOver) => {
            toast.success(
              editing === 'new'
                ? `The “${name}” role is created.`
                : `The “${name}” role is saved.${toHandOver ? ' Hand over or cancel the bookings here.' : ''}`
            );
            setEditing(null);
            if (toHandOver) void navigate({to: '/bookings', search: {needs: 'host'}});
          }}
        />
      )}
    </div>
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
  /** `toHandOver`: people with it can't host any more, and still have bookings. */
  onSaved: (name: string, toHandOver: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const manageBookings = Boolean(useMe().data?.abilities.manageBookings);
  const [checking, setChecking] = useState(false);
  const form = useForm(
    {
      slug: role?.slug ?? '',
      name: role?.name ?? '',
      description: role ? roleText(role) : '',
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
    onSuccess: () => queryClient.invalidateQueries({queryKey: ['roles']}),
    onError: err => err instanceof ApiError && form.setServerErrors(err.fields),
  });
  type Values = Parameters<typeof save.mutate>[0];
  const saveNow = (values: Values) => save.mutate(values, {onSuccess: () => onSaved(values.name.trim(), false)});
  /** The role lets nobody host any more: what those who host only by it leave behind, asked first. */
  const submit = async (values: Values) => {
    if (!role || !mayHost(role.permissions) || mayHost(picked)) return saveNow(values);
    setChecking(true);
    const left = manageBookings ? await queryClient.fetchQuery(leavingRoleQuery(role.slug)).catch(() => null) : null;
    setChecking(false);
    if (left && !leavesSomething(left)) return saveNow(values);
    const done = await confirm({
      title: `People with “${role.name}” can’t host any more?`,
      body: (
        <>
          Without seeing bookings nobody can book them, unless another role of theirs allows it.
          {left ? <Leaving left={left} /> : ' Their upcoming bookings could not be checked: look at Bookings first.'}
        </>
      ),
      confirmLabel: 'Save role',
      pendingLabel: 'Saving…',
      tone: 'danger',
      action: () => save.mutateAsync(values),
    });
    if (done) onSaved(values.name.trim(), Boolean(left?.upcoming));
  };
  const mayGive = useMayGive();
  const known = catalogue.filter(p => USED.has(p.codename));
  const titles = new Map(known.map(p => [p.codename, p.title]));
  const groups = [...new Set(known.map(p => p.group))];
  const same = (a: readonly string[], b: readonly string[]) => [...a].sort().join() === [...b].sort().join();
  const changed =
    !role || form.values.name.trim() !== role.name || form.values.description.trim() !== roleText(role) || !same(picked, role.permissions);
  const fieldErrors = save.error instanceof ApiError ? save.error.fields : {};
  const onField = ['slug', 'name', 'description'].some(name => fieldErrors[name]);

  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      title={role ? `Edit ${role.name}` : 'New role'}
      description="Tick what people with this role may do."
      onSubmit={form.submit(values => void (checking || submit(values)))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending || checking} pendingLabel="Saving…" disabled={!changed || !catalogue.length}>
            {role ? 'Save role' : 'Create role'}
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
              {known
                .filter(p => p.group === group)
                .map(permission => {
                  const wider = widerOf(permission.codename, picked, titles);
                  const mine = mayGive([permission.codename]);
                  return (
                    <Checkbox
                      key={permission.codename}
                      label={permission.title}
                      description={wider ? `Comes with “${wider}”.` : mine ? (permission.description ?? undefined) : 'You can’t give this: you don’t have it yourself.'}
                      checked={wider !== null || picked.includes(permission.codename)}
                      disabled={save.isPending || wider !== null || !mine}
                      onChange={checked =>
                        setPicked(current =>
                          checked
                            ? [...current, permission.codename]
                            : current.filter(codename => codename !== permission.codename)
                        )
                      }
                    />
                  );
                })}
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
