import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useState} from 'react';

import {BOOKING_LIMITS as L, type HostLimits} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {hostLimitsQuery, hostsQuery} from '../queries';
import {useMe} from '../shared';
import {Button, Drawer, ErrorNote, Field, LoadingBlock, ReadOnlyBadge, ReadOnlyFields, Select, useForm, useToast} from '../ui';

/**
 * "Meeting limits", opened from the Appointments screen: the most meetings a host takes across EVERY
 * appointment they host, a day, a week and a month (`GET/PUT /site-api/appointments/host-limits`).
 * A host edits their own. Someone who picks hosts in the appointment form (`manageAppointments` +
 * `manageUsers`) can pick any host here too; the server checks both again.
 * Each appointment has its own limits too, in its form; whichever is reached first wins. `readOnly` (only
 * `seeSetup`, the store demo): any host's limits are shown, never saved.
 */

const EMPTY = {maxPerDay: '', maxPerWeek: '', maxPerMonth: ''};
type Values = typeof EMPTY;

const limit = (period: string) => (value: string) => {
  const s = value.trim();
  if (!s) return null;
  return /^\d+$/.test(s) && Number(s) >= L.meetingLimit.min && Number(s) <= L.meetingLimit.max
    ? null
    : `Allow ${L.meetingLimit.min} to ${L.meetingLimit.max} meetings ${period}, or leave it empty.`;
};
const RULES = {maxPerDay: [limit('a day')], maxPerWeek: [limit('a week')], maxPerMonth: [limit('a month')]};

const valuesOf = (l: HostLimits): Values => ({
  maxPerDay: l.maxPerDay === null ? '' : String(l.maxPerDay),
  maxPerWeek: l.maxPerWeek === null ? '' : String(l.maxPerWeek),
  maxPerMonth: l.maxPerMonth === null ? '' : String(l.maxPerMonth),
});
const numberOf = (value: string) => (value.trim() ? Number(value) : null);

export function HostLimitsDrawer({open, onClose, readOnly = false}: {open: boolean; onClose: () => void; readOnly?: boolean}) {
  const me = useMe();
  const abilities = me.data?.abilities;
  const viewerId = me.data?.viewer.id ?? null;
  const canPickHost = Boolean((abilities?.manageAppointments || readOnly) && abilities?.manageUsers);
  const queryClient = useQueryClient();
  const toast = useToast();
  // The host whose limits are shown: null = the viewer.
  const [hostId, setHostId] = useState<number | null>(null);
  const hosts = useQuery({...hostsQuery, enabled: open && canPickHost});
  const limits = useQuery({...hostLimitsQuery(hostId), enabled: open});
  const form = useForm<Values>(EMPTY, RULES);

  useEffect(() => {
    if (!open) setHostId(null);
  }, [open]);
  useEffect(() => {
    if (limits.data) form.reset(valuesOf(limits.data.limits));
    // Refill only when another host's limits arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limits.data]);

  const save = useMutation({
    mutationFn: (values: Values) =>
      bookingApi.saveHostLimits({
        ...(hostId ? {hostId} : {}),
        maxPerDay: numberOf(values.maxPerDay),
        maxPerWeek: numberOf(values.maxPerWeek),
        maxPerMonth: numberOf(values.maxPerMonth),
      }),
    onSuccess: data => {
      queryClient.setQueryData(hostLimitsQuery(hostId).queryKey, data);
      toast.success('Meeting limits saved.');
      onClose();
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });

  const hostOptions = useMemo(() => {
    const list = (hosts.data?.users ?? []).filter(u => u.id !== viewerId).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}));
    return [{value: '', label: 'You'}, ...list];
  }, [hosts.data, viewerId]);

  const close = () => {
    if (save.isPending) return;
    save.reset();
    onClose();
  };
  const fieldError = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);

  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      title="Meeting limits"
      description="The most meetings a host takes across all their appointments. Each appointment can have its own limits too: whichever is reached first applies."
      onSubmit={readOnly ? event => event.preventDefault() : form.submit(values => save.mutate(values))}
      footer={
        readOnly ? (
          <>
            <ReadOnlyBadge />
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={close} disabled={save.isPending}>
              Cancel
            </Button>
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={limits.isPending || Boolean(limits.error)}>
              Save limits
            </Button>
          </>
        )
      }>
      <div className="form-stack">
        {canPickHost && (
          <Field id="f-limits-host" label="Host" hint={hosts.error ? 'The list of people could not load; these are your limits.' : undefined}>
            <Select
              id="f-limits-host"
              value={hostId ? String(hostId) : ''}
              onChange={event => setHostId(event.target.value ? Number(event.target.value) : null)}
              options={hostOptions}
              disabled={hosts.isPending || save.isPending}
            />
          </Field>
        )}
        {limits.error ? (
          <ErrorNote error={limits.error} title="The limits could not load" />
        ) : limits.isPending ? (
          <LoadingBlock rows={3} />
        ) : (
          <>
            <p className="muted">Counted in each appointment's time zone; weeks run Monday to Sunday. A group slot counts as one meeting. Leave a field empty for no limit.</p>
            <ReadOnlyFields readOnly={readOnly}>
              <div className="form-grid">
                <Field id="f-maxPerDay" label="A day" optional error={form.error('maxPerDay')}>
                  <input {...form.field('maxPerDay')} inputMode="numeric" placeholder="No limit" />
                </Field>
                <Field id="f-maxPerWeek" label="A week" optional error={form.error('maxPerWeek')}>
                  <input {...form.field('maxPerWeek')} inputMode="numeric" placeholder="No limit" />
                </Field>
                <Field id="f-maxPerMonth" label="A month" optional error={form.error('maxPerMonth')}>
                  <input {...form.field('maxPerMonth')} inputMode="numeric" placeholder="No limit" />
                </Field>
              </div>
            </ReadOnlyFields>
          </>
        )}
        {fieldError && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Drawer>
  );
}
