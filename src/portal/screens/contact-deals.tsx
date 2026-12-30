import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {type ContactCard, CONTACT_LIMITS as L, type Deal, dealMoney, type NamedItem, parseDealAmount} from '../../lib/contacts';
import {toDecimal} from '../../platform/payment-providers/money';
import {ApiError} from '../api';
import {contactApi, contactSetupQuery, dealBoardQuery, dealChoicesQuery, type DealPayload} from '../contact-api';
import {Button, Card, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, Menu, SegmentedControl, Select, Toolbar, useConfirm, useForm, useToast} from '../ui';

/** A day without a time: the same day whatever the time zone. */
export const dayText = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'});

const dealFacts = (d: Deal) => [d.amountMinor !== null && d.currency ? dealMoney(d.amountMinor, d.currency) : null, d.expectedOn ? `expected ${dayText(d.expectedOn)}` : null, d.owner ? (d.owner.name ?? 'Somebody who left') : null].filter(Boolean).join(' · ');

/** Add a deal to a contact, or change one. */
export function DealForm({contactId, deal, stages, onClose}: {contactId: string; deal: Deal | null; stages: NamedItem[]; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const choices = useQuery(dealChoicesQuery);
  const form = useForm(
    {
      title: deal?.title ?? '',
      amount: deal?.amountMinor !== null && deal?.currency ? toDecimal(deal.amountMinor, deal.currency) : '',
      currency: deal?.currency ?? '',
      stageId: String(deal?.stageId ?? stages[0]?.id ?? ''),
      expectedOn: deal?.expectedOn ?? '',
      ownerId: String(deal?.owner?.id ?? ''),
    },
    {title: [v => (v.trim() ? null : 'Give the deal a name.')], currency: [v => (!v.trim() || /^[A-Za-z]{3}$/.test(v.trim()) ? null : 'Use a three-letter code, like USD.')]}
  );
  const currency = (form.values.currency.trim() || choices.data?.currency || 'USD').toUpperCase();
  const save = useMutation({
    mutationFn: (body: DealPayload): Promise<unknown> => (deal ? contactApi.editDeal(deal.id, deal.version, body) : contactApi.addDeal(contactId, body)),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['contacts']});
      toast.success(deal ? 'Deal saved.' : 'Deal added.');
      onClose();
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      form.setServerErrors(error.fields);
      if (error.status === 409) void queryClient.invalidateQueries({queryKey: ['contacts']});
    },
  });
  const submit = form.submit(v => {
    const amount = v.amount.trim() ? parseDealAmount(v.amount, currency) : null;
    if (amount && 'error' in amount) return form.setServerErrors({amount: amount.error});
    save.mutate({
      title: v.title,
      // Only when it changed: the activity then says the deal moved.
      ...(deal && Number(v.stageId) === deal.stageId ? {} : {stageId: Number(v.stageId)}),
      amountMinor: amount ? amount.minor : null,
      currency: amount ? currency : null,
      expectedOn: v.expectedOn || null,
      ownerId: v.ownerId ? Number(v.ownerId) : null,
    });
  });
  const people = choices.data?.people ?? [];
  const gone = deal?.owner && !people.some(p => p.id === deal.owner!.id) ? [{value: String(deal.owner.id), label: deal.owner.name ?? 'Somebody who left'}] : [];
  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!save.isPending}
      title={deal ? 'Edit deal' : 'New deal'}
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            {deal ? 'Save' : 'Add deal'}
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-title" label="What is it about?" error={form.error('title')}>
          <input {...form.field('title')} type="text" autoComplete="off" maxLength={L.dealTitle} placeholder="Website redesign" />
        </Field>
        <Field id="f-stageId" label="Stage" error={form.error('stageId')}>
          <Select {...form.field('stageId')} options={stages.map(s => ({value: String(s.id), label: s.name}))} />
        </Field>
        <div className="contact-when">
          <Field id="f-amount" label="Amount" optional error={form.error('amount')}>
            <input {...form.field('amount')} type="text" inputMode="decimal" autoComplete="off" maxLength={16} placeholder="1400" />
          </Field>
          <Field id="f-currency" label="Currency" optional error={form.error('currency')}>
            <input {...form.field('currency')} type="text" autoComplete="off" maxLength={3} placeholder={currency} />
          </Field>
        </div>
        <Field id="f-expectedOn" label="Expected on" optional error={form.error('expectedOn')} hint="The day you think it is decided.">
          <input {...form.field('expectedOn')} type="date" />
        </Field>
        <Field id="f-ownerId" label="Who looks after it" optional error={form.error('ownerId')}>
          <Select {...form.field('ownerId')} options={[{value: '', label: 'Nobody yet'}, ...gone, ...people.map(p => ({value: String(p.id), label: p.name}))]} />
        </Field>
        {choices.error && <ErrorNote error={choices.error} />}
        {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} />}
      </div>
    </Drawer>
  );
}

/** A deal's menu: change it, move it, delete it. */
function DealMenu({deal, stages, onEdit}: {deal: Deal; stages: NamedItem[]; onEdit: () => void}) {
  const others = stages.filter(s => s.id !== deal.stageId);
  const {move, remove, moving} = useDealActions();
  return (
    <Menu
      label={`Actions for ${deal.title}`}
      disabled={moving}
      items={[
        {label: 'Edit', icon: 'pencil', onSelect: onEdit},
        ...(others.length ? ['separator' as const] : []),
        ...others.map(s => ({label: `Move to ${s.name}`, icon: 'arrow-right' as const, onSelect: () => move(deal, s.id)})),
        'separator',
        {label: 'Delete', icon: 'trash', danger: true, onSelect: () => remove(deal)},
      ]}
    />
  );
}

function useDealActions() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const saved = () => queryClient.invalidateQueries({queryKey: ['contacts']});
  const put = useMutation({
    mutationFn: ({deal, stageId}: {deal: Deal; stageId: number}) => contactApi.editDeal(deal.id, deal.version, {stageId}),
    // Also after a refusal: somebody else moved it first, show where it is.
    onSettled: saved,
    onError: error => toast.danger(error.message),
  });
  return {
    moving: put.isPending,
    move: (deal: Deal, stageId: number) => put.mutate({deal, stageId}),
    remove: (deal: Deal) => void confirm({title: `Delete ${deal.title}?`, body: 'This can’t be undone.', confirmLabel: 'Delete deal', pendingLabel: 'Deleting…', action: () => contactApi.deleteDeal(deal.id).then(saved)}),
  };
}

/** The deals of one contact, in their drawer. */
export function DealsCard({id, card}: {id: string; card: ContactCard}) {
  const setup = useQuery(contactSetupQuery);
  const [editing, setEditing] = useState<Deal | 'new' | null>(null);
  const deals = setup.data?.deals;
  if (!deals?.on) return null;
  const stageName = (stage: number) => deals.stages.find(s => s.id === stage)?.name ?? '';
  return (
    <Card
      title="Deals"
      actions={
        card.canEdit && (
          <Button variant="secondary" size="sm" icon="plus" onClick={() => setEditing('new')}>
            New deal
          </Button>
        )
      }
      flush>
      {card.deals.length ? (
        <ul className="list" aria-label="Deals">
          {card.deals.map(d => (
            <li key={d.id} className="list-row">
              <span className="list-row-text">
                <span className="list-row-title">{d.title}</span>
                <span className="list-row-sub">{[stageName(d.stageId), dealFacts(d)].filter(Boolean).join(' · ')}</span>
              </span>
              {card.canEdit && <DealMenu deal={d} stages={deals.stages} onEdit={() => setEditing(d)} />}
            </li>
          ))}
        </ul>
      ) : (
        <p className="list-row muted">No deals yet.</p>
      )}
      {editing && <DealForm contactId={id} deal={editing === 'new' ? null : editing} stages={deals.stages} onClose={() => setEditing(null)} />}
    </Card>
  );
}

/** One stage of the board: what is in it, and a place to drop a deal. */
function StageColumn({stage, stages, mine, readAt, dragging, onDrag, onOpen, onEdit}: {
  stage: {id: number; name: string; count: number; totals: {currency: string; amountMinor: number}[]; items: Deal[]; nextCursor: string | null};
  stages: NamedItem[];
  mine: boolean;
  /** When the board was last read. */
  readAt: number;
  dragging: Deal | null;
  onDrag: (deal: Deal | null) => void;
  onOpen: (id: string) => void;
  onEdit: (deal: Deal) => void;
}) {
  const {move} = useDealActions();
  const [over, setOver] = useState(false);
  const [older, setOlder] = useState<{items: Deal[]; nextCursor: string | null} | null>(null);
  const more = useMutation({
    mutationFn: (cursor: string) => contactApi.moreDeals(stage.id, cursor, mine),
    onSuccess: page => setOlder(now => ({items: [...(now?.items ?? []), ...page.items], nextCursor: page.nextCursor})),
  });
  // A change starts the older pages over: they come from before it.
  useEffect(() => setOlder(null), [readAt]);
  const takes = dragging !== null && dragging.stageId !== stage.id;
  const next = older ? older.nextCursor : stage.nextCursor;
  const items = [...stage.items, ...(older?.items.filter(d => !stage.items.some(x => x.id === d.id)) ?? [])];
  return (
    <section
      className="deal-stage"
      aria-label={stage.name}
      data-over={over && takes ? '' : undefined}
      onDragOver={event => {
        if (!takes) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={event => !event.currentTarget.contains(event.relatedTarget as Node | null) && setOver(false)}
      onDrop={event => {
        event.preventDefault();
        setOver(false);
        if (takes) move(dragging, stage.id);
        onDrag(null);
      }}>
      <header className="deal-stage-head">
        <h3>
          {stage.name} <span className="muted num">{stage.count}</span>
        </h3>
        {stage.totals.length > 0 && <p className="muted num">{stage.totals.map(t => dealMoney(t.amountMinor, t.currency)).join(' + ')}</p>}
      </header>
      {items.length ? (
        <ul className="deal-list">
          {items.map(d => (
            <li
              key={d.id}
              className="deal"
              draggable={d.canEdit}
              onDragStart={event => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', d.title);
                onDrag(d);
              }}
              onDragEnd={() => onDrag(null)}>
              <div className="deal-text">
                <p className="deal-title">{d.title}</p>
                <button type="button" className="link-button" onClick={() => onOpen(d.contact.id)}>
                  {d.contact.name}
                </button>
                {dealFacts(d) && <p className="deal-facts muted">{dealFacts(d)}</p>}
              </div>
              {d.canEdit && <DealMenu deal={d} stages={stages} onEdit={() => onEdit(d)} />}
            </li>
          ))}
        </ul>
      ) : (
        <p className="deal-none muted">Nothing here.</p>
      )}
      {more.error && <ErrorNote error={more.error} />}
      {next && (
        <Button variant="ghost" size="sm" pending={more.isPending} pendingLabel="Loading…" onClick={() => more.mutate(next)}>
          Show more
        </Button>
      )}
    </section>
  );
}

/** The Deals tab: a column per stage; on a phone, the stages under each other. Drag a deal, or use its menu. */
export function DealsBoard({onOpen}: {onOpen: (id: string) => void}) {
  const [mine, setMine] = useState(false);
  const [dragging, setDragging] = useState<Deal | null>(null);
  const [editing, setEditing] = useState<Deal | null>(null);
  const board = useQuery(dealBoardQuery(mine));
  const stages = board.data?.stages;
  return (
    <>
      {(mine || stages?.some(s => s.count)) && (
        <Toolbar>
          <SegmentedControl
            label="Whose deals"
            value={mine ? 'mine' : 'all'}
            onChange={value => setMine(value === 'mine')}
            options={[
              {value: 'all', label: 'All deals'},
              {value: 'mine', label: 'Mine'},
            ]}
          />
        </Toolbar>
      )}
      {board.error && !stages ? (
        <ErrorNote error={board.error} />
      ) : !stages ? (
        <LoadingBlock rows={4} />
      ) : stages.every(s => !s.count) ? (
        <Card>
          <EmptyState icon="briefcase" title={mine ? 'You look after no deals' : 'No deals yet'}>
            {mine ? 'Edit a deal to choose who looks after it.' : 'Open a person under People and choose “New deal”.'}
          </EmptyState>
        </Card>
      ) : (
        <div className="deal-board" tabIndex={0} role="group" aria-label="Deals by stage">
          {stages.map(s => (
            <StageColumn key={`${s.id}-${mine}`} stage={s} stages={stages} mine={mine} readAt={board.dataUpdatedAt} dragging={dragging} onDrag={setDragging} onOpen={onOpen} onEdit={setEditing} />
          ))}
        </div>
      )}
      {editing && stages && <DealForm contactId={editing.contact.id} deal={editing} stages={stages} onClose={() => setEditing(null)} />}
    </>
  );
}
