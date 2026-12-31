import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import {BOOKING_LIMITS as L, durationText, type LocationKind, type OneOffMeeting} from '../../lib/booking';
import {attemptKey, forgetAttempt} from '../../lib/idempotency';
import {ApiError} from '../api';
import {bookingApi, type OneOffMeetingPayload} from '../booking-api';
import {copyText, localDateKey, PLACE_CHOICES} from '../booking-shared';
import {addDays} from '../calendar-dates';
import {browserTimeZone} from '../queries';
import {useHostChoices} from '../team-api';
import {useMe} from '../shared';
import {Button, Drawer, ErrorNote, Field, Notice, Select, useForm, useToast} from '../ui';

const DURATIONS = [15, 20, 30, 45, 60, 90, 120];
const PLACES: LocationKind[] = ['PLATFORM_MEETING', 'PHONE_HOST', 'PHONE_INVITEE', 'LINK', 'IN_PERSON'];
/** The places whose value the host gives. */
const VALUE: Partial<Record<LocationKind, {label: string; type: 'text' | 'tel' | 'url'; missing: string}>> = {
  PHONE_HOST: {label: 'Your phone number', type: 'tel', missing: 'Enter the number the client calls, with its country code.'},
  LINK: {label: 'Meeting link', type: 'url', missing: 'Enter the link to your meeting.'},
  IN_PERSON: {label: 'Address', type: 'text', missing: 'Enter the address.'},
};
const EMPTY = {title: '', durationMin: '30', place: 'PLATFORM_MEETING', value: '', hostId: '', lastDay: ''};

/** A meeting for one person: made in one go, with the link to send them (`POST /site-api/one-off-meetings`). */
export function OneOffMeetingDrawer({open, onClose}: {open: boolean; onClose: () => void}) {
  const me = useMe();
  const hosts = useHostChoices(Boolean(me.data?.abilities.manageAppointments && me.data.abilities.manageUsers), open);
  const viewerId = me.data?.viewer.id ?? null;
  const queryClient = useQueryClient();
  const toast = useToast();
  const [made, setMade] = useState<OneOffMeeting | null>(null);
  const [copied, setCopied] = useState(false);
  const form = useForm(EMPTY, {
    title: [v => (v.trim() ? null : 'Say what it is about.')],
    lastDay: [v => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? null : 'Choose the last day they can book.')],
  });
  const {values} = form;
  const place = values.place as LocationKind;

  const make = useMutation({
    mutationFn: (body: OneOffMeetingPayload) => bookingApi.makeOneOffMeeting(body, attemptKey(['one-off-meeting', body])),
    onSuccess: answer => {
      setMade(answer);
      setCopied(false);
      void queryClient.invalidateQueries({queryKey: ['appointments']});
      toast.success('Made. Copy the link and send it.');
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      const {title, durationMin, hostId, lastDay, ...rest} = error.fields;
      const where = Object.entries(rest).find(([key]) => key.startsWith('location'))?.[1];
      form.setServerErrors({...(title ? {title} : {}), ...(durationMin ? {durationMin} : {}), ...(hostId ? {hostId} : {}), ...(lastDay ? {lastDay} : {}), ...(where ? {value: where} : {})});
    },
  });

  useEffect(() => {
    if (!open) return;
    form.reset({...EMPTY, lastDay: localDateKey(addDays(new Date(), 14))});
    setMade(null);
    make.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = form.submit(v => {
    if (made) return;
    const needs = VALUE[v.place as LocationKind];
    if (needs && !v.value.trim()) {
      form.setServerErrors({value: needs.missing});
      document.getElementById('f-value')?.focus();
      return;
    }
    make.mutate({
      title: v.title.trim(),
      durationMin: Number(v.durationMin),
      location: {kind: v.place as LocationKind, value: VALUE[v.place as LocationKind] ? v.value.trim() : null},
      ...(v.hostId ? {hostId: Number(v.hostId)} : {}),
      timezone: browserTimeZone(),
      lastDay: v.lastDay,
    });
  });
  const close = () => {
    // Sent, and closed for good: the next meeting is a new one, even with the same words.
    if (make.variables) forgetAttempt(['one-off-meeting', make.variables]);
    onClose();
  };
  const link = made ? `${window.location.origin}${made.path}` : '';
  const copy = async () => {
    if (await copyText(link)) {
      setCopied(true);
      toast.success('Link copied.');
    } else toast.danger('Copy did not work. Select the link and copy it.');
  };

  return (
    <Drawer
      open={open}
      onClose={close}
      // Made: nothing is lost by closing it.
      unsaved={made ? false : undefined}
      dismissible={!make.isPending}
      title="One-off meeting"
      description="For one person: they get a link, choose a time in your hours, and the link stops working."
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={make.isPending}>
            {made ? 'Close' : 'Cancel'}
          </Button>
          {!made && (
            <Button type="submit" pending={make.isPending} pendingLabel="Making it…">
              Make the link
            </Button>
          )}
        </>
      }>
      {made ? (
        <div className="form-stack">
          <div className="one-off-made" role="status">
            <Field id="f-one-off-link" label={`The link for “${made.title}”`} hint="Copy it now: for your security it is shown only once. It books one meeting.">
              <input id="f-one-off-link" value={link} readOnly onFocus={event => event.currentTarget.select()} aria-describedby="f-one-off-link-hint" />
            </Field>
            <Button size="sm" variant={copied ? 'secondary' : 'primary'} icon={copied ? 'check' : 'copy'} onClick={() => void copy()}>
              {copied ? 'Copied' : 'Copy link'}
            </Button>
          </div>
          <Notice>To see or delete it later, open “More filters” above the list and choose the kind “One-off meetings”.</Notice>
        </div>
      ) : (
        <div className="form-stack">
          <Field id="f-title" label="What it is about" error={form.error('title')} hint="The client sees it.">
            <input {...form.field('title')} type="text" autoComplete="off" maxLength={L.title} placeholder="Talk with Maria" />
          </Field>
          <Field id="f-durationMin" label="Length" error={form.error('durationMin')}>
            <Select {...form.field('durationMin')} options={DURATIONS.map(d => ({value: String(d), label: durationText(d)}))} />
          </Field>
          <Field id="f-place" label="Where">
            <Select
              {...form.field('place')}
              onChange={event => {
                form.set('place', event.target.value);
                form.set('value', '');
              }}
              options={PLACES.map(kind => ({value: kind, label: PLACE_CHOICES[kind]}))}
            />
          </Field>
          {VALUE[place] && (
            <Field id="f-value" label={VALUE[place]!.label} error={form.error('value')}>
              <input {...form.field('value')} type={VALUE[place]!.type} autoComplete="off" maxLength={L.url} />
            </Field>
          )}
          {hosts.canPick && (hosts.data?.users.length ?? 0) > 1 && (
            <Field id="f-hostId" label="Whose hours" error={form.error('hostId')}>
              <Select {...form.field('hostId')} options={[{value: '', label: 'Mine'}, ...hosts.data!.users.filter(u => u.id !== viewerId && u.canHost !== false).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}))]} />
            </Field>
          )}
          <Field id="f-lastDay" label="Last day to book" error={form.error('lastDay')} hint="They choose a free time up to this day, in the host’s usual hours.">
            <input {...form.field('lastDay')} type="date" min={localDateKey(new Date())} max={localDateKey(addDays(new Date(), L.linkDays.max - 1))} />
          </Field>
          {make.error && !(make.error instanceof ApiError && Object.keys(make.error.fields).some(key => ['title', 'durationMin', 'hostId', 'lastDay'].includes(key) || (key.startsWith('location') && VALUE[place]))) && <ErrorNote error={make.error} />}
        </div>
      )}
    </Drawer>
  );
}
