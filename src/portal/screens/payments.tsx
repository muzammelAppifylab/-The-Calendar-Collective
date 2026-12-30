import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate, useSearch} from '@tanstack/react-router';
import {useEffect, useRef, useState} from 'react';

import {rules} from '../../lib/rules';
import {type PaymentChoice, type ProviderPriceItem, type ProviderStatus, WEBHOOK_EVENTS_OF} from '../../lib/provider-payments';
import {parseAmount} from '../../platform/payment-providers/money';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatMoney} from '../booking-shared';
import {couponsQuery, paymentsQuery, pricesQuery} from '../queries';
import {CouponsCard} from './coupons';
import {MembershipsCard} from './memberships-card';
import {PackagesPanel} from './packages';
import {dayText, PayLinksPanel} from './pay-links';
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
  FormGroup,
  LoadingBlock,
  Notice,
  Menu,
  PageHeader,
  RadioCards,
  ReadOnlyBadge,
  Tabs,
  useConfirm,
  useForm,
  useToast,
} from '../ui';

/**
 * `/dashboard/payments` (`site:payments:manage` to change, `site:payments:view` to look: the read-only demo
 * admin): how paid bookings are paid (`/site-api/payments`, docs/API.md). The platform's payments (the
 * default), or the owner's own Ezypay, Stripe or PayPal: only a provider whose keys are all on the Secrets
 * page can be saved. Then the picked provider's one-time prices, which services charge by their key.
 * Key VALUES never reach this screen: only which names are set.
 */

const PLATFORM = 'Built-in payments';
type PaymentsTab = 'setup' | 'links' | 'packages' | 'coupons';
const ABOUT: Record<PaymentsTab, string> = {
  setup: 'How you are paid, and what you charge.',
  links: 'For work that isn’t a booking: make a link, send it, and see when it is paid.',
  packages: 'Clients pay for several visits at once, then book each one without paying again.',
  coupons: 'A code that gives a service for a lower price. The booking form asks for it only when the service has one.',
};

/** The site's own checkout, in the words of what it can do now (undefined: not known yet). */
function platformLine(catalogue: {ready: boolean; mode: 'test' | 'live' | null} | undefined): string {
  const what = 'The checkout that comes with the site.';
  if (!catalogue) return what;
  if (!catalogue.ready) return `${what} It can’t take a payment yet: connect a payment company in EzyStudio, under Payments.`;
  return catalogue.mode === 'live' ? `${what} Ready (live mode).` : `${what} Test cards work now. For real money, connect a payment company in EzyStudio, under Payments.`;
}

function statusLine(p: ProviderStatus): string {
  if (p.liveInPreview) return 'Live keys: the Preview only takes test payments. Put the test keys under Staging.';
  if (p.keyLooksWrong) return 'The secret key isn’t one. Check what was pasted on the Secrets page.';
  if (p.modesDiffer) return 'One key is for tests and the other is live. Both must be the same kind.';
  const missing = p.secrets.filter(s => !s.set).length;
  if (missing) return missing === p.secrets.length ? 'Your own account. Not set up yet.' : `Your own account. ${missing} of ${p.secrets.length} keys still to add.`;
  return p.ready ? `Ready (${p.mode === 'live' ? 'live' : 'test'} mode).` : 'Not ready yet.';
}

/** The keys and the webhook of the provider chosen above. Folded once everything is there. */
function ProviderSetup({provider}: {provider: ProviderStatus}) {
  const toast = useToast();
  const copy = async () => {
    if (await copyText(provider.webhookUrl)) toast.success('Webhook address copied.');
    else toast.danger('Copy did not work. Select the address and copy it.');
  };
  return (
    <div className="payments-setup">
      <FormGroup title={provider.ready ? `${provider.name} keys and webhook` : `Set up ${provider.name}`} summary={provider.ready ? 'All keys are added' : 'What it needs before you can save it'} invalid={!provider.ready}>
        <div className="form-stack">
          <p>Add each key on the app’s Secrets page twice: the test value under Staging, the live value under Production. Never paste a key anywhere else.</p>
          <ul className="payments-secrets" aria-label="Keys">
            {provider.secrets.map(secret => (
              <li key={secret.name}>
                <code>{secret.name}</code> <Badge tone={secret.set ? 'success' : 'warning'}>{secret.set ? 'Set' : 'Missing'}</Badge>
              </li>
            ))}
          </ul>
          <Field id="f-webhook-url" label="Webhook address" hint={`Add it in ${provider.name}, so it can tell this site about payments. Tick these events there:`}>
            <div className="copy-line">
              <input id="f-webhook-url" value={provider.webhookUrl} readOnly onFocus={event => event.currentTarget.select()} aria-describedby="f-webhook-url-hint" />
              <Button variant="secondary" icon="copy" onClick={() => void copy()} aria-label="Copy the webhook address">
                Copy
              </Button>
            </div>
          </Field>
          <ul className="payments-secrets" aria-label="Events to tick">
            {WEBHOOK_EVENTS_OF[provider.provider].map(event => (
              <li key={event.name}>
                <code>{event.name}</code> <span className="muted">{event.means}</span>
              </li>
            ))}
          </ul>
          {provider.provider === 'ezypay' && <p className="muted">After you give money back in Ezypay, mark the payment as refunded here too: Ezypay doesn’t say if it was a part or all of it.</p>}
        </div>
      </FormGroup>
    </div>
  );
}

/** "30-minute consultation" → "30-minute-consultation": what services charge a price by. */
const keyFrom = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 50)
    .replace(/^-+|-+$/g, '');

type PriceValues = {key: string; name: string; amount: string; currency: string};
const PRICE_RULES = {
  key: [(value: string) => (!value.trim() || /^[a-z0-9][a-z0-9-]{0,62}$/.test(value.trim()) ? null : 'Use lower-case letters, digits and dashes, like consult-50.')],
  name: [rules.required('Name the price.'), rules.maxLength(120, 'Keep the name under 120 characters.')],
  currency: [rules.required('Choose a currency, like USD.'), rules.pattern(/^[A-Za-z]{3}$/, 'Use a three-letter code, like USD.')],
  amount: [rules.required('Enter an amount like 50 or 49.50.')],
};

function PriceDrawer({open, providerName, onClose}: {open: boolean; providerName: string; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm<PriceValues>({key: '', name: '', amount: '', currency: 'USD'}, PRICE_RULES);
  // One request key per price as typed: a retry (a timeout, a double click) never makes a second one, and a price changed
  // after a refusal is a new request.
  const attempt = useRef({sent: '', key: ''});
  const requestKeyOf = (values: PriceValues) => {
    const sent = JSON.stringify(values);
    if (attempt.current.sent !== sent) attempt.current = {sent, key: crypto.randomUUID()};
    return attempt.current.key;
  };

  useEffect(() => {
    if (!open) return;
    create.reset();
    form.reset();
    attempt.current = {sent: '', key: ''};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const create = useMutation({
    mutationFn: (values: PriceValues) => bookingApi.createProviderPrice({...values, requestKey: requestKeyOf(values)}),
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
    // A name with no Latin letters or digits: its amount is its key.
    create.mutate({key: values.key.trim() || keyFrom(values.name) || `price-${keyFrom(values.amount)}-${currency.toLowerCase()}`, name: values.name.trim(), amount: values.amount.trim(), currency});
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
      <Field id="f-amount" label="Amount" hint="Like 50 or 49.50." error={form.error('amount')}>
        <input {...form.field('amount')} inputMode="decimal" autoComplete="off" />
      </Field>
      <Field id="f-currency" label="Currency" hint="Three letters, like USD, EUR or GBP." error={form.error('currency')}>
        <input {...form.field('currency')} maxLength={3} autoComplete="off" />
      </Field>
      <FormGroup title="Key" summary={form.values.key.trim() || keyFrom(form.values.name) || 'Made from the name'} invalid={Boolean(form.error('key'))}>
        <Field id="f-key" label="Key" optional hint="Services charge a price by its key. To replace a price you stopped selling, give the new one the same key." error={form.error('key')}>
          <input {...form.field('key')} maxLength={63} autoComplete="off" placeholder={keyFrom(form.values.name)} />
        </Field>
      </FormGroup>
      {otherError && <ErrorNote error={create.error as Error} />}
    </Drawer>
  );
}

/** The built-in checkout's prices live in the site's own catalogue: listed here, added in the editor. */
function PlatformPrices() {
  const prices = useQuery(pricesQuery);
  return (
    <Card
      title="Prices"
      description="One-time prices a service can charge. Tick one under Payment when you edit the service. To add one: in EzyStudio, open Payments, Products, Add product, and choose One-time."
      flush={Boolean(prices.data?.prices.length)}>
        {prices.error && !prices.data ? (
          <Notice tone="warning">{prices.error instanceof Error ? prices.error.message : 'The prices can’t be read right now.'}</Notice>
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
            Every service is free until you add one. It shows here in about a minute.
          </EmptyState>
        )}
    </Card>
  );
}

export function Payments() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const {data, error, isLoading} = useQuery(paymentsQuery);
  const prices = useQuery({...pricesQuery, enabled: data?.provider === 'platform'});
  const [choice, setChoice] = useState<PaymentChoice | null>(null);
  const [drawer, setDrawer] = useState(false);
  const navigate = useNavigate();
  const tab: PaymentsTab = useSearch({from: '/payments'}).tab ?? 'setup';
  // "New …" in the header opens the form of the tab that is open.
  const [making, setMaking] = useState(false);
  const made = () => setMaking(false);
  const coupons = useQuery({...couponsQuery, enabled: tab === 'coupons'});
  const setTab = (next: PaymentsTab) => void navigate({to: '/payments', search: next === 'setup' ? {} : {tab: next}, replace: true});

  useEffect(() => {
    if (data?.provider) setChoice(data.provider);
  }, [data?.provider]);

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
      toast.success('Price taken off sale.');
      void queryClient.invalidateQueries({queryKey: ['payments']});
      void queryClient.invalidateQueries({queryKey: ['prices']});
    },
  });

  if (error && !data) return <ErrorNote error={error} />;
  if (isLoading || !data || !choice)
    return (
      <div className="app-page">
        <PageHeader title="Payments" description={ABOUT[tab]} />
        <LoadingBlock rows={4} />
      </div>
    );

  const canManage = data.canManage;
  const picked = data.providers.find(p => p.provider === data.provider) ?? null;
  const selected = data.providers.find(p => p.provider === choice) ?? null;
  // Any of them can be looked at: choosing one shows what it needs. Only one whose keys are all there can be saved.
  const options = [
    {value: 'platform' as PaymentChoice, title: PLATFORM, description: platformLine(data.provider === 'platform' ? prices.data : undefined)},
    ...data.providers.map(p => ({value: p.provider as PaymentChoice, title: p.name, description: statusLine(p)})),
  ];

  const columns: Column<ProviderPriceItem>[] = [
    {key: 'name', header: 'Name', cell: p => p.name},
    {key: 'key', header: 'Key', hideOnMobile: true, cell: p => <code>{p.key}</code>},
    {key: 'amount', header: 'Amount', width: 'shrink', cell: p => <span className="num">{formatMoney(p.amountMinor, p.currency)}</span>},
    {
      key: 'mode',
      header: 'Status',
      width: 'shrink',
      // One made with the other kind of keys isn't sold while these are in use.
      cell: p => <Badge tone={!p.sellsNow ? 'warning' : p.mode === 'live' ? 'success' : 'info'}>{`${p.mode === 'live' ? 'Live' : 'Test'}${p.sellsNow ? '' : ', not on sale now'}`}</Badge>,
    },
    {key: 'created', header: 'Added', width: 'shrink', hideOnMobile: true, cell: p => dayText(p.createdAt)},
  ];
  if (canManage)
    columns.push({
      key: 'actions',
      header: '',
      actions: true,
      cell: p => (
        <Menu
          label={`Actions for “${p.name}”`}
          items={[
            {
              label: 'Stop selling',
              icon: 'ban',
              danger: true,
              onSelect: () =>
                void confirm({
                  title: `Stop selling “${p.name}”?`,
                  body: 'It can’t be put back on sale. Services that charge it take no new paid bookings until you add a price with the same key. Paid bookings stay paid.',
                  confirmLabel: 'Stop selling',
                  pendingLabel: 'Stopping…',
                  action: () => archive.mutateAsync(p.id),
                }),
            },
          ]}
        />
      ),
    });

  const setup = (
    <div className="tab-stack">
      <Card
        title="Payment provider"
        description="Used for new payments. What is paid already stays with the provider it was paid with."
        footer={
          canManage ? (
            <Button pending={save.isPending} pendingLabel="Saving…" disabled={choice === data.provider || (choice !== 'platform' && !selected?.ready)} onClick={() => save.mutate(choice)}>
              Save
            </Button>
          ) : undefined
        }>
        <RadioCards legend="Clients pay with" name="payment-provider" value={choice} onChange={setChoice} options={options} columns={2} />
        {selected && <ProviderSetup key={selected.provider} provider={selected} />}
        {save.error && <ErrorNote error={save.error} />}
      </Card>

      {picked && (
        <Card
          title={`${picked.name} prices`}
          description="One-time prices a service can charge. Tick one under Payment when you edit the service."
          actions={
            canManage ? (
              <Button size="sm" variant="secondary" icon="plus" onClick={() => setDrawer(true)} disabled={!picked.ready}>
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

      {data.provider === 'platform' && <PlatformPrices />}
      <MembershipsCard />
    </div>
  );

  return (
    <div className="app-page">
      <PageHeader
        title="Payments"
        description={ABOUT[tab]}
        actions={
          !canManage ? (
            <ReadOnlyBadge />
          ) : tab === 'setup' || (tab === 'coupons' && !coupons.data?.services.length) ? undefined : (
            <Button icon="plus" onClick={() => setMaking(true)}>
              {tab === 'links' ? 'New payment link' : tab === 'packages' ? 'New package' : 'New coupon'}
            </Button>
          )
        }
      />

      <Tabs
        label="Payments"
        value={tab}
        onChange={setTab}
        items={[
          {value: 'setup', label: 'Set up'},
          {value: 'links', label: 'Payment links'},
          {value: 'packages', label: 'Packages'},
          {value: 'coupons', label: 'Coupons'},
        ]}>
        {tab === 'links' ? <PayLinksPanel canManage={canManage} making={making} onMade={made} /> : tab === 'packages' ? <PackagesPanel canManage={canManage} making={making} onMade={made} /> : tab === 'coupons' ? <CouponsCard canManage={canManage} making={making} onMade={made} /> : setup}
      </Tabs>

      {picked && <PriceDrawer open={drawer} providerName={picked.name} onClose={() => setDrawer(false)} />}
    </div>
  );
}
