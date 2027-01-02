import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {rules} from '../../lib/rules';
import {type PaymentChoice, type ProviderName, type ProviderPriceItem, type ProviderStatus, WEBHOOK_EVENTS_OF} from '../../lib/provider-payments';
import {parseAmount} from '../../platform/payment-providers/money';
import {AddPrice} from '../add-price';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatMoney} from '../booking-shared';
import {paymentsQuery, pricesQuery} from '../queries';
import {useMe, when} from '../shared';
import {Badge, Button, Card, type Column, DataTable, Drawer, EmptyState, ErrorNote, Field, FormGroup, LoadingBlock, Notice, RadioCards, useConfirm, useForm, useToast} from '../ui';

/**
 * Settings › Payments (`site:payments:manage` to change, `site:payments:view` to look: the read-only demo admin). The
 * built-in payments are the default and are managed where the site is managed: the screen says so and asks for nothing.
 * An app that sells must also let the owner pick their own Ezypay, Stripe or PayPal in its admin (STORE-LISTING.md
 * "Payments: the owner picks the provider"): this tab, there once "Your own payment account" is on in Extra tools. The
 * keys and the webhook address show for the account looked at; once one is picked they fold away, and open by themselves
 * while it can't take payments. Key VALUES never reach this screen: only which names are set.
 */

const PLATFORM = 'Built-in payments';

/** Everything about them is where the site is managed: this only says so, and whether they can take a payment yet. */
function platformLine(catalogue: {ready: boolean; mode: 'test' | 'live' | null} | undefined, unknown: boolean, owner: boolean): string {
  const what = owner
    ? 'Nothing to set up here. Connect a payment company, add prices, see payments and give refunds in the dashboard where you manage this site, under Payments.'
    : 'Nothing to set up here. The site owner looks after prices, payments and refunds, in the dashboard where they manage this site.';
  if (unknown) return `${what} We couldn’t check just now if they are ready.`;
  if (!catalogue) return what;
  if (!catalogue.ready) return owner ? `${what} No payment company is connected yet, so clients can’t pay online.` : `${what} No payment company is connected yet.`;
  return catalogue.mode === 'live' ? `${what} They are ready.` : `${what} They are in test mode: only test cards work.`;
}

/** What each account is, for somebody who never heard of it. */
const ABOUT: Record<ProviderName, string> = {
  ezypay: 'If you already have an Ezypay account.',
  stripe: 'If you want to use your own Stripe account directly.',
  paypal: 'If you want to use your own PayPal account directly.',
};

/** PayPal's keys look the same in both modes, so it needs one more value; the others say it by the key itself. */
const GO_LIVE: Record<ProviderName, string> = {
  ezypay: 'For real payments, add your live keys under Production.',
  stripe: 'For real payments, add your live keys under Production.',
  paypal: 'For real payments, add PAYPAL_MODE with the value live under Production, next to your live keys.',
};

function statusLine(p: ProviderStatus): string {
  if (p.liveInPreview) return 'Live keys: the Preview only takes test payments. Use the sandbox keys under Staging.';
  if (p.keyLooksWrong) return 'The secret key is not a secret key. Check what was pasted on the Secrets page.';
  if (p.modesDiffer) return 'The publishable key is of the other mode than the secret key.';
  const added = p.secrets.filter(s => s.set).length;
  if (added < p.secrets.length) return added ? `${added} of ${p.secrets.length} keys added.` : 'Not set up.';
  if (!p.ready) return 'Not ready yet.';
  return p.mode === 'live' ? 'Ready (live mode).' : `Ready (test mode): no real money is taken. ${GO_LIVE[p.provider]}`;
}

function ProviderSetup({provider, owner}: {provider: ProviderStatus; owner: boolean}) {
  const toast = useToast();
  const copy = async () => {
    if (await copyText(provider.webhookUrl)) toast.success('Webhook address copied.');
    else toast.danger('Copy did not work. Select the address and copy it.');
  };
  return (
    <section className="pay-setup" aria-labelledby="pay-setup-title">
      <h4 id="pay-setup-title">Set up {provider.name}</h4>
      <p className="muted">
        {owner ? 'Open the Secrets page where you manage this site.' : 'Only the site owner can do this, on the Secrets page where they manage this site.'} Add each key twice: the sandbox value under Staging, the live
        value under Production. Never paste a key anywhere else.
      </p>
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
      <div>
        <Button size="sm" variant="secondary" icon="copy" onClick={() => void copy()}>
          Copy address
        </Button>
      </div>
      {provider.provider === 'ezypay' && <p className="muted">After you give money back in Ezypay, press “Mark as refunded” here too: Ezypay doesn’t say if it was a part or all of it.</p>}
    </section>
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
    onSuccess: () => toast.success('Saved. New paid bookings use it now.'),
    // Refused too: a key was taken away meanwhile, so what the screen says is old.
    onSettled: () =>
      Promise.all([queryClient.invalidateQueries({queryKey: ['payments']}), queryClient.invalidateQueries({queryKey: ['prices']})]),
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

  /** Switching changes what every paid service charges with, so it says what happens first. */
  const change = () => {
    const to = selected?.name ?? 'the built-in payments';
    void confirm({
      title: `Take payments with ${selected ? `your own ${to} account` : to}?`,
      body: (
        <>
          New paid bookings use it at once. A service can only be paid for if its price is there too, with the same key.
          {selected ? ' Add your prices on this screen right after.' : ''}
          {picked ? ` Leave the ${picked.name} keys in place: payments already started still need them.` : ' Paid bookings stay paid.'}
        </>
      ),
      confirmLabel: 'Switch',
      pendingLabel: 'Switching…',
      tone: 'primary',
      action: async () => {
        await save.mutateAsync(choice);
        setPicking(null);
      },
    });
  };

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

  const choices = data && (
    <>
      <p className="muted">This is separate from the built-in payments: what you connected there does not show here. A site uses one of them at a time.</p>
      <RadioCards
        legend="Clients pay with"
        name="payment-provider"
        value={choice}
        onChange={setPicking}
        columns={2}
        options={[
          {value: 'platform' as PaymentChoice, title: PLATFORM, description: 'Recommended. No keys to copy.', disabled: !canManage},
          // Any can be looked at; Save waits until its keys are all set.
          ...data.providers.map(p => ({value: p.provider as PaymentChoice, title: p.name, description: `${ABOUT[p.provider]} ${statusLine(p)}`, disabled: !canManage})),
        ]}
      />
      {selected && <ProviderSetup provider={selected} owner={owner} />}
      {canManage && choice !== data.provider && (
        <div className="pay-save">
          <Button disabled={Boolean(selected && !selected.ready)} onClick={change}>
            Save
          </Button>
          {selected && !selected.ready && <span className="muted">Add the {selected.name} keys first. Until then nothing changes.</span>}
        </div>
      )}
    </>
  );

  return (
    <>
      <Card title="How you get paid" description={!data ? undefined : picked ? `Clients pay with your own ${picked.name} account.` : 'Clients pay with the built-in payments.'}>
        {!data ? (
          error ? (
            <ErrorNote error={error} />
          ) : (
            <LoadingBlock rows={2} />
          )
        ) : (
          <div className="form-stack pay-choice">
            {picked ? (
              picked.ready ? (
                <p className="muted">{statusLine(picked)} Payments and refunds are in your {picked.name} account.</p>
              ) : (
                <Notice tone="warning" title={picked.mode ? `${picked.name} is missing a key` : 'Clients can’t pay online right now'}>
                  {picked.secrets.some(s => s.set) ? statusLine(picked) : 'Its keys are missing.'} {picked.mode ? 'A payment may not reach its booking.' : ''} Fix the {picked.name} keys below, or go back to the built-in payments.
                </Notice>
              )
            ) : (
              <p className="muted">{platformLine(prices.data, Boolean(prices.error), owner)}</p>
            )}

            {!owner && !picked && (
              <p className="field-hint">
                <AddPrice />
              </p>
            )}

            {picked && (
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

            {picked ? (
              <FormGroup title="Change how clients pay" summary={`${picked.name} keys, or another way to be paid.`} invalid={!picked.ready}>
                {choices}
              </FormGroup>
            ) : (
              choices
            )}
          </div>
        )}
      </Card>
      {picked && <PriceDrawer open={drawer} providerName={picked.name} onClose={() => setDrawer(false)} />}
    </>
  );
}
