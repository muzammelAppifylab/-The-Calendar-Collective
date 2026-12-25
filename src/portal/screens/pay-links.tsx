import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {type ComponentProps, useEffect, useState} from 'react';

import {rules} from '../../lib/rules';
import {type Money, PAY_LINK_FILTERS, PAY_LINK_WORDS, type PayLinkFilter, type PayLinkRow, REFUND_HOW, SALE_LIMITS as L, type SaleItem} from '../../lib/sales';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatMoney, formatWhen, localDateKey} from '../booking-shared';
import {payLinkQuery, payLinksQuery, salePricesQuery} from '../queries';
import {when} from '../shared';
import {Badge, Button, buttonClass, Card, Checkbox, type Column, DataTable, DefinitionList, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, LoadMore, Select, useConfirm, useForm, useToast} from '../ui';

/**
 * Payment links (the "Payment links" tab of Payments, `/site-api/pay-links`): a page a client pays on for something that
 * isn't a booking. `NewPayLink` is also opened from a contact.
 */

export const moneyText = (m: Money | null) => (m ? formatMoney(m.amountMinor, m.currency) : 'Not for sale now');
const TONES = {open: 'info', paid: 'success', refunded: 'neutral', stopped: 'neutral', expired: 'warning'} as const;
const FILTER_LABELS: Record<PayLinkFilter, string> = {open: 'To be paid', paid: 'Paid', refund: 'Refund owed'};

const stateText = (link: PayLinkRow) => (link.reusable && link.paid ? `Paid ${link.paid} ${link.paid === 1 ? 'time' : 'times'}` : PAY_LINK_WORDS[link.state]);

/** The prices for sale, as a choice (also of a package). Takes what `form.field()` gives. */
export function PriceSelect(props: Omit<ComponentProps<typeof Select>, 'options'>) {
  const prices = useQuery(salePricesQuery);
  const list = prices.data?.prices ?? [];
  return (
    <Select
      {...props}
      disabled={prices.isPending}
      options={[{value: '', label: prices.isPending ? 'Loading…' : prices.error ? 'The prices could not load' : 'Choose a price'}, ...list.map(p => ({value: p.key, label: `${p.name} · ${formatMoney(p.amountCents, p.currency)}`}))]}
    />
  );
}

/** What was paid for a link or a package, and what has to go back. */
export function SalePayments({payments, canManage, onDone}: {payments: SaleItem[]; canManage: boolean; onDone: () => unknown}) {
  const confirm = useConfirm();
  const refunded = useMutation({mutationFn: (id: number) => bookingApi.saleRefunded(id), onSuccess: onDone});
  if (!payments.length) return <p className="muted">Nobody has paid yet.</p>;
  return (
    <>
      <ul className="list" aria-label="Payments">
        {payments.map(p => (
          <li key={p.id} className="list-row">
            <span className="list-row-text">
              <span className="list-row-title num">{moneyText(p.amount)}</span>
              <span className="list-row-sub">{[p.email, p.paidAt && formatWhen(p.paidAt)].filter(Boolean).join(' · ')}</span>
            </span>
            {p.refundedAt ? (
              <Badge>Refunded</Badge>
            ) : (
              <>
                {p.partRefund && <Badge>{moneyText(p.partRefund)} given back</Badge>}
                {p.needsRefund && <Badge tone="warning">Refund owed</Badge>}
                {canManage && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      void confirm({
                        title: 'Mark this payment as refunded?',
                        body: `This only writes it down. ${REFUND_HOW}`,
                        confirmLabel: 'Mark refunded',
                        pendingLabel: 'Saving…',
                        action: () => refunded.mutateAsync(p.id),
                      })
                    }>
                    Mark refunded
                  </Button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {refunded.error && <ErrorNote error={refunded.error} />}
    </>
  );
}

const useCopyLink = () => {
  const toast = useToast();
  return async (path: string) => {
    if (await copyText(`${window.location.origin}${path}`)) toast.success('Link copied.');
    else toast.danger('Copy did not work. Select the link and copy it.');
  };
};

/** "New payment link". `person`: for this contact (their address is found by the server). */
export function NewPayLink({open, person, onClose, onMade}: {open: boolean; person?: {id: string; name: string}; onClose: () => void; onMade: (id: number) => void}) {
  const queryClient = useQueryClient();
  const [reusable, setReusable] = useState(false);
  const [requestKey, setRequestKey] = useState('');
  const form = useForm(
    {title: '', priceKey: '', email: '', until: ''},
    {
      title: [rules.required('Say what it is for.'), rules.maxLength(L.title, `Keep it under ${L.title} characters.`)],
      priceKey: [rules.required('Choose a price.')],
    }
  );
  const create = useMutation({
    mutationFn: (v: {title: string; priceKey: string; email: string; until: string}) =>
      bookingApi.createPayLink(
        // Valid through the whole of the day chosen, where the person who chose it is.
        {title: v.title.trim(), priceKey: v.priceKey, email: person ? null : v.email.trim() || null, contactId: person?.id ?? null, reusable, validUntil: v.until ? new Date(`${v.until}T23:59:59`).toISOString() : null},
        requestKey
      ),
    onSuccess: ({link}) => {
      void queryClient.invalidateQueries({queryKey: ['pay-links']});
      onMade(link.id);
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors({title: error.fields.title, priceKey: error.fields.priceKey, email: error.fields.email, until: error.fields.validUntil});
      setRequestKey(crypto.randomUUID());
    },
  });
  useEffect(() => {
    if (!open) return;
    form.reset();
    create.reset();
    setReusable(false);
    setRequestKey(crypto.randomUUID());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const close = () => {
    if (!create.isPending) onClose();
  };
  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!create.isPending}
      title="New payment link"
      description={person ? `A page where ${person.name} can pay you.` : 'A page where a client can pay you for something that isn’t a booking.'}
      onSubmit={form.submit(values => create.mutate(values))}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={create.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={create.isPending} pendingLabel="Making link…">
            Make link
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-title" label="What is it for?" hint="The client sees this, like “Logo design, second half”." error={form.error('title')}>
          <input {...form.field('title')} maxLength={L.title} />
        </Field>
        <Field id="f-priceKey" label="Price" hint="You choose one of your prices. Another amount needs its own price first." error={form.error('priceKey')}>
          <PriceSelect {...form.field('priceKey')} />
        </Field>
        <p>
          <Link className={buttonClass({variant: 'link', size: 'sm'})} to="/payments" search={{}} onClick={onClose}>
            Add a price
          </Link>
        </p>
        {!person && (
          <Field id="f-email" label="Client’s email" optional hint="So you can send them the link from here. Nothing is sent until you press Send." error={form.error('email')}>
            <input {...form.field('email')} type="email" maxLength={254} autoComplete="off" />
          </Field>
        )}
        <Field id="f-until" label="Last day to pay" optional error={form.error('until')}>
          <input {...form.field('until')} type="date" min={localDateKey(new Date())} />
        </Field>
        <Checkbox label="Can be paid more than once" description="For one link many people pay. Left off, it stops after the first payment." checked={reusable} onChange={setReusable} />
        {create.error && !(create.error instanceof ApiError && Object.keys(create.error.fields).length) && <ErrorNote error={create.error} title="No link made" />}
      </div>
    </Drawer>
  );
}

/** One link: its address, send, stop, and its payments. */
export function PayLinkDrawer({id, canManage, onClose}: {id: number | null; canManage: boolean; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const copy = useCopyLink();
  const {data, error} = useQuery({...payLinkQuery(id ?? 0), enabled: id !== null});
  const saved = () => queryClient.invalidateQueries({queryKey: ['pay-links']});
  const send = useMutation({
    mutationFn: () => bookingApi.sendPayLink(id!),
    onSuccess: () => {
      toast.success('Sent.');
      return saved();
    },
  });
  const stop = useMutation({mutationFn: (stopped: boolean) => bookingApi.stopPayLink(id!, stopped), onSuccess: saved});
  const link = data?.link;
  const close = () => {
    send.reset();
    stop.reset();
    onClose();
  };
  const askStop = () =>
    void confirm({
      title: 'Stop this payment link?',
      body: 'Nobody can pay with it any more. What was paid stays paid, and you can turn it on again.',
      confirmLabel: 'Stop link',
      pendingLabel: 'Stopping…',
      action: () => stop.mutateAsync(true),
    });
  return (
    <Drawer
      open={id !== null}
      onClose={close}
      title={link?.title ?? 'Payment link'}
      description={link ? moneyText(link.price) : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Close
          </Button>
          {canManage && link?.state === 'open' && link.email && (
            <Button icon="mail" pending={send.isPending} pendingLabel="Sending…" onClick={() => send.mutate()}>
              {link.sentAt ? 'Send again' : 'Send to client'}
            </Button>
          )}
        </>
      }>
      {error && !link ? (
        <ErrorNote error={error} />
      ) : !link ? (
        <LoadingBlock rows={4} />
      ) : (
        <div className="form-stack">
          <Card
            title="Details"
            actions={
              canManage && (link.state === 'open' || link.state === 'stopped') ? (
                link.state === 'open' ? (
                  <Button size="sm" variant="secondary" onClick={askStop}>
                    Stop
                  </Button>
                ) : (
                  <Button size="sm" variant="secondary" pending={stop.isPending} onClick={() => stop.mutate(false)}>
                    Turn on again
                  </Button>
                )
              ) : undefined
            }>
            <DefinitionList
              items={[
                {label: 'State', value: <Badge tone={TONES[link.state]}>{stateText(link)}</Badge>},
                {label: 'Can be paid', value: link.reusable ? 'More than once' : 'Once'},
                ...(link.email ? [{label: 'Client', value: link.email}] : []),
                ...(link.validUntil ? [{label: 'Last day to pay', value: when(link.validUntil)}] : []),
                {label: 'Emailed', value: link.sentAt ? formatWhen(link.sentAt) : 'Not yet'},
              ]}
            />
          </Card>
          {link.path && link.state === 'open' && (
            <Card title="Link" description="Anyone with it can pay. It says nothing about the client.">
              <div className="form-stack">
                <Field id="f-pay-link" label="Address">
                  <input id="f-pay-link" value={`${window.location.origin}${link.path}`} readOnly onFocus={event => event.currentTarget.select()} />
                </Field>
                <div>
                  <Button size="sm" variant="secondary" icon="copy" onClick={() => void copy(link.path!)}>
                    Copy link
                  </Button>
                </div>
              </div>
            </Card>
          )}
          <Card title="Payments">
            <SalePayments payments={data.payments} canManage={canManage} onDone={saved} />
          </Card>
          {send.error && <ErrorNote error={send.error} title="Not sent" />}
          {stop.error && <ErrorNote error={stop.error} />}
        </div>
      )}
    </Drawer>
  );
}

export function PayLinksPanel({canManage}: {canManage: boolean}) {
  const [show, setShow] = useState<'' | PayLinkFilter>('');
  const [open, setOpen] = useState<number | null>(null);
  const [making, setMaking] = useState(false);
  const query = useInfiniteQuery(payLinksQuery(show));
  const rows = query.data?.pages.flatMap(p => p.items);
  const columns: Column<PayLinkRow>[] = [
    {key: 'title', header: 'For', cell: l => l.title},
    {key: 'client', header: 'Client', hideOnMobile: true, cell: l => l.email ?? 'Anyone with the link'},
    {key: 'price', header: 'Amount', width: 'shrink', cell: l => <span className="num">{moneyText(l.price)}</span>},
    {
      key: 'state',
      header: 'State',
      width: 'shrink',
      cell: l => (
        <>
          <Badge tone={TONES[l.state]}>{stateText(l)}</Badge> {l.refundOwed && <Badge tone="warning">Refund owed</Badge>}
        </>
      ),
    },
    {key: 'made', header: 'Made', width: 'shrink', hideOnMobile: true, cell: l => when(l.createdAt)},
    {
      key: 'actions',
      header: '',
      actions: true,
      cell: l => (
        <Button size="sm" variant="secondary" onClick={() => setOpen(l.id)}>
          Open
        </Button>
      ),
    },
  ];
  return (
    <>
      <Card
        title="Payment links"
        description="For work that isn’t a booking: make a link, send it, and see when it is paid."
        actions={
          canManage ? (
            <Button size="sm" icon="plus" onClick={() => setMaking(true)}>
              New payment link
            </Button>
          ) : undefined
        }
        flush>
        <div className="toolbar card-body">
          <Select
            aria-label="Show"
            value={show}
            onChange={event => setShow(event.target.value as '' | PayLinkFilter)}
            options={[{value: '', label: 'All links'}, ...PAY_LINK_FILTERS.map(f => ({value: f, label: FILTER_LABELS[f]}))]}
          />
        </div>
        <DataTable
          caption="Payment links"
          columns={columns}
          rows={rows}
          rowKey={l => l.id}
          loading={query.isPending}
          error={query.error}
          empty={
            <EmptyState icon="link" title={show ? 'No links like this' : 'No payment links yet'}>
              {show ? 'Choose another filter.' : canManage ? 'Make one for a deposit, a product or any other work.' : 'The owner makes them here.'}
            </EmptyState>
          }
        />
        <LoadMore query={query} />
      </Card>
      {canManage && (
        <NewPayLink
          open={making}
          onClose={() => setMaking(false)}
          onMade={id => {
            setMaking(false);
            setOpen(id);
          }}
        />
      )}
      <PayLinkDrawer id={open} canManage={canManage} onClose={() => setOpen(null)} />
    </>
  );
}
