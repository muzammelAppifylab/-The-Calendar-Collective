import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {rules} from '../../lib/rules';
import {type PaymentChoice, type ProviderPriceItem, type ProviderStatus, WEBHOOK_EVENTS_OF} from '../../lib/provider-payments';
import {parseAmount} from '../../platform/payment-providers/money';
import {AddPrice} from '../add-price';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatMoney} from '../booking-shared';
import {paymentsQuery, pricesQuery} from '../queries';
import {useMe, when} from '../shared';
import {Badge, Button, Card, type Column, DataTable, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, RadioCards, useConfirm, useForm, useToast} from '../ui';

/**
 * Settings › Payments (`site:payments:manage` to change, `site:payments:view` to look: the read-only demo admin). The built-in payments are the default and are managed where the site is managed, so there
 * is nothing about them here. An app that sells must also let the owner pick their own Ezypay, Stripe or PayPal in
 * its admin (STORE-LISTING.md "Payments: the owner picks the provider"): only then the keys to add, the webhook
 * address and that provider's prices show. Key VALUES never reach this screen: only which names are set.
 */

const PLATFORM = 'Built-in payments';

/** Everything about them is where the site is managed: this only says so, and whether they can take a payment yet. */
function platformLine(catalogue: {ready: boolean; mode: 'test' | 'live' | null} | undefined, owner: boolean): string {
  const what = owner
    ? 'Nothing to set up here. Prices, payments and refunds are in the dashboard where you manage this site, under Payments.'
    : 'The site owner looks after prices, payments and refunds, in the dashboard where they manage this site.';
  if (!catalogue) return what;
  if (!catalogue.ready) return owner ? `${what} Connect a payment company there first.` : `${what} No payment company is connected yet.`;
  return catalogue.mode === 'live' ? `${what} Ready.` : `${what} Test cards work now.`;
}

function statusLine(p: ProviderStatus): string {
  if (p.liveInPreview) return 'Live keys: the Preview only takes test payments. Use the sandbox keys under Staging.';
  if (p.keyLooksWrong) return 'The secret key is not a secret key. Check what was pasted on the Secrets page.';
  if (p.modesDiffer) return 'The publishable key is of the other mode than the secret key.';
  if (p.secrets.some(s => !s.set)) return 'Your own account. Not set up yet.';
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
      {provider.provider === 'ezypay' && <p className="muted">After you give money back in Ezypay, press “Mark as refunded” here too: Ezypay doesn’t say if it was a part or all of it.</p>}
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
      <Field id="f-key" label="Key" hint="Services charge this price by its key. Lower-case letters, digits and dashes." error={form.error('key')}>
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

export function PayChoice() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const {data, error} = useQuery(paymentsQuery);
  const prices = useQuery({...pricesQuery, enabled: data?.provider === 'platform'});
  // Not saved yet; null: what is saved.
  const [picking, setPicking] = useState<PaymentChoice | null>(null);
  const [drawer, setDrawer] = useState(false);
  const owner = Boolean(useMe().data?.viewer.platformOwner);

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

  const canManage = Boolean(data?.canManage);
  const choice = picking ?? data?.provider ?? 'platform';
  const picked = data?.providers.find(p => p.provider === data.provider) ?? null;
  const selected = data?.providers.find(p => p.provider === choice) ?? null;

  const columns: Column<ProviderPriceItem>[] = [
    {key: 'name', header: 'Name', cell: p => p.name},
    {key: 'key', header: 'Key', cell: p => <code>{p.key}</code>},
    {key: 'amount', header: 'Amount', width: 'shrink', cell: p => formatMoney(p.amountMinor, p.currency)},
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
                body: 'Services that charge its key can’t take new paid bookings until a new price has the same key. Paid bookings stay paid.',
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

  return (
    <>
      <Card title="How you get paid" description={!data ? 'Built-in payments, or your own account.' : picked ? `With your own ${picked.name} account.` : 'With the built-in payments.'}>
        {!data ? (
          error ? (
            <ErrorNote error={error} />
          ) : (
            <LoadingBlock rows={2} />
          )
        ) : (
          <div className="form-stack">
            <RadioCards
              legend="Clients pay with"
              name="payment-provider"
              value={choice}
              onChange={setPicking}
              columns={2}
              options={[
                {value: 'platform' as PaymentChoice, title: PLATFORM, description: platformLine(data.provider === 'platform' ? prices.data : undefined, owner), disabled: !canManage},
                // Any can be looked at; Save waits until its keys are all set.
                ...data.providers.map(p => ({value: p.provider as PaymentChoice, title: p.name, description: statusLine(p), disabled: !canManage})),
              ]}
            />
            {save.error && <ErrorNote error={save.error} />}
            {selected && !selected.ready && choice !== data.provider && <p className="muted">Set up {selected.name} below first. Then you can save.</p>}
            {canManage && choice !== data.provider && (
              <div>
                <Button pending={save.isPending} pendingLabel="Saving…" disabled={choice !== 'platform' && !selected?.ready} onClick={() => save.mutate(choice)}>
                  Save
                </Button>
              </div>
            )}

            {!owner && data.provider === 'platform' && choice === 'platform' && (
              <p className="field-hint">
                <AddPrice />
              </p>
            )}

            {selected && <ProviderSetup provider={selected} />}

            {picked && choice === picked.provider && (
              <Card
                title={`${picked.name} prices`}
                description="One-time prices a service can charge. Tick them on the service, under Payment."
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
                      {canManage ? 'Add a price, then tick it on a service.' : 'The owner adds prices here.'}
                    </EmptyState>
                  }
                />
              </Card>
            )}
          </div>
        )}
      </Card>
      {picked && <PriceDrawer open={drawer} providerName={picked.name} onClose={() => setDrawer(false)} />}
    </>
  );
}
