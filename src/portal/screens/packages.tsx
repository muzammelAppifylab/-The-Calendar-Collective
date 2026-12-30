import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {rules} from '../../lib/rules';
import {type BoughtPackage, ENTRY_WORDS, PACKAGE_WORDS, type PackageAdmin, type PackageInput, type PackageState, SALE_LIMITS as L, type ValidUnit, validText, visitsText} from '../../lib/sales';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {formatWhen, localDateKey} from '../booking-shared';
import {boughtPackageQuery, packageBuyersQuery, packageServicesQuery, packagesQuery} from '../queries';
import {Badge, Button, Card, Checkbox, type Column, DataTable, DefinitionList, Drawer, EmptyState, ErrorNote, Field, FormattedTextarea, FormGroup, LoadingBlock, LoadMore, Menu, Notice, Select, Switch, useForm, useToast} from '../ui';
import {dayText, moneyText, PriceSelect, SalePayments} from './sale-parts';

/**
 * Packages (the "Packages" tab of Payments, `/site-api/packages/admin`): visits clients pay for in advance, who bought them,
 * and each one's lines, which staff can correct with a reason.
 */
const TONES: Record<PackageState, 'success' | 'neutral' | 'warning'> = {open: 'success', used: 'neutral', expired: 'warning', refunded: 'neutral'};

type Values = {name: string; description: string; visits: string; priceKey: string; validFor: string; validUnit: string};
const EMPTY: Values = {name: '', description: '', visits: '5', priceKey: '', validFor: '6', validUnit: 'MONTHS'};
const whole = (v: string) => (/^\d{1,4}$/.test(v.trim()) && Number(v) > 0 ? null : 'Enter a whole number.');

/** `editing`: null = a new one. */
function PackageDrawer({open, editing, onClose}: {open: boolean; editing: PackageAdmin | null; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const services = useQuery({...packageServicesQuery, enabled: open});
  const [ids, setIds] = useState<number[]>([]);
  const [onSale, setOnSale] = useState(false);
  const form = useForm<Values>(EMPTY, {
    name: [rules.required('Name the package.')],
    visits: [whole],
    priceKey: [rules.required('Choose a price.')],
    validFor: [whole],
  });
  const save = useMutation({
    mutationFn: (body: PackageInput) => bookingApi.savePackage(editing?.id ?? null, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['packages']});
      toast.success(editing ? 'Saved.' : onSale ? 'Package is on sale.' : 'Package made. It isn’t on sale yet.');
      onClose();
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });
  useEffect(() => {
    if (!open) return;
    save.reset();
    form.reset(editing ? {name: editing.name, description: editing.description, visits: String(editing.visits), priceKey: editing.priceKey, validFor: String(editing.validFor), validUnit: editing.validUnit} : EMPTY);
    setIds(editing?.serviceIds ?? []);
    setOnSale(editing?.onSale ?? false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing?.id]);
  const locked = editing?.locked === true;
  const body = (v: Values): PackageInput => ({name: v.name.trim(), description: v.description.trim(), visits: Number(v.visits), priceKey: v.priceKey, validFor: Number(v.validFor), validUnit: v.validUnit as ValidUnit, serviceIds: [...ids].sort((a, b) => a - b), onSale});
  const stored = editing && {name: editing.name, description: editing.description, visits: editing.visits, priceKey: editing.priceKey, validFor: editing.validFor, validUnit: editing.validUnit, serviceIds: [...editing.serviceIds].sort((a, b) => a - b), onSale: editing.onSale};
  const same = stored !== null && JSON.stringify(body(form.values)) === JSON.stringify(stored);
  // One it covers that isn't among those to choose from any more (deleted): still listed, so it can be unticked.
  const listed = services.data?.items ?? [];
  const covered = [...listed, ...(editing?.services ?? []).filter(s => !listed.some(l => l.id === s.id))];
  const close = () => {
    if (!save.isPending) onClose();
  };
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      title={editing ? 'Edit package' : 'New package'}
      description="Several visits a client pays for at once, then books one by one."
      onSubmit={form.submit(v => save.mutate(body(v)))}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={same}>
            {editing ? 'Save' : 'Make package'}
          </Button>
        </>
      }>
      <div className="form-stack">
        {locked && <Notice tone="info">Somebody bought this one, so its visits, services and time stay as they are. For something else, make a new package.</Notice>}
        <Field id="f-name" label="Name" hint="Clients see this, like “5 massages”." error={form.error('name')}>
          <input {...form.field('name')} maxLength={L.title} />
        </Field>
        <Field id="f-description" label="About it" optional error={form.error('description')}>
          <FormattedTextarea {...form.field('description')} rows={3} maxLength={L.description} />
        </Field>
        <Field id="f-visits" label="Visits" error={form.error('visits')}>
          <input {...form.field('visits')} inputMode="numeric" maxLength={3} disabled={locked} />
        </Field>
        <Field id="f-priceKey" label="Price of the whole package" hint="Prices are made on the Set up tab." error={form.error('priceKey')}>
          <PriceSelect {...form.field('priceKey')} />
        </Field>
        <div className="form-grid">
          <Field id="f-validFor" label="Good for" error={form.error('validFor')}>
            <input {...form.field('validFor')} inputMode="numeric" maxLength={3} disabled={locked} />
          </Field>
          <Field id="f-validUnit" label="Days or months" hint="From the day it is bought.">
            <Select {...form.field('validUnit')} disabled={locked} options={[{value: 'MONTHS', label: 'Months'}, {value: 'DAYS', label: 'Days'}]} />
          </Field>
        </div>
        <fieldset className="checkbox-group">
          <legend>Services it covers</legend>
          {services.error ? (
            <ErrorNote error={services.error} />
          ) : !services.data ? (
            <LoadingBlock rows={2} />
          ) : covered.length ? (
            covered.map(s => (
              <Checkbox key={s.id} label={s.title} checked={ids.includes(s.id)} disabled={locked} onChange={on => setIds(now => (on ? [...now, s.id] : now.filter(id => id !== s.id)))} />
            ))
          ) : (
            <p className="muted">There are no services yet.</p>
          )}
          {fields.serviceIds && (
            <p className="field-error" role="alert">
              {fields.serviceIds}
            </p>
          )}
        </fieldset>
        <Switch label="On sale" description="Shown on the Packages page and on the services it covers. Visits already bought stay good when you stop selling." checked={onSale} onChange={setOnSale} />
        {save.error && !Object.keys(fields).length && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Drawer>
  );
}

/** One a client bought: its lines, a correction, its payment. */
function BoughtDrawer({id, canManage, onClose}: {id: number | null; canManage: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const {data, error} = useQuery({...boughtPackageQuery(id ?? 0), enabled: id !== null});
  const saved = () => queryClient.invalidateQueries({queryKey: ['packages']});
  const form = useForm({visits: '', reason: '', until: ''}, {reason: [rules.required('Say why, in a few words.')], visits: [v => (/^(?:[+-]?\d{1,3})?$/.test(v.trim()) ? null : 'A number like 1, or -1 to take one away.')]});
  const correct = useMutation({
    mutationFn: (v: {visits: string; reason: string; until: string}) => bookingApi.correctPackage(id!, {visits: Number(v.visits.trim() || 0), reason: v.reason.trim(), expiresAt: v.until ? new Date(`${v.until}T23:59:59`).toISOString() : null}),
    onSuccess: () => {
      form.reset();
      toast.success('Changed.');
      return saved();
    },
    onError: e => e instanceof ApiError && form.setServerErrors({visits: e.fields.visits, reason: e.fields.reason, until: e.fields.expiresAt}),
  });
  useEffect(() => {
    form.reset();
    correct.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const b = data?.bought;
  return (
    <Drawer
      open={id !== null}
      onClose={onClose}
      title={b?.client.name ?? 'Package'}
      description={b?.name}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }>
      {error && !b ? (
        <ErrorNote error={error} />
      ) : !b ? (
        <LoadingBlock rows={4} />
      ) : (
        <div className="form-stack">
          <Card title="Details">
            <DefinitionList
              items={[
                {label: 'Status', value: <Badge tone={TONES[b.state]}>{PACKAGE_WORDS[b.state]}</Badge>},
                {label: 'Visits left', value: `${b.left} of ${b.visits}`},
                {label: 'Good until', value: dayText(b.expiresAt)},
                ...(b.client.email ? [{label: 'Email', value: b.client.email}] : []),
              ]}
            />
          </Card>
          <Card title="What happened">
            <ul className="list" aria-label="Changes">
              {data.entries.map(e => (
                <li key={e.id} className="list-row">
                  <span className="list-row-text">
                    <span className="list-row-title">{ENTRY_WORDS[e.kind]}</span>
                    <span className="list-row-sub">{[formatWhen(e.at), e.by, e.note].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="num">{e.delta > 0 ? `+${e.delta}` : e.delta}</span>
                </li>
              ))}
            </ul>
          </Card>
          {canManage && b.state !== 'refunded' && (
            <FormGroup title="Add or take visits" summary="With a reason, for staff only">
              <form className="form-stack" noValidate onSubmit={form.submit(v => correct.mutate(v))}>
                <Field id="f-visits" label="Visits to add" optional hint="Like 1, or -1 to take one away." error={form.error('visits')}>
                  <input {...form.field('visits')} maxLength={4} />
                </Field>
                <Field id="f-until" label="New last day" optional error={form.error('until')}>
                  <input {...form.field('until')} type="date" min={localDateKey(new Date())} />
                </Field>
                <Field id="f-reason" label="Reason" hint="Only staff see it." error={form.error('reason')}>
                  <input {...form.field('reason')} maxLength={L.reason} />
                </Field>
                {correct.error && !(correct.error instanceof ApiError && Object.keys(correct.error.fields).length) && <ErrorNote error={correct.error} title="Not changed" />}
                <div>
                  <Button type="submit" size="sm" variant="secondary" pending={correct.isPending} pendingLabel="Saving…">
                    Save change
                  </Button>
                </div>
              </form>
            </FormGroup>
          )}
          <Card title="Payment" description="Refunding stops the visits that are left. Bookings already made stay.">
            <SalePayments payments={[data.payment]} canManage={canManage} onDone={saved} />
          </Card>
        </div>
      )}
    </Drawer>
  );
}

function Buyers({pack, onOpen, onClose}: {pack: PackageAdmin; onOpen: (id: number) => void; onClose: () => void}) {
  const query = useInfiniteQuery(packageBuyersQuery(pack.id));
  const columns: Column<BoughtPackage>[] = [
    {
      key: 'client',
      header: 'Client',
      cell: b => (
        <button type="button" className="link-button cell-title" onClick={() => onOpen(b.id)}>
          {b.client.name}
        </button>
      ),
    },
    {key: 'left', header: 'Visits left', width: 'shrink', cell: b => <span className="num">{`${b.left} of ${b.visits}`}</span>},
    {key: 'state', header: 'Status', width: 'shrink', cell: b => <Badge tone={TONES[b.state]}>{PACKAGE_WORDS[b.state]}</Badge>},
    {key: 'until', header: 'Good until', width: 'shrink', hideOnMobile: true, cell: b => dayText(b.expiresAt)},
  ];
  return (
    <Card
      title={`Who bought “${pack.name}”`}
      actions={
        <Button size="sm" variant="secondary" onClick={onClose} autoFocus>
          Close
        </Button>
      }
      flush>
      <DataTable
        caption="Clients with this package"
        columns={columns}
        rows={query.data?.pages.flatMap(p => p.items)}
        rowKey={b => b.id}
        loading={query.isPending}
        error={query.error}
        empty={
          <EmptyState icon="users" title="Nobody yet">
            Clients who buy it show here.
          </EmptyState>
        }
      />
      <LoadMore query={query} />
    </Card>
  );
}

/** Why nobody can buy one that is on sale, in a few words; null = they can. */
const hidden = (p: PackageAdmin): string | null => (!p.onSale ? null : p.closed ? 'No service in it takes bookings' : p.price ? null : 'Its price isn’t for sale');

/** `making`: the header's "New package" was pressed. */
export function PackagesPanel({canManage, making, onMade}: {canManage: boolean; making: boolean; onMade: () => void}) {
  const query = useQuery(packagesQuery);
  const [editing, setEditing] = useState<PackageAdmin | null>(null);
  const [buyers, setBuyers] = useState<number | null>(null);
  const [bought, setBought] = useState<number | null>(null);
  const items = query.data?.items;
  const shown = items?.find(p => p.id === buyers);
  const columns: Column<PackageAdmin>[] = [
    {
      key: 'name',
      header: 'Package',
      cell: p =>
        canManage ? (
          <button type="button" className="link-button cell-title" onClick={() => setEditing(p)}>
            {p.name}
          </button>
        ) : (
          <span className="cell-title">{p.name}</span>
        ),
    },
    {key: 'visits', header: 'Holds', cell: p => `${visitsText(p.visits)}, good for ${validText(p.validFor, p.validUnit)}`},
    {key: 'price', header: 'Price', width: 'shrink', cell: p => <span className="num">{moneyText(p.price)}</span>},
    {
      key: 'state',
      header: 'Status',
      cell: p => (
        <>
          <Badge tone={!p.onSale ? 'neutral' : hidden(p) ? 'warning' : 'success'}>{!p.onSale ? 'Not on sale' : hidden(p) ? 'Hidden for now' : 'On sale'}</Badge>
          {hidden(p) && <span className="cell-sub">{hidden(p)}</span>}
        </>
      ),
    },
    {key: 'sold', header: 'Bought', width: 'shrink', hideOnMobile: true, cell: p => <span className="num">{p.sold}</span>},
    {
      key: 'actions',
      header: '',
      actions: true,
      cell: p => (
        <Menu
          label={`Actions for “${p.name}”`}
          items={[...(canManage ? [{label: 'Edit', icon: 'pencil', onSelect: () => setEditing(p)} as const] : []), {label: 'Who bought it', icon: 'users', onSelect: () => setBuyers(p.id)}]}
        />
      ),
    },
  ];
  return (
    <div className="tab-stack">
      <Card flush>
        <DataTable
          caption="Packages"
          columns={columns}
          rows={items}
          rowKey={p => p.id}
          loading={query.isPending}
          error={query.error}
          empty={
            <EmptyState icon="credit-card" title="No packages yet">
              {canManage ? 'Make one, like “5 visits for the price of 4”. Clients see it once it is on sale.' : 'The owner makes them here.'}
            </EmptyState>
          }
        />
      </Card>
      {shown && <Buyers key={shown.id} pack={shown} onOpen={setBought} onClose={() => setBuyers(null)} />}
      {canManage && (
        <PackageDrawer
          open={making || editing !== null}
          editing={editing}
          onClose={() => {
            setEditing(null);
            onMade();
          }}
        />
      )}
      <BoughtDrawer id={bought} canManage={canManage} onClose={() => setBought(null)} />
    </div>
  );
}
