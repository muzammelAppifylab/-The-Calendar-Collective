import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useState} from 'react';

import {BOOKING_LIMITS as L, type HostProfileAdmin, RESERVED_HOST_SLUGS, SLUG_RE} from '../../lib/booking';
import {ApiError} from '../api';
import {bookingApi} from '../booking-api';
import {copyText} from '../booking-shared';
import {timeZones} from '../hours-editor';
import {browserTimeZone, hostProfileQuery, hostsQuery} from '../queries';
import {useMe} from '../shared';
import {Button, Card, ErrorNote, Field, LoadingBlock, Notice, PageHeader, ReadOnlyBadge, ReadOnlyFields, rules, Select, useForm, useToast} from '../ui';

/**
 * `/dashboard/profile` (holders of `manageHostProfiles`, or `manageOwnHostProfile` for their own): the
 * host's public page, `/u/<slug>/`: its address, bio and time zone (`GET/PUT /site-api/hosts/manage`).
 * It lists their LIVE, Public appointments in the order set on each one ("Place on your page"); an
 * Unlisted one is left out, its own link still books. A host with no page yet gets an address made from
 * their name to start from. Someone who manages every page and the users (`manageHostProfiles` +
 * `manageUsers`) can pick any host; the server checks both again. A viewer with only `seeSetup` (the
 * store demo) sees any host's page, read-only.
 */

const EMPTY = {slug: '', bio: '', timezone: 'UTC'};
type Values = typeof EMPTY;

const SLUG_MESSAGE = `Use ${L.hostSlug.min} to ${L.hostSlug.max} lower-case letters, digits and dashes, like maria-lopez.`;
const RULES = {
  slug: [
    rules.required('Choose an address for your page.'),
    rules.minLength(L.hostSlug.min, SLUG_MESSAGE),
    rules.maxLength(L.hostSlug.max, SLUG_MESSAGE),
    rules.pattern(SLUG_RE, SLUG_MESSAGE),
    (value: string) => (RESERVED_HOST_SLUGS.has(value.trim().toLowerCase()) ? 'That address is reserved. Choose another.' : null),
  ],
  bio: [rules.maxLength(L.bio, `A bio needs at most ${L.bio} characters.`)],
};

const valuesOf = (p: HostProfileAdmin): Values => ({
  slug: p.slug ?? p.suggestedSlug,
  bio: p.bio,
  timezone: p.slug ? p.timezone : browserTimeZone(),
});

const pageUrl = (slug: string) => `${window.location.origin}/u/${encodeURIComponent(slug)}/`;

export function Profile() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const viewerId = me.data?.viewer.id ?? null;
  const readOnly = Boolean(abilities && !abilities.manageHostProfiles && !abilities.manageOwnHostProfile);
  const canPickHost = Boolean((abilities?.manageHostProfiles || readOnly) && abilities?.manageUsers);
  const queryClient = useQueryClient();
  const toast = useToast();
  // The host whose page is shown: null = the viewer.
  const [hostId, setHostId] = useState<number | null>(null);
  const hosts = useQuery({...hostsQuery, enabled: canPickHost});
  const profile = useQuery(hostProfileQuery(hostId));
  const form = useForm<Values>(EMPTY, RULES);
  const saved = profile.data?.profile ?? null;

  useEffect(() => {
    if (profile.data) form.reset(valuesOf(profile.data.profile));
    // Refill only when another host's profile arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.data]);

  const save = useMutation({
    mutationFn: (values: Values) =>
      bookingApi.saveHostProfile({
        ...(hostId ? {hostId} : {}),
        slug: values.slug.trim().toLowerCase(),
        bio: values.bio.trim(),
        timezone: values.timezone,
      }),
    onSuccess: data => {
      queryClient.setQueryData(hostProfileQuery(hostId).queryKey, data);
      toast.success('Your page is saved.');
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });

  const hostOptions = useMemo(() => {
    const list = (hosts.data?.users ?? []).filter(u => u.id !== viewerId).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`}));
    return [{value: '', label: 'You'}, ...list];
  }, [hosts.data, viewerId]);
  const zones = useMemo(() => {
    const list = timeZones.includes(form.values.timezone) ? timeZones : [form.values.timezone, ...timeZones];
    return list.map(tz => ({value: tz, label: tz.replaceAll('_', ' ')}));
  }, [form.values.timezone]);

  const copy = async (slug: string) => {
    if (await copyText(pageUrl(slug))) toast.success('Page link copied.');
    else toast.danger('Copy did not work. Open the page and copy its address.');
  };
  const fieldError = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);
  const slugPreview = form.values.slug.trim().toLowerCase() || 'your-name';

  return (
    <div className="app-page app-page-narrow screen-profile">
      <PageHeader
        title="Your page"
        description="One public page with every appointment you list. Share it, or a single appointment's own link."
        actions={
          saved?.slug ? (
            <>
              {readOnly && <ReadOnlyBadge />}
              <Button variant="secondary" icon="copy" onClick={() => void copy(saved.slug!)}>
                Copy link
              </Button>
              <Button variant="secondary" icon="external" onClick={() => void window.open(pageUrl(saved.slug!), '_blank', 'noopener,noreferrer')}>
                Open page
              </Button>
            </>
          ) : readOnly ? (
            <ReadOnlyBadge />
          ) : undefined
        }
      />

      {canPickHost && (
        <Card>
          <Field id="f-profile-host" label="Host" hint={hosts.error ? 'The list of people could not load; this is your page.' : undefined}>
            <Select
              id="f-profile-host"
              value={hostId ? String(hostId) : ''}
              onChange={event => setHostId(event.target.value ? Number(event.target.value) : null)}
              options={hostOptions}
              disabled={hosts.isPending || save.isPending}
            />
          </Field>
        </Card>
      )}

      <Card title="Page" description="Who you are and where your page lives.">
        {profile.error ? (
          <ErrorNote error={profile.error} title="The page could not load" />
        ) : profile.isPending ? (
          <LoadingBlock rows={3} />
        ) : (
          <form className="form-stack" onSubmit={readOnly ? event => event.preventDefault() : form.submit(values => save.mutate(values))} noValidate>
            {!saved?.slug && (
              <Notice tone="info" title="No page yet">
                {readOnly
                  ? 'This host has no public page yet.'
                  : 'Choose its address and save: your page goes up at once with every Live, Public appointment you host.'}
              </Notice>
            )}
            <ReadOnlyFields readOnly={readOnly}>
              <Field id="f-slug" label="Address" error={form.error('slug')} info={`/u/${slugPreview}/ · Changing it breaks links to the old address.`}>
                <input {...form.field('slug')} autoComplete="off" spellCheck={false} placeholder="maria-lopez" />
              </Field>
              <Field id="f-bio" label="Bio" optional error={form.error('bio')} info={`A few lines about you, at most ${L.bio} characters.`}>
                <textarea {...form.field('bio')} rows={4} />
              </Field>
              <Field id="f-timezone" label="Time zone" error={form.error('timezone')} info="Where you are. Clients always see times in their own zone.">
                <Select {...form.field('timezone')} options={zones} />
              </Field>
            </ReadOnlyFields>
            {fieldError && <ErrorNote error={save.error} title="Not saved" />}
            {!readOnly && (
              <div className="form-actions">
                <Button type="submit" pending={save.isPending} pendingLabel="Saving…">
                  {saved?.slug ? 'Save page' : 'Create page'}
                </Button>
              </div>
            )}
          </form>
        )}
      </Card>
    </div>
  );
}
