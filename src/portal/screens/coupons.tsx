import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';

import {durationText} from '../../lib/booking';
import {COUPON_LIMITS as L, COUPON_RE, couponCode, type CouponInput, type CouponItem, type CouponService, couponState} from '../../lib/coupons';
import {rules} from '../../lib/rules';
import {AddPrice} from '../add-price';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText, formatMoney, localDateKey} from '../booking-shared';
import {couponsQuery} from '../queries';
import {Badge, Blank, Button, Card, type Column, DataTable, Drawer, EmptyState, ErrorNote, Field, Menu, type MenuItem, Select, useConfirm, useForm, useToast} from '../ui';
import {dayText, PriceSelect} from './sale-parts';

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
  const service = services.find(s => String(s.id) === form.values.service);
  const lengths = service?.lengths ?? [];
  const minutes = lengths.find(n => String(n) === form.values.minutes) ?? lengths[0] ?? 0;
  /** Another service or length: the price chosen may not be lower than its own, so it is chosen again. */
  const pick = (name: 'service' | 'minutes') => {
    const field = form.field(name);
    return {
      ...field,
      onChange: (event: Parameters<typeof field.onChange>[0]) => {
        field.onChange(event);
        form.set('priceKey', '');
      },
    };
  };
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
          <Select {...pick('service')} options={[{value: '', label: 'Choose a service'}, ...services.map(s => ({value: String(s.id), label: s.title}))]} />
        </Field>
        {lengths.length > 1 && (
          <Field id="f-minutes" label="Length" error={form.error('minutes')}>
            <Select {...pick('minutes')} value={String(minutes)} options={lengths.map(n => ({value: String(n), label: durationText(n)}))} />
          </Field>
        )}
        <Field id="f-priceKey" label="Price with the code" hint={<>Lower than the service’s own price. <AddPrice /></>} error={form.error('priceKey')}>
          <PriceSelect {...form.field('priceKey')} below={service?.prices[minutes]} />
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

/** `making`: the header's "New coupon" was pressed. */
export function CouponsCard({canManage, making, onMade}: {canManage: boolean; making: boolean; onMade: () => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const query = useQuery(couponsQuery);
  const stop = useMutation({
    mutationFn: (id: number) => bookingApi.stopCoupon(id),
    onSuccess: () => {
      toast.success('Code stopped.');
      return queryClient.invalidateQueries({queryKey: ['coupons']});
    },
  });
  const copy = async (code: string) => ((await copyText(code)) ? toast.success(`${code} copied.`) : toast.danger('Copy did not work. Select the code and copy it.'));
  const actionsOf = (c: CouponItem): MenuItem[] => [
    {label: 'Copy code', icon: 'copy', onSelect: () => void copy(c.code)},
    ...(canManage
      ? ([
          'separator',
          {
            label: 'Stop code',
            icon: 'ban',
            danger: true,
            onSelect: () =>
              void confirm({
                title: `Stop the code ${c.code}?`,
                body: 'Nobody can book with it any more, and it leaves this list. Bookings already made with it keep their price.',
                confirmLabel: 'Stop code',
                pendingLabel: 'Stopping…',
                action: () => stop.mutateAsync(c.id),
              }),
          },
        ] as const)
      : []),
  ];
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
    {key: 'until', header: 'Last day', width: 'shrink', hideOnMobile: true, cell: c => (c.expiresAt ? dayText(c.expiresAt) : <Blank />)},
    {
      key: 'actions',
      header: '',
      actions: true,
      cell: c => <Menu label={`Actions for ${c.code}`} items={actionsOf(c)} />,
    },
  ];
  return (
    <>
      <Card flush>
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
      {canManage && <CouponDrawer open={making} services={services} onClose={onMade} />}
    </>
  );
}
