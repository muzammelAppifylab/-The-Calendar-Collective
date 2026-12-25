import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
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
import {Button, Card, EmptyState, ErrorNote, Field, FormGroup, LoadingBlock, PageHeader, RadioCards, ReadOnlyBadge, ReadOnlyFields, Switch, useForm, useToast} from '../ui';

/**
 * `/dashboard/booking-settings` (holders of `manageBookingSettings`): the
 * site-wide booking rules. A switch applies at once (PUT /site-api/booking-settings).
 * Layout (after Zapier Settings): the big page title, then a section card per topic with a bold
 * title and a muted line; each setting one row: label + description left, its control right.
 * A viewer with only `seeSetup` (the store demo) sees the settings, their switches off-limits.
 */
export function BookingSettings() {
  const me = useMe();
  const readOnly = Boolean(me.data && !me.data.abilities.manageBookingSettings);
  const queryClient = useQueryClient();
  const toast = useToast();
  const settings = useQuery(bookingSettingsQuery);
  const owner = useQuery({...ownerSettingsQuery, enabled: Boolean(me.data?.abilities.manageBookingSettings)});
  const save = useMutation({
    mutationFn: (body: Partial<Pick<Settings, 'guestBookingEnabled' | 'guestPayEnabled'>>) => bookingApi.saveSettings(body),
    onSuccess: (data, body) => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      if (body.guestPayEnabled !== undefined) toast.success(body.guestPayEnabled ? 'People can pay without an account.' : 'People now need an account to pay.');
      else toast.success(body.guestBookingEnabled ? 'Clients can book without an account.' : 'Clients now need an account to book.');
    },
  });
  const saved = {...settings.data?.settings, ...(save.isPending ? save.variables : {})};

  return (
    <div className="app-page app-page-narrow screen-booking-settings">
      <PageHeader title="Booking settings" description="Rules for every appointment on this site." actions={readOnly ? <ReadOnlyBadge /> : undefined} />

      <Card title="How clients reach you" description="Shown on your booking pages and at the end of booking emails. Replies to those emails go to this address.">
        {settings.data ? <ContactForm settings={settings.data.settings} readOnly={readOnly} /> : settings.isPending ? <LoadingBlock rows={2} /> : <p className="muted">The settings could not load. Try again under “Who can book”.</p>}
      </Card>

      {me.data?.abilities.manageBookingSettings && (
        <Card title="The site owner’s own bookings" description="The owner signs in through EzyStudio, so their account has no email here. When they host, their booking emails go to this address.">
          {owner.data ? (
            <OneSetting
              name="ownerEmail"
              label="Owner’s email"
              type="email"
              value={owner.data.ownerEmail}
              hint="Never shown to clients. Empty: the contact email above."
              check={v => (EMAIL_RE.test(v) ? null : 'Enter an email address like name@example.com, or leave it empty.')}
              onSaved={() => queryClient.invalidateQueries({queryKey: ownerSettingsQuery.queryKey})}
            />
          ) : owner.error ? (
            <ErrorNote error={owner.error} />
          ) : (
            <LoadingBlock rows={1} />
          )}
        </Card>
      )}

      <Card title="Who can book" description="A service can still ask its own clients to sign in: under Before it is booked, when you edit it.">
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
        ) : settings.isPending ? (
          <LoadingBlock rows={1} />
        ) : (
          <div className="bs-rows">
            <div className="bs-row">
              <Switch
                label="Allow booking without an account"
                description="On: people can book free appointments with just their name and email. Off: they sign in or create an account first."
                checked={Boolean(saved.guestBookingEnabled)}
                pending={save.isPending && save.variables.guestBookingEnabled !== undefined}
                disabled={readOnly || save.isPending}
                onChange={on => save.mutate({guestBookingEnabled: on})}
              />
            </div>
            {saved.guestBookingEnabled && (
              <div className="bs-row">
                <Switch
                  label="Allow paying without an account"
                  description="On: people can book and pay for paid appointments without an account too. Off: they sign in or create an account to pay."
                  checked={Boolean(saved.guestPayEnabled)}
                  pending={save.isPending && save.variables.guestPayEnabled !== undefined}
                  disabled={readOnly || save.isPending}
                  onChange={on => save.mutate({guestPayEnabled: on})}
                />
              </div>
            )}
            {save.error && <ErrorNote error={save.error} title="Not saved" />}
          </div>
        )}
      </Card>

      {me.data?.abilities.manageBookingSettings && (
        <Card title="When nobody can find a time" description="A booking page without a single free time turns people away, and nobody tells you.">
          {owner.data ? <TellNoTimes on={owner.data.tellNoTimes} reachable={Boolean(owner.data.ownerEmail || settings.data?.settings.contactEmail)} /> : owner.error ? <ErrorNote error={owner.error} /> : <LoadingBlock rows={1} />}
        </Card>
      )}

      <RatingSettings settings={settings.data?.settings} loading={settings.isPending} readOnly={readOnly} />

      <MoreTools readOnly={readOnly} />

      {me.data?.abilities.manageBookings && <BlockedPeople />}

      <Card title="Privacy policy" description="Linked from the booking form and the bottom of your website. Many countries require one when you collect names and emails.">
        {settings.data ? (
          <OneSetting
            name="privacyUrl"
            label="Link to your privacy policy"
            type="url"
            value={settings.data.settings.privacyUrl}
            readOnly={readOnly}
            hint="Like https://example.com/privacy."
            check={v => (/^https:\/\/\S+\.\S+$/.test(v) ? null : 'Enter a link that starts with https://, or leave it empty.')}
            onSaved={() => queryClient.invalidateQueries({queryKey: bookingSettingsQuery.queryKey, exact: true})}
          />
        ) : settings.error ? (
          <p className="muted">The settings could not load. Try again under “Who can book”.</p>
        ) : (
          <LoadingBlock rows={1} />
        )}
      </Card>

      <FormGroup title="Look and words" summary="Light or dark, main colour, first day of the week, your own words, languages.">
        <Card title="Look of your booking pages" description="Your booking pages, thank-you pages and host pages. The rest of your website stays as it is.">
          {settings.data ? <LookSetting theme={settings.data.settings.bookingTheme} accent={settings.data.settings.bookingAccent} readOnly={readOnly} /> : settings.isPending ? <LoadingBlock rows={1} /> : <p className="muted">The settings could not load. Try again under “Who can book”.</p>}
        </Card>
        <Card title="First day of the week" description="In the calendar clients book from, in your own calendar and in “This week”.">
          {settings.data ? <WeekStartSetting value={settings.data.settings.weekStartsOn} readOnly={readOnly} /> : settings.isPending ? <LoadingBlock rows={1} /> : <p className="muted">The settings could not load. Try again under “Who can book”.</p>}
        </Card>
        <Card title="Your own words" description="What clients read on your booking pages and in booking emails. Your dashboard keeps its own words.">
          {settings.data ? <WordsForm settings={settings.data.settings} readOnly={readOnly} /> : settings.isPending ? <LoadingBlock rows={3} /> : <p className="muted">The settings could not load. Try again under “Who can book”.</p>}
        </Card>
        {settings.data && <ClientLanguages settings={settings.data.settings} readOnly={readOnly} />}
      </FormGroup>
    </div>
  );
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** One optional setting with its own Save. */
function OneSetting(p: {
  name: 'ownerEmail' | 'privacyUrl';
  label: string;
  type: 'email' | 'url';
  value: string | null;
  hint: string;
  readOnly?: boolean;
  check: (value: string) => string | null;
  onSaved: () => unknown;
}) {
  const toast = useToast();
  const form = useForm({[p.name]: p.value ?? ''} as Record<string, string>, {[p.name]: [(v: string) => (v.trim() ? p.check(v.trim()) : null)]});
  const save = useMutation({
    mutationFn: (value: string | null) => bookingApi.saveSettings({[p.name]: value}),
    onSuccess: (_data, value) => {
      form.reset({[p.name]: value ?? ''});
      toast.success(value ? 'Saved.' : 'Removed.');
      return p.onSaved();
    },
    onError: error => {
      if (error instanceof ApiError) form.setServerErrors(error.fields);
    },
  });
  return (
    <form className="form-stack" onSubmit={form.submit(v => save.mutate(v[p.name]!.trim() || null))} noValidate>
      <Field id={`f-${p.name}`} label={p.label} optional error={form.error(p.name)} hint={p.hint}>
        <input {...form.field(p.name)} type={p.type} autoComplete="off" maxLength={p.type === 'email' ? L.email : L.url} readOnly={p.readOnly} />
      </Field>
      {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} title="Not saved" />}
      {!p.readOnly && (
        <div>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            Save
          </Button>
        </div>
      )}
    </form>
  );
}

/** Off to begin with; applies at once. */
function TellNoTimes({on, reachable}: {on: boolean; reachable: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (tellNoTimes: boolean) => bookingApi.saveSettings({tellNoTimes}),
    onSuccess: (_data, tellNoTimes) => {
      toast.success(tellNoTimes ? 'You will get an email when visitors find no free time.' : 'No more emails about it.');
      return queryClient.invalidateQueries({queryKey: ownerSettingsQuery.queryKey});
    },
  });
  return (
    <div className="form-stack">
      <Switch
        label="Email me when visitors find no free time"
        description="At most once a week for each service. It goes to the owner’s email above, or the contact email."
        checked={save.isPending ? save.variables : on}
        pending={save.isPending}
        disabled={save.isPending}
        onChange={value => save.mutate(value)}
      />
      {on && !reachable && <p className="field-error">There is no address to send it to yet: enter the owner’s email or a contact email above.</p>}
      {save.error && <ErrorNote error={save.error} title="Not saved" />}
    </div>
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
        <p className="muted">For buttons, links and chosen days. Text on each of these is easy to read, in light and in dark.</p>
      </ReadOnlyFields>
      {save.error && <ErrorNote error={save.error} title="Not saved" />}
    </div>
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
  // The words in other languages, once somebody writes them here; until then, as they are saved (a language may be added above).
  const [written, setWritten] = useState<OwnTexts | undefined>(undefined);
  const texts = written ?? settings.texts;
  const typed = {wordHost: form.values.wordHost.trim() || null, wordEvent: form.values.wordEvent.trim() || null, wordGuest: form.values.wordGuest.trim() || null};
  const say = sayWith(typed);
  return (
    <form className="form-stack" onSubmit={form.submit(() => save.mutate({...typed, ...(written ? {texts: Object.fromEntries(WORDS.map(w => [w.name, written[w.name] ?? {}]))} : {})}))} noValidate>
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
      {!readOnly && (
        <div>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            Save words
          </Button>
        </div>
      )}
    </form>
  );
}

/** The business's email and phone, both optional: saved together. */
function ContactForm({settings, readOnly}: {settings: Settings; readOnly: boolean}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useForm(
    {contactEmail: settings.contactEmail ?? '', contactPhone: settings.contactPhone ?? ''},
    {
      contactEmail: [v => (!v.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? null : 'Enter an email address like name@example.com, or leave it empty.')],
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
  return (
    <form className="form-stack" onSubmit={form.submit(v => save.mutate({contactEmail: v.contactEmail.trim() || null, contactPhone: v.contactPhone.trim() || null}))} noValidate>
      <Field id="f-contactEmail" label="Contact email" optional error={form.error('contactEmail')}>
        <input {...form.field('contactEmail')} type="email" autoComplete="off" maxLength={L.email} readOnly={readOnly} placeholder="hello@example.com" />
      </Field>
      <Field id="f-contactPhone" label="Contact phone" optional error={form.error('contactPhone')} hint="With its country code, like +44 20 7946 0000.">
        <input {...form.field('contactPhone')} type="tel" autoComplete="off" maxLength={32} readOnly={readOnly} />
      </Field>
      {save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length) && <ErrorNote error={save.error} title="Not saved" />}
      {!readOnly && (
        <div>
          <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
            Save contact details
          </Button>
        </div>
      )}
    </form>
  );
}
