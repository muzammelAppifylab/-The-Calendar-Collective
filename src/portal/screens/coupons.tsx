import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {durationText} from '../../lib/booking';
import {COUPON_LIMITS as L, COUPON_RE, couponCode, type CouponInput, type CouponItem, type CouponService, couponState} from '../../lib/coupons';
import {rules} from '../../lib/rules';
import {AddPrice} from '../add-price';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {formatMoney, localDateKey} from '../booking-shared';
import {couponsQuery} from '../queries';
import {when} from '../shared';
import {Badge, Button, Card, type Column, DataTable, Drawer, EmptyState, ErrorNote, Field, Select, useConfirm, useForm, useToast} from '../ui';
import {PriceSelect} from './pay-links';

/** Coupons (the "Coupons" tool, `/site-api/coupons`): a code opens a cheaper price of one service. */
const EMPTY = {code: '', service: '', minutes: '', priceKey: '', until: '', times: ''};

function CouponDrawer({open, services, onClose}: {open: boolean; services: CouponService[]; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm(EMPTY, {
    code: [rules.required('Write the code.'), v => (COUPON_RE.test(couponCode(v)) ? null : `3 to ${L.code} letters and digits, like SUMMER25.`)],
    service: [rules.required('Choose a service.')],
    priceKey: [rules.required('Choose a price.')],
    times: [v => (!v.trim() || (/^\d{1,5}$/.test(v.trim()) && Number(v) > 0) ? null : 'Enter a whole number, or leave it empty.')],
  });
  const create = useMutation({
    mutationFn: (body: CouponInput) => bookingApi.createCoupon(body),
    onSuccess: ({coupon}) => {
      void queryClient.invalidateQueries({queryKey: ['coupons']});
      toast.success(`${coupon.code} works now.`);
      onClose();
    },
    onError: e => e instanceof ApiError && form.setServerErrors({code: e.fields.code, service: e.fields.appointmentId, minutes: e.fields.minutes, priceKey: e.fields.priceKey, until: e.fields.expiresAt, times: e.fields.maxUses}),
  });
  useEffect(() => {
    if (!open) return;
    form.reset();
    create.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const lengths = services.find(s => String(s.id) === form.values.service)?.lengths ?? [];
  const minutes = lengths.find(n => String(n) === form.values.minutes) ?? lengths[0] ?? 0;
  const close = () => {
    if (!create.isPending) onClose();
  };
  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!create.isPending}
      title="New coupon"
      description="Clients who type the code pay the price you choose here. Nobody sees that price without the code."
      onSubmit={form.submit(v =>
        create.mutate({
          code: couponCode(v.code),
          appointmentId: Number(v.service),
          minutes,
          priceKey: v.priceKey,
          maxUses: v.times.trim() ? Number(v.times) : null,
          // Good through the whole of the day chosen, where the person who chose it is.
          expiresAt: v.until ? new Date(`${v.until}T23:59:59`).toISOString() : null,
        })
      )}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={create.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={create.isPending} pendingLabel="Making coupon…">
            Make coupon
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-code" label="Code" hint="What clients type, like SUMMER25. Small or capital letters are the same." error={form.error('code')}>
          <input {...form.field('code')} maxLength={L.code} autoComplete="off" />
        </Field>
        <Field id="f-service" label="Service" error={form.error('service')}>
          <Select {...form.field('service')} options={[{value: '', label: 'Choose a service'}, ...services.map(s => ({value: String(s.id), label: s.title}))]} />
        </Field>
        {lengths.length > 1 && (
          <Field id="f-minutes" label="Length" error={form.error('minutes')}>
            <Select {...form.field('minutes')} value={String(minutes)} options={lengths.map(n => ({value: String(n), label: durationText(n)}))} />
          </Field>
        )}
        <Field id="f-priceKey" label="Price with the code" hint={<>A price of its own, lower than the service’s. There is no percent off. <AddPrice onLeave={onClose} /></>} error={form.error('priceKey')}>
          <PriceSelect {...form.field('priceKey')} />
        </Field>
        <Field id="f-until" label="Last day" optional error={form.error('until')}>
          <input {...form.field('until')} type="date" min={localDateKey(new Date())} />
        </Field>
        <Field id="f-times" label="How many bookings" optional hint="Empty: as many as clients like." error={form.error('times')}>
          <input {...form.field('times')} inputMode="numeric" maxLength={5} />
        </Field>
        {create.error && !(create.error instanceof ApiError && Object.keys(create.error.fields).length) && <ErrorNote error={create.error} title="No coupon made" />}
      </div>
    </Drawer>
  );
}

const STATES = {open: null, used: 'All used', ended: 'Ended'} as const;

export function CouponsCard({canManage}: {canManage: boolean}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [making, setMaking] = useState(false);
  const query = useQuery(couponsQuery);
  const stop = useMutation({mutationFn: (id: number) => bookingApi.stopCoupon(id), onSuccess: () => queryClient.invalidateQueries({queryKey: ['coupons']})});
  const services = query.data?.services ?? [];
  const lengthsOf = (title: string) => services.find(s => s.title === title)?.lengths.length ?? 0;
  const columns: Column<CouponItem>[] = [
    {
      key: 'code',
      header: 'Code',
      cell: c => (
        <>
          <code>{c.code}</code> {STATES[couponState(c)] && <Badge tone="warning">{STATES[couponState(c)]}</Badge>}
        </>
      ),
    },
    {key: 'service', header: 'Service', cell: c => (lengthsOf(c.service) > 1 ? `${c.service}, ${durationText(c.minutes)}` : c.service)},
    {key: 'price', header: 'Price', width: 'shrink', cell: c => <span className="num">{c.price ? formatMoney(c.price.amountCents, c.price.currency) : 'Not for sale now'}</span>},
    {key: 'uses', header: 'Used', width: 'shrink', cell: c => <span className="num">{c.maxUses === null ? c.uses : `${c.uses} of ${c.maxUses}`}</span>},
    {key: 'until', header: 'Last day', width: 'shrink', hideOnMobile: true, cell: c => (c.expiresAt ? when(c.expiresAt) : 'None')},
    {
      key: 'actions',
      header: '',
      actions: true,
      cell: c =>
        canManage ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() =>
              void confirm({
                title: `Stop the code ${c.code}?`,
                body: 'Nobody can book with it any more. Bookings already made with it keep their price.',
                confirmLabel: 'Stop code',
                pendingLabel: 'Stopping…',
                action: () => stop.mutateAsync(c.id),
              })
            }>
            Stop
          </Button>
        ) : null,
    },
  ];
  return (
    <>
      <Card
        title="Coupons"
        description="A code that gives a service for a lower price. The booking form asks for it only when the service has one."
        actions={
          canManage ? (
            <Button size="sm" icon="plus" onClick={() => setMaking(true)} disabled={!services.length}>
              New coupon
            </Button>
          ) : undefined
        }
        flush>
        <DataTable
          caption="Coupons"
          columns={columns}
          rows={query.data?.items}
          rowKey={c => c.id}
          loading={query.isPending}
          error={query.error}
          empty={
            <EmptyState icon="credit-card" title="No coupons yet">
              {!canManage ? 'The owner makes them here.' : services.length ? 'Make a lower price first, then a code that opens it.' : 'First give a service a price. Then a code can lower it.'}
            </EmptyState>
          }
        />
      </Card>
      {canManage && <CouponDrawer open={making} services={services} onClose={() => setMaking(false)} />}
    </>
  );
}
