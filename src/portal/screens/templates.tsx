import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import type {MyGroups} from '../../lib/groups';
import {MANAGED_PARTS, type ManagedPart, type TemplateInput, type TemplateSummary} from '../../lib/managed';
import {ApiError} from '../api';
import {formatDuration} from '../booking-shared';
import {appointmentQuery} from '../queries';
import {useMe} from '../shared';
import {groupsQuery, teamApi, templateQuery, templatesQuery} from '../team-api';
import {Badge, Blank, Button, Card, Checkbox, type Column, DataTable, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, Menu, type MenuItem, Notice, ReadOnlyFields, Select, useConfirm, useToast} from '../ui';
import {AppointmentDrawer} from './appointment-form';

/**
 * The Templates tab on Appointments (`/site-api/templates`): a service made once, that hosts each have a copy of. The parts
 * locked here are the same on every copy; the hosts change the rest. `teams`: the ones a team's admin looks after, else [].
 */

const EVERY_HOST = '';

/** Who has a copy, and what is locked on it. */
function ShareDrawer({id, readOnly, teams, onClose}: {id: number | null; readOnly: boolean; teams: MyGroups['items']; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const abilities = useMe().data?.abilities;
  const detail = useQuery({...templateQuery(id ?? 0), enabled: id !== null});
  const all = useQuery({...groupsQuery, enabled: id !== null && !teams.length && Boolean(abilities?.manageGroups || abilities?.seeSetup)});
  const saved = detail.data?.template;
  const [locks, setLocks] = useState<ManagedPart[]>([]);
  const [team, setTeam] = useState(EVERY_HOST);
  const [forGroup, setForGroup] = useState(false);
  const [hosts, setHosts] = useState<number[]>([]);
  const [startLive, setStartLive] = useState(false);

  useEffect(() => {
    if (!saved) return;
    setLocks(saved.locks);
    setTeam(saved.group ? String(saved.group.id) : EVERY_HOST);
    setForGroup(saved.forGroup);
    setHosts(saved.copies.map(c => c.host.id));
    setStartLive(saved.startLive);
    save.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved, id]);

  const save = useMutation({
    mutationFn: (body: TemplateInput) => teamApi.shareTemplate(id!, body),
    onSuccess: ({template}) => {
      void queryClient.invalidateQueries({queryKey: ['templates']});
      void queryClient.invalidateQueries({queryKey: ['appointments']});
      toast.success(template.copies.length ? `${template.copies.length} ${template.copies.length === 1 ? 'host has' : 'hosts have'} a copy now.` : 'Saved. Nobody has a copy yet.');
      onClose();
    },
  });

  const options = teams.length ? teams.map(t => ({id: t.id, name: t.name})) : (all.data?.items ?? []);
  const sameTeam = team === (saved?.group ? String(saved.group.id) : EVERY_HOST);
  // Another team's people are read once it is saved there; a team's admin knows theirs already.
  const mine = teams.find(t => String(t.id) === team)?.members;
  const people = sameTeam ? (saved?.people ?? []) : (mine ?? []);
  const toggle = (host: number, on: boolean) => setHosts(current => (on ? [...current, host] : current.filter(x => x !== host)));
  const losing = saved ? saved.copies.filter(c => (forGroup ? !people.some(p => p.id === c.host.id) : !hosts.includes(c.host.id))) : [];
  /** Newly ticked, with copies that stay: what their hosts wrote there is replaced. */
  const locking = saved && saved.copies.length > losing.length ? MANAGED_PARTS.filter(p => locks.includes(p.part) && !saved.locks.includes(p.part)) : [];
  const fields = save.error instanceof ApiError ? save.error.fields : {};

  return (
    <Drawer
      open={id !== null}
      onClose={onClose}
      dismissible={!save.isPending}
      title={saved ? `Share “${saved.title}” with hosts` : 'Share with hosts'}
      description="Each host here gets their own copy, with their own page, hours and bookings."
      onSubmit={event => {
        event.preventDefault();
        if (!readOnly) save.mutate({locks, groupId: team ? Number(team) : null, forGroup: Boolean(team) && forGroup, hostIds: forGroup ? [] : hosts, startLive});
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            {readOnly ? 'Close' : 'Cancel'}
          </Button>
          {!readOnly && (
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={!saved}>
              Save
            </Button>
          )}
        </>
      }>
      {detail.isLoadingError ? (
        <ErrorNote error={detail.error} title="The template could not load" />
      ) : !saved ? (
        <LoadingBlock rows={5} />
      ) : (
        <ReadOnlyFields readOnly={readOnly}>
          <div className="form-stack appt-form">
            <fieldset className="form-section">
              <legend>Who has it</legend>
              <div className="form-stack">
                {(options.length > 0 || saved.group) && (
                  <Field id="f-template-team" label="Team" optional error={fields.groupId} hint="The team’s admins look after the template and its copies.">
                    <Select
                      id="f-template-team"
                      aria-describedby={fields.groupId ? 'f-template-team-error' : 'f-template-team-hint'}
                      value={team}
                      onChange={event => {
                        setTeam(event.target.value);
                        setHosts([]);
                        setForGroup(Boolean(event.target.value));
                      }}
                      options={[...(teams.length && saved.group ? [] : [{value: EVERY_HOST, label: teams.length ? 'Choose a team' : 'No team'}]), ...options.map(o => ({value: String(o.id), label: o.name}))]}
                    />
                  </Field>
                )}
                {team && <Checkbox label="Everybody in the team" description="Somebody who joins gets a copy; somebody who leaves lets go of theirs." checked={forGroup} onChange={setForGroup} />}
                {!forGroup &&
                  (people.length ? (
                    <div className="limit-services" role="group" aria-label="Hosts with a copy">
                      {people.map(p => (
                        <Checkbox key={p.id} label={p.name} checked={hosts.includes(p.id)} onChange={on => toggle(p.id, on)} />
                      ))}
                    </div>
                  ) : (
                    <p className="muted">{sameTeam ? 'There is nobody to choose yet.' : 'Save it first to choose single people of this team.'}</p>
                  ))}
                {fields.hostIds && (
                  <p className="field-error" role="alert">
                    {fields.hostIds}
                  </p>
                )}
                <Checkbox label="New copies take bookings at once" description="Off: a new copy starts as a draft, and its host puts it live." checked={startLive} onChange={setStartLive} />
                {losing.length > 0 && !readOnly && (
                  <Notice tone="warning">{`${losing.map(c => c.host.name).join(', ')} ${losing.length === 1 ? 'keeps their copy as a draft of their own' : 'keep their copies as drafts of their own'}. Bookings already made stay.`}</Notice>
                )}
              </div>
            </fieldset>
            <fieldset className="form-section">
              <legend>The same for everybody</legend>
              <p className="muted">Ticked: only the template changes it, on every copy at once. Not ticked: each host sets their own.</p>
              <div className="limit-services" data-whole="" role="group" aria-label="What is the same for everybody">
                {MANAGED_PARTS.map(p => (
                  <Checkbox key={p.part} label={p.label} checked={locks.includes(p.part)} onChange={on => setLocks(current => (on ? [...current, p.part] : current.filter(x => x !== p.part)))} />
                ))}
              </div>
              {locking.length > 0 && !readOnly && (
                <Notice tone="warning">{`Saving replaces what hosts set themselves on their copies with the template’s: ${locking.map(p => p.label).join('; ')}.`}</Notice>
              )}
            </fieldset>
            {save.error && !Object.keys(fields).length && <ErrorNote error={save.error} title="Not saved" />}
          </div>
        </ReadOnlyFields>
      )}
    </Drawer>
  );
}

/** `creating`, `onCreating`: "New template" in the page's header opens the form; without them the button is here. */
export function Templates({readOnly, teams, creating = false, onCreating}: {readOnly: boolean; teams: MyGroups['items']; creating?: boolean; onCreating?: (on: boolean) => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const list = useQuery(templatesQuery);
  const [chosen, setChosen] = useState<'new' | number | null>(null);
  const form = creating ? 'new' : chosen;
  const setForm = (next: 'new' | number | null) => {
    if (onCreating) onCreating(next === 'new');
    setChosen(onCreating && next === 'new' ? null : next);
  };
  const [share, setShare] = useState<number | null>(null);
  // Read anew each time: a save made on an older copy is refused.
  const openTemplate = (id: number) => {
    queryClient.removeQueries({queryKey: appointmentQuery(id).queryKey});
    setForm(id);
  };
  const editingId = typeof form === 'number' ? form : null;
  const editing = useQuery({...appointmentQuery(editingId ?? 0), enabled: editingId !== null});
  const remove = useMutation({
    mutationFn: (id: number) => teamApi.removeTemplate(id),
    onSuccess: () => Promise.all([queryClient.invalidateQueries({queryKey: ['templates']}), queryClient.invalidateQueries({queryKey: ['appointments']})]),
  });
  const askRemove = async (t: TemplateSummary) => {
    const done = await confirm({
      title: `Delete the template “${t.title}”?`,
      body: t.copies ? `Its ${t.copies === 1 ? 'copy becomes a draft of its host' : `${t.copies} copies become drafts of their hosts`}. Bookings already made stay.` : 'Nobody has a copy of it.',
      confirmLabel: 'Delete template',
      pendingLabel: 'Deleting…',
      action: () => remove.mutateAsync(t.id),
    });
    if (done) toast.success(`Deleted “${t.title}”.`);
  };
  const columns: Column<TemplateSummary>[] = [
    {
      key: 'title',
      header: 'Template',
      cell: t => (
        <button type="button" className="link-button cell-title" onClick={() => openTemplate(t.id)}>
          {t.title}
        </button>
      ),
    },
    {key: 'length', header: 'Length', width: 'shrink', cell: t => formatDuration(t.durationMin)},
    {
      key: 'who',
      header: 'Who has it',
      cell: t => (
        <span className="badges">
          <span>{t.copies ? `${t.copies} ${t.copies === 1 ? 'host' : 'hosts'}` : <Blank label="Nobody yet" />}</span>
          {t.group && <Badge tone="info">{t.forGroup ? `Everybody in ${t.group.name}` : t.group.name}</Badge>}
        </span>
      ),
    },
    {key: 'locks', header: 'Same for everybody', cell: t => (t.locks.length === MANAGED_PARTS.length ? 'Everything' : t.locks.length ? `${t.locks.length} of ${MANAGED_PARTS.length} parts` : <Blank label="Nothing" />)},
    {
      key: 'actions',
      header: 'Actions',
      actions: true,
      cell: t => {
        const items: MenuItem[] = [
          {label: readOnly ? 'View' : 'Edit', icon: readOnly ? 'eye' : 'pencil', onSelect: () => openTemplate(t.id)},
          {label: readOnly ? 'Who has it' : 'Share with hosts', icon: 'users', onSelect: () => setShare(t.id)},
          ...(readOnly ? [] : (['separator', {label: 'Delete', icon: 'trash', danger: true, onSelect: () => void askRemove(t)}] satisfies MenuItem[])),
        ];
        return <Menu label={`Actions for ${t.title}`} items={items} />;
      },
    },
  ];
  const add = !readOnly && (
    <Button icon="plus" onClick={() => setForm('new')}>
      New template
    </Button>
  );
  return (
    <div className="users-panel">
      {Boolean(list.data?.items.length) && add && !onCreating && <div className="toolbar admin-toolbar">{add}</div>}
      <Card flush>
        <DataTable
          caption="Templates"
          columns={columns}
          rows={list.data?.items}
          rowKey={t => t.id}
          loading={list.isPending}
          error={list.error}
          empty={
            <EmptyState icon="copy" title="No templates yet" action={add}>
              Make an appointment once and give hosts a copy each. You choose which parts are the same for everybody.
            </EmptyState>
          }
        />
      </Card>
      <AppointmentDrawer
        open={form !== null}
        mode={form === 'new' ? 'new' : 'edit'}
        template={form === 'new'}
        readOnly={readOnly}
        editing={editingId !== null ? (editing.data?.appointment ?? null) : null}
        loading={editingId !== null && editing.isPending}
        loadError={editingId !== null && editing.isLoadingError ? editing.error : null}
        teamId={teams[0]?.id}
        onClose={() => setForm(null)}
        onSaved={(appointment, created) => {
          void queryClient.invalidateQueries({queryKey: ['templates']});
          setForm(null);
          // Next: who gets one.
          if (created) setShare(appointment.id);
        }}
      />
      <ShareDrawer id={share} readOnly={readOnly} teams={teams} onClose={() => setShare(null)} />
    </div>
  );
}
