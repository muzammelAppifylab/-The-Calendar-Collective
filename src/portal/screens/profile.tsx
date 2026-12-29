import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useState} from 'react';

import {BOOKING_LIMITS as L, durationsText, type HostPageLook, type HostProfileAdmin, RESERVED_HOST_SLUGS, SLUG_RE} from '../../lib/booking';
import {ApiError} from '../api';
import {BannerPicker} from '../banner-picker';
import {bookingApi} from '../booking-api';
import {copyText, TAG_NAMES, TAGS} from '../booking-shared';
import {HostPagePreview, type PreviewPage} from '../host-page-preview';
import {timeZones} from '../hours-editor';
import {browserTimeZone, hostProfileQuery, hostsQuery} from '../queries';
import {useMe} from '../shared';
import {Button, Card, Checkbox, EmptyState, ErrorNote, Field, LoadingBlock, Notice, PageHeader, RadioCards, ReadOnlyBadge, ReadOnlyFields, rules, Select, useForm, useToast} from '../ui';

/**
 * `/dashboard/profile` (holders of `manageHostProfiles`, or `manageOwnHostProfile` for their own): the
 * host's public page, `/u/<slug>/`: whether it is up, its address, who they are, which services it lists and how it looks
 * (`GET/PUT /site-api/hosts/manage`), beside the page as it will look.
 * It lists their LIVE, Public appointments in the order set on each one ("Place on your page"); an
 * Unlisted one is left out, its own link still books. A host with no page yet gets an address made from
 * their name to start from. Someone who manages every page and the users (`manageHostProfiles` +
 * `manageUsers`) can pick any host; the server checks both again. A viewer with only `seeSetup` (the
 * store demo) sees any host's page, read-only.
 */

const EMPTY = {
  slug: '', headline: '', bio: '', website: '', timezone: 'UTC',
  pageOn: true, inSearch: true, showDetails: true, showPrice: true,
  accent: '0', layout: 'LIST' as HostPageLook['layout'], border: 'EDGE' as HostPageLook['border'], corners: 'SOFT' as HostPageLook['corners'],
};
type Values = typeof EMPTY;

const SLUG_MESSAGE = `Use ${L.hostSlug.min} to ${L.hostSlug.max} lower-case letters, digits and dashes, like maria-lopez.`;
const isHttps = (value: string) => {
  try {
    return new URL(value).protocol === 'https:' && value.length <= L.website;
  } catch {
    return false;
  }
};
const RULES = {
  slug: [
    rules.required('Choose an address for your page.'),
    rules.minLength(L.hostSlug.min, SLUG_MESSAGE),
    rules.maxLength(L.hostSlug.max, SLUG_MESSAGE),
    rules.pattern(SLUG_RE, SLUG_MESSAGE),
    (value: string) => (RESERVED_HOST_SLUGS.has(value.trim().toLowerCase()) ? 'That address is reserved. Choose another.' : null),
  ],
  headline: [rules.maxLength(L.headline, `A headline needs at most ${L.headline} characters.`)],
  bio: [rules.maxLength(L.bio, `A bio needs at most ${L.bio} characters.`)],
  website: [(value: string) => (!value.trim() || isHttps(value.trim()) ? null : 'Enter a link that starts with https://, or leave it empty.')],
};

const valuesOf = (p: HostProfileAdmin): Values => ({
  slug: p.slug ?? p.suggestedSlug,
  bio: p.bio,
  timezone: p.slug ? p.timezone : browserTimeZone(),
  headline: p.headline,
  website: p.website ?? '',
  pageOn: p.pageOn,
  inSearch: p.inSearch,
  showDetails: p.showDetails,
  showPrice: p.showPrice,
  accent: String(p.accent ?? 0),
  layout: p.layout,
  border: p.border,
  corners: p.corners,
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
  const [photo, setPhoto] = useState<HostProfileAdmin['photo']>(null);
  const [uploading, setUploading] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const saved = profile.data?.profile ?? null;

  useEffect(() => {
    if (!profile.data) return;
    form.reset(valuesOf(profile.data.profile));
    setPhoto(profile.data.profile.photo);
    setHidden(new Set(profile.data.profile.services.filter(s => s.hidden).map(s => s.id)));
    // Refill only when another host's profile arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.data]);

  const save = useMutation({
    mutationFn: (values: Values) =>
      bookingApi.saveHostProfile({
        ...(hostId ? {hostId} : {}),
        ...values,
        slug: values.slug.trim().toLowerCase(),
        headline: values.headline.trim(),
        bio: values.bio.trim(),
        website: values.website.trim() || null,
        accent: Number(values.accent) || null,
        photoFileId: photo?.fileId ?? null,
        hiddenServices: [...hidden],
      }),
    onSuccess: data => {
      queryClient.setQueryData(hostProfileQuery(hostId).queryKey, data);
      toast.success(data.profile.pageOn ? 'Your page is saved.' : 'Saved. Your page is off.');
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

  const canUpload = Boolean(readOnly || abilities?.manageAppointments || abilities?.manageOwnAppointments);
  const preview: PreviewPage = {
    ...form.values,
    accent: Number(form.values.accent) || null,
    name: saved?.name ?? '',
    website: isHttps(form.values.website.trim()) ? form.values.website.trim() : null,
    photoUrl: photo?.url ?? null,
    services: (saved?.services ?? []).map(s => ({...s, hidden: hidden.has(s.id)})),
  };

  return (
    <div className="app-page app-page-medium screen-profile">
      <PageHeader
        title="Your page"
        description="One public page with every appointment you list. Share it, or a single appointment's own link."
        actions={
          saved?.slug && saved.pageOn ? (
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

      {profile.error ? (
        <ErrorNote error={profile.error} title="The page could not load" />
      ) : profile.isPending || !saved ? (
        <Card>
          <LoadingBlock rows={6} />
        </Card>
      ) : (
        <div className="profile-layout">
          <form className="profile-settings" onSubmit={readOnly || uploading ? event => event.preventDefault() : form.submit(values => save.mutate(values))} noValidate>
            <ReadOnlyFields readOnly={readOnly}>
              <Card title="Page" description="Where your page lives, and who can find it.">
                <div className="form-stack">
                  {!saved.slug && (
                    <Notice tone="info" title="No page yet">
                      {readOnly ? 'This host has no public page yet.' : 'Choose its address and save: your page goes up at once.'}
                    </Notice>
                  )}
                  <Checkbox
                    label="Page is on"
                    description="Off: the page can’t be opened and nothing links to it. Its address and settings are kept, and each service’s own link still books."
                    checked={form.values.pageOn}
                    onChange={checked => form.set('pageOn', checked)}
                  />
                  <Field id="f-slug" label="Address" error={form.error('slug')} info={`/u/${slugPreview}/ · Changing it breaks links to the old address.`}>
                    <input {...form.field('slug')} autoComplete="off" spellCheck={false} placeholder="maria-lopez" />
                  </Field>
                  <Checkbox
                    label="Let search engines show it"
                    description="Off: only people with the link find it."
                    checked={form.values.inSearch}
                    onChange={checked => form.set('inSearch', checked)}
                  />
                </div>
              </Card>

              <Card title="About" description="What clients read at the top.">
                <div className="form-stack">
                  {canUpload && <BannerPicker photo value={photo} onChange={setPhoto} onBusy={setUploading} error={form.error('photoFileId' as keyof Values)} readOnly={readOnly} />}
                  <Field id="f-headline" label="Headline" optional error={form.error('headline')} info={`What you do, in one line, at most ${L.headline} characters.`}>
                    <input {...form.field('headline')} autoComplete="off" placeholder="Yoga teacher in Leeds" />
                  </Field>
                  <Field id="f-bio" label="Bio" optional error={form.error('bio')} info={`A few lines about you, at most ${L.bio} characters.`}>
                    <textarea {...form.field('bio')} rows={4} />
                  </Field>
                  <Field id="f-website" label="Website" optional error={form.error('website')}>
                    <input {...form.field('website')} type="url" inputMode="url" autoComplete="off" placeholder="https://example.com" />
                  </Field>
                  <Field id="f-timezone" label="Time zone" error={form.error('timezone')} info="Where you are. Clients always see times in their own zone.">
                    <Select {...form.field('timezone')} options={zones} />
                  </Field>
                </div>
              </Card>

              <Card title="Services" description="Tick what the page lists. A new Live, Public service is added by itself.">
                {saved.services.length === 0 ? (
                  <EmptyState icon="calendar" title="No services to list">
                    Services that are Live and Public show here.
                  </EmptyState>
                ) : (
                  <div className="profile-services">
                    {saved.services.map(s => (
                      <Checkbox
                        key={s.id}
                        label={s.title}
                        description={`${durationsText(s.durationOptions)} · ${s.free ? 'Free' : 'Paid'}`}
                        checked={!hidden.has(s.id)}
                        onChange={checked => setHidden(now => new Set(checked ? [...now].filter(id => id !== s.id) : [...now, s.id]))}
                      />
                    ))}
                    <p className="field-hint">To change the order, set “Place on the host’s page” in each service.</p>
                  </div>
                )}
              </Card>

              <Card title="Look" description="Colours and borders of this page only. Light or dark is in Booking settings, for all booking pages.">
                <div className="form-stack">
                  <RadioCards
                    legend="Main colour"
                    name="page-accent"
                    columns={3}
                    value={form.values.accent}
                    onChange={value => form.set('accent', value)}
                    options={[
                      {value: '0', title: 'As booking pages'},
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
                  <RadioCards
                    legend="Services as"
                    name="page-layout"
                    value={form.values.layout}
                    onChange={value => form.set('layout', value)}
                    options={[
                      {value: 'LIST', title: 'List', description: 'One under the other.'},
                      {value: 'GRID', title: 'Cards', description: 'Side by side where there is room.'},
                    ]}
                  />
                  <RadioCards
                    legend="Border"
                    name="page-border"
                    value={form.values.border}
                    onChange={value => form.set('border', value)}
                    options={[
                      {value: 'EDGE', title: 'Coloured edge', description: 'Each service’s colour on one side.'},
                      {value: 'THIN', title: 'Thin', description: 'A light line all around.'},
                      {value: 'BOLD', title: 'Bold', description: 'A thick line in the main colour.'},
                      {value: 'NONE', title: 'None', description: 'A soft background instead.'},
                    ]}
                  />
                  <RadioCards
                    legend="Corners"
                    name="page-corners"
                    columns={3}
                    value={form.values.corners}
                    onChange={value => form.set('corners', value)}
                    options={[
                      {value: 'SQUARE', title: 'Square'},
                      {value: 'SOFT', title: 'Soft'},
                      {value: 'ROUND', title: 'Round'},
                    ]}
                  />
                  <Checkbox label="Show descriptions" checked={form.values.showDetails} onChange={checked => form.set('showDetails', checked)} />
                  <Checkbox label="Show “Free” or “Paid”" checked={form.values.showPrice} onChange={checked => form.set('showPrice', checked)} />
                </div>
              </Card>
            </ReadOnlyFields>
            {fieldError && <ErrorNote error={save.error} title="Not saved" />}
            {!readOnly && (
              <div className="form-actions">
                <Button type="submit" pending={save.isPending} pendingLabel="Saving…" disabled={uploading}>
                  {saved.slug ? 'Save page' : 'Create page'}
                </Button>
              </div>
            )}
          </form>

          <Card className="profile-preview" title="Preview" description={form.values.pageOn ? 'As clients will see it, once saved.' : 'Your page is off: clients can’t open it.'}>
            <HostPagePreview page={preview} />
          </Card>
        </div>
      )}
    </div>
  );
}
