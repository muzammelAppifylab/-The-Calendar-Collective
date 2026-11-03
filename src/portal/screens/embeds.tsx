import {useInfiniteQuery} from '@tanstack/react-query';
import {Link, useNavigate, useSearch} from '@tanstack/react-router';
import {useState} from 'react';

import type {AppointmentSummary} from '../../lib/booking';
import {capacityLabel, copyText, formatDuration, TAG_NAMES, TAGS, type TagN, tagClass, TypeTile} from '../booking-shared';
import {appointmentsQuery, MAGIC_SLOT_FILTER} from '../queries';
import {
  Avatar,
  Button,
  buttonClass,
  Card,
  EmptyState,
  ErrorNote,
  Icon,
  LoadingBlock,
  LoadMore,
  Notice,
  PageHeader,
  RadioCards,
  SegmentedControl,
  Select,
  StatusBadge,
  useToast,
} from '../ui';

type Mode = 'inline' | 'pill';
type Theme = 'auto' | 'light' | 'dark';
type Accent = 'default' | `${TagN}`;

/**
 * The contract with the public embed page (`src/pages/embed/[slug].astro`, built by the
 * public-ui agent): `/embed/<slug>/?mode=inline|pill&accent=1..6&theme=auto|light|dark`.
 * No `accent` = the site's own accent. Only these presets, never a free colour.
 */
export function embedUrl(slug: string, mode: Mode, accent: Accent, theme: Theme) {
  const params = new URLSearchParams({mode});
  if (accent !== 'default') params.set('accent', accent);
  params.set('theme', theme);
  return `${window.location.origin}/embed/${encodeURIComponent(slug)}/?${params.toString()}`;
}

const attr = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** The HTML a host pastes into their own site (inline styles there are theirs, not ours). */
export function embedSnippet(a: {slug: string; title: string}, mode: Mode, accent: Accent, theme: Theme) {
  const src = attr(embedUrl(a.slug, mode, accent, theme));
  const title = attr(`Book: ${a.title}`);
  return mode === 'inline'
    ? `<iframe src="${src}"\n  title="${title}" loading="lazy" allow="payment"\n  style="width:100%;max-width:760px;height:640px;border:0;"></iframe>`
    : `<iframe src="${src}"\n  title="${title}" allow="payment"\n  style="position:fixed;right:0;bottom:0;width:min(440px,100vw);height:min(760px,100vh);border:0;background:transparent;z-index:2147483000;"></iframe>`;
}

/**
 * `/dashboard/embeds` (holders of `manageMagicSlots`): the copy-paste code that
 * puts a Magic Slot on another website, inline or as a floating "Book a time" pill.
 */
export function Embeds() {
  const toast = useToast();
  const search = useSearch({from: '/embeds'});
  const navigate = useNavigate();
  const list = useInfiniteQuery(appointmentsQuery(MAGIC_SLOT_FILTER));
  const items = list.data?.pages.flatMap(page => page.items) ?? [];

  const [mode, setMode] = useState<Mode>('inline');
  const [accent, setAccent] = useState<Accent>('default');
  const [theme, setTheme] = useState<Theme>('auto');
  const [copied, setCopied] = useState(false);

  const selected: AppointmentSummary | undefined = items.find(a => a.id === search.id) ?? items.find(a => a.status === 'LIVE') ?? items[0];
  const snippet = selected ? embedSnippet(selected, mode, accent, theme) : '';
  const accentClass = accent === 'default' ? '' : `ms-accent-tag-${accent}`;

  const copy = async () => {
    if (await copyText(snippet)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      toast.success('Snippet copied.');
    } else toast.danger('Copy did not work. Select the code and copy it.');
  };

  const head = (
    <PageHeader
      title="Magic Slot embeds"
      description="Put a Magic Slot on any website: paste the code where the booking should appear."
      actions={
        <Link className={buttonClass({variant: 'secondary'})} to="/appointments">
          <Icon name="calendar" size={18} />
          Appointments
        </Link>
      }
    />
  );

  if (list.error && !items.length)
    return (
      <div className="app-page screen-embeds">
        {head}
        <ErrorNote error={list.error} />
      </div>
    );
  if (list.isPending)
    return (
      <div className="app-page screen-embeds">
        {head}
        <Card>
          <LoadingBlock rows={4} />
        </Card>
      </div>
    );
  if (!selected)
    return (
      <div className="app-page screen-embeds">
        {head}
        <Card>
          <EmptyState
            icon="sparkles"
            title="No Magic Slots yet"
            action={
              <Link className={buttonClass({variant: 'secondary'})} to="/appointments">
                <Icon name="plus" size={18} />
                Create one in Appointments
              </Link>
            }>
            Create an appointment and choose “Magic Slot” as its type; its embed code shows here.
          </EmptyState>
        </Card>
      </div>
    );

  return (
    <div className="app-page screen-embeds">
      {head}

      <div className="embed-layout">
        <Card title="Settings" description="Pick the Magic Slot and how it shows on your site." className="embed-settings">
          <div className="embed-options">
            <div className="embed-group">
              <div className="field">
                <label htmlFor="embed-appointment">Magic Slot</label>
                <Select
                  id="embed-appointment"
                  value={String(selected.id)}
                  onChange={event => void navigate({to: '/embeds', search: {id: Number(event.target.value)}, replace: true})}
                  options={items.map(a => ({value: String(a.id), label: a.status === 'LIVE' ? a.title : `${a.title} (draft)`}))}
                />
              </div>
              <LoadMore query={list} />
              {selected.status !== 'LIVE' && (
                <Notice tone="warning" title="This Magic Slot is a draft">
                  The embed shows “not available” until it goes live in Appointments.
                </Notice>
              )}
            </div>
            <div className="embed-group">
              <RadioCards
                legend="Style"
                name="embed-mode"
                value={mode}
                onChange={setMode}
                options={[
                  {value: 'inline', title: 'Inline', description: 'The calendar sits in the page, where you paste it.'},
                  {value: 'pill', title: 'Floating button', description: 'A “Book a time” pill in the corner opens it.'},
                ]}
              />
            </div>
            <div className="embed-group embed-accents">
              <RadioCards
                legend="Accent colour"
                name="embed-accent"
                value={accent}
                onChange={setAccent}
                columns={2}
                options={[
                  {value: 'default', title: <span className="swatch-option"><i className="type-dot" aria-hidden="true" /> Site accent</span>},
                  ...TAGS.map(n => ({
                    value: `${n}` as Accent,
                    title: (
                      <span className={`swatch-option tag-${n}`}>
                        <i className="type-dot" aria-hidden="true" /> {TAG_NAMES[n]}
                      </span>
                    ),
                  })),
                ]}
              />
            </div>
            <div className="field embed-group">
              <span className="field-label" id="embed-theme-label">
                Light or dark
              </span>
              <SegmentedControl
                label="Light or dark"
                value={theme}
                onChange={setTheme}
                options={[
                  {value: 'auto', label: 'Same as the visitor'},
                  {value: 'light', label: 'Light'},
                  {value: 'dark', label: 'Dark'},
                ]}
              />
            </div>
          </div>
        </Card>

        <div className="form-stack embed-output">
          <Card title="Embed code" description="Paste it into your website's HTML, where the booking should appear.">
            <div className="code-field">
              <div className="code-field-bar">
                <span className="code-field-label">
                  <Icon name="code" size={16} />
                  HTML · {mode === 'inline' ? 'Inline' : 'Floating button'}
                </span>
                <Button size="sm" variant={copied ? 'secondary' : 'primary'} icon={copied ? 'check' : 'copy'} onClick={() => void copy()}>
                  {copied ? 'Copied' : 'Copy code'}
                </Button>
              </div>
              <pre className="ms-snippet" aria-label="Embed code">
                <code>{snippet}</code>
              </pre>
            </div>
          </Card>

          <Card title="Preview" description="How it looks, in this dashboard's theme. The real one follows your choice above.">
            <div className={`embed-preview ${mode === 'pill' ? 'is-pill' : ''}`} aria-hidden="true">
              {mode === 'inline' ? (
                <div className={`ms-embed ${accentClass}`}>
                  <div className="ms-embed-head">
                    <Avatar name={selected.host?.name ?? selected.title} size="sm" />
                    <div>
                      <p className="ms-embed-title">{selected.title}</p>
                      <p className="ms-embed-meta">
                        {formatDuration(selected.durationMin)} · {capacityLabel(selected.capacity)}
                      </p>
                    </div>
                  </div>
                  <div className="embed-preview-slots">
                    {['9:00', '9:30', '10:30', '11:00'].map((time, i) => (
                      <span key={time} className={`embed-preview-slot${i === 1 ? ' is-selected' : ''}`}>
                        {time}
                      </span>
                    ))}
                  </div>
                  <p className="ms-embed-foot">Booked with The Calendar Collective</p>
                </div>
              ) : (
                <span className={`ms-pill ${accentClass}`}>
                  <Icon name="calendar" size={18} />
                  Book a time
                </span>
              )}
            </div>
            <div className="embed-preview-meta">
              <TypeTile appointment={selected} small />
              <span className={tagClass(selected)}>{selected.title}</span>
              <StatusBadge tone={selected.status === 'LIVE' ? 'success' : 'neutral'}>{selected.status === 'LIVE' ? 'Live' : 'Draft'}</StatusBadge>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
