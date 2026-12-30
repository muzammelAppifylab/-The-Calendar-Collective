import {useInfiniteQuery, useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {useEffect, useState} from 'react';

import {BOOKING_LIMITS as L, durationText, type LocationKind} from '../../lib/booking';
import {attemptKey, forgetAttempt} from '../../lib/idempotency';
import {POLL_LIMITS as P, POLL_PLACES, POLL_WORDS, type PollDetail, type PollState, timesBefore} from '../../lib/polls';
import {rules} from '../../lib/rules';
import {ApiError} from '../api';
import {bookingApi, type PollChange, type PollPayload} from '../booking-api';
import {copyText, formatDay, formatTime, formatWhen, localDateKey, LOCATION_LABELS, PLACE_CHOICES} from '../booking-shared';
import {addDays} from '../calendar-dates';
import {browserTimeZone, pollFreeQuery, pollQuery, pollsQuery} from '../queries';
import {useMe} from '../shared';
import {useHostChoices} from '../team-api';
import {Badge, Button, buttonClass, Card, Checkbox, Drawer, EmptyState, ErrorNote, Field, FormGroup, IconButton, LoadingBlock, LoadMore, Notice, Select, useConfirm, useForm, useToast} from '../ui';
import {today} from './time-picker';

/**
 * Meeting polls (`/site-api/polls`), from the button on the Appointments screen: one drawer with the list, a new poll, and one
 * poll with who can come when. Choosing a time books it and tells everybody who answered.
 */
const DURATIONS = [15, 20, 30, 45, 60, 90, 120];
const TONES: Record<PollState, 'info' | 'success' | 'neutral' | 'warning'> = {open: 'info', over: 'warning', closed: 'neutral', booked: 'success', cancelled: 'neutral'};
const VALUE: Partial<Record<LocationKind, {label: string; type: 'text' | 'tel' | 'url'; missing: string}>> = {
  PHONE_HOST: {label: 'The number they call', type: 'tel', missing: 'Enter the number, with its country code.'},
  LINK: {label: 'Meeting link', type: 'url', missing: 'Enter the link to your meeting.'},
  IN_PERSON: {label: 'Address', type: 'text', missing: 'Enter the address.'},
};
const people = (n: number) => (n === 0 ? 'No answers yet' : n === 1 ? '1 answer' : `${n} answers`);
/** What it is about: the same rules for a new poll and a changed one. */
const TITLE_RULES = [rules.required('Say what it is about.'), rules.maxLength(L.title, `Keep it under ${L.title} characters.`)];
/** Through the whole of that day, where the person who chose it is. */
const endOf = (day: string) => new Date(`${day}T23:59:59`);
const LIMIT_RULE = (v: string) => (!v.trim() || (/^\d{1,2}$/.test(v.trim()) && Number(v) >= P.fewest && Number(v) <= P.voters) ? null : `Choose ${P.fewest} to ${P.voters} people.`);
const LIMIT_HINT = `${P.fewest} to ${P.voters}. When it is full, only those who answered can still change their answer.`;
const AUTO_HINT = 'The time most people can come, or the earliest of them. If none can be booked, you get an email and decide yourself.';

/** With automatic booking: times that will have passed when voting ends can win and still never be booked. */
function EarlyTimes({times, closesOn}: {times: readonly string[]; closesOn: string}) {
  const early = closesOn ? timesBefore(times, endOf(closesOn)) : [];
  if (!early.length || early.length === times.length) return null;
  return (
    <Notice tone="warning" title={early.length === 1 ? 'One time will have passed when voting ends' : `${early.length} times will have passed when voting ends`}>
      {early.map(formatWhen).join(', ')}. {early.length === 1 ? 'It' : 'They'} can’t be booked by itself, even if most people choose {early.length === 1 ? 'it' : 'them'}. Choose an earlier last day, or book the time yourself before it.
    </Notice>
  );
}

type View = {is: 'list'} | {is: 'new'} | {is: 'one'; id: number};

export function PollsDrawer({open, pollId = null, readOnly, onClose}: {open: boolean; pollId?: number | null; readOnly: boolean; onClose: () => void}) {
  const [view, setView] = useState<View>({is: 'list'});
  useEffect(() => {
    if (open) setView(pollId ? {is: 'one', id: pollId} : {is: 'list'});
  }, [open, pollId]);
  const back = () => setView({is: 'list'});
  if (view.is === 'new') return <NewPoll open={open} onClose={onClose} onBack={back} onMade={id => setView({is: 'one', id})} />;
  if (view.is === 'one') return <OnePoll key={view.id} open={open} id={view.id} readOnly={readOnly} onClose={onClose} onBack={back} />;
  return <PollList open={open} readOnly={readOnly} onClose={onClose} onNew={() => setView({is: 'new'})} onOpen={id => setView({is: 'one', id})} />;
}

function PollList({open, readOnly, onClose, onNew, onOpen}: {open: boolean; readOnly: boolean; onClose: () => void; onNew: () => void; onOpen: (id: number) => void}) {
  const query = useInfiniteQuery({...pollsQuery, enabled: open});
  const rows = query.data?.pages.flatMap(p => p.items);
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Meeting polls"
      description="Offer a few times, let everybody tick the ones that suit them, then choose one."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
          {!readOnly && (
            <Button icon="plus" onClick={onNew}>
              New poll
            </Button>
          )}
        </>
      }>
      {query.error && !rows ? (
        <ErrorNote error={query.error} />
      ) : !rows ? (
        <LoadingBlock rows={4} />
      ) : !rows.length ? (
        <EmptyState icon="calendar-check" title="No polls yet">
          {readOnly ? 'The owner and the hosts make them here.' : 'Useful when several people must find one time together.'}
        </EmptyState>
      ) : (
        <>
          <ul className="list" aria-label="Meeting polls">
            {rows.map(p => (
              <li key={p.id} className="list-row">
                <span className="list-row-text">
                  <span className="list-row-title">{p.title}</span>
                  <span className="list-row-sub">{p.chosen ? formatWhen(p.chosen) : [people(p.answers), `${p.times} times`, p.state === 'open' && p.closesAt && `until ${formatDay(p.closesAt)}`].filter(Boolean).join(' · ')}</span>
                </span>
                <Badge tone={TONES[p.state]}>{POLL_WORDS[p.state]}</Badge>
                <Button size="sm" variant="secondary" onClick={() => onOpen(p.id)} aria-label={`Open “${p.title}”`}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
          <LoadMore query={query} />
        </>
      )}
    </Drawer>
  );
}

const EMPTY = {title: '', durationMin: '30', place: 'PLATFORM_MEETING', value: '', hostId: '', closesOn: '', maxAnswers: ''};

function NewPoll({open, onClose, onBack, onMade}: {open: boolean; onClose: () => void; onBack: () => void; onMade: (id: number) => void}) {
  const me = useMe();
  const all = Boolean(me.data?.abilities.manageAppointments);
  const queryClient = useQueryClient();
  const toast = useToast();
  const hosts = useHostChoices(all && Boolean(me.data?.abilities.manageUsers), open);
  const [times, setTimes] = useState<string[]>([]);
  const [timesError, setTimesError] = useState<string>();
  const [showNames, setShowNames] = useState(false);
  const [keepFree, setKeepFree] = useState(false);
  const [oneEach, setOneEach] = useState(false);
  const [autoBook, setAutoBook] = useState(false);
  // It books by itself: only for who may book it by hand.
  const canBook = Boolean(me.data?.abilities.manageBookings || me.data?.abilities.manageOwnBookings);
  const form = useForm(EMPTY, {
    maxAnswers: [LIMIT_RULE],
    title: TITLE_RULES,
  });
  const {values} = form;
  const place = values.place as LocationKind;
  const make = useMutation({
    mutationFn: (body: PollPayload) => bookingApi.makePoll(body, attemptKey(['poll', body])),
    onSuccess: ({poll}, body) => {
      forgetAttempt(['poll', body]);
      void queryClient.invalidateQueries({queryKey: ['polls']});
      toast.success('Made. Copy the link and send it to everybody.');
      onMade(poll.id);
    },
    onError: (error, body) => {
      if (!(error instanceof ApiError)) return;
      // The answer is final: a corrected poll is a new attempt.
      if (error.status < 500) forgetAttempt(['poll', body]);
      const where = Object.entries(error.fields).find(([k]) => k.startsWith('location'))?.[1];
      form.setServerErrors({title: error.fields.title, durationMin: error.fields.durationMin, hostId: error.fields.hostId, closesOn: error.fields.closesOn, maxAnswers: error.fields.maxAnswers, value: where});
      setTimesError(error.fields.times);
      if (error.status === 409) void queryClient.invalidateQueries({queryKey: ['polls', 'free']});
    },
  });
  /** The times picked may not be free any more: they are picked again, and it says why they are gone. */
  const clearTimes = (why: 'length' | 'host') => {
    if (times.length) setTimesError(why === 'length' ? 'Choose the times again: another length has other free times.' : 'Choose the times again: another host has other free times.');
    setTimes([]);
  };
  const submit = form.submit(v => {
    const needs = VALUE[place];
    const late = times.length < 2 ? 'Choose at least two times.' : undefined;
    setTimesError(late);
    if (needs && !v.value.trim()) {
      form.setServerErrors({value: needs.missing});
      return document.getElementById('f-value')?.focus();
    }
    if (late) return document.getElementById('poll-date')?.focus();
    make.mutate({
      title: v.title.trim(),
      durationMin: Number(v.durationMin),
      location: {kind: place, value: needs ? v.value.trim() : null},
      ...(v.hostId ? {hostId: Number(v.hostId)} : {}),
      timezone: browserTimeZone(),
      times: [...times].sort(),
      closesOn: v.closesOn ? endOf(v.closesOn).toISOString() : null,
      showNames,
      keepFree,
      oneEach,
      maxAnswers: v.maxAnswers.trim() ? Number(v.maxAnswers) : null,
      autoBook: autoBook && Boolean(v.closesOn),
    });
  });
  const extras = [values.closesOn && 'last day set', showNames && 'names shown', keepFree && 'times kept free', oneEach && 'one time each', values.maxAnswers.trim() && `at most ${values.maxAnswers.trim()} people`, autoBook && values.closesOn && 'booked by itself'].filter(Boolean).join(', ');
  return (
    <Drawer
      open={open}
      onClose={onClose}
      dismissible={!make.isPending}
      title="New poll"
      description="Everybody gets the same link and ticks the times that suit them."
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={onBack} disabled={make.isPending}>
            Back
          </Button>
          <Button type="submit" pending={make.isPending} pendingLabel="Making it…">
            Make the poll
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-title" label="What it is about" error={form.error('title')} hint="Everybody sees it.">
          <input {...form.field('title')} type="text" autoComplete="off" maxLength={L.title} placeholder="Planning the summer event" />
        </Field>
        <Field id="f-durationMin" label="Length" error={form.error('durationMin')}>
          <Select
            {...form.field('durationMin')}
            onChange={event => {
              form.set('durationMin', event.target.value);
              // Another length has other free times.
              clearTimes('length');
            }}
            options={DURATIONS.map(d => ({value: String(d), label: durationText(d)}))}
          />
        </Field>
        <Field id="f-place" label="Where">
          <Select
            {...form.field('place')}
            onChange={event => {
              form.set('place', event.target.value);
              form.set('value', '');
            }}
            options={POLL_PLACES.map(kind => ({value: kind, label: PLACE_CHOICES[kind]}))}
          />
        </Field>
        {VALUE[place] && (
          <Field id="f-value" label={VALUE[place]!.label} error={form.error('value')}>
            <input {...form.field('value')} type={VALUE[place]!.type} autoComplete="off" maxLength={L.url} />
          </Field>
        )}
        {hosts.canPick && (hosts.data?.users.length ?? 0) > 1 && (
          <Field id="f-hostId" label="Whose hours" error={form.error('hostId')}>
            <Select
              {...form.field('hostId')}
              onChange={event => {
                form.set('hostId', event.target.value);
                clearTimes('host');
              }}
              options={[{value: '', label: 'Mine'}, ...hosts.data!.users.filter(u => u.id !== me.data?.viewer.id).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}))]}
            />
          </Field>
        )}
        <TimesPicker
          durationMin={Number(values.durationMin)}
          hostId={values.hostId ? Number(values.hostId) : null}
          value={times}
          onChange={next => {
            setTimes(next);
            setTimesError(undefined);
          }}
          error={timesError}
        />
        <div className="form-groups">
          <FormGroup title="More choices" summary={extras ? extras[0]!.toUpperCase() + extras.slice(1) : 'No last day, names hidden'} invalid={Boolean(form.error('closesOn') ?? form.error('maxAnswers'))}>
            <Field id="f-closesOn" label="Last day to answer" optional error={form.error('closesOn')}>
              <input {...form.field('closesOn')} type="date" min={today()} />
            </Field>
            {canBook && (
              <Checkbox
                label="Book the best time by itself when voting ends"
                description={values.closesOn ? AUTO_HINT : 'Choose the last day to answer first.'}
                checked={autoBook && Boolean(values.closesOn)}
                onChange={setAutoBook}
                disabled={!values.closesOn}
              />
            )}
            {canBook && autoBook && <EarlyTimes times={times} closesOn={values.closesOn} />}
            <Checkbox label="Show who can come" description="People see each other’s names, never the addresses. Left off, they see only how many." checked={showNames} onChange={setShowNames} />
            <Checkbox label="Keep these times free" description="Nobody can book them until you choose one or close the poll." checked={keepFree} onChange={setKeepFree} />
            <Checkbox label="One time each" description="Everybody picks only the time that suits them best." checked={oneEach} onChange={setOneEach} />
            <Field id="f-maxAnswers" label="At most this many people" optional error={form.error('maxAnswers')} hint={LIMIT_HINT}>
              <input {...form.field('maxAnswers')} type="text" inputMode="numeric" autoComplete="off" maxLength={2} />
            </Field>
          </FormGroup>
        </div>
        {make.error && !(make.error instanceof ApiError && Object.keys(make.error.fields).length) && <ErrorNote error={make.error} title="No poll made" />}
      </div>
    </Drawer>
  );
}

/** Several of the host's free times: a day at a time, and the list of what is chosen. */
function TimesPicker({durationMin, hostId, value, onChange, error}: {durationMin: number; hostId: number | null; value: string[]; onChange: (times: string[]) => void; error?: string}) {
  const [date, setDate] = useState(today());
  const last = localDateKey(addDays(new Date(), L.bookingWindowDays.max - 1));
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= today() && date <= last;
  const range = {from: date, to: valid ? localDateKey(addDays(new Date(`${date}T00:00:00`), 13)) : date, tz: browserTimeZone()};
  const free = useQuery({...pollFreeQuery(range, durationMin, hostId), enabled: valid});
  const slots = free.data?.days.find(d => d.date === date)?.slots ?? [];
  const next = free.data?.days.find(d => d.date > date && d.slots.length);
  const full = value.length >= P.times;
  const toggle = (start: string) => onChange(value.includes(start) ? value.filter(v => v !== start) : [...value, start]);
  return (
    <>
      <Field id="poll-date" label="Day" error={valid ? undefined : 'Choose a day from today, within a year.'}>
        <input id="poll-date" type="date" min={today()} max={last} value={date} onChange={event => setDate(event.target.value)} aria-invalid={valid ? undefined : true} aria-describedby={valid ? undefined : 'poll-date-error'} />
      </Field>
      <fieldset className="staff-times" aria-describedby={error ? 'poll-times-error' : undefined}>
        <legend>Free times that day, in your time zone</legend>
        {!valid ? null : free.error ? (
          <ErrorNote error={free.error} />
        ) : free.isPending ? (
          <LoadingBlock rows={2} />
        ) : slots.length ? (
          <div className="staff-times-grid">
            {slots.map(s => (
              <label key={s.start} className="staff-time">
                <input type="checkbox" checked={value.includes(s.start)} disabled={full && !value.includes(s.start)} onChange={() => toggle(s.start)} />
                <span className="num">{formatTime(s.start)}</span>
              </label>
            ))}
          </div>
        ) : (
          <div className="staff-times-none" role="status">
            <p className="muted">No free times on this day.</p>
            {next && (
              <Button variant="secondary" size="sm" onClick={() => setDate(next.date)}>
                Next free day: {formatDay(next.slots[0]!.start)}
              </Button>
            )}
          </div>
        )}
        {error && (
          <p className="field-error" id="poll-times-error" role="alert">
            {error}
          </p>
        )}
      </fieldset>
      {value.length > 0 && (
        <div>
          <p className="poll-picked-title" role="status">
            {value.length === 1 ? '1 time to offer' : `${value.length} times to offer`}
            {full && ', the most a poll can have'}
          </p>
          <ul className="poll-picked" aria-label="Times to offer">
            {[...value].sort().map(start => (
              <li key={start}>
                <span className="num">{formatWhen(start)}</span>
                <IconButton icon="x" size="sm" label={`Take out ${formatWhen(start)}`} onClick={() => toggle(start)} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

/** What can still change of a poll people may have answered: its name, the last day, how many people, one time each and booking by itself. */
function ChangePoll({open, poll, canBook, onClose, onBack, onSaved}: {open: boolean; poll: PollDetail; canBook: boolean; onClose: () => void; onBack: () => void; onSaved: (answer: {poll: PollDetail}) => void}) {
  const over = poll.closesAt !== null && Date.parse(poll.closesAt) <= Date.now();
  const before = {title: poll.title, closesOn: poll.closesAt && !over ? localDateKey(new Date(poll.closesAt)) : '', maxAnswers: poll.maxAnswers === null ? '' : String(poll.maxAnswers)};
  const [oneEach, setOneEach] = useState(poll.oneEach);
  const [autoBook, setAutoBook] = useState(poll.autoBook);
  const [oneEachError, setOneEachError] = useState<string>();
  const form = useForm(before, {
    title: TITLE_RULES,
    maxAnswers: [LIMIT_RULE, v => (v.trim() && Number(v) < poll.answers ? `${people(poll.answers)} given already. Choose at least ${poll.answers}.` : null)],
  });
  const {values} = form;
  const save = useMutation({
    mutationFn: (body: PollChange) => bookingApi.changePoll(poll.id, body),
    onSuccess: onSaved,
    onError: error => {
      if (!(error instanceof ApiError)) return;
      form.setServerErrors({title: error.fields.title, closesOn: error.fields.closesOn, maxAnswers: error.fields.maxAnswers});
      setOneEachError(error.fields.oneEach);
    },
  });
  // Given more time, an empty day is a choice too: no last day any more.
  const changed = over || values.title.trim() !== before.title || values.closesOn !== before.closesOn || values.maxAnswers.trim() !== before.maxAnswers || oneEach !== poll.oneEach || autoBook !== poll.autoBook;
  const submit = form.submit(v => {
    const max = v.maxAnswers.trim() ? Number(v.maxAnswers) : null;
    const auto = autoBook && Boolean(v.closesOn);
    save.mutate({
      ...(v.title.trim() !== before.title ? {title: v.title.trim()} : {}),
      ...(over || v.closesOn !== before.closesOn ? {closesOn: v.closesOn ? endOf(v.closesOn).toISOString() : null} : {}),
      ...(max !== poll.maxAnswers ? {maxAnswers: max} : {}),
      ...(oneEach !== poll.oneEach ? {oneEach} : {}),
      // Who can't book sees no switch: the server then asks for the day it needs.
      ...(canBook && auto !== poll.autoBook ? {autoBook: auto} : {}),
    });
  });
  // Turned on after somebody chose two times, their answer would no longer fit.
  const several = !poll.oneEach && poll.votes.some(v => v.timeIds.length > 1);
  return (
    <Drawer
      open={open}
      onClose={onClose}
      dismissible={!save.isPending}
      title={over ? 'Give people more time' : 'Change the poll'}
      description={poll.title}
      onSubmit={submit}
      footer={
        <>
          <Button variant="secondary" onClick={onBack} disabled={save.isPending}>
            Back
          </Button>
          <Button type="submit" disabled={!changed} pending={save.isPending} pendingLabel="Saving…">
            Save
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-title" label="What it is about" error={form.error('title')} hint="Everybody sees it.">
          <input {...form.field('title')} type="text" autoComplete="off" maxLength={L.title} />
        </Field>
        <Field
          id="f-closesOn"
          label={over ? 'New last day to answer' : 'Last day to answer'}
          optional
          error={form.error('closesOn')}
          hint={`${over ? `The last one was ${formatDay(poll.closesAt!)}. ` : ''}Left empty, people can answer until you choose a time or close the poll. Nobody is told of a new day: send the link again.`}>
          <input {...form.field('closesOn')} type="date" min={today()} />
        </Field>
        {canBook && (
          <Checkbox
            label="Book the best time by itself when voting ends"
            description={values.closesOn ? AUTO_HINT : 'Choose the last day to answer first.'}
            checked={autoBook && Boolean(values.closesOn)}
            onChange={setAutoBook}
            disabled={!values.closesOn}
          />
        )}
        {canBook && autoBook && <EarlyTimes times={poll.timeList.map(t => t.startsAt)} closesOn={values.closesOn} />}
        <Field id="f-maxAnswers" label="At most this many people" optional error={form.error('maxAnswers')} hint={LIMIT_HINT}>
          <input {...form.field('maxAnswers')} type="text" inputMode="numeric" autoComplete="off" maxLength={2} />
        </Field>
        <Checkbox
          label="One time each"
          description={several ? 'It can’t be turned on any more: somebody chose more than one time already.' : 'Everybody picks only the time that suits them best.'}
          checked={oneEach}
          onChange={setOneEach}
          disabled={several}
        />
        {oneEachError && (
          <p className="field-error" role="alert">
            {oneEachError}
          </p>
        )}
        {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Drawer>
  );
}

function OnePoll({open, id, readOnly, onClose, onBack}: {open: boolean; id: number; readOnly: boolean; onClose: () => void; onBack: () => void}) {
  const me = useMe();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const query = useQuery({...pollQuery(id), enabled: open});
  const poll = query.data?.poll;
  const [timeId, setTimeId] = useState<number | null>(null);
  const saved = (answer: {poll: PollDetail}) => {
    queryClient.setQueryData(pollQuery(id).queryKey, answer);
    return queryClient.invalidateQueries({queryKey: ['polls']});
  };
  const choose = useMutation({
    mutationFn: (time: number) => bookingApi.choosePollTime(id, time),
    onSuccess: answer => {
      void queryClient.invalidateQueries({queryKey: ['bookings']});
      toast.success('Booked. Everybody who answered gets an email.');
      return saved(answer);
    },
  });
  const [taken, setTaken] = useState<string[]>([]);
  const [changing, setChanging] = useState(false);
  // Opened again after its last day: a new one, or none.
  const [newDay, setNewDay] = useState('');
  const close = useMutation({
    mutationFn: ({closed, closesOn}: {closed: boolean; closesOn?: string | null}) => bookingApi.closePoll(id, closed, closesOn),
    onSuccess: answer => {
      setTaken(answer.taken ?? []);
      toast.success(answer.poll.state === 'open' ? 'Poll opened again.' : 'Poll closed.');
      return saved(answer);
    },
  });
  const drop = useMutation({mutationFn: (voteId: number) => bookingApi.removePollAnswer(id, voteId), onSuccess: answer => {
    toast.success('Answer removed.');
    return saved(answer);
  }});
  const remove = useMutation({
    mutationFn: () => bookingApi.deletePoll(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({queryKey: ['polls']});
      toast.success('Poll deleted.');
      onBack();
    },
  });
  const abilities = me.data?.abilities;
  const canBook = !readOnly && Boolean(abilities?.manageBookings || abilities?.manageOwnBookings);
  const seesBookings = Boolean(abilities?.seeBookings || abilities?.seeOwnBookings);
  const live = poll && poll.state !== 'booked';
  // Every time offered is behind us: more days or people would change nothing.
  const spent = Boolean(poll && !poll.timeList.some(t => Date.parse(t.startsAt) > Date.now()));
  const dayPassed = Boolean(poll?.closesAt && Date.parse(poll.closesAt) <= Date.now());
  const dayError = close.error instanceof ApiError ? close.error.fields.closesOn : undefined;
  const picked = poll?.timeList.find(t => t.id === timeId) ?? null;
  // Of the times that can still be booked; none of them stands out once a time is set.
  const best = poll?.chosen ? 0 : Math.max(0, ...(poll?.timeList.filter(t => Date.parse(t.startsAt) > Date.now()).map(t => t.count) ?? []));
  const copy = async () => ((await copyText(`${window.location.origin}${poll!.path}`)) ? toast.success('Link copied.') : toast.danger('Copy did not work. Select the link and copy it.'));
  const ask = () =>
    picked &&
    void confirm({
      title: `Book ${formatWhen(picked.startsAt)}?`,
      body: `${picked.count === 1 ? `${picked.names?.[0] ?? 'One person'} can come and becomes the client of the booking.` : `${picked.count} people can come. They are booked together, and nobody sees the others’ addresses.${picked.count > L.guests ? ` The booking lists the first ${L.guests}; you find the others in this poll.` : ''}`} Everybody who answered gets an email.`,
      tone: 'primary',
      confirmLabel: 'Book this time',
      pendingLabel: 'Booking…',
      action: () => choose.mutateAsync(picked.id),
    });
  /** Where it stands, in one line. */
  const standing = (p: PollDetail): string | undefined => {
    if (p.state === 'booked') return 'The time is set. Move or cancel the meeting in Bookings.';
    if (p.state === 'cancelled') return spent ? 'The meeting was cancelled, and every time you offered has passed.' : 'The meeting was cancelled. You can choose another time.';
    if (spent) return 'Every time you offered has passed. Make a new poll to find another.';
    if (p.state === 'closed') return dayPassed ? `Closed. People could answer until ${formatWhen(p.closesAt!)}.` : 'Closed: nobody can answer until you open it again.';
    if (p.state === 'over') return `People could answer until ${formatWhen(p.closesAt!)}.${p.autoBook && !p.autoFailed ? ' The best time is booked by itself soon.' : ''}`;
    return p.closesAt ? `People can answer until ${formatWhen(p.closesAt)}.${p.autoBook ? ' Then the best time is booked by itself, unless you choose one first.' : ''}` : undefined;
  };
  if (changing && poll)
    return (
      <ChangePoll
        open={open}
        poll={poll}
        canBook={canBook}
        onClose={onClose}
        onBack={() => setChanging(false)}
        onSaved={answer => {
          setChanging(false);
          toast.success('Poll saved.');
          void saved(answer);
        }}
      />
    );
  return (
    <Drawer
      open={open}
      onClose={onClose}
      dismissible={!choose.isPending}
      title={poll?.title ?? 'Meeting poll'}
      description={poll ? [durationText(poll.durationMin), LOCATION_LABELS[poll.place], poll.host].filter(Boolean).join(' · ') : undefined}
      footer={
        <>
          <Button variant="secondary" onClick={onBack} disabled={choose.isPending}>
            All polls
          </Button>
          {canBook && live && !spent && (
            <Button icon="calendar-check" disabled={!picked?.count} onClick={ask}>
              Book this time
            </Button>
          )}
          {poll?.chosen && seesBookings && (
            <Link className={buttonClass()} to="/bookings" search={Date.parse(poll.chosen) > Date.now() ? {} : {tab: 'past'}}>
              Go to Bookings
            </Link>
          )}
        </>
      }>
      {query.error && !poll ? (
        <ErrorNote error={query.error} />
      ) : !poll ? (
        <LoadingBlock rows={5} />
      ) : (
        <div className="form-stack">
          <Card
            title={poll.chosen ? formatWhen(poll.chosen) : people(poll.answers)}
            description={standing(poll)}
            actions={<Badge tone={TONES[poll.state]}>{POLL_WORDS[poll.state]}</Badge>}>
            {(poll.oneEach || poll.maxAnswers !== null) && (
              <p className="muted">
                {[poll.oneEach && 'One time each.', poll.maxAnswers !== null && (poll.answers >= poll.maxAnswers ? `Full: ${poll.maxAnswers} people answered.` : `At most ${poll.maxAnswers} people.`)].filter(Boolean).join(' ')}
              </p>
            )}
            {poll.path && poll.state === 'open' && (
              <div className="form-stack">
                <Field id="f-poll-link" label="The link for everybody">
                  <input id="f-poll-link" value={`${window.location.origin}${poll.path}`} readOnly onFocus={event => event.currentTarget.select()} />
                </Field>
                <div>
                  <Button size="sm" variant="secondary" icon="copy" onClick={() => void copy()}>
                    Copy link
                  </Button>
                </div>
              </div>
            )}
          </Card>
          {poll.autoFailed && poll.state === 'over' && !spent && (
            <Notice tone="warning" title="No time was booked by itself">
              {best ? 'None of the times people chose could be booked. It is yours to decide.' : 'Nobody chose a time. It is yours to decide.'}
            </Notice>
          )}
          {taken.length > 0 && (
            <Notice tone="warning" title={taken.length === 1 ? 'One time was booked while the poll was closed' : `${taken.length} times were booked while the poll was closed`}>
              {taken.map(formatWhen).join(', ')}. People can still tick {taken.length === 1 ? 'it' : 'them'}, but you can’t choose {taken.length === 1 ? 'it' : 'them'} unless that booking goes.
            </Notice>
          )}
          <Card title="Times" description={live && canBook && !spent ? 'Choose the one to book.' : undefined}>
            <ul className="poll-grid" aria-label="Times and who can come">
              {poll.timeList.map(t => {
                const past = Date.parse(t.startsAt) <= Date.now();
                const text = (
                  <span className="poll-grid-text">
                    <span className="poll-grid-when num">{formatWhen(t.startsAt)}</span>
                    <span className="muted">{past && !poll.chosen ? 'This time has passed' : t.count ? t.names!.join(', ') : 'Nobody yet'}</span>
                  </span>
                );
                const chosen = poll.chosen !== null && Date.parse(poll.chosen) === Date.parse(t.startsAt);
                const top = !past && t.count > 0 && t.count === best;
                const count = <Badge tone={chosen || top ? 'success' : 'neutral'}>{`${chosen ? 'Chosen · ' : top ? 'Best · ' : ''}${t.count} of ${poll.answers}`}</Badge>;
                return (
                  <li key={t.id}>
                    {live && canBook && !spent ? (
                      <label className="poll-grid-row">
                        <input type="radio" name="poll-choice" checked={timeId === t.id} disabled={past || !t.count} onChange={() => setTimeId(t.id)} />
                        {text}
                        {count}
                      </label>
                    ) : (
                      <span className="poll-grid-row">
                        {text}
                        {count}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
          {poll.votes.length > 0 && (
            <Card title="People">
              <ul className="list" aria-label="People who answered">
                {poll.votes.map(v => (
                  <li key={v.id} className="list-row">
                    <span className="list-row-text">
                      <span className="list-row-title">{v.name}</span>
                      <span className="list-row-sub">
                        {v.email} · {v.timeIds.length ? `${v.timeIds.length} of ${poll.times} times` : 'none of the times'}
                      </span>
                    </span>
                    {!readOnly && live && (
                      <IconButton
                        icon="trash"
                        size="sm"
                        label={`Remove the answer of ${v.name}`}
                        onClick={() => void confirm({title: `Remove the answer of ${v.name}?`, body: 'They can answer again with the link while the poll is open.', confirmLabel: 'Remove', pendingLabel: 'Removing…', tone: 'danger', action: () => drop.mutateAsync(v.id)})}
                      />
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {!readOnly && poll.state === 'closed' && dayPassed && !spent && (
            <Field id="poll-new-day" label="New last day to answer" optional={!poll.autoBook} error={dayError} hint={poll.autoBook ? 'The old one has passed. The best time is booked after the new one.' : 'The old one has passed. Left empty, people can answer until you choose a time or close the poll.'}>
              <input id="poll-new-day" type="date" min={today()} value={newDay} onChange={event => setNewDay(event.target.value)} aria-invalid={dayError ? true : undefined} aria-describedby={dayError ? 'poll-new-day-error' : undefined} />
            </Field>
          )}
          {!readOnly && live && poll.state !== 'cancelled' && (
            <div className="poll-actions">
              {!spent && !(poll.state === 'closed' && dayPassed) && (
                <Button size="sm" variant="secondary" disabled={close.isPending} onClick={() => setChanging(true)}>
                  {poll.state === 'over' ? 'Give people more time' : 'Change'}
                </Button>
              )}
              {!(spent && poll.state === 'closed') && (
                <Button
                  size="sm"
                  variant="secondary"
                  pending={close.isPending}
                  pendingLabel={poll.state === 'closed' ? 'Opening…' : 'Closing…'}
                  onClick={() => close.mutate(poll.state !== 'closed' ? {closed: true} : dayPassed ? {closed: false, closesOn: newDay ? endOf(newDay).toISOString() : null} : {closed: false})}>
                  {poll.state === 'closed' ? 'Open again' : 'Close poll'}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                icon="trash"
                onClick={() => void confirm({title: `Delete “${poll.title}”?`, body: 'Its link stops working and the answers are gone. Nobody is told.', confirmLabel: 'Delete poll', pendingLabel: 'Deleting…', tone: 'danger', action: () => remove.mutateAsync()})}>
                Delete
              </Button>
            </div>
          )}
          {(choose.error ?? (dayError ? null : close.error)) && <ErrorNote error={(choose.error ?? close.error)!} />}
        </div>
      )}
    </Drawer>
  );
}
