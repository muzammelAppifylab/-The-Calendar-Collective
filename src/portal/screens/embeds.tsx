import {useInfiniteQuery} from '@tanstack/react-query';
import {Link, useNavigate, useSearch} from '@tanstack/react-router';
import {useEffect, useState} from 'react';

import type {AppointmentSummary} from '../../lib/booking';
import {copyText, TAG_NAMES, TAGS, type TagN, tagClass, TypeTile} from '../booking-shared';
import {appointmentsQuery, MAGIC_SLOT_FILTER} from '../queries';
import {
  Button,
  buttonClass,
  Card,
  EmptyState,
  ErrorNote,
  Field,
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

/** The pill's words: what `/embed/<slug>/?text=` and `/embed.js` accept. */
export const BUTTON_TEXT_MAX = 40;
export const DEFAULT_BUTTON_TEXT = 'Book a time';

/** Why the button text can't be used, or null when it can. */
export function buttonTextError(text: string): string | null {
  const t = text.trim();
  if (!t) return 'Write the words on the button, for example “Book a time”.';
  if (t.length > BUTTON_TEXT_MAX) return `Keep it to ${BUTTON_TEXT_MAX} characters or fewer.`;
  return null;
}

/**
 * The public embed page (`src/pages/embed/[slug].astro`):
 * `/embed/<slug>/?mode=inline|pill&accent=1..6&theme=auto|light|dark&text=`.
 * No `accent` = the site's own accent. Only these presets, never a free colour.
 */
export function embedPath(slug: string, accent: Accent, theme: Theme, pill?: {text: string}) {
  const params = new URLSearchParams();
  if (pill) params.set('mode', 'pill');
  if (accent !== 'default') params.set('accent', accent);
  params.set('theme', theme);
  if (pill && pill.text.trim() !== DEFAULT_BUTTON_TEXT) params.set('text', pill.text.trim());
  return `/embed/${encodeURIComponent(slug)}/?${params.toString()}`;
}

const attr = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * The HTML a host pastes into their own site (inline styles there are theirs, not ours).
 * Inline: an iframe of the embed page. Floating: `/embed.js`, which draws the pill on THEIR
 * page and opens the embed page in an overlay only when clicked (a fixed, mostly empty
 * iframe would block clicks on their page).
 */
export function embedSnippet(a: {slug: string; title: string}, mode: Mode, accent: Accent, theme: Theme, text: string) {
  const origin = window.location.origin;
  if (mode === 'inline') {
    const src = attr(origin + embedPath(a.slug, accent, theme));
    return `<iframe src="${src}"\n  title="${attr(`Book: ${a.title}`)}" loading="lazy" allow="payment"\n  style="width:100%;max-width:760px;height:640px;border:0;"></iframe>`;
  }
  const data = [`data-slug="${attr(a.slug)}"`, `data-text="${attr(text.trim())}"`];
  if (accent !== 'default') data.push(`data-accent="${accent}"`);
  data.push(`data-theme="${theme}"`);
  return `<script src="${attr(origin)}/embed.js"\n  ${data.join(' ')} async></script>`;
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
  const [text, setText] = useState(DEFAULT_BUTTON_TEXT);
  const [copied, setCopied] = useState(false);
  const textError = mode === 'pill' ? buttonTextError(text) : null;
  // The preview reloads its frame on change: wait for typing to pause.
  const [previewText, setPreviewText] = useState(text);
  useEffect(() => {
    const timer = window.setTimeout(() => setPreviewText(text), 400);
    return () => window.clearTimeout(timer);
  }, [text]);

  const selected: AppointmentSummary | undefined = items.find(a => a.id === search.id) ?? items.find(a => a.status === 'LIVE') ?? items[0];
  const snippet = selected && !textError ? embedSnippet(selected, mode, accent, theme, text) : '';
  const previewSrc = selected
    ? embedPath(selected.slug, accent, theme, mode === 'pill' ? {text: buttonTextError(previewText) ? DEFAULT_BUTTON_TEXT : previewText} : undefined)
    : '';

  const copy = async () => {
    if (!snippet) return;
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
                  {value: 'pill', title: 'Floating button', description: 'A button in the corner opens it.'},
                ]}
              />
              {mode === 'pill' && (
                <Field id="embed-text" label="Button text" hint={`What the floating button says. Up to ${BUTTON_TEXT_MAX} characters.`} error={textError ?? undefined}>
                  <input
                    id="embed-text"
                    type="text"
                    value={text}
                    maxLength={BUTTON_TEXT_MAX}
                    placeholder={DEFAULT_BUTTON_TEXT}
                    autoComplete="off"
                    aria-invalid={textError ? true : undefined}
                    aria-describedby={textError ? 'embed-text-error' : 'embed-text-hint'}
                    onChange={event => setText(event.target.value)}
                  />
                </Field>
              )}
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
                <Button size="sm" variant={copied ? 'secondary' : 'primary'} icon={copied ? 'check' : 'copy'} disabled={!snippet} onClick={() => void copy()}>
                  {copied ? 'Copied' : 'Copy code'}
                </Button>
              </div>
              <pre className="ms-snippet" aria-label="Embed code">
                <code>{snippet || 'Fix the button text to get the code.'}</code>
              </pre>
            </div>
          </Card>

          <Card
            title="Preview"
            description={
              mode === 'pill'
                ? 'The real thing, with your choices: click the button to open the calendar, pick a time and Book.'
                : 'The real thing, with your choices: pick a day and a time, then Book.'
            }>
            <div className={`embed-preview${mode === 'pill' ? ' is-pill' : ''}`}>
              <iframe key={previewSrc} className="embed-preview-frame" src={previewSrc} title={`Preview: ${selected.title}`} />
            </div>
            <div className="embed-preview-actions">
              <div className="embed-preview-meta">
                <TypeTile appointment={selected} small />
                <span className={tagClass(selected)}>{selected.title}</span>
                <StatusBadge tone={selected.status === 'LIVE' ? 'success' : 'neutral'}>{selected.status === 'LIVE' ? 'Live' : 'Draft'}</StatusBadge>
              </div>
              <a className={buttonClass({variant: 'ghost', size: 'sm'})} href={previewSrc} target="_blank" rel="noopener noreferrer">
                <Icon name="external" size={16} />
                Open in a new tab
              </a>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
