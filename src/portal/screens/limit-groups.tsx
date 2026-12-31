import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {BOOKING_LIMITS as L, type LimitGroup, type LimitGroups} from '../../lib/booking';
import {ApiError} from '../api';
import {hoursApi, limitGroupsQuery} from '../hours-api';
import {Button, Checkbox, ErrorNote, Field, IconButton, LoadingBlock, useConfirm, useForm, useToast} from '../ui';

/**
 * One limit over several of a host's services together, in the Meeting limits drawer (`/site-api/limit-groups`). Saved one
 * by one, apart from the limits above it.
 */

const EMPTY = {maxPerDay: '', maxPerWeek: '', maxPerMonth: ''};
const number = (value: string) => (!value.trim() || (/^\d+$/.test(value.trim()) && Number(value) >= L.meetingLimit.min && Number(value) <= L.meetingLimit.max) ? null : `Use a whole number from ${L.meetingLimit.min} to ${L.meetingLimit.max}, or leave it empty.`);
const RULES = {maxPerDay: [number], maxPerWeek: [number], maxPerMonth: [number]};
const FIELDS = [
  {key: 'maxPerDay', label: 'A day'},
  {key: 'maxPerWeek', label: 'A week'},
  {key: 'maxPerMonth', label: 'A month'},
] as const;

const saying = (g: LimitGroup) =>
  `At most ${[g.maxPerDay && `${g.maxPerDay} a day`, g.maxPerWeek && `${g.maxPerWeek} a week`, g.maxPerMonth && `${g.maxPerMonth} a month`].filter(Boolean).join(', ')}`;

function GroupForm({group, services, hostId, onDone, onChanged}: {group: LimitGroup | null; services: LimitGroups['services']; hostId: number | null; onDone: () => void; onChanged: (changed: boolean) => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const text = (n: number | null | undefined) => (n ? String(n) : '');
  const form = useForm({...EMPTY, ...(group ? {maxPerDay: text(group.maxPerDay), maxPerWeek: text(group.maxPerWeek), maxPerMonth: text(group.maxPerMonth)} : {})}, RULES);
  const [chosen, setChosen] = useState<number[]>(group?.services.map(s => s.id) ?? []);
  const [problem, setProblem] = useState<string>();
  const content = JSON.stringify([form.values, [...chosen].sort()]);
  const [clean] = useState(content);
  const changed = content !== clean;
  useEffect(() => {
    onChanged(changed);
    return () => onChanged(false);
  }, [changed, onChanged]);
  const save = useMutation({
    mutationFn: (body: Parameters<typeof hoursApi.saveLimitGroup>[1]) => hoursApi.saveLimitGroup(group?.id ?? null, body),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['limit-groups']});
      toast.success('Limit saved.');
      onDone();
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      const {services: wrong, ...rest} = error.fields;
      setProblem(wrong);
      form.setServerErrors(rest);
    },
  });
  // Inside the drawer's own form: a button's click, never a second form.
  const submit = () =>
    form.submit(v => {
      if (chosen.length < 2) return setProblem('Choose at least two appointments.');
      if (!v.maxPerDay.trim() && !v.maxPerWeek.trim() && !v.maxPerMonth.trim()) return setProblem('Give at least one limit.');
      setProblem(undefined);
      const n = (value: string) => (value.trim() ? Number(value) : null);
      save.mutate({...(hostId ? {hostId} : {}), services: chosen, maxPerDay: n(v.maxPerDay), maxPerWeek: n(v.maxPerWeek), maxPerMonth: n(v.maxPerMonth)});
    })();
  return (
    <fieldset className="form-section">
      <legend>{group ? 'Change this limit' : 'One limit for several appointments'}</legend>
      <div className="form-stack">
        <div className="limit-services" role="group" aria-label="Appointments it counts">
          {services.map(s => (
            <Checkbox key={s.id} label={s.title} checked={chosen.includes(s.id)} onChange={on => {
                setProblem(undefined);
                setChosen(current => (on ? [...current, s.id] : current.filter(id => id !== s.id)));
              }} />
          ))}
        </div>
        <div className="form-grid">
          {FIELDS.map(f => (
            <Field key={f.key} id={`f-group-${f.key}`} label={`${f.label}, together`} optional error={form.error(f.key)}>
              <input {...form.field(f.key)} id={`f-group-${f.key}`} aria-describedby={form.error(f.key) ? `f-group-${f.key}-error` : undefined} inputMode="numeric" placeholder="No limit" />
            </Field>
          ))}
        </div>
        {problem && (
          <p className="field-error" role="alert">
            {problem}
          </p>
        )}
        {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} title="Not saved" />}
        <div className="form-actions">
          <Button size="sm" variant="secondary" pending={save.isPending} pendingLabel="Saving…" onClick={submit}>
            Save this limit
          </Button>
          <Button size="sm" variant="ghost" disabled={save.isPending} onClick={onDone}>
            Cancel
          </Button>
        </div>
      </div>
    </fieldset>
  );
}

/** `onChanged`: whether the limit that is open holds something not saved yet. */
export function LimitGroupsEditor({hostId, readOnly, onChanged}: {hostId: number | null; readOnly: boolean; onChanged: (changed: boolean) => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const groups = useQuery(limitGroupsQuery(hostId));
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const remove = useMutation({mutationFn: (id: number) => hoursApi.deleteLimitGroup(id), onSuccess: () => queryClient.invalidateQueries({queryKey: ['limit-groups']})});
  if (groups.isLoadingError) return <ErrorNote error={groups.error} title="The limits for several appointments could not load" />;
  if (groups.isPending) return <LoadingBlock rows={2} />;
  const {items, services} = groups.data;
  if (services.length < 2 && !items.length) return null;
  return (
    // `appt-form`: the look of the lists and parts in the appointment form.
    <div className="appt-form overrides-editor">
      <div className="editor-head">
        <p className="editor-title">Several appointments together</p>
        {!readOnly && open === null && (
          <Button variant="secondary" size="sm" icon="plus" disabled={items.length >= L.limitGroups || services.length < 2} onClick={() => setOpen('new')}>
            Add a limit
          </Button>
        )}
      </div>
      {!items.length && open === null && <p className="field-hint">Like “at most 3 a day of Intro call and Demo together”.</p>}
      <ul className="overrides-list">
        {items.map(g =>
          open === g.id ? (
            <li key={g.id}>
              <GroupForm group={g} services={services} hostId={hostId} onChanged={onChanged} onDone={() => setOpen(null)} />
            </li>
          ) : (
            <li key={g.id} className="limit-group">
              <span>
                <strong>{saying(g)}</strong>
                <br />
                <span className="muted">{g.services.map(s => s.title).join(', ') || 'No appointment any more'}</span>
              </span>
              {!readOnly && (
                <span className="limit-group-actions">
                  <IconButton icon="pencil" size="sm" label={`Change: ${saying(g)}`} onClick={() => setOpen(g.id)} />
                  <IconButton
                    icon="trash"
                    size="sm"
                    label={`Delete: ${saying(g)}`}
                    onClick={() =>
                      void confirm({
                        title: 'Delete this limit?',
                        body: `${saying(g)} of ${g.services.map(s => s.title).join(', ')} no longer counts.`,
                        confirmLabel: 'Delete limit',
                        pendingLabel: 'Deleting…',
                        action: () => remove.mutateAsync(g.id),
                      }).then(ok => ok && toast.success('Limit deleted.'))
                    }
                  />
                </span>
              )}
            </li>
          )
        )}
      </ul>
      {open === 'new' && <GroupForm group={null} services={services} hostId={hostId} onChanged={onChanged} onDone={() => setOpen(null)} />}
    </div>
  );
}
