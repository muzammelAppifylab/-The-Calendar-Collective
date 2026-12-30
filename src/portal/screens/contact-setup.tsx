import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {useState} from 'react';

import {CONTACT_LIMITS as L, type FieldKind, type NamedItem, type StageEnd} from '../../lib/contacts';
import {ApiError} from '../api';
import {contactApi, contactSetupQuery, type SetupPart} from '../contact-api';
import {useMe} from '../shared';
import {Button, buttonClass, Card, Drawer, ErrorNote, Field, LoadingBlock, Menu, Modal, Select, Switch, useConfirm, useForm, useToast} from '../ui';

/** "Set up": the owner's own fields, the lists, and deals, all in one drawer. Everything applies at once. */

const KINDS: {value: FieldKind; label: string}[] = [
  {value: 'text', label: 'Text'},
  {value: 'number', label: 'Number'},
  {value: 'date', label: 'Date'},
  {value: 'choice', label: 'A choice from a list'},
];
const kindLabel = (kind: FieldKind) => KINDS.find(k => k.value === kind)!.label;

/** What a deal in a stage is. Automations leave one that is closed where it is. */
const ENDS: {value: StageEnd | ''; label: string}[] = [
  {value: '', label: 'Still going on'},
  {value: 'won', label: 'Closed: won'},
  {value: 'lost', label: 'Closed: lost'},
];

const WORDS: Record<SetupPart, {one: string; add: string; max: number; long: number; remove: string}> = {
  fields: {one: 'field', add: 'Add field', max: L.fields, long: L.label, remove: 'What is filled in there is deleted for everybody.'},
  lists: {one: 'list', add: 'Add list', max: L.lists, long: L.label, remove: 'The people on it stay in your contacts. An automation that uses this list does nothing from then on.'},
  stages: {one: 'stage', add: 'Add stage', max: L.stages, long: L.stage, remove: 'Its deals move to the stage you choose.'},
};

type Item = NamedItem & {kind?: FieldKind; options?: string[]; closed?: StageEnd | null};
type ItemKeys = 'name' | 'kind' | 'options' | 'closed';
const optionsOf = (text: string) => text.split('\n').map(x => x.trim()).filter(Boolean);

/** Add one, or change its name (and a choice's options). */
export function ItemForm({part, item, onAdded, onClose}: {part: SetupPart; item: Item | null; onAdded?: (id: number) => void; onClose: () => void}) {
  const words = WORDS[part];
  const queryClient = useQueryClient();
  const form = useForm({name: item?.name ?? '', kind: item?.kind ?? 'text', options: (item?.options ?? []).join('\n'), closed: item?.closed ?? ''} as Record<ItemKeys, string>, {
    name: [v => (v.trim() ? null : 'Enter a name.')],
    options: [],
  });
  const choice = part === 'fields' && form.values.kind === 'choice';
  const save = useMutation<{id?: number}, Error, Record<ItemKeys, string>>({
    mutationFn: async v => {
      const options = {...(choice ? {options: optionsOf(v.options)} : {}), ...(part === 'stages' ? {closed: (v.closed || null) as StageEnd | null} : {})};
      if (item) {
        await contactApi.editItem(part, item.id, {name: v.name, ...options});
        return {};
      }
      return contactApi.addItem(part, {name: v.name, ...(part === 'fields' ? {kind: v.kind as FieldKind} : {}), ...options});
    },
    onSuccess: ({id}) => {
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      if (id) onAdded?.(id);
      onClose();
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });
  const submit = form.submit(v => {
    if (choice && !optionsOf(v.options).length) return form.setServerErrors({options: 'Add at least one choice.'});
    save.mutate(v);
  });
  return (
    <Modal open onClose={onClose} dismissible={!save.isPending} size="sm" title={item ? `Edit ${words.one}` : `New ${words.one}`}>
      <form className="form-stack" noValidate onSubmit={submit}>
        <Field id="f-name" label="Name" error={form.error('name')}>
          <input {...form.field('name')} type="text" autoComplete="off" maxLength={words.long} />
        </Field>
        {part === 'fields' && !item && (
          <Field id="f-kind" label="What it holds" error={form.error('kind')} hint="This can’t be changed later.">
            <Select {...form.field('kind')} options={KINDS} />
          </Field>
        )}
        {part === 'stages' && (
          <Field id="f-closed" label="A deal here is" error={form.error('closed')} hint="Automations never move a deal out of a closed stage.">
            <Select {...form.field('closed')} options={ENDS} />
          </Field>
        )}
        {choice && (
          <Field id="f-options" label="Choices" error={form.error('options')} hint="One on each line.">
            <textarea {...form.field('options')} rows={5} />
          </Field>
        )}
        {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} />}
        <div className="form-actions contact-form-end">
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            {item ? 'Save' : words.add}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Removing a stage: where its deals go. */
function RemoveStage({stage, others, onClose}: {stage: NamedItem; others: NamedItem[]; onClose: () => void}) {
  const queryClient = useQueryClient();
  const [to, setTo] = useState(String(others[0]!.id));
  const remove = useMutation({
    mutationFn: () => contactApi.removeItem('stages', stage.id, Number(to)),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      void queryClient.invalidateQueries({queryKey: ['automations']});
      onClose();
    },
  });
  return (
    <Modal
      open
      onClose={onClose}
      dismissible={!remove.isPending}
      size="sm"
      title={`Remove ${stage.name}?`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={remove.isPending}>
            Cancel
          </Button>
          <Button variant="danger" pending={remove.isPending} pendingLabel="Removing…" onClick={() => remove.mutate()}>
            Remove stage
          </Button>
        </>
      }>
      <Field id="stage-to" label="Move its deals to" hint="Deals are never deleted with their stage. Automations that move deals to it move them there too.">
        <Select id="stage-to" aria-describedby="stage-to-hint" value={to} onChange={event => setTo(event.target.value)} options={others.map(s => ({value: String(s.id), label: s.name}))} />
      </Field>
      {remove.error && <ErrorNote error={remove.error} />}
    </Modal>
  );
}

/** One of the three: its items in order, each with a menu, and "Add". */
function Items({part, items, readOnly}: {part: SetupPart; items: Item[]; readOnly: boolean}) {
  const words = WORDS[part];
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Item | 'new' | null>(null);
  const [removing, setRemoving] = useState<NamedItem | null>(null);
  const saved = () => queryClient.invalidateQueries({queryKey: ['contacts']});
  const order = useMutation({
    mutationFn: (ids: number[]) => contactApi.orderItems(part, ids),
    onSettled: saved,
    onError: error => toast.danger(error.message),
  });
  const move = (at: number, by: number) => {
    const ids = items.map(i => i.id);
    [ids[at], ids[at + by]] = [ids[at + by]!, ids[at]!];
    order.mutate(ids);
  };
  return (
    <>
      {items.length ? (
        <ul className="list" aria-label={`Your ${part}`}>
          {items.map((item, at) => (
            <li key={item.id} className="list-row">
              <span className="list-row-text">
                <span className="list-row-title">{item.name}</span>
                {item.kind && <span className="list-row-sub">{item.kind === 'choice' ? item.options!.join(', ') : kindLabel(item.kind)}</span>}
                {item.closed && <span className="list-row-sub">{ENDS.find(e => e.value === item.closed)!.label}</span>}
              </span>
              {!readOnly && (
                <Menu
                  label={`Actions for ${item.name}`}
                  disabled={order.isPending}
                  items={[
                    {label: 'Edit', icon: 'pencil', onSelect: () => setEditing(item)},
                    {label: 'Move up', icon: 'arrow-up', disabled: at === 0, onSelect: () => move(at, -1)},
                    {label: 'Move down', icon: 'arrow-down', disabled: at === items.length - 1, onSelect: () => move(at, 1)},
                    'separator',
                    {
                      label: 'Remove',
                      icon: 'trash',
                      danger: true,
                      disabled: part === 'stages' && items.length < 2,
                      onSelect: () =>
                        part === 'stages'
                          ? setRemoving(item)
                          : void confirm({title: `Remove ${item.name}?`, body: words.remove, confirmLabel: `Remove ${words.one}`, pendingLabel: 'Removing…', action: () => contactApi.removeItem(part, item.id).then(saved)}),
                    },
                  ]}
                />
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="list-row muted">None yet.</p>
      )}
      {!readOnly && (
        <div className="contact-setup-add">
          <Button variant="secondary" size="sm" icon="plus" disabled={items.length >= words.max} onClick={() => setEditing('new')}>
            New {words.one}
          </Button>
          {items.length >= words.max && <span className="muted">That is the most you can have.</span>}
        </div>
      )}
      {editing && <ItemForm part={part} item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {removing && <RemoveStage stage={removing} others={items.filter(i => i.id !== removing.id)} onClose={() => setRemoving(null)} />}
    </>
  );
}

export function ContactSetupDrawer({readOnly, onClose}: {readOnly: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const setup = useQuery(contactSetupQuery);
  const abilities = useMe().data?.abilities;
  const deals = useMutation({
    mutationFn: contactApi.switchDeals,
    onSuccess: next => {
      queryClient.setQueryData(contactSetupQuery.queryKey, next);
      toast.success(next.deals.on ? 'Deals are on.' : 'Deals are off.');
      void queryClient.invalidateQueries({queryKey: ['contacts']});
    },
    onError: error => toast.danger(error.message),
  });
  const s = setup.data;
  return (
    <Drawer
      open
      onClose={onClose}
      title="Set up contacts"
      description="What your team keeps about people. Clients never see any of it."
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }>
      {setup.error && !s ? (
        <ErrorNote error={setup.error} />
      ) : !s ? (
        <LoadingBlock rows={5} />
      ) : (
        <>
          <Card title="Your own fields" description="Extra details to fill in on a person." flush>
            <Items part="fields" items={s.fields} readOnly={readOnly} />
          </Card>
          <Card title="Lists" description="Put people together, then filter by list." flush>
            <Items part="lists" items={s.lists} readOnly={readOnly} />
          </Card>
          <Card title="Deals" flush>
            <div className="contact-setup-switch">
              <Switch
                label="Keep track of deals"
                description="A Deals tab for your team: what may be sold to whom, stage by stage. Turning it off hides them and keeps them."
                checked={s.deals.on}
                pending={deals.isPending}
                disabled={readOnly}
                onChange={on => deals.mutate(on)}
              />
            </div>
            {s.deals.on && <Items part="stages" items={s.deals.stages} readOnly={readOnly} />}
          </Card>
          {(abilities?.manageAppointments || abilities?.manageOwnAppointments || abilities?.seeSetup) && (
            <Card
              title="Automations"
              description="When somebody books, comes or cancels: put them on a list, remind the host or move their deal, by itself."
              actions={
                <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/emails">
                  Open automations
                </Link>
              }
            />
          )}
        </>
      )}
    </Drawer>
  );
}
