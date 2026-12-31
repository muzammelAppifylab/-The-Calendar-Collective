import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {type HostTag, TAG_LIMITS as L, type TagInput, type TagUses} from '../../lib/host-tags';
import {ApiError} from '../api';
import {useMe} from '../shared';
import {tagApi, tagPeopleQuery, tagsQuery} from '../tag-api';
import {Blank, Button, Card, Checkbox, type Column, DataTable, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, Menu, useConfirm, useForm, useToast} from '../ui';

/**
 * Under Users, Teams: what hosts speak or know ("Language: French", "Skill: Tax") and who has each. A round-robin service
 * can match its clients by it (`match-hosts.tsx`), and so can the rules of a form.
 */

const EMPTY = {kind: '', name: ''};
const RULES = {
  kind: [(v: string) => (v.trim() ? null : 'Say what it is, like Language.')],
  name: [(v: string) => (v.trim() ? null : 'Give it a name, like French.')],
};

/** What a deleted tag does to the automations that look at its answer. */
function automationsText({automations: n, off}: TagUses): string {
  if (!n) return '';
  const uses = n === 1 ? ' 1 automation looks at this answer.' : ` ${n} automations look at this answer.`;
  const stays = n - off;
  return [
    uses,
    off ? `${off === n ? (n === 1 ? 'It is' : 'They are') : `${off} of them ${off === 1 ? 'is' : 'are'}`} for clients who did not choose it, and will be switched off so that not everybody gets ${off === 1 ? 'it' : 'them'}.` : '',
    stays ? `${stays === n ? (n === 1 ? 'It' : 'They') : 'The rest'} will no longer run for new bookings.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

const offText = (n: number) => (n === 1 ? '1 automation that looked at its answer is switched off.' : `${n} automations that looked at its answer are switched off.`);

export function TagDrawer({tag, kinds, onClose}: {tag: HostTag | 'new' | null; kinds: string[]; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const old = tag !== null && tag !== 'new' ? tag : null;
  const people = useQuery({...tagPeopleQuery, enabled: tag !== null});
  const form = useForm(EMPTY, RULES);
  const [chosen, setChosen] = useState<number[]>([]);
  const save = useMutation({
    mutationFn: (body: TagInput) => tagApi.save(old?.id ?? null, body),
    onSuccess: ({tag: saved, automationsOff}) => {
      void queryClient.invalidateQueries({queryKey: ['host-tags']});
      void queryClient.invalidateQueries({queryKey: ['appointments']});
      toast.success(`“${saved.name}” is saved.${automationsOff ? ` ${offText(automationsOff)}` : ''}`);
      onClose();
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });
  useEffect(() => {
    if (tag === null) return;
    form.reset(old ? {kind: old.kind, name: old.name} : EMPTY);
    setChosen(old?.people ?? []);
    save.reset();
    // Filled when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tag]);

  // Whoever has it and has left stays until they are taken off, so nobody disappears unseen.
  const list = people.data?.items ?? [];
  const gone = chosen.filter(id => !list.some(p => p.id === id));
  const changed = !old || form.values.kind.trim() !== old.kind || form.values.name.trim() !== old.name || [...chosen].sort().join() !== [...old.people].sort().join();
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  return (
    <Drawer
      open={tag !== null}
      onClose={onClose}
      dismissible={!save.isPending}
      title={old ? `Edit ${old.name}` : 'New skill or language'}
      description="Clients can be matched to the hosts who have it."
      onSubmit={form.submit(v => save.mutate({kind: v.kind.trim(), name: v.name.trim(), people: chosen}))}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={people.isPending || !changed}>
            Save
          </Button>
        </>
      }>
      <div className="form-stack appt-form">
        <Field id="f-kind" label="Kind" error={form.error('kind')} hint="Like Language, Skill or Region.">
          <input {...form.field('kind')} type="text" autoComplete="off" maxLength={L.kind} list="tag-kinds" />
        </Field>
        <datalist id="tag-kinds">
          {kinds.map(k => (
            <option key={k} value={k} />
          ))}
        </datalist>
        <Field id="f-name" label="Name" error={form.error('name')} hint="Written as the client picks it in your question.">
          <input {...form.field('name')} type="text" autoComplete="off" maxLength={L.name} placeholder="French" />
        </Field>
        <fieldset className="form-section">
          <legend>Who has it</legend>
          {people.isLoadingError ? (
            <ErrorNote error={people.error} title="The people could not load" />
          ) : people.isPending ? (
            <LoadingBlock rows={3} />
          ) : (
            <div className="form-stack">
              {!list.length && <p className="muted">No hosts yet. Give somebody a role like Host first.</p>}
              {list.map(p => (
                <Checkbox key={p.id} label={p.name} checked={chosen.includes(p.id)} onChange={on => setChosen(on ? [...chosen, p.id] : chosen.filter(id => id !== p.id))} />
              ))}
              {gone.length > 0 && (
                <p className="muted">
                  {gone.length === 1 ? 'Somebody who has left has it too.' : `${gone.length} people who have left have it too.`}{' '}
                  <Button variant="link" onClick={() => setChosen(chosen.filter(id => !gone.includes(id)))}>
                    Take them off
                  </Button>
                </p>
              )}
              {fields.people && (
                <p className="field-error" role="alert">
                  {fields.people}
                </p>
              )}
            </div>
          )}
        </fieldset>
        {save.error && !Object.keys(fields).length && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Drawer>
  );
}

export function HostTags() {
  const canChange = Boolean(useMe().data?.abilities.manageHostProfiles);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const tags = useQuery(tagsQuery);
  const people = useQuery(tagPeopleQuery);
  const [open, setOpen] = useState<HostTag | 'new' | null>(null);
  const remove = useMutation({mutationFn: (id: number) => tagApi.remove(id), onSuccess: () => {
    void queryClient.invalidateQueries({queryKey: ['appointments']});
    return queryClient.invalidateQueries({queryKey: ['host-tags']});
  }});
  const nameOf = (id: number) => people.data?.items.find(p => p.id === id)?.name;

  const askRemove = async (tag: HostTag) => {
    let uses: TagUses;
    try {
      uses = await tagApi.uses(tag.id);
    } catch (error) {
      return toast.danger(error instanceof Error ? error.message : 'That did not work. Try again.');
    }
    const done = await confirm({
      title: `Delete “${tag.name}”?`,
      body: `Services that match by it stop offering it as an answer. A question left with only one answer is removed too. Bookings stay as they are.${automationsText(uses)}`,
      confirmLabel: 'Delete',
      pendingLabel: 'Deleting…',
      action: () => remove.mutateAsync(tag.id),
    });
    if (done) toast.success(`Deleted “${tag.name}”.`);
  };
  const columns: Column<HostTag>[] = [
    {key: 'name', header: 'Name', cell: t => <span className="cell-title">{t.name}</span>},
    {key: 'kind', header: 'Kind', cell: t => t.kind},
    {
      key: 'people',
      header: 'Who has it',
      cell: t => {
        const names = t.people.map(nameOf).filter(Boolean);
        if (!t.people.length) return <Blank label="Nobody yet" />;
        return names.length && names.length <= 4 ? names.join(', ') : `${t.people.length} people`;
      },
    },
  ];
  if (canChange) {
    columns.push({
      key: 'actions',
      header: 'Actions',
      actions: true,
      cell: t => (
        <Menu
          label={`Actions for ${t.name}`}
          items={[{label: 'Edit', icon: 'pencil', onSelect: () => setOpen(t)}, 'separator', {label: 'Delete', icon: 'trash', danger: true, onSelect: () => void askRemove(t)}]}
        />
      ),
    });
  }
  const add = canChange && (
    <Button icon="plus" onClick={() => setOpen('new')}>
      New skill or language
    </Button>
  );
  return (
    <>
      <Card flush title="Skills and languages" description="What your hosts speak or know, to give each client the right one." actions={Boolean(tags.data?.items.length) && add}>
        <DataTable
          caption="Skills and languages"
          columns={columns}
          rows={tags.data?.items}
          rowKey={t => t.id}
          loading={tags.isPending}
          error={tags.error}
          empty={
            <EmptyState icon="user" title="Nothing here yet" action={add}>
              Say who speaks French or knows tax, and a round-robin service can give each client the right host.
            </EmptyState>
          }
        />
      </Card>
      <TagDrawer tag={open} kinds={[...new Set((tags.data?.items ?? []).map(t => t.kind))]} onClose={() => setOpen(null)} />
    </>
  );
}
