import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {rules} from '../../lib/rules';
import {type PaymentChoice, type ProviderPriceItem, type ProviderStatus, WEBHOOK_EVENTS_OF} from '../../lib/provider-payments';
import {parseAmount, toDecimal} from '../../platform/payment-providers/money';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatMoney} from '../booking-shared';
import {paymentsQuery, pricesQuery} from '../queries';
import {when} from '../shared';
import {PackagesPanel} from './packages';
import {PayLinksPanel} from './pay-links';
import {
  Badge,
  Button,
  Card,
  type Column,
  DataTable,
  Drawer,
  EmptyState,
  ErrorNote,
  Field,
  LoadingBlock,
  Notice,
  PageHeader,
  RadioCards,
  Tabs,
  useConfirm,
  useForm,
  useToast,
} from '../ui';

/**
 * `/dashboard/payments` (`site:payments:manage` to change, `site:payments:view` to look: the read-only demo
 * admin): how paid bookings are paid (`/site-api/payments`, docs/API.md). The platform's payments (the
 * default), or the owner's own Ezypay, Stripe or PayPal: only a provider whose keys are all on the Secrets
 * page can be picked. Then the picked provider's one-time prices, which appointments charge by their key.
 * Key VALUES never reach this screen: only which names are set.
 */

const PLATFORM = {title: 'Platform payments', description: 'The checkout that comes with the site. Nothing to set up.'};

function statusLine(p: ProviderStatus): string {
  if (p.liveInPreview) return 'Live keys: the Preview only takes test payments. Use the sandbox keys under Staging.';
  if (p.keyLooksWrong) return 'The secret key is not a secret key. Check what was pasted on the Secrets page.';
  if (p.modesDiffer) return 'The publishable key is of the other mode than the secret key.';
  const missing = p.secrets.filter(s => !s.set).map(s => s.name);
  if (missing.length) return `Add on the Secrets page: ${missing.join(', ')}.`;
  return p.ready ? `Ready (${p.mode === 'live' ? 'live' : 'test'} mode).` : 'Not ready yet.';
}

function ProviderSetup({provider}: {provider: ProviderStatus}) {
  const toast = useToast();
  const copy = async () => {
    if (await copyText(provider.webhookUrl)) toast.success('Webhook address copied.');
    else toast.danger('Copy did not work. Select the address and copy it.');
  };
  return (
    <Card title={`Set up ${provider.name}`} description="Add each key on the app’s Secrets page twice: the sandbox value under Staging, the live value under Production. Never paste a key anywhere else.">
      <ul className="payments-secrets">
        {provider.secrets.map(secret => (
          <li key={secret.name}>
            <code>{secret.name}</code> <Badge tone={secret.set ? 'success' : 'warning'}>{secret.set ? 'Set' : 'Missing'}</Badge>
          </li>
        ))}
      </ul>
      <Field id="f-webhook-url" label="Webhook address" hint={`Add it in ${provider.name} with these events: ${WEBHOOK_EVENTS_OF[provider.provider].join(', ')}.`}>
        <input id="f-webhook-url" value={provider.webhookUrl} readOnly onFocus={event => event.currentTarget.select()} aria-describedby="f-webhook-url-hint" />
      </Field>
      <Button size="sm" variant="secondary" icon="copy" onClick={() => void copy()}>
        Copy address
      </Button>
    </Card>
  );
}

type PriceValues = {key: string; name: string; amount: string; currency: string};
const PRICE_RULES = {
  key: [
    rules.required('Give the price a key, like consult-50.'),
    rules.pattern(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Use lower-case letters, digits and dashes, like consult-50.'),
  ],
  name: [rules.required('Name the price.'), rules.maxLength(120, 'Keep the name under 120 characters.')],
  currency: [rules.required('Choose a currency, like USD.'), rules.pattern(/^[A-Za-z]{3}$/, 'Use a three-letter code, like USD.')],
  amount: [rules.required('Enter an amount like 50 or 49.50.')],
};

function PriceDrawer({open, providerName, onClose}: {open: boolean; providerName: string; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<PriceValues>({key: '', name: '', amount: '', currency: 'USD'}, PRICE_RULES);
  // One key per opening of the form: a retry (a timeout, a double click) never makes a second price.
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());

  useEffect(() => {
    if (!open) return;
    create.reset();
    form.reset();
    setRequestKey(crypto.randomUUID());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const create = useMutation({
    mutationFn: (values: PriceValues) => bookingApi.createProviderPrice({...values, requestKey}),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['payments']});
      void queryClient.invalidateQueries({queryKey: ['prices']});
      toast.success('Price added.');
      onClose();
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });

  const submit = form.submit(values => {
    const currency = values.currency.trim().toUpperCase();
    const parsed = parseAmount(values.amount, currency);
    if ('error' in parsed) {
      form.setServerErrors({amount: parsed.error});
      return;
    }
    create.mutate({key: values.key.trim(), name: values.name.trim(), amount: values.amount.trim(), currency});
  });

  const close = () => {
    if (!create.isPending) onClose();
  };
  const otherError = create.error && !(create.error instanceof ApiError && Object.keys(create.error.fields).length);

  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!create.isPending}
      title="New price"
      description={`A one-time price at ${providerName}. Its amount never changes: a new amount is a new price.`}
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={create.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={create.isPending} pendingLabel="Adding…">
            Add price
          </Button>
        </>
      }>
      <Field id="f-name" label="Name" hint="What the buyer sees, like “30-minute consultation”." error={form.error('name')}>
        <input {...form.field('name')} maxLength={120} />
      </Field>
      <Field id="f-key" label="Key" hint="Appointments charge this price by its key. Lower-case letters, digits and dashes." error={form.error('key')}>
        <input {...form.field('key')} maxLength={63} autoComplete="off" />
      </Field>
      <Field id="f-amount" label="Amount" hint="Like 50 or 49.50." error={form.error('amount')}>
        <input {...form.field('amount')} inputMode="decimal" autoComplete="off" />
      </Field>
      <Field id="f-currency" label="Currency" hint="Three letters, like USD, EUR or GBP." error={form.error('currency')}>
        <input {...form.field('currency')} maxLength={3} autoComplete="off" />
      </Field>
      {otherError && <ErrorNote error={create.error as Error} />}
    </Drawer>
  );
}

/** The built-in checkout's prices live in the site's own catalogue: listed here, added in the editor. */
function PlatformPrices() {
  const prices = useQuery(pricesQuery);
  return (
    <>
      <Card title="Prices" description="One-time prices a service can charge. Tick one under Payment when you edit the service." flush={Boolean(prices.data?.prices.length)}>
        {prices.error ? (
          <ErrorNote error={prices.error} />
        ) : !prices.data ? (
          <LoadingBlock rows={2} />
        ) : prices.data.prices.length ? (
          <DataTable
            caption="Prices"
            columns={[
              {key: 'name', header: 'Name', cell: p => p.name},
              {key: 'amount', header: 'Amount', width: 'shrink', cell: p => formatMoney(p.amountCents, p.currency)},
            ]}
            rows={prices.data.prices}
            rowKey={p => p.key}
          />
        ) : (
          <EmptyState icon="credit-card" title="No prices yet">
            Every service is free until you add one.
          </EmptyState>
        )}
      </Card>
      <Notice title="To add a price">Open this site in the EzyStudio editor and ask for it, for example: “Add a one-time price of 50 USD called Consultation”. It shows here and on every service.</Notice>
    </>
  );
}

export function Payments() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const {data, error, isLoading} = useQuery(paymentsQuery);
  const [choice, setChoice] = useState<PaymentChoice | null>(null);
  const [drawer, setDrawer] = useState(false);
  const [tab, setTab] = useState<'setup' | 'links' | 'packages'>('setup');

  useEffect(() => {
    if (data) setChoice(data.provider);
  }, [data]);

  const save = useMutation({
    mutationFn: (provider: PaymentChoice) => bookingApi.pickProvider(provider),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['payments']});
      void queryClient.invalidateQueries({queryKey: ['prices']});
      toast.success('Saved. New paid bookings use it now.');
    },
  });

  const archive = useMutation({
    mutationFn: (id: number) => bookingApi.archiveProviderPrice(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['payments']});
      void queryClient.invalidateQueries({queryKey: ['prices']});
    },
  });

  if (error && !data) return <ErrorNote error={error} />;
  if (isLoading || !data || !choice) return <PageHeader title="Payments" description="Loading…" />;

  const canManage = data.canManage;
  const picked = data.providers.find(p => p.provider === data.provider) ?? null;
  const selected = data.providers.find(p => p.provider === choice) ?? null;
  const options = [
    {value: 'platform' as PaymentChoice, title: PLATFORM.title, description: PLATFORM.description, disabled: !canManage},
    ...data.providers.map(p => ({
      value: p.provider as PaymentChoice,
      title: p.name,
      description: statusLine(p),
      // Only a provider whose keys are all set can take payments.
      disabled: !canManage || !p.ready,
    })),
  ];

  const columns: Column<ProviderPriceItem>[] = [
    {key: 'name', header: 'Name', cell: p => p.name},
    {key: 'key', header: 'Key', cell: p => <code>{p.key}</code>},
    {key: 'amount', header: 'Amount', width: 'shrink', cell: p => `${toDecimal(p.amountMinor, p.currency)} ${p.currency}`},
    {key: 'mode', header: 'Mode', width: 'shrink', hideOnMobile: true, cell: p => <Badge tone={p.mode === 'live' ? 'success' : 'info'}>{p.mode === 'live' ? 'Live' : 'Test'}</Badge>},
    {key: 'created', header: 'Added', width: 'shrink', hideOnMobile: true, cell: p => when(p.createdAt)},
    {
      key: 'actions',
      header: '',
      actions: true,
      cell: p =>
        canManage ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void confirm({
                title: `Stop selling “${p.name}”?`,
                body: 'Appointments that charge its key can’t take new paid bookings until a new price has the same key. Paid bookings stay paid.',
                confirmLabel: 'Archive price',
                pendingLabel: 'Archiving…',
                action: () => archive.mutateAsync(p.id),
              })
            }>
            Archive
          </Button>
        ) : null,
    },
  ];

  const setup = (
    <div className="tab-stack">
      <Card
        title="Payment provider"
        description="New paid bookings use the provider picked here. Bookings already paid stay with the provider they were paid with."
        footer={
          canManage ? (
            <Button pending={save.isPending} pendingLabel="Saving…" disabled={choice === data.provider || (choice !== 'platform' && !selected?.ready)} onClick={() => save.mutate(choice)}>
              Save
            </Button>
          ) : undefined
        }>
        <RadioCards legend="Paid bookings are paid with" name="payment-provider" value={choice} onChange={setChoice} options={options} columns={2} />
        {save.error && <ErrorNote error={save.error} />}
      </Card>

      {data.providers.filter(p => !p.ready || p.provider === data.provider).map(p => (
        <ProviderSetup key={p.provider} provider={p} />
      ))}

      {picked && (
        <Card
          title={`${picked.name} prices`}
          description="One-time prices appointments can charge (Appointments, Payment plans). The amount comes from here, never from the buyer’s browser."
          actions={
            canManage ? (
              <Button size="sm" icon="plus" onClick={() => setDrawer(true)} disabled={!picked.ready}>
                New price
              </Button>
            ) : undefined
          }
          flush>
          <DataTable
            caption={`${picked.name} prices`}
            columns={columns}
            rows={data.prices}
            rowKey={p => p.id}
            busyKey={archive.isPending ? (archive.variables ?? null) : null}
            empty={
              <EmptyState icon="credit-card" title="No prices yet">
                {canManage ? 'Add a price, then pick it on a paid appointment.' : 'The owner adds prices here.'}
              </EmptyState>
            }
          />
        </Card>
      )}

      {data.provider === 'platform' && <PlatformPrices />}
    </div>
  );

  return (
    <div className="app-page">
      <PageHeader title="Payments" description="How you are paid, payment links and packages." />
      {!canManage && <Notice tone="info">You can look at this page but not change it.</Notice>}

      <Tabs
        label="Payments"
        value={tab}
        onChange={setTab}
        items={[
          {value: 'setup', label: 'Set up'},
          {value: 'links', label: 'Payment links'},
          {value: 'packages', label: 'Packages'},
        ]}>
        {tab === 'links' ? <PayLinksPanel canManage={canManage} /> : tab === 'packages' ? <PackagesPanel canManage={canManage} /> : setup}
      </Tabs>

      {picked && <PriceDrawer open={drawer} providerName={picked.name} onClose={() => setDrawer(false)} />}
    </div>
  );
}
