import {useQuery} from '@tanstack/react-query';
import {useEffect, useState} from 'react';

import type {AppointmentSummary} from '../../lib/booking';
import {copyText, TAG_NAMES, TAGS, type TagN} from '../booking-shared';
import {bookingSettingsQuery} from '../queries';
import {Button, buttonClass, Drawer, Field, Icon, RadioCards, SegmentedControl, useToast} from '../ui';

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
export function embedSnippet(a: {slug: string; title: string}, mode: Mode, accent: Accent, theme: Theme, text: string, own: number | null = null) {
  const origin = window.location.origin;
  if (mode === 'inline') {
    const src = attr(origin + embedPath(a.slug, accent, theme));
    return `<iframe src="${src}"\n  title="${attr(`Book: ${a.title}`)}" loading="lazy" allow="payment"\n  style="width:100%;max-width:760px;height:640px;border:0;"></iframe>`;
  }
  const data = [`data-slug="${attr(a.slug)}"`, `data-text="${attr(text.trim())}"`];
  // The button is drawn on their page, before anything of ours is read: the site's own colour is written into the code.
  const shown = accent === 'default' ? own : accent;
  if (shown) data.push(`data-accent="${shown}"`);
  data.push(`data-theme="${theme}"`);
  return `<script src="${attr(origin)}/embed.js"\n  ${data.join(' ')} async></script>`;
}

/**
 * "Embed code" in a live service's ⋯ menu on Appointments: the code to paste into another website, in the page or as a
 * floating "Book a time" button, with the real thing under it. Any live service can be embedded (`/embed/<slug>/`).
 */
export function EmbedDrawer({service, onClose}: {service: AppointmentSummary | null; onClose: () => void}) {
  return (
    <Drawer
      open={service !== null}
      onClose={onClose}
      title="Embed code"
      description={service ? `Put “${service.title}” on another website: paste the code where the booking should appear.` : undefined}
      footer={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }>
      {service && <EmbedCode key={service.id} service={service} />}
    </Drawer>
  );
}

function EmbedCode({service}: {service: AppointmentSummary}) {
  const toast = useToast();
  const settings = useQuery(bookingSettingsQuery);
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

  const snippet = textError ? '' : embedSnippet(service, mode, accent, theme, text, settings.data?.settings.bookingAccent ?? null);
  const previewSrc = embedPath(service.slug, accent, theme, mode === 'pill' ? {text: buttonTextError(previewText) ? DEFAULT_BUTTON_TEXT : previewText} : undefined);

  const copy = async () => {
    if (!snippet) return;
    if (await copyText(snippet)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
      toast.success('Code copied.');
    } else toast.danger('Copy did not work. Select the code and copy it.');
  };

  return (
    <div className="form-stack screen-embeds">
      <div className="code-field">
        <div className="code-field-bar">
          <span className="code-field-label">
            <Icon name="code" size={16} />
            HTML · {mode === 'inline' ? 'In the page' : 'Floating button'}
          </span>
          <Button size="sm" variant={copied ? 'secondary' : 'primary'} icon={copied ? 'check' : 'copy'} disabled={!snippet || (mode === 'pill' && settings.isPending)} onClick={() => void copy()}>
            {copied ? 'Copied' : 'Copy code'}
          </Button>
        </div>
        <pre className="ms-snippet" aria-label="Embed code">
          <code>{snippet || 'Fix the button text to get the code.'}</code>
        </pre>
      </div>

      <div className="embed-options">
        <div className="embed-group">
          <RadioCards
            legend="Style"
            name="embed-mode"
            value={mode}
            onChange={setMode}
            options={[
              {value: 'inline', title: 'In the page', description: 'The calendar sits where you paste the code.'},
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

      <section aria-labelledby="embed-preview-title">
        <h3 id="embed-preview-title">Preview</h3>
        <p className="muted">The real thing: what you book here is a real booking.</p>
        <div className={`embed-preview${mode === 'pill' ? ' is-pill' : ''}`}>
          <iframe key={previewSrc} className="embed-preview-frame" src={previewSrc} title={`Preview: ${service.title}`} />
        </div>
        <a className={buttonClass({variant: 'ghost', size: 'sm'})} href={previewSrc} target="_blank" rel="noopener noreferrer">
          <Icon name="external" size={16} />
          Open in a new tab
        </a>
      </section>
    </div>
  );
}
