import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useState} from 'react';

import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {LIMIT_KEYS, LimitInputs, LIMIT_RULES, LIMITS_EMPTY, limitsPayload, type LimitValues, limitValuesOf} from '../hours-extras';
import {hostLimitsQuery} from '../queries';
import {useHostChoices} from '../team-api';
import {useMe} from '../shared';
import {LimitGroupsEditor} from './limit-groups';
import {Button, Drawer, ErrorNote, Field, LoadingBlock, ReadOnlyBadge, ReadOnlyFields, Select, useForm, useToast} from '../ui';

/**
 * "Meeting limits", opened from the Appointments screen: the most meetings a host takes across EVERY
 * appointment they host (`GET/PUT /site-api/appointments/host-limits`), and limits over several of them (limit-groups.tsx).
 * A host edits their own. Someone who picks hosts in the appointment form (`manageAppointments` +
 * `manageUsers`) can pick any host here too; the server checks both again.
 * Each appointment has its own limits too, in its form; whichever is reached first wins. `readOnly` (only
 * `seeSetup`, the store demo): any host's limits are shown, never saved.
 */

export function HostLimitsDrawer({open, onClose, readOnly = false}: {open: boolean; onClose: () => void; readOnly?: boolean}) {
  const me = useMe();
  const abilities = me.data?.abilities;
  const viewerId = me.data?.viewer.id ?? null;
  const hosts = useHostChoices(Boolean((abilities?.manageAppointments || readOnly) && abilities?.manageUsers), open);
  const canPickHost = hosts.canPick;
  const queryClient = useQueryClient();
  const toast = useToast();
  // The host whose limits are shown: null = the viewer.
  const [hostId, setHostId] = useState<number | null>(null);
  const limits = useQuery({...hostLimitsQuery(hostId), enabled: open});
  const form = useForm<LimitValues>(LIMITS_EMPTY, LIMIT_RULES);

  useEffect(() => {
    if (!open) setHostId(null);
  }, [open]);
  useEffect(() => {
    if (open && limits.data) form.reset(limitValuesOf(limits.data.limits));
    // On opening (what was typed and cancelled is gone), and when another host's limits arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, limits.data]);

  const save = useMutation({
    mutationFn: (values: LimitValues) => bookingApi.saveHostLimits({...(hostId ? {hostId} : {}), ...limitsPayload(values)}),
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

  const saved = limits.data ? limitsPayload(limitValuesOf(limits.data.limits)) : null;
  // Something typed that can't be saved counts too: Save says what is wrong with it.
  const changed = saved !== null && LIMIT_KEYS.some(key => String(form.values[key]).trim() !== (saved[key] === null ? '' : String(saved[key])));

  const [groupChanged, setGroupChanged] = useState(false);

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
      unsaved={!readOnly && (changed || groupChanged)}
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
            <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={!limits.data || !changed}>
              Save limits
            </Button>
          </>
        )
      }>
      <div className="form-stack">
        {canPickHost && (hosts.isPending || hosts.error || hostOptions.length > 1) && (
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
        {limits.isLoadingError ? (
          <ErrorNote error={limits.error} title="The limits could not load" />
        ) : limits.isPending ? (
          <LoadingBlock rows={3} />
        ) : (
          <>
            <p className="muted">Counted in each appointment’s time zone; weeks run Monday to Sunday. A group slot counts as one meeting. Leave a field empty for no limit.</p>
            <ReadOnlyFields readOnly={readOnly}>
              <div className="form-stack">
                <LimitInputs field={form.field} error={form.error} values={form.values} />
              </div>
            </ReadOnlyFields>
            <LimitGroupsEditor key={hostId ?? 'me'} hostId={hostId} readOnly={readOnly} onChanged={setGroupChanged} />
          </>
        )}
        {fieldError && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Drawer>
  );
}
