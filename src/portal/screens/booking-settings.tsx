import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate, useRouterState} from '@tanstack/react-router';
import {useState} from 'react';

import {BOOKING_LIMITS as L, type BookingSettings as Settings, normalizePhone} from '../../lib/booking';
import {plural, sayWith} from '../../lib/booking-page';
import type {OwnTexts} from '../../lib/own-texts';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {TAG_NAMES, TAGS} from '../booking-shared';
import {bookingSettingsQuery, ownerSettingsQuery} from '../queries';
import {useMe} from '../shared';
import {BlockedPeople} from './blocked-people';
import {ClientLanguages} from './client-languages';
import {OtherLanguages} from './other-languages';
import {MoreTools} from './more-tools';
import {RatingSettings} from './ratings';
import {WeekStartSetting} from './week-start';
import {Button, Card, EmptyState, ErrorNote, Field, LoadingBlock, PageHeader, RadioCards, ReadOnlyBadge, ReadOnlyFields, Switch, Tabs, useForm, useToast} from '../ui';

const TABS = [
  {value: 'general', label: 'General'},
  {value: 'look', label: 'Look'},
  {value: 'languages', label: 'Words and languages'},
  {value: 'more-tools', label: 'More tools'},
] as const;
type Tab = (typeof TABS)[number]['value'];

/**
 * `/dashboard/booking-settings` (holders of `manageBookingSettings`): the
 * site-wide booking rules. A switch applies at once (PUT /site-api/booking-settings); fields have a Save in their card's foot.
 * The tab is in the address (`#more-tools`: the Appointments menu links to it). Every tab stays mounted, so words typed in
 * one are still there after a look at another.
 * A viewer with only `seeSetup` (the store demo) sees the settings, their switches off-limits.
 */
export function BookingSettings() {
  const me = useMe();
  const manage = Boolean(me.data?.abilities.manageBookingSettings);
  const readOnly = Boolean(me.data) && !manage;
  const navigate = useNavigate();
  const settings = useQuery(bookingSettingsQuery);
  const owner = useQuery({...ownerSettingsQuery, enabled: manage});
  const hash = useRouterState({select: s => s.location.hash});
  const tab: Tab = TABS.find(item => item.value === hash)?.value ?? 'general';
  const s = settings.data?.settings;

  return (
    <div className="app-page app-page-narrow screen-booking-settings">
      <PageHeader title="Booking settings" description="Rules for every service on this site." actions={readOnly ? <ReadOnlyBadge /> : undefined} />

      {!s ? (
        <Card>
          {settings.error ? (
            <EmptyState
              icon="alert"
              title="The settings could not load"
              action={
                <Button variant="secondary" icon="refresh" onClick={() => void settings.refetch()} pending={settings.isFetching} pendingLabel="Trying…">
                  Try again
                </Button>
              }>
              {settings.error.message}
            </EmptyState>
          ) : (
            <LoadingBlock rows={5} />
          )}
        </Card>
      ) : (
        <Tabs label="Booking settings" items={[...TABS]} value={tab} onChange={next => void navigate({to: '/booking-settings', hash: next === 'general' ? '' : next, replace: true, resetScroll: false})}>
          <div className="bs-panel" hidden={tab !== 'general'}>
            <ContactForm settings={s} readOnly={readOnly} />
            <WhoCanBook settings={s} readOnly={readOnly} />
            {me.data?.abilities.manageBookings && <BlockedPeople readOnly={me.data.roles.includes('demo-read-only')} />}
            <RatingSettings settings={s} readOnly={readOnly} />
            <OneSetting
              title="Privacy policy"
              description="Linked from the booking form and the bottom of your website. Many countries require one when you collect names and emails."
              name="privacyUrl"
              label="Link to your privacy policy"
              type="url"
              value={s.privacyUrl}
              readOnly={readOnly}
              hint="Like https://example.com/privacy."
              check={v => (/^https:\/\/\S+\.\S+$/.test(v) ? null : 'Enter a link that starts with https://, or leave it empty.')}
            />
            {manage &&
              (owner.data ? (
                <>
                  <OneSetting
                    title="Emails to the site owner"
                    description="The owner signs in through EzyStudio, so this site doesn’t know their address. When they host, their booking emails go here."
                    name="ownerEmail"
                    label="Owner’s email"
                    type="email"
                    value={owner.data.ownerEmail}
                    hint="Never shown to clients. Left empty, their emails go to the contact email."
                    check={v => (EMAIL_RE.test(v) ? null : 'Enter an email address like name@example.com, or leave it empty.')}
                  />
                  <TellNoTimes on={owner.data.tellNoTimes} reachable={Boolean(owner.data.ownerEmail || s.contactEmail)} />
                </>
              ) : (
                <Card title="Emails to the site owner">{owner.error ? <ErrorNote error={owner.error} /> : <LoadingBlock rows={2} />}</Card>
              ))}
          </div>

          <div className="bs-panel" hidden={tab !== 'look'}>
            <LookSetting theme={s.bookingTheme} accent={s.bookingAccent} readOnly={readOnly} />
            <Card title="First day of the week" description="In the calendar clients book from, in your own calendar and in “This week”.">
              <WeekStartSetting value={s.weekStartsOn} readOnly={readOnly} />
            </Card>
          </div>

          <div className="bs-panel" hidden={tab !== 'languages'}>
            <WordsForm settings={s} readOnly={readOnly} />
            <ClientLanguages settings={s} readOnly={readOnly} />
          </div>

          <div className="bs-panel" hidden={tab !== 'more-tools'}>
            <MoreTools readOnly={readOnly} />
          </div>
        </Tabs>
      )}
    </div>
  );
}

/** Two switches for the whole site; one service can be stricter, never looser. */
function WhoCanBook({settings, readOnly}: {settings: Settings; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (body: Partial<Pick<Settings, 'guestBookingEnabled' | 'guestPayEnabled'>>) => bookingApi.saveSettings(body),
    onSuccess: (data, body) => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      if (body.guestPayEnabled !== undefined) toast.success(body.guestPayEnabled ? 'People can pay without an account.' : 'People now need an account to pay.');
      else toast.success(body.guestBookingEnabled ? 'Clients can book without an account.' : 'Clients now need an account to book.');
    },
  });
  const now = {...settings, ...(save.isPending ? save.variables : {})};
  return (
    <Card title="Who can book" description="One service can still ask its clients to sign in: edit it, then “Who can book”.">
      <div className="bs-rows">
        <div className="bs-row">
          <Switch
            label="Allow booking without an account"
            description="Clients give just their name and email. When off, they sign in or create an account first."
            checked={now.guestBookingEnabled}
            pending={save.isPending && save.variables.guestBookingEnabled !== undefined}
            disabled={readOnly || save.isPending}
            onChange={guestBookingEnabled => save.mutate({guestBookingEnabled})}
          />
        </div>
        {now.guestBookingEnabled && (
          <div className="bs-row">
            <Switch
              label="Allow paying without an account"
              description="The same for services that are paid online."
              checked={now.guestPayEnabled}
              pending={save.isPending && save.variables.guestPayEnabled !== undefined}
              disabled={readOnly || save.isPending}
              onChange={guestPayEnabled => save.mutate({guestPayEnabled})}
            />
          </div>
        )}
        {save.error && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Card>
  );
}

/** The foot of a card with fields: its one Save, once something in them changed. */
const saveFoot = (form: string, {changed, pending, readOnly}: {changed: boolean; pending: boolean; readOnly: boolean}) =>
  readOnly ? undefined : (
    <Button type="submit" form={form} disabled={!changed} pending={pending} pendingLabel="Saving…">
      Save
    </Button>
  );

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** One optional setting: a card with its own Save. */
function OneSetting(p: {
  title: string;
  description: string;
  name: 'ownerEmail' | 'privacyUrl';
  label: string;
  type: 'email' | 'url';
  value: string | null;
  hint: string;
  readOnly?: boolean;
  check: (value: string) => string | null;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm({[p.name]: p.value ?? ''} as Record<string, string>, {[p.name]: [(v: string) => (v.trim() ? p.check(v.trim()) : null)]});
  const [saved, setSaved] = useState(p.value ?? '');
  const save = useMutation({
    mutationFn: (value: string | null) => bookingApi.saveSettings({[p.name]: value}),
    onSuccess: (data, typed) => {
      // The link as it was stored; the owner's address isn't in the answer, which is public.
      const value = (p.name === 'privacyUrl' ? data.settings.privacyUrl : typed) ?? '';
      setSaved(value);
      form.reset({[p.name]: value});
      toast.success(value ? 'Saved.' : 'Removed.');
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      if (p.name === 'ownerEmail') return queryClient.invalidateQueries({queryKey: ownerSettingsQuery.queryKey});
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });
  const id = `${p.name}-form`;
  return (
    <Card title={p.title} description={p.description} footer={saveFoot(id, {changed: form.values[p.name]!.trim() !== saved, pending: save.isPending, readOnly: Boolean(p.readOnly)})}>
      <form id={id} className="form-stack" onSubmit={form.submit(v => save.mutate(v[p.name]!.trim() || null))} noValidate>
        <Field id={`f-${p.name}`} label={p.label} optional error={form.error(p.name)} hint={p.hint}>
          <input {...form.field(p.name)} type={p.type} autoComplete="off" maxLength={p.type === 'email' ? L.email : L.url} readOnly={p.readOnly} />
        </Field>
        {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} title="Not saved" />}
      </form>
    </Card>
  );
}

/** On for a new site; applies at once. Without an address there is nothing to switch: it says what is missing. */
function TellNoTimes({on, reachable}: {on: boolean; reachable: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (tellNoTimes: boolean) => bookingApi.saveSettings({tellNoTimes}),
    onSuccess: (_data, tellNoTimes) => {
      toast.success(tellNoTimes ? 'The site owner gets an email when visitors find no free time.' : 'No more emails about it.');
      return queryClient.invalidateQueries({queryKey: ownerSettingsQuery.queryKey});
    },
  });
  return (
    <Card title="When nobody can find a time" description="A booking page without a single free time turns people away.">
      <div className="bs-rows">
        <div className="bs-row">
          <Switch
            label="Email the site owner about it"
            description={reachable ? 'At most once a week for each service. Goes to the owner’s email, or the contact email.' : 'First add the owner’s email or a contact email above, so there is somewhere to send it.'}
            checked={reachable && (save.isPending ? save.variables : on)}
            pending={save.isPending}
            disabled={!reachable || save.isPending}
            onChange={value => save.mutate(value)}
          />
        </div>
        {save.error && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Card>
  );
}

/** Applies at once, like a switch. */
function LookSetting({theme, accent, readOnly}: {theme: Settings['bookingTheme']; accent: Settings['bookingAccent']; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (look: Partial<Pick<Settings, 'bookingTheme' | 'bookingAccent'>>) => bookingApi.saveSettings(look),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      toast.success('Saved. Your booking pages have the new look.');
    },
  });
  return (
    <Card title="Look of your booking pages" description="Also your thank-you pages and host pages. The rest of your website stays as it is.">
      <div className="form-stack">
        <ReadOnlyFields readOnly={readOnly || save.isPending}>
          <RadioCards
            legend="Light or dark"
            name="booking-theme"
            value={(save.isPending && save.variables.bookingTheme) || theme}
            onChange={bookingTheme => save.mutate({bookingTheme})}
            columns={3}
            options={[
              {value: 'LIGHT', title: 'Light'},
              {value: 'DARK', title: 'Dark'},
              {value: 'AUTO', title: 'Automatic', description: 'As each visitor’s device is set.'},
            ]}
          />
          <RadioCards
            legend="Main colour"
            name="booking-accent"
            value={String((save.isPending && save.variables.bookingAccent !== undefined ? save.variables.bookingAccent : accent) ?? 0)}
            onChange={value => save.mutate({bookingAccent: Number(value) || null})}
            columns={3}
            options={[
              {value: '0', title: 'Your site’s own'},
              ...TAGS.map(n => ({
                value: String(n),
                title: (
                  <span className={`swatch-option tag-${n}`}>
                    <i className="type-dot" aria-hidden="true" /> {TAG_NAMES[n]}
                  </span>
                ),
              })),
            ]}
          />
          <p className="muted">For buttons, links and chosen days.</p>
        </ReadOnlyFields>
        {save.error && <ErrorNote error={save.error} title="Not saved" />}
      </div>
    </Card>
  );
}

const WORDS = [
  {name: 'wordHost', label: 'Host', placeholder: 'Coach', hint: 'The person who gives the appointment.'},
  {name: 'wordEvent', label: 'Appointment', placeholder: 'Session', hint: 'What people book.'},
  {name: 'wordGuest', label: 'Guest', placeholder: 'Companion', hint: 'Somebody a client brings along.'},
] as const;

/** One of each word; empty = ours. The example shows them in our own sentences as they are typed. */
function WordsForm({settings, readOnly}: {settings: Settings; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const check = (value: string) =>
    !value.trim() || (/^\p{L}[\p{L}\p{M}'’ -]*$/u.test(value.trim()) && value.trim().length <= L.word) ? null : `Use a word of letters, at most ${L.word} characters.`;
  const valuesOf = (s: Settings) => ({wordHost: s.wordHost ?? '', wordEvent: s.wordEvent ?? '', wordGuest: s.wordGuest ?? ''});
  const form = useForm(valuesOf(settings), {wordHost: [check], wordEvent: [check], wordGuest: [check]});
  const save = useMutation({
    mutationFn: (body: Pick<Settings, 'wordHost' | 'wordEvent' | 'wordGuest' | 'texts'>) => bookingApi.saveSettings(body),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      form.reset(valuesOf(data.settings));
      setWritten(undefined);
      toast.success('Saved. Clients now read your words.');
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });
  // The words in other languages, once somebody writes them here; until then, as they are saved (a language may be added below).
  const [written, setWritten] = useState<OwnTexts | undefined>(undefined);
  const texts = written ?? settings.texts;
  const typed = {wordHost: form.values.wordHost.trim() || null, wordEvent: form.values.wordEvent.trim() || null, wordGuest: form.values.wordGuest.trim() || null};
  const say = sayWith(typed);
  const changed = Boolean(written) || WORDS.some(w => typed[w.name] !== settings[w.name]);
  return (
    <Card title="Your own words" description="What clients read on your booking pages and in booking emails. Your dashboard keeps its own words." footer={saveFoot('words-form', {changed, pending: save.isPending, readOnly})}>
      <form id="words-form" className="form-stack" onSubmit={form.submit(() => save.mutate({...typed, ...(written ? {texts: Object.fromEntries(WORDS.map(w => [w.name, written[w.name] ?? {}]))} : {})}))} noValidate>
        {WORDS.map(w => (
          <Field key={w.name} id={`f-${w.name}`} label={`Instead of “${w.label}”`} optional error={form.error(w.name)} hint={form.values[w.name].trim() ? `${w.hint} Several: ${plural(form.values[w.name].trim())}.` : w.hint}>
            <input {...form.field(w.name)} autoComplete="off" maxLength={L.word + 5} placeholder={w.placeholder} readOnly={readOnly} />
          </Field>
        ))}
        <p className="words-example" role="status">
          <span className="muted">Clients read:</span> {say('Book an appointment. The host calls you. Add guests.')}
        </p>
        <OtherLanguages
          alone
          readOnly={readOnly}
          errors={save.error instanceof ApiError ? save.error.fields : undefined}
          parts={[{texts, onChange: setWritten, fields: WORDS.map(w => ({field: w.name, label: `Instead of “${w.label}”`, typed: form.values[w.name], max: L.word, empty: 'Our own word'}))}]}
        />
        {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} title="Not saved" />}
      </form>
    </Card>
  );
}

/** The business's email and phone, both optional: saved together. */
function ContactForm({settings, readOnly}: {settings: Settings; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm(
    {contactEmail: settings.contactEmail ?? '', contactPhone: settings.contactPhone ?? ''},
    {
      contactEmail: [v => (!v.trim() || EMAIL_RE.test(v.trim()) ? null : 'Enter an email address like name@example.com, or leave it empty.')],
      contactPhone: [v => (!v.trim() || normalizePhone(v) ? null : 'Enter a phone number with its country code, like +44 20 7946 0000, or leave it empty.')],
    }
  );
  const save = useMutation({
    mutationFn: (body: Pick<Settings, 'contactEmail' | 'contactPhone'>) => bookingApi.saveSettings(body),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      form.reset({contactEmail: data.settings.contactEmail ?? '', contactPhone: data.settings.contactPhone ?? ''});
      toast.success(data.settings.contactEmail || data.settings.contactPhone ? 'Clients now see how to reach you.' : 'Your contact details are no longer shown.');
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });
  const changed = form.values.contactEmail.trim() !== (settings.contactEmail ?? '') || form.values.contactPhone.trim() !== (settings.contactPhone ?? '');
  return (
    <Card title="How clients reach you" description="Shown on your booking pages and in booking emails. When a client replies to one, it goes to this email address." footer={saveFoot('contact-form', {changed, pending: save.isPending, readOnly})}>
      <form id="contact-form" className="form-stack" onSubmit={form.submit(v => save.mutate({contactEmail: v.contactEmail.trim() || null, contactPhone: v.contactPhone.trim() || null}))} noValidate>
        <Field id="f-contactEmail" label="Contact email" optional error={form.error('contactEmail')}>
          <input {...form.field('contactEmail')} type="email" autoComplete="off" maxLength={L.email} readOnly={readOnly} placeholder="hello@example.com" />
        </Field>
        <Field id="f-contactPhone" label="Contact phone" optional error={form.error('contactPhone')} hint="With its country code, like +44 20 7946 0000.">
          <input {...form.field('contactPhone')} type="tel" autoComplete="off" maxLength={32} readOnly={readOnly} />
        </Field>
        {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} title="Not saved" />}
      </form>
    </Card>
  );
}
