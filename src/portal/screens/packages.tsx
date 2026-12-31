import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {rules} from '../../lib/rules';
import {type BoughtPackage, ENTRY_WORDS, PACKAGE_WORDS, type PackageAdmin, type PackageInput, type PackageState, type Renews, renewsText, SALE_LIMITS as L, slotsText} from '../../lib/sales';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {formatMoney, formatWhen} from '../booking-shared';
import {boughtPackageQuery, memberPlansQuery, packageBuyersQuery, packageServicesQuery, packagesQuery, salePricesQuery} from '../queries';
import {Badge, Button, Card, Checkbox, type Column, DataTable, DefinitionList, Drawer, EmptyState, ErrorNote, Field, FormattedTextarea, FormGroup, LoadingBlock, LoadMore, Menu, Notice, Select, Switch, useConfirm, useForm, useToast} from '../ui';
import {dayText, moneyText, SalePayments} from './sale-parts';

/**
 * Packages (the "Packages" tab of Payments, `/site-api/packages/admin`): slots clients book with, bought once or new each month
 * with a monthly or yearly price; who has them, and each one's lines, which staff can correct with a reason.
 */
const TONES: Record<PackageState, 'success' | 'neutral' | 'warning'> = {open: 'success', used: 'neutral', late: 'warning', ended: 'neutral', refunded: 'neutral'};

type Values = {name: string; description: string; visits: string; priceKey: string};
const EMPTY: Values = {name: '', description: '', visits: '5', priceKey: ''};
const slotsRule = (v: string) => (/^\d{1,3}$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= L.visits ? null : `From 1 to ${L.visits} slots.`);

/** Its price renews. Also when the price can't be read now but people subscribe with it. */
const isMonthly = (p: PackageAdmin) => p.renews !== null || p.locked === 'price';
/** "4 of 6 left"; staff can have added more than it holds. Null = it can't be used now. */
const leftText = (b: BoughtPackage) => (b.state !== 'open' && b.state !== 'used' ? null : b.left > b.visits ? `${b.left} left` : `${b.left} of ${b.visits} left`);

/** Under the price: when its slots come, and what happens to those nobody used. */
function priceHint(renews: Renews | null | undefined): string {
  if (renews === undefined) return 'Paid once, or every month or year. To make a price: open the dashboard where you manage this site: Payments, then Products, then Add product (with your own provider: the Set up tab here).';
  if (!renews) return 'Given once. They don’t end.';
  if (renews.every === 'month' && renews.count === 1) return 'New slots every month. Unused ones don’t carry over.';
  return `Paid every ${renews.count > 1 ? `${renews.count} ${renews.every}s` : renews.every}, but new slots come every month. Unused ones don’t carry over.`;
}

interface Price {
  key: string;
  label: string;
  renews: Renews | null;
}

/** What a package can cost: paid once, or a subscription. */
function usePrices(enabled: boolean) {
  const once = useQuery({...salePricesQuery, enabled});
  const plans = useQuery({...memberPlansQuery, enabled});
  const prices: Price[] = [
    ...(once.data?.prices ?? []).map(p => ({key: p.key, label: `${p.name} · ${formatMoney(p.amountCents, p.currency)}`, renews: null})),
    ...(plans.data?.plans ?? []).map(p => {
      const renews = {every: p.interval, count: p.intervalCount ?? 1};
      return {key: p.key, label: `${p.name} · ${renewsText(formatMoney(p.amountCents, p.currency), renews)}`, renews};
    }),
  ];
  return {
    prices,
    loading: once.isPending || plans.isPending,
    onceMissing: once.error ? 'These can’t be read right now' : 'None yet',
    plansMissing: plans.error || plans.data?.unavailable ? 'These can’t be read right now' : 'None yet',
  };
}

/** `editing`: null = a new one. */
function PackageDrawer({open, editing, packages, onClose}: {open: boolean; editing: PackageAdmin | null; packages: PackageAdmin[]; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const services = useQuery({...packageServicesQuery, enabled: open});
  const {prices, loading, onceMissing, plansMissing} = usePrices(open);
  const [ids, setIds] = useState<number[]>([]);
  const [tried, setTried] = useState(false);
  const [onSale, setOnSale] = useState(false);
  const form = useForm<Values>(EMPTY, {
    name: [rules.required('Name the package.')],
    visits: [slotsRule],
    priceKey: [rules.required('Choose a price.')],
  });
  const save = useMutation({
    mutationFn: (body: PackageInput) => bookingApi.savePackage(editing?.id ?? null, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['packages']});
      toast.success(editing ? 'Saved.' : onSale ? 'Package is on sale.' : 'Package made. It isn’t on sale yet.');
      onClose();
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      form.setServerErrors(error.fields);
      // One of them was deleted meanwhile: what can't be seen any more can't stay chosen.
      if (error.fields.serviceIds) void services.refetch().then(({data}) => data && setIds(now => now.filter(id => [...data.items, ...(editing?.services ?? [])].some(s => s.id === id))));
    },
  });
  useEffect(() => {
    if (!open) return;
    save.reset();
    form.reset(editing ? {name: editing.name, description: editing.description, visits: String(editing.visits), priceKey: editing.priceKey} : EMPTY);
    setIds(editing?.serviceIds ?? []);
    setTried(false);
    setOnSale(editing?.onSale ?? false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editing?.id]);
  // Bought once: what it holds stays. People subscribe with its price: only the price does.
  const locked = editing?.locked === 'all';
  const priceFixed = editing?.locked === 'price';
  const chosen = prices.find(p => p.key === form.values.priceKey);
  // Undefined = no price is chosen yet, or it can't be read.
  const renews = chosen ? chosen.renews : editing && form.values.priceKey === editing.priceKey && (editing.price || locked) ? editing.renews : undefined;
  const monthly = Boolean(renews) || (priceFixed && editing !== null);
  // A subscriber gets the slots of the package with their price, so only one package can have it.
  const takenBy = (p: Price) => (p.renews ? packages.find(o => o.id !== editing?.id && o.priceKey === p.key)?.name : undefined);
  const optionsOf = (list: Price[]) =>
    list.map(p => {
      const other = takenBy(p);
      return {value: p.key, label: other ? `${p.label} (used by “${other}”)` : p.label, disabled: other !== undefined};
    });
  const once = prices.filter(p => !p.renews);
  const renewing = prices.filter(p => p.renews);
  const priceOptions = [
    {value: '', label: loading ? 'Loading…' : 'Choose a price'},
    ...(editing && !chosen && !loading ? [{value: editing.priceKey, label: 'Its price now, not for sale'}] : []),
    ...(loading
      ? []
      : [
          {value: '#once', label: 'Paid once:', disabled: true},
          ...(once.length ? optionsOf(once) : [{value: '#once-none', label: onceMissing, disabled: true}]),
          ...(locked ? [] : [{value: '#plans', label: 'Paid every month or year:', disabled: true}, ...(renewing.length ? optionsOf(renewing) : [{value: '#plans-none', label: plansMissing, disabled: true}])]),
        ]),
  ];
  const body = (v: Values): PackageInput => ({name: v.name.trim(), description: v.description.trim(), visits: Number(v.visits), priceKey: v.priceKey, serviceIds: [...ids].sort((a, b) => a - b), onSale});
  const stored = editing && {name: editing.name, description: editing.description, visits: editing.visits, priceKey: editing.priceKey, serviceIds: [...editing.serviceIds].sort((a, b) => a - b), onSale: editing.onSale};
  const same = stored !== null && JSON.stringify(body(form.values)) === JSON.stringify(stored);
  // One it covers that isn't among those to choose from any more (deleted): still listed, so it can be unticked.
  const listed = services.data?.items ?? [];
  const covered = [...listed, ...(editing?.services ?? []).filter(s => !listed.some(l => l.id === s.id))];
  const close = () => {
    if (!save.isPending) onClose();
  };
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  const servicesError = (!tried || locked ? undefined : !ids.length ? 'Choose at least one service.' : ids.length > L.packageServices ? `Choose at most ${L.packageServices} services.` : undefined) ?? fields.serviceIds;
  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      unsaved={same ? false : undefined}
      title={editing ? 'Edit package' : 'New package'}
      description="Slots a client pays for, once or every month. Each booking uses one."
      onSubmit={event => {
        setTried(true);
        form.submit(v => (locked || (ids.length > 0 && ids.length <= L.packageServices)) && save.mutate(body(v)))(event);
      }}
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
        {locked && <Notice tone="info">Somebody bought this one or is paying for it, so its slots and services stay as they are. For something else, make a new package.</Notice>}
        {priceFixed && <Notice tone="info">People subscribe to this one, so its price stays. If you change its slots or services, it counts from each client’s next month.</Notice>}
        <Field id="f-name" label="Name" hint="Clients see this, like “Massage club”." error={form.error('name')}>
          <input {...form.field('name')} maxLength={L.title} />
        </Field>
        <Field id="f-description" label="About it" optional error={form.error('description')}>
          <FormattedTextarea {...form.field('description')} rows={3} maxLength={L.description} />
        </Field>
        <Field id="f-priceKey" label="Price" hint={priceHint(monthly && !renews ? {every: 'month', count: 1} : renews)} error={form.error('priceKey')}>
          <Select {...form.field('priceKey')} disabled={loading || priceFixed} options={priceOptions} />
        </Field>
        <Field id="f-visits" label={monthly ? 'Slots per month' : 'Slots'} hint="One slot books one service." error={form.error('visits')}>
          <input {...form.field('visits')} inputMode="numeric" maxLength={3} disabled={locked} />
        </Field>
        <fieldset className="checkbox-group" aria-describedby={servicesError ? 'f-services-error' : undefined}>
          <legend>Services it covers</legend>
          {servicesError && (
            <p className="field-error" id="f-services-error" role="alert">
              {servicesError}
            </p>
          )}
          {services.isLoadingError ? (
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
        </fieldset>
        <Switch label="On sale" description="Shown on the Packages page and on the services it covers. Whoever has it keeps it when you stop selling." checked={onSale} onChange={setOnSale} />
        {save.error && !Object.keys(fields).length && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Drawer>
  );
}

/** When the next slots come, or why none do. */
function renewalText(b: BoughtPackage): string {
  if (!b.monthly) return 'None: bought once';
  if (b.nextAt) return `On ${dayText(b.nextAt)}`;
  if (b.state === 'late') return 'Once the payment that is due is paid';
  // Its month still runs, but it was cancelled or its last payment failed.
  if ((b.state === 'open' || b.state === 'used') && b.expiresAt) return `None after ${dayText(b.expiresAt)}: ${b.cancelled ? 'it was cancelled' : 'a payment is due'}`;
  return 'No new slots';
}

/** One a client has: its lines, a correction, its payment. */
function BoughtDrawer({id, canManage, onClose}: {id: number | null; canManage: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const {data, error} = useQuery({...boughtPackageQuery(id ?? 0), enabled: id !== null});
  const saved = () => queryClient.invalidateQueries({queryKey: ['packages']});
  const form = useForm({visits: '', reason: ''}, {
    visits: [v => (/^[+-]?\d{1,3}$/.test(v.trim()) && Number(v) !== 0 ? (Math.abs(Number(v)) <= L.visits ? null : `At most ${L.visits} at a time.`) : 'A number like 1, or -1 to take one away.')],
    reason: [rules.required('Say why, in a few words.')],
  });
  const correct = useMutation({
    mutationFn: (v: {visits: string; reason: string}) => bookingApi.correctPackage(id!, {visits: Number(v.visits), reason: v.reason.trim()}),
    onSuccess: () => {
      form.reset();
      toast.success('Changed.');
      return saved();
    },
    onError: e => e instanceof ApiError && form.setServerErrors(e.fields),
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
                {label: b.monthly ? 'Slots this month' : 'Slots', value: leftText(b) ?? 'None'},
                {label: 'New slots', value: renewalText(b)},
                ...(b.client.email ? [{label: 'Email', value: b.client.email}] : []),
              ]}
            />
          </Card>
          <Card title="What happened" description={b.monthly ? 'All its months. Slots left over when a month ends are gone.' : undefined}>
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
          {canManage && (b.state === 'open' || b.state === 'used') && (
            <FormGroup title="Correct slots" summary={b.monthly ? 'Add or take some, for this month only' : 'Add or take some'}>
              <form className="form-stack" noValidate onSubmit={form.submit(v => correct.mutate(v))}>
                <Field id="f-visits" label="Slots to add" hint="Like 1, or -1 to take one away." error={form.error('visits')}>
                  <input {...form.field('visits')} maxLength={4} />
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
          {data.payment ? (
            <Card title="Payment" description="Refunding stops the slots that are left. Bookings already made stay.">
              <SalePayments payments={[data.payment]} canManage={canManage} onDone={saved} />
            </Card>
          ) : (
            b.monthly && <p className="muted">A subscription: its payments are with the payment provider. See them in EzyStudio, under Payments.</p>
          )}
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
    {key: 'left', header: 'Slots', width: 'shrink', cell: b => <span className="num">{leftText(b) ?? 'None'}</span>},
    {key: 'state', header: 'Status', width: 'shrink', cell: b => <Badge tone={TONES[b.state]}>{PACKAGE_WORDS[b.state]}</Badge>},
    isMonthly(pack)
      ? {key: 'next', header: 'New slots on', width: 'shrink', hideOnMobile: true, cell: b => (b.nextAt ? dayText(b.nextAt) : 'None planned')}
      : {key: 'bought', header: 'Bought', width: 'shrink', hideOnMobile: true, cell: b => dayText(b.boughtAt)},
  ];
  return (
    <Card
      title={`Who ${isMonthly(pack) ? 'subscribed to' : 'bought'} “${pack.name}”`}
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
            {isMonthly(pack) ? 'Clients who subscribe show here.' : 'Clients who buy it show here.'}
          </EmptyState>
        }
      />
      <LoadMore query={query} />
    </Card>
  );
}

/** Why nobody can buy one that is on sale, in a few words; null = they can. */
const hidden = (p: PackageAdmin): string | null => (!p.onSale ? null : p.closed ? 'No service in it takes bookings' : !p.price ? 'Its price isn’t for sale' : p.ready ? null : 'Built-in payments can’t take subscriptions yet');

/** "Haircut, Massage and 3 more". */
const servicesText = ({services: s}: PackageAdmin) => `${s.slice(0, 2).map(x => x.title).join(', ')}${s.length > 2 ? ` and ${s.length - 2} more` : ''}`;

/** `making`: the header's "New package" was pressed. */
export function PackagesPanel({canManage, making, onMade}: {canManage: boolean; making: boolean; onMade: () => void}) {
  const query = useQuery(packagesQuery);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [editing, setEditing] = useState<PackageAdmin | null>(null);
  const [buyers, setBuyers] = useState<number | null>(null);
  const [bought, setBought] = useState<number | null>(null);
  const items = query.data?.items;
  const remove = async (p: PackageAdmin) => {
    await bookingApi.deletePackage(p.id);
    toast.success('Package deleted.');
    await queryClient.invalidateQueries({queryKey: ['packages']});
  };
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
    {
      key: 'visits',
      header: 'Gives',
      cell: p => (
        <>
          {slotsText(p.visits, isMonthly(p))}
          <span className="cell-sub">{servicesText(p)}</span>
        </>
      ),
    },
    {key: 'price', header: 'Price', width: 'shrink', cell: p => <span className="num">{renewsText(moneyText(p.price), p.renews)}</span>},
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
    {key: 'sold', header: 'Clients', width: 'shrink', hideOnMobile: true, cell: p => <span className="num">{`${p.sold} ${isMonthly(p) ? 'subscribed' : 'bought'}`}</span>},
    {
      key: 'actions',
      header: '',
      actions: true,
      cell: p => (
        <Menu
          label={`Actions for “${p.name}”`}
          items={[
            ...(canManage ? [{label: 'Edit', icon: 'pencil', onSelect: () => setEditing(p)} as const] : []),
            {label: isMonthly(p) ? 'Who subscribed' : 'Who bought it', icon: 'users', onSelect: () => setBuyers(p.id)},
            ...(canManage
              ? [
                  {
                    label: 'Delete',
                    icon: 'trash',
                    danger: true,
                    onSelect: () =>
                      void confirm({
                        title: `Delete “${p.name}”?`,
                        body: `This can’t be undone. Only a package that was never sold can be deleted${isMonthly(p) ? ', 2 days after you take it off sale or last change it: somebody may be paying right now' : ''}.`,
                        confirmLabel: 'Delete package',
                        pendingLabel: 'Deleting…',
                        action: () => remove(p),
                      }),
                  } as const,
                ]
              : []),
          ]}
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
              {canManage ? 'Sell slots to book with: a set paid once, like 5 massages, or new ones every month with a monthly or yearly price. Each booking uses one.' : 'The owner makes them here.'}
            </EmptyState>
          }
        />
      </Card>
      {shown && <Buyers key={shown.id} pack={shown} onOpen={setBought} onClose={() => setBuyers(null)} />}
      {canManage && (
        <PackageDrawer
          open={making || editing !== null}
          editing={editing}
          packages={items ?? []}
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
