import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {BOOKING_LIMITS as L, type BookingSettings as Settings, normalizePhone} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {bookingSettingsQuery, ownerSettingsQuery} from '../queries';
import {useMe} from '../shared';
import {Button, Card, EmptyState, ErrorNote, Field, LoadingBlock, PageHeader, ReadOnlyBadge, Switch, useForm, useToast} from '../ui';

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
    mutationFn: (guestBookingEnabled: boolean) => bookingApi.saveSettings({guestBookingEnabled}),
    onSuccess: data => {
      queryClient.setQueryData(bookingSettingsQuery.queryKey, data);
      toast.success(data.settings.guestBookingEnabled ? 'Guests can book without an account.' : 'Guests now need an account to book.');
    },
  });
  const guest = save.isPending ? save.variables : settings.data?.settings.guestBookingEnabled;

  return (
    <div className="app-page app-page-narrow screen-booking-settings">
      <PageHeader title="Booking settings" description="Rules for every appointment on this site." actions={readOnly ? <ReadOnlyBadge /> : undefined} />

      <Card title="Who can book" description="Paid appointments always need an account, so the payment has an owner.">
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
                label="Allow guest booking"
                description="On: people can book free appointments with just their name and email. Off: they sign in or create an account first."
                checked={Boolean(guest)}
                pending={save.isPending}
                disabled={readOnly}
                onChange={on => save.mutate(on)}
              />
            </div>
            {save.error && <ErrorNote error={save.error} title="Not saved" />}
          </div>
        )}
      </Card>

      <Card title="How clients reach you" description="Shown on your booking pages and at the end of booking emails. Replies to those emails go to this address.">
        {settings.data ? <ContactForm settings={settings.data.settings} readOnly={readOnly} /> : settings.isPending ? <LoadingBlock rows={2} /> : <p className="muted">Load the settings above first.</p>}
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
          <p className="muted">Load the settings above first.</p>
        ) : (
          <LoadingBlock rows={1} />
        )}
      </Card>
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
