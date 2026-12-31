import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {GROUP_LIMITS as L, type GroupDetail, type GroupInput, type GroupSummary} from '../../lib/groups';
import {api, ApiError, read} from '../api';
import {copyText} from '../booking-shared';
import {useMe} from '../shared';
import {groupPeopleQuery, groupQuery, groupsQuery, teamApi, teamUrl} from '../team-api';
import {Button, buttonClass, Card, Checkbox, type Column, DataTable, Drawer, EmptyState, ErrorNote, Blank, Field, IconButton, LoadingBlock, Menu, type MenuItem, Notice, Select, StatusBadge, useConfirm, useForm, useToast} from '../ui';

/**
 * The Teams tab on Users (`/site-api/groups`): who is in a team, who looks after it, and its page. A team's admins manage its
 * services, bookings, hours and clients and nothing else (src/server/reach.ts); only `manageGroups` changes a team.
 */

type Member = GroupDetail['members'][number];
const EMPTY = {name: '', slug: '', text: ''};
const RULES = {
  name: [(v: string) => (!v.trim() ? 'Give the team a name.' : v.trim().length > L.name ? `Use at most ${L.name} characters.` : null)],
  slug: [(v: string) => (!v.trim() || (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(v.trim().toLowerCase()) && v.trim().length >= L.slug.min) ? null : `Use ${L.slug.min} or more letters, digits and dashes, like sales-team.`)],
  text: [(v: string) => (v.trim().length > L.text ? `Use at most ${L.text} characters.` : null)],
};

function Members({members, setMembers, error}: {members: Member[]; setMembers: (next: Member[]) => void; error?: string}) {
  const people = useQuery(groupPeopleQuery);
  const free = (people.data?.items ?? []).filter(p => !members.some(m => m.userId === p.id));
  const change = (id: number, patch: Partial<Member>) => setMembers(members.map(m => (m.userId === id ? {...m, ...patch} : m)));
  const up = (at: number) => {
    const next = [...members];
    [next[at - 1], next[at]] = [next[at]!, next[at - 1]!];
    setMembers(next);
  };
  const add = (value: string) => {
    const person = free.find(p => String(p.id) === value);
    if (person) setMembers([...members, {userId: person.id, name: person.name, canHost: person.canHost, isAdmin: false, active: true}]);
  };
  const stuck = members.filter(m => m.isAdmin && !m.canHost);
  const abilities = useMe().data?.abilities;
  const queryClient = useQueryClient();
  const giveHost = useMutation({
    mutationFn: async (ids: number[]) => {
      for (const userId of ids) await read(api['role-access'][':slug'].members.$post({param: {slug: 'host'}, json: {userId}}));
    },
    onSuccess: (_answer, ids) => {
      setMembers(members.map(m => (ids.includes(m.userId) ? {...m, canHost: true} : m)));
      void queryClient.invalidateQueries({queryKey: ['groups', 'people']});
      void queryClient.invalidateQueries({queryKey: ['roles']});
      void queryClient.invalidateQueries({queryKey: ['users']});
    },
  });
  return (
    <fieldset className="form-section">
      <legend>People</legend>
      <div className="form-stack">
        <p className="muted">An admin looks after this team’s services, bookings, hours and clients. They can’t change the team or reach anything outside it.</p>
        {members.map((m, i) => (
          <div key={m.userId} className="pool-row">
            <span className="pool-name">
              {m.name} {!m.active && <StatusBadge tone="danger">Suspended</StatusBadge>}
            </span>
            <span className="pool-actions">
              <IconButton icon="arrow-up" size="sm" label={`Move ${m.name} up`} disabled={i === 0} onClick={() => up(i)} />
              <Button variant="ghost" size="sm" onClick={() => setMembers(members.filter(x => x.userId !== m.userId))} aria-label={`Remove ${m.name}`}>
                Remove
              </Button>
            </span>
            <div className="pool-controls">
              <Checkbox label="Admin of this team" checked={m.isAdmin} onChange={isAdmin => change(m.userId, {isAdmin})} />
            </div>
          </div>
        ))}
        {people.error ? (
          <ErrorNote error={people.error} title="The people could not load" />
        ) : !people.isPending && !free.length ? null : (
          <div className="pool-add">
            <Select
              aria-label="Add somebody"
              value=""
              onChange={event => add(event.target.value)}
              disabled={people.isPending || members.length >= L.members}
              options={[{value: '', label: people.isPending ? 'Loading…' : members.length >= L.members ? `At most ${L.members} people` : 'Add somebody…'}, ...free.map(p => ({value: String(p.id), label: p.name}))]}
            />
          </div>
        )}
        {stuck.length > 0 && (
          <Notice
            tone="warning"
            action={
              abilities?.updateUsers && (
                <Button size="sm" variant="secondary" pending={giveHost.isPending} pendingLabel="Saving…" onClick={() => giveHost.mutate(stuck.map(m => m.userId))}>
                  Give the Host role
                </Button>
              )
            }>
            {`${stuck.map(m => m.name).join(', ')} can’t see bookings yet, so being an admin here does nothing without a role like Host.`}
          </Notice>
        )}
        {giveHost.error && <ErrorNote error={giveHost.error} title="The role was not given" />}
        {!people.isPending && !people.error && !free.length && members.length < L.members && <p className="muted">Somebody missing? Give them a role like Host first, and they show here.</p>}
        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </fieldset>
  );
}

function TeamDrawer({id, onClose}: {id: number | 'new' | null; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const old = typeof id === 'number' ? id : null;
  const team = useQuery({...groupQuery(old ?? 0), enabled: old !== null});
  const form = useForm(EMPTY, RULES);
  const [members, setMembers] = useState<Member[]>([]);
  const [pageOn, setPageOn] = useState(false);
  const [wrong, setWrong] = useState<string>();
  const saved = team.data?.group;

  useEffect(() => {
    if (id === null || (old !== null && !saved)) return;
    form.reset(old !== null && saved ? {name: saved.name, slug: saved.slug, text: saved.text} : EMPTY);
    setMembers(old !== null && saved ? saved.members : []);
    setPageOn(old !== null && saved ? saved.pageOn : false);
    setWrong(undefined);
    save.reset();
    // Filled when it opens and when the saved team arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, saved]);

  const save = useMutation({
    mutationFn: (body: GroupInput) => teamApi.save(old, body),
    onSuccess: ({group}) => {
      void queryClient.invalidateQueries({queryKey: ['groups']});
      void queryClient.invalidateQueries({queryKey: ['appointments']});
      toast.success(`“${group.name}” is saved.`);
      onClose();
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      setWrong(error.fields.members);
      form.setServerErrors(error.fields);
    },
  });
  const loading = old !== null && !saved;
  const people = (list: readonly Member[]) => list.map(m => `${m.userId}:${m.isAdmin}`).join();
  const changed =
    !saved ||
    form.values.name.trim() !== saved.name ||
    form.values.slug.trim().toLowerCase() !== saved.slug ||
    form.values.text.trim() !== saved.text ||
    pageOn !== saved.pageOn ||
    people(members) !== people(saved.members);
  return (
    <Drawer
      open={id !== null}
      onClose={onClose}
      dismissible={!save.isPending}
      title={old === null ? 'New team' : saved ? `Edit ${saved.name}` : 'Edit team'}
      description="Hosts who work together. Put a service in a team in the service’s Host settings."
      onSubmit={form.submit(v => save.mutate({name: v.name.trim(), slug: v.slug.trim().toLowerCase(), text: v.text.trim(), pageOn, members: members.map(m => ({userId: m.userId, isAdmin: m.isAdmin}))}))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={loading || !changed}>
            {old === null ? 'Create team' : 'Save team'}
          </Button>
        </>
      }>
      {team.isLoadingError ? (
        <ErrorNote error={team.error} title="The team could not load" />
      ) : loading ? (
        <LoadingBlock rows={4} />
      ) : (
        <div className="form-stack appt-form">
          <Field id="f-name" label="Name" error={form.error('name')}>
            <input {...form.field('name')} type="text" autoComplete="off" maxLength={L.name} placeholder="Sales" />
          </Field>
          <Members members={members} setMembers={setMembers} error={wrong} />
          <fieldset className="form-section">
            <legend>Page</legend>
            <div className="form-stack">
              <Checkbox label="Show a page for this team" description="Its people and its listed services, for clients to choose from." checked={pageOn} onChange={setPageOn} />
              {pageOn && (
                <>
                  <Field id="f-slug" label="Address" optional error={form.error('slug')} hint={`${window.location.origin}/team/${form.values.slug.trim().toLowerCase() || saved?.slug || 'made-from-the-name'}/`}>
                    <input {...form.field('slug')} type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={L.slug.max} />
                  </Field>
                  <Field id="f-text" label="Text" optional error={form.error('text')} hint="Under the name, on the page.">
                    <textarea {...form.field('text')} rows={3} maxLength={L.text} />
                  </Field>
                </>
              )}
            </div>
          </fieldset>
          {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} title="Not saved" />}
        </div>
      )}
    </Drawer>
  );
}

export function Teams() {
  const can = useMe().data?.abilities;
  // The server's rule: a team's admin reaches all of this, so only somebody who has it all may make one.
  const canChange = Boolean(can?.manageGroups && can.manageAppointments && can.manageSchedules && can.seeBookings && can.manageBookings && can.exportBookings);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const teams = useQuery(groupsQuery);
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const remove = useMutation({mutationFn: (id: number) => teamApi.remove(id), onSuccess: () => queryClient.invalidateQueries({queryKey: ['groups']})});

  const copy = async (team: GroupSummary) => {
    if (await copyText(teamUrl(team.slug))) toast.success('Link copied.');
    else toast.danger(`Copy did not work. The page is ${teamUrl(team.slug)}`);
  };
  const askRemove = async (team: GroupSummary) => {
    const done = await confirm({
      title: `Delete the team ${team.name}?`,
      body: 'Its services and bookings stay, with the same hosts. Its admins can no longer look after them, and its page is gone.',
      confirmLabel: 'Delete team',
      pendingLabel: 'Deleting…',
      action: () => remove.mutateAsync(team.id),
    });
    if (done) toast.success(`Deleted ${team.name}.`);
  };
  const columns: Column<GroupSummary>[] = [
    {key: 'name', header: 'Team', cell: t => <span className="cell-title">{t.name}</span>},
    {key: 'members', header: 'People', width: 'shrink', cell: t => t.members},
    {key: 'admins', header: 'Admins', cell: t => t.admins.join(', ') || <Blank />},
    {key: 'services', header: 'Services', width: 'shrink', cell: t => t.services},
    {
      key: 'page',
      header: 'Page',
      width: 'shrink',
      cell: t =>
        t.pageOn ? (
          <a className={buttonClass({variant: 'link', size: 'sm'})} href={teamUrl(t.slug)} target="_blank" rel="noopener noreferrer" aria-label={`Open the page of ${t.name}`}>
            Open
          </a>
        ) : (
          <Blank label="Off" />
        ),
    },
  ];
  if (canChange) {
    columns.push({
      key: 'actions',
      header: 'Actions',
      actions: true,
      cell: t => {
        const items: MenuItem[] = [
          {label: 'Edit', icon: 'pencil', onSelect: () => setOpen(t.id)},
          ...(t.pageOn ? [{label: 'Copy page link', icon: 'copy', onSelect: () => void copy(t)} as MenuItem] : []),
          'separator',
          {label: 'Delete', icon: 'trash', danger: true, onSelect: () => void askRemove(t)},
        ];
        return <Menu label={`Actions for ${t.name}`} items={items} />;
      },
    });
  }
  const add = canChange && (
    <Button icon="plus" onClick={() => setOpen('new')}>
      New team
    </Button>
  );
  return (
    <>
      <Card flush title="Teams" description="Hosts who work together, and who looks after them." actions={Boolean(teams.data?.items.length) && add}>
        <DataTable
          caption="Teams"
          columns={columns}
          rows={teams.data?.items}
          rowKey={t => t.id}
          loading={teams.isPending}
          error={teams.error}
          empty={
            <EmptyState icon="users" title="No teams yet" action={add}>
              Put hosts who work together in a team. It can have admins of its own, and a page with its people and services.
            </EmptyState>
          }
        />
      </Card>
      <TeamDrawer id={open} onClose={() => setOpen(null)} />
    </>
  );
}
