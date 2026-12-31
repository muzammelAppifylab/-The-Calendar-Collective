import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link, useBlocker} from '@tanstack/react-router';
import {useEffect, useMemo, useState} from 'react';

import {BOOKING_LIMITS as L, durationsText, type HostPageLook, type HostProfileAdmin, RESERVED_HOST_SLUGS, SLUG_RE} from '../../lib/booking';
import {ApiError} from '../api';
import {BannerPicker} from '../banner-picker';
import {bookingApi} from '../booking-api';
import {copyText, TAG_NAMES, TAGS} from '../booking-shared';
import {HostPagePreview, type PreviewPage} from '../host-page-preview';
import {bookingSettingsQuery, hostProfileQuery, hostsQuery} from '../queries';
import {useMe} from '../shared';
import {Button, Card, Checkbox, EmptyState, ErrorNote, Field, FilterSelect, LoadingBlock, Notice, PageHeader, RadioCards, ReadOnlyBadge, ReadOnlyFields, rules, Switch, Toolbar, useConfirm, useForm, useToast} from '../ui';

/**
 * `/dashboard/profile` (holders of `manageHostProfiles`, or `manageOwnHostProfile` for their own): the
 * host's public page, `/u/<slug>/`: whether it is up, its address, who they are, which services it lists and how it looks
 * (`GET/PUT /site-api/hosts/manage`), beside the page as it will look.
 * It lists their LIVE, Public appointments in the order set on each one ("Place on the host’s page"); an
 * Unlisted one is left out, its own link still books. A host with no page yet gets an address made from
 * their name to start from. Someone who manages every page and the users (`manageHostProfiles` +
 * `manageUsers`) can pick any host; the server checks both again. A viewer with only `seeSetup` (the
 * store demo) sees any host's page, read-only.
 */

const EMPTY = {
  slug: '', headline: '', bio: '', website: '',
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
    (value: string) => (!value.trim() || SLUG_RE.test(value.trim().toLowerCase()) ? null : SLUG_MESSAGE),
    (value: string) => (RESERVED_HOST_SLUGS.has(value.trim().toLowerCase()) ? 'That address is reserved. Choose another.' : null),
  ],
  headline: [rules.maxLength(L.headline, `A headline needs at most ${L.headline} characters.`)],
  bio: [rules.maxLength(L.bio, `A bio needs at most ${L.bio} characters.`)],
  website: [(value: string) => (!value.trim() || isHttps(value.trim()) ? null : 'Enter a link that starts with https://, or leave it empty.')],
};

const valuesOf = (p: HostProfileAdmin): Values => ({
  slug: p.slug ?? p.suggestedSlug,
  bio: p.bio,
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

/** Everything the form holds, to tell whether something changed. */
const stateOf = (values: Values, photo: HostProfileAdmin['photo'], hidden: ReadonlySet<number>) => JSON.stringify([values, photo?.fileId ?? null, [...hidden].sort((a, b) => a - b)]);

const FORM = 'profile-form';

const pageUrl = (slug: string) => `${window.location.origin}/u/${encodeURIComponent(slug)}/`;

export function Profile() {
  const me = useMe();
  const abilities = me.data?.abilities;
  const viewerId = me.data?.viewer.id ?? null;
  const readOnly = Boolean(abilities && !abilities.manageHostProfiles && !abilities.manageOwnHostProfile);
  const canPickHost = Boolean((abilities?.manageHostProfiles || readOnly) && abilities?.manageUsers);
  const queryClient = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  // The host whose page is shown: null = the viewer.
  const [hostId, setHostId] = useState<number | null>(null);
  const hosts = useQuery({...hostsQuery, enabled: canPickHost});
  const profile = useQuery(hostProfileQuery(hostId));
  const settings = useQuery(bookingSettingsQuery);
  const form = useForm<Values>(EMPTY, RULES);
  const [photo, setPhoto] = useState<HostProfileAdmin['photo']>(null);
  const [uploading, setUploading] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  // What the form was last filled with, and whose page that was.
  const [filled, setFilled] = useState<{hostId: number; state: string} | null>(null);
  const saved = profile.data?.profile ?? null;
  const dirty = !readOnly && filled !== null && stateOf(form.values, photo, hidden) !== filled.state;

  const fill = (p: HostProfileAdmin) => {
    const values = valuesOf(p);
    const off = new Set(p.services.filter(s => s.hidden).map(s => s.id));
    form.reset(values);
    setPhoto(p.photo);
    setHidden(off);
    setFilled({hostId: p.hostId, state: stateOf(values, p.photo, off)});
  };

  useEffect(() => {
    const p = profile.data?.profile;
    // Read again in the background: what is being typed stays.
    if (!p || (dirty && filled?.hostId === p.hostId)) return;
    fill(p);
    // Only when a profile arrives.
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
      fill(data.profile);
      queryClient.setQueryData(hostProfileQuery(hostId).queryKey, data);
      toast.success(data.profile.pageOn ? 'Page saved.' : 'Saved. The page is off.');
    },
    onError: error => {
      if (!(error instanceof ApiError)) return;
      form.setServerErrors(error.fields);
      // The field can be far from the button.
      window.setTimeout(() => document.getElementById(FORM)?.querySelector<HTMLElement>('[aria-invalid="true"], .editor-error')?.focus());
    },
  });

  const mayDiscard = () => confirm({title: 'Leave without saving?', body: 'The changes to this page will be lost.', confirmLabel: 'Discard changes', cancelLabel: 'Keep editing'});
  useBlocker({shouldBlockFn: async () => !(await mayDiscard()), enableBeforeUnload: dirty, disabled: !dirty});
  const chooseHost = async (id: number | null) => {
    if (dirty && !(await mayDiscard())) return;
    save.reset();
    setFilled(null);
    setHostId(id);
  };

  const hostOptions = useMemo(() => {
    const list = (hosts.data?.users ?? []).filter(u => u.id !== viewerId).map(u => ({value: String(u.id), label: u.name || 'No name'}));
    return [{value: '', label: 'You'}, ...list];
  }, [hosts.data, viewerId]);

  const copy = async (slug: string) => {
    if (await copyText(pageUrl(slug))) toast.success('Page link copied.');
    else toast.danger('Copy did not work. Open the page and copy its address.');
  };
  const canSave = dirty || !saved?.slug;
  const fieldError = save.error && !(save.error instanceof ApiError && Object.keys(save.error.fields).length);
  const slug = form.values.slug.trim().toLowerCase();
  const slugHint = `${window.location.host}/u/${slug || 'your-name'}/${saved?.slug && slug !== saved.slug ? ' Once saved, links to the old address stop working.' : ''}`;

  const canUpload = Boolean(readOnly || abilities?.manageAppointments || abilities?.manageOwnAppointments);
  const preview: PreviewPage = {
    ...form.values,
    // None of its own: the booking pages' colour, as the page itself does.
    accent: Number(form.values.accent) || (settings.data?.settings.bookingAccent ?? null),
    name: saved?.name ?? '',
    website: isHttps(form.values.website.trim()) ? form.values.website.trim() : null,
    photoUrl: photo?.url ?? null,
    services: (saved?.services ?? []).map(s => ({...s, hidden: hidden.has(s.id)})),
  };

  return (
    <div className="app-page screen-profile">
      <PageHeader
        title={hostId && saved ? `${saved.name || 'No name'}’s page` : 'Your page'}
        description="One public page with every appointment on it, to share as one link."
        actions={
          saved?.slug && saved.pageOn && saved.canHost ? (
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

      {hosts.error && <ErrorNote error={hosts.error} title="The other hosts could not load" />}
      {hostOptions.length > 1 && (
        <Toolbar label="Whose page">
          <FilterSelect
            label="Host"
            icon="user"
            value={hostId ? String(hostId) : ''}
            onChange={value => void chooseHost(Number(value) || null)}
            options={hostOptions.map(o => ({...o, disabled: save.isPending || uploading}))}
          />
        </Toolbar>
      )}

      {profile.isLoadingError ? (
        <ErrorNote error={profile.error} title="The page could not load" />
      ) : profile.isPending || !saved ? (
        <Card>
          <LoadingBlock rows={6} />
        </Card>
      ) : (
        <div className="profile-layout">
          <form key={saved.hostId} id={FORM} className="profile-settings" onSubmit={readOnly || uploading || save.isPending || !canSave ? event => event.preventDefault() : form.submit(values => save.mutate(values))} noValidate>
            <ReadOnlyFields readOnly={readOnly}>
              <Card title="Page" description="Its address, and who can find it.">
                <div className="form-stack">
                  {!saved.canHost && (
                    <Notice tone="warning" title="Nobody can open this page">
                      {hostId ? 'This person has' : 'You have'} no role that lets {hostId ? 'them' : 'you'} host, so clients can’t book {hostId ? 'them' : 'you'}. An admin can give {hostId ? 'them' : 'you'} the Host role in Users.
                    </Notice>
                  )}
                  {!saved.slug && (
                    <Notice tone="info" title="No page yet">
                      {readOnly ? 'This host has no public page yet.' : 'Check the address, then press “Create page”: it goes up at once.'}
                    </Notice>
                  )}
                  {saved.slug && (
                    <Switch
                      label="Page is on"
                      description="Off: nobody can open it. Each appointment’s own link still works."
                      checked={form.values.pageOn}
                      onChange={checked => form.set('pageOn', checked)}
                    />
                  )}
                  <Field id="f-slug" label="Address" error={form.error('slug')} hint={slugHint}>
                    <input {...form.field('slug')} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="maria-lopez" />
                  </Field>
                  <Switch
                    label="Show in search engines"
                    description="Off: only people with the link find it."
                    checked={form.values.inSearch}
                    onChange={checked => form.set('inSearch', checked)}
                  />
                </div>
              </Card>

              <Card title="Appointments" description="Tick what the page shows. New ones that are Live and Public are added by themselves.">
                {saved.services.length === 0 ? (
                  <EmptyState icon="calendar" title="No appointments to show">
                    {canUpload ? <>The ones that are Live and Public in <Link to="/appointments">Appointments</Link> show here.</> : 'The ones that are Live and Public show here.'}
                  </EmptyState>
                ) : (
                  <div className="profile-services">
                    {saved.services.map(s => (
                      <Checkbox
                        key={s.id}
                        label={s.title}
                        description={[durationsText(s.durationOptions), s.free ? 'Free' : 'Paid', s.membersOnly && 'Members only', s.paused && 'Paused'].filter(Boolean).join(' · ')}
                        checked={!hidden.has(s.id)}
                        onChange={checked => setHidden(now => new Set(checked ? [...now].filter(id => id !== s.id) : [...now, s.id]))}
                      />
                    ))}
                    {saved.services.length > 1 && canUpload && (
                      <p className="field-hint">
                        To change the order, open each one in <Link to="/appointments">Appointments</Link> and set “Place on the host’s page”.
                      </p>
                    )}
                  </div>
                )}
              </Card>

              <Card title="About" description="What clients read at the top.">
                <div className="form-stack">
                  {canUpload && <BannerPicker photo value={photo} onChange={setPhoto} onBusy={setUploading} error={form.error('photoFileId' as keyof Values)} readOnly={readOnly} />}
                  <Field id="f-headline" label="Headline" optional error={form.error('headline')} hint={`One line, at most ${L.headline} characters.`}>
                    <input {...form.field('headline')} autoComplete="off" placeholder="Yoga teacher in Leeds" />
                  </Field>
                  <Field id="f-bio" label="Bio" optional error={form.error('bio')} hint={`A few lines, at most ${L.bio} characters.`}>
                    <textarea {...form.field('bio')} rows={4} />
                  </Field>
                  <Field id="f-website" label="Website" optional error={form.error('website')}>
                    <input {...form.field('website')} type="url" inputMode="url" autoComplete="off" placeholder="https://example.com" />
                  </Field>
                </div>
              </Card>

              <Card title="Look" description="Of this page only. Light or dark is in Booking settings, for every booking page.">
                <div className="form-stack">
                  <RadioCards
                    legend="Main colour"
                    name="page-accent"
                    columns={3}
                    value={form.values.accent}
                    onChange={value => form.set('accent', value)}
                    options={[
                      {value: '0', title: 'Same as booking pages'},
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
                    legend="Appointments as"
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
                      {value: 'EDGE', title: 'Coloured', description: 'A line in each appointment’s own colour.'},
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
                  <Switch label="Show descriptions" checked={form.values.showDetails} onChange={checked => form.set('showDetails', checked)} />
                  <Switch label="Show “Free” or “Paid”" checked={form.values.showPrice} onChange={checked => form.set('showPrice', checked)} />
                </div>
              </Card>
            </ReadOnlyFields>
          </form>

          {/* Beside the fields and always in view, the preview holds the form's button; on a phone it comes last. */}
          <Card
            className="profile-preview"
            title="Preview"
            description={!form.values.pageOn ? 'The page is off: nobody can open it.' : canSave ? 'As clients will see it, once saved.' : 'As clients see it.'}
            footer={
              readOnly ? undefined : (
                <>
                  {dirty && <span className="profile-unsaved">Unsaved changes</span>}
                  <Button type="submit" form={FORM} pending={save.isPending} pendingLabel="Saving…" disabled={uploading || !canSave}>
                    {saved.slug ? 'Save' : 'Create page'}
                  </Button>
                </>
              )
            }>
            <HostPagePreview page={preview} />
            {fieldError && <ErrorNote error={save.error} title="Not saved" />}
          </Card>
        </div>
      )}
    </div>
  );
}
