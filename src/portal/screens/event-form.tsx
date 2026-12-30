import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {useEffect, useRef, useState} from 'react';

import {type AgendaInput, EVENT_LIMITS as L, type EventDetail, type EventInput, type KindInput, movedAlong, type PlaceKind, seatsText} from '../../lib/events';
import {attemptKey, forgetAttempt} from '../../lib/idempotency';
import {rules} from '../../lib/rules';
import {ApiError} from '../api';
import {BannerPicker} from '../banner-picker';
import {formatMoney} from '../booking-shared';
import {eventApi, eventQuery} from '../event-api';
import {nextKey, timeZones} from '../hours-editor';
import {browserTimeZone, pricesQuery} from '../queries';
import {useMe} from '../shared';
import {useHostChoices} from '../team-api';
import {Button, Checkbox, Drawer, ErrorNote, Field, FormattedTextarea, FormGroup, IconButton, LoadingBlock, Select, useConfirm, useForm, useToast} from '../ui';

/** A new event, or changing one (the "Events" tab of Appointments). Every time is on the clock of the event's own zone. */
const PLACES: Record<PlaceKind, {choice: string; label: string; hint: string; type: 'text' | 'url'} | {choice: string}> = {
  ADDRESS: {choice: 'At an address', label: 'Address', hint: 'Everybody sees it on the event’s page.', type: 'text'},
  LINK: {choice: 'Online, with my own link', label: 'Link', hint: 'Only people with a ticket see it.', type: 'url'},
  ROOM: {choice: 'Online, in this site’s own room'},
};
type Kind = {key: number; id: number | null; name: string; priceKey: string; seats: string; perPerson: string; locked: boolean};
type Line = AgendaInput & {key: number};
/** Everybody a room holds, without whoever opens it. */
const ROOM_SEATS = String(L.roomPeople - 1);
const EMPTY = {title: '', startsAt: '', endsAt: '', timezone: '', placeKind: 'ADDRESS', place: '', description: '', seats: '', opensAt: '', closesAt: ''};
const numberOf = (text: string) => (text.trim() ? Number(text) : null);
const newKind = (name = ''): Kind => ({key: nextKey(), id: null, name, priceKey: '', seats: '', perPerson: '1', locked: false});
const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** `2026-11-02T10:00` an hour later, on the same clock. */
function anHourOn(at: string): string {
  const d = new Date(`${at}Z`);
  return Number.isNaN(d.getTime()) ? '' : new Date(d.getTime() + 3_600_000).toISOString().slice(0, 16);
}

export function EventForm({open, id, onClose, onSaved}: {open: boolean; /** null = a new one. */ id: number | null; onClose: () => void; onSaved: (id: number) => void}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const query = useQuery({...eventQuery(id ?? 0), enabled: open && id !== null});
  const prices = useQuery({...pricesQuery, enabled: open});
  const [kinds, setKinds] = useState<Kind[]>([]);
  const [agenda, setAgenda] = useState<Line[]>([]);
  const [banner, setBanner] = useState<EventDetail['banner']>(null);
  const [uploading, setUploading] = useState(false);
  const [live, setLive] = useState(false);
  const [hostId, setHostId] = useState('');
  const [remind, setRemind] = useState(true);
  const me = useMe();
  const myId = me.data?.viewer.id ?? null;
  const hosts = useHostChoices(Boolean(me.data?.abilities.manageAppointments && me.data.abilities.manageUsers), open);
  /** What the server said about the rows: `kinds.0`, `agenda.2`, `kinds`, `banner`. */
  const [wrong, setWrong] = useState<Record<string, string>>({});
  const [seen, setSeen] = useState('');
  const form = useForm(EMPTY, {
    title: [rules.required('Give it a name.'), rules.maxLength(L.title)],
    startsAt: [rules.required('Say when it starts.')],
    endsAt: [rules.required('Say when it ends.')],
    seats: [rules.wholeNumber('Use a whole number, like 40.')],
    description: [rules.maxLength(L.description)],
  });
  const {values} = form;
  /** The last start that was a whole date: what the rest moves along from. */
  const started = useRef('');

  const show = (event: EventDetail | null) => {
    const f = event?.form;
    form.reset(f ? {title: f.title, startsAt: f.startsAt, endsAt: f.endsAt, timezone: f.timezone, placeKind: f.place.kind, place: f.place.value, description: f.description, seats: f.seats ? String(f.seats) : '', opensAt: f.opensAt ?? '', closesAt: f.closesAt ?? ''} : {...EMPTY, timezone: browserTimeZone()});
    setKinds(event ? event.kinds.map(k => ({key: nextKey(), id: k.id, name: k.name, priceKey: k.priceKey ?? '', seats: k.seats === null ? '' : String(k.seats), perPerson: String(k.perPerson), locked: k.locked})) : [newKind('Ticket')]);
    setAgenda((f?.agenda ?? []).map(a => ({...a, key: nextKey()})));
    started.current = f?.startsAt ?? '';
    setBanner(event?.banner ?? null);
    setLive(f?.live ?? false);
    setHostId(f ? String(f.hostId ?? '') : String(myId ?? ''));
    setRemind(f?.remind ?? true);
    setWrong({});
    setSeen(event?.seen ?? '');
  };
  // Filled in once each time it opens: an answer that arrives later never overwrites what was typed.
  const filled = useRef<number | 'new' | null>(null);
  const event = query.data?.event;
  useEffect(() => {
    if (!open) {
      filled.current = null;
      return;
    }
    const which = id ?? 'new';
    if (filled.current === which || (id !== null && (!event || query.isFetching))) return;
    filled.current = which;
    save.reset();
    show(id === null ? null : event!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, id, event, query.isFetching]);

  const saved = (answer: {event: EventDetail}) => {
    queryClient.setQueryData(eventQuery(answer.event.id).queryKey, answer);
    void queryClient.invalidateQueries({queryKey: ['events', 'list']});
    toast.success(id !== null ? 'Saved.' : answer.event.status === 'LIVE' ? 'Your event is live. Copy its link and share it.' : 'Saved as a draft. Nobody sees it yet.');
    onSaved(answer.event.id);
  };
  const save = useMutation({
    mutationFn: ({body, tell}: {body: EventInput; tell: boolean}) => (id === null ? eventApi.create(body, attemptKey(['event-new', body])) : eventApi.save(id, {...body, seen, ...(tell ? {tell} : {})})),
    onSuccess: (answer, {body}) => {
      if (id === null) forgetAttempt(['event-new', body]);
      if (!('ask' in answer)) return saved(answer);
      const people = answer.ask === 1 ? '1 person has a ticket' : `${answer.ask} people have tickets`;
      void confirm({
        title: 'Tell everybody about the change?',
        body: `${people}. Saving the new time or place emails each of them once.`,
        tone: 'primary',
        confirmLabel: answer.ask === 1 ? 'Save and tell them' : `Save and tell ${answer.ask} people`,
        cancelLabel: 'Don’t save',
        pendingLabel: 'Saving…',
        action: () => save.mutateAsync({body, tell: true}),
      });
    },
    onError: (error, {body}) => {
      if (!(error instanceof ApiError)) return;
      // Changed by somebody else, or by who signed up: the next time it opens it is read again.
      if (error.status === 409 && id !== null) void queryClient.invalidateQueries({queryKey: ['events', 'one', id]});
      // The answer is final: a corrected event is a new attempt.
      if (error.status < 500) forgetAttempt(['event-new', body]);
      const f = error.fields;
      form.setServerErrors({title: f.title, startsAt: f.startsAt, endsAt: f.endsAt, timezone: f.timezone, place: f.place, description: f.description, seats: f.seats, opensAt: f.opensAt, closesAt: f.closesAt});
      setWrong(f);
      // What is wrong with a ticket or a line can be far down, in a group that opens now.
      if (Object.keys(f).every(k => /^(kinds|agenda)/.test(k))) window.setTimeout(() => document.querySelector('.ev-rows .field-error, .ev-row .field-error')?.scrollIntoView({block: 'center'}), 50);
    },
  });

  const place = PLACES[values.placeKind as PlaceKind];
  const oneDay = values.startsAt.slice(0, 10) === values.endsAt.slice(0, 10);
  const day = values.startsAt.slice(0, 10);
  const submit = form.submit(v => {
    setWrong({});
    save.mutate({
      tell: false,
      body: {
        title: v.title.trim(),
        description: v.description.trim(),
        bannerFileId: banner?.fileId ?? null,
        startsAt: v.startsAt,
        endsAt: v.endsAt,
        timezone: v.timezone,
        place: {kind: v.placeKind as PlaceKind, value: 'label' in place ? v.place.trim() : ''},
        opensAt: v.opensAt || null,
        closesAt: v.closesAt || null,
        seats: numberOf(v.seats),
        hostId: hostId ? Number(hostId) : null,
        remind,
        live,
        // On an event of one day only the hour was asked.
        agenda: agenda.map(a => ({at: oneDay ? `${day}T${a.at.slice(11)}` : a.at, title: a.title.trim(), speaker: a.speaker.trim()})),
        kinds: kinds.map((k): KindInput => ({id: k.id, name: k.name.trim(), priceKey: k.priceKey || null, seats: numberOf(k.seats), perPerson: Number(k.perPerson) || 0})),
      },
    });
  });

  const setKind = (key: number, change: Partial<Kind>) => {
    setKinds(all => all.map(k => (k.key === key ? {...k, ...change} : k)));
    setWrong({});
  };
  const setLine = (key: number, change: Partial<Line>) => {
    setAgenda(all => all.map(a => (a.key === key ? {...a, ...change} : a)));
    setWrong({});
  };
  const others = (hosts.data?.users ?? []).filter(u => u.id !== myId).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}));
  const hostOptions = [
    ...(myId ? [{value: String(myId), label: 'Me'}] : []),
    ...others,
    ...(hostId && hostId !== String(myId) && !others.some(o => o.value === hostId) ? [{value: hostId, label: 'Its host now'}] : []),
    {value: '', label: 'Nobody'},
  ];
  const catalogue = prices.data?.prices ?? [];
  const priceOptions = (now: string) => [
    {value: '', label: 'Free'},
    ...catalogue.map(p => ({value: p.key, label: `${p.name} · ${formatMoney(p.amountCents, p.currency)}`})),
    ...(now && !catalogue.some(p => p.key === now) ? [{value: now, label: prices.isPending ? 'Loading…' : `${now} (not for sale now)`}] : []),
  ];
  const has = (start: string) => Object.keys(wrong).some(k => k === start || k.startsWith(`${start}.`));
  const signUp = [values.opensAt && 'opens later', values.closesAt && 'closes at a set time', values.seats && `${seatsText(Number(values.seats) || 0)} in all`].filter(Boolean).join(', ');
  const unshown = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) ? save.error : null;
  const loading = id !== null && filled.current !== id && (!event || query.isFetching);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      dismissible={!save.isPending}
      title={id === null ? 'New event' : 'Edit event'}
      description="A page of its own, where people get their tickets."
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={uploading || loading}>
            {live ? (event?.status === 'LIVE' ? 'Save' : 'Save and go live') : 'Save draft'}
          </Button>
        </>
      }>
      {loading ? (
        query.error ? <ErrorNote error={query.error} /> : <LoadingBlock rows={6} />
      ) : (
        <div className="form-stack">
          <Field id="f-title" label="Name" error={form.error('title')}>
            <input {...form.field('title')} type="text" autoComplete="off" maxLength={L.title} placeholder="Summer open day" />
          </Field>
          <div className="ev-pair">
            <Field id="f-startsAt" label="Starts" error={form.error('startsAt')}>
              <input
                {...form.field('startsAt')}
                type="datetime-local"
                onChange={e => {
                  const to = e.target.value;
                  form.set('startsAt', to);
                  if (!to) return;
                  // The end and the programme move along, so an event is moved in one go.
                  const from = started.current;
                  started.current = to;
                  const end = from && values.endsAt ? movedAlong(values.endsAt, from, to) : values.endsAt;
                  form.set('endsAt', end && end > to ? end : anHourOn(to));
                  if (from) setAgenda(all => all.map(a => ({...a, at: movedAlong(a.at, from, to)})));
                }}
              />
            </Field>
            <Field id="f-endsAt" label="Ends" error={form.error('endsAt')}>
              <input {...form.field('endsAt')} type="datetime-local" min={values.startsAt || undefined} />
            </Field>
          </div>
          <Field id="f-timezone" label="Time zone" error={form.error('timezone')} hint="Everybody sees the times on this clock.">
            <Select {...form.field('timezone')} options={timeZones.map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}))} />
          </Field>
          <Field id="f-placeKind" label="Where">
            <Select
              {...form.field('placeKind')}
              onChange={e => {
                form.set('placeKind', e.target.value);
                form.set('place', '');
                // A room holds only so many: a limit to begin with, gone again with the room.
                if (e.target.value === 'ROOM' ? !values.seats : values.seats === ROOM_SEATS) form.set('seats', e.target.value === 'ROOM' ? ROOM_SEATS : '');
              }}
              options={(Object.keys(PLACES) as PlaceKind[]).map(kind => ({value: kind, label: PLACES[kind].choice}))}
            />
          </Field>
          {'label' in place ? (
            <Field id="f-place" label={place.label} error={form.error('place')} hint={place.hint}>
              <input {...form.field('place')} type={place.type} autoComplete="off" maxLength={L.place} placeholder={place.type === 'url' ? 'https://' : undefined} />
            </Field>
          ) : (
            <p className="muted">{`You open the room here, up to ${L.roomEarlyMin} minutes before the start, and people join from their ticket. It uses your meeting minutes, for up to ${L.roomMin / 60} hours and ${L.roomPeople} people, or fewer with a smaller meetings package.`}</p>
          )}

          <Field id="ev-host" label="Who hosts it" error={wrong.hostId} hint={hostId ? 'Once it is live, clients can’t book this person at that time.' : 'Nobody’s time is kept free.'}>
            <Select
              id="ev-host"
              value={hostId}
              onChange={e => setHostId(e.target.value)}
              aria-invalid={wrong.hostId ? true : undefined}
              aria-describedby={wrong.hostId ? 'ev-host-error' : 'ev-host-hint'}
              options={hostOptions}
            />
          </Field>

          <fieldset className="ev-rows">
            <legend>Tickets</legend>
            {kinds.map((k, i) => (
              <div key={k.key} className="ev-row" role="group" aria-label={k.name || `Ticket ${i + 1}`}>
                <div className="ev-row-head">
                  <Field id={`kind-name-${k.key}`} label="Name of the ticket">
                    <input id={`kind-name-${k.key}`} type="text" autoComplete="off" maxLength={L.kindName} value={k.name} onChange={e => setKind(k.key, {name: e.target.value})} aria-describedby={wrong[`kinds.${i}`] ? `kind-error-${k.key}` : undefined} />
                  </Field>
                  {kinds.length > 1 && !k.locked && <IconButton icon="trash" size="sm" label={`Remove “${k.name || `ticket ${i + 1}`}”`} onClick={() => setKinds(all => all.filter(x => x.key !== k.key))} />}
                </div>
                {priceOptions(k.priceKey).length > 1 && (
                  <Field id={`kind-price-${k.key}`} label="Price" hint={k.locked ? 'People have this one already, so its price stays.' : undefined}>
                    <Select id={`kind-price-${k.key}`} value={k.priceKey} disabled={k.locked} aria-describedby={k.locked ? `kind-price-${k.key}-hint` : undefined} onChange={e => setKind(k.key, {priceKey: e.target.value})} options={priceOptions(k.priceKey)} />
                  </Field>
                )}
                <div className="ev-pair">
                  <Field id={`kind-seats-${k.key}`} label="How many" hint={k.id === null ? 'Empty: no limit.' : 'Empty: no limit. 0: not sold any more.'}>
                    <input id={`kind-seats-${k.key}`} type="number" inputMode="numeric" min={0} max={L.seats} aria-describedby={`kind-seats-${k.key}-hint`} value={k.seats} onChange={e => setKind(k.key, {seats: e.target.value})} />
                  </Field>
                  <Field id={`kind-each-${k.key}`} label="Most for one person">
                    <input id={`kind-each-${k.key}`} type="number" inputMode="numeric" min={1} max={L.perPerson} value={k.perPerson} onChange={e => setKind(k.key, {perPerson: e.target.value})} />
                  </Field>
                </div>
                {wrong[`kinds.${i}`] && (
                  <p className="field-error" id={`kind-error-${k.key}`} role="alert">
                    {wrong[`kinds.${i}`]}
                  </p>
                )}
              </div>
            ))}
            {wrong.kinds && (
              <p className="field-error" role="alert">
                {wrong.kinds}
              </p>
            )}
            {prices.data && !catalogue.length && (
              <p className="field-hint">
                Free. To charge for a ticket, add a one-time price first
                {me.data?.abilities.managePayments ? (
                  <>
                    : see <Link to="/payments">Payments</Link>.
                  </>
                ) : (
                  '. The site owner does that.'
                )}
              </p>
            )}
            {prices.error && <p className="muted">The prices could not load, so only free tickets can be chosen now.</p>}
            {kinds.length < L.kinds && (
              <div>
                <Button size="sm" variant="secondary" icon="plus" onClick={() => setKinds(all => [...all, newKind()])}>
                  Add a ticket
                </Button>
              </div>
            )}
          </fieldset>

          <div className="form-groups">
            <FormGroup title="About it" summary={[values.description && 'text', banner && 'picture'].filter(Boolean).map((x, i) => (i ? x : upper(String(x)))).join(' and ') || 'No text or picture yet'} invalid={Boolean(form.error('description') || wrong.banner)}>
              <Field id="f-description" label="What it is about" optional error={form.error('description')}>
                <FormattedTextarea {...form.field('description')} rows={6} maxLength={L.description} />
              </Field>
              <BannerPicker value={banner} onChange={setBanner} onBusy={setUploading} error={wrong.banner} />
            </FormGroup>
            <FormGroup title="Programme" summary={agenda.length ? `${agenda.length} ${agenda.length === 1 ? 'line' : 'lines'}` : 'None'} invalid={has('agenda')}>
              {agenda.map((a, i) => (
                <div key={a.key} className="ev-row" role="group" aria-label={a.title || `Line ${i + 1}`}>
                  <div className="ev-row-head">
                    <Field id={`line-at-${a.key}`} label="Time">
                      {oneDay ? (
                        <input id={`line-at-${a.key}`} type="time" value={a.at.slice(11)} onChange={e => setLine(a.key, {at: `${day}T${e.target.value}`})} />
                      ) : (
                        <input id={`line-at-${a.key}`} type="datetime-local" value={a.at} min={values.startsAt || undefined} max={values.endsAt || undefined} onChange={e => setLine(a.key, {at: e.target.value})} />
                      )}
                    </Field>
                    <IconButton icon="trash" size="sm" label={`Remove “${a.title || `line ${i + 1}`}”`} onClick={() => setAgenda(all => all.filter(x => x.key !== a.key))} />
                  </div>
                  <Field id={`line-title-${a.key}`} label="What happens">
                    <input id={`line-title-${a.key}`} type="text" autoComplete="off" maxLength={L.agendaTitle} value={a.title} onChange={e => setLine(a.key, {title: e.target.value})} aria-describedby={wrong[`agenda.${i}`] ? `line-error-${a.key}` : undefined} />
                  </Field>
                  <Field id={`line-speaker-${a.key}`} label="Who" optional>
                    <input id={`line-speaker-${a.key}`} type="text" autoComplete="off" maxLength={L.speaker} value={a.speaker} onChange={e => setLine(a.key, {speaker: e.target.value})} />
                  </Field>
                  {wrong[`agenda.${i}`] && (
                    <p className="field-error" id={`line-error-${a.key}`} role="alert">
                      {wrong[`agenda.${i}`]}
                    </p>
                  )}
                </div>
              ))}
              {agenda.length < L.agenda && (
                <div>
                  <Button size="sm" variant="secondary" icon="plus" onClick={() => setAgenda(all => [...all, {key: nextKey(), at: all.at(-1)?.at ?? values.startsAt, title: '', speaker: ''}])}>
                    Add a line
                  </Button>
                </div>
              )}
            </FormGroup>
            <FormGroup title="Sign-up" summary={signUp ? upper(signUp) : 'Open until it starts, no limit in all'} invalid={Boolean(form.error('seats') || form.error('opensAt') || form.error('closesAt'))}>
              <Field id="f-seats" label="Seats in all" optional error={form.error('seats')} hint="All tickets together. Seats are never sold twice.">
                <input {...form.field('seats')} type="text" inputMode="numeric" autoComplete="off" />
              </Field>
              <Field id="f-opensAt" label="Opens" optional error={form.error('opensAt')} hint="Empty: as soon as it is live.">
                <input {...form.field('opensAt')} type="datetime-local" />
              </Field>
              <Field id="f-closesAt" label="Closes" optional error={form.error('closesAt')} hint="Empty: when it starts.">
                <input {...form.field('closesAt')} type="datetime-local" />
              </Field>
            </FormGroup>
          </div>
          <Checkbox label="Remind people" description="One email the day before, to everybody with a ticket." checked={remind} onChange={setRemind} />
          <Checkbox label="Live" description="People see it on your site and can get tickets. Off: a draft, only your team sees it." checked={live} onChange={setLive} />
          {unshown && <ErrorNote error={unshown} title="Not saved" />}
        </div>
      )}
    </Drawer>
  );
}
