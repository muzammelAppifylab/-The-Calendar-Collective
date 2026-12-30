import {type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes, useRef, useState} from 'react';

import {languageOf} from '../../lib/i18n/languages';
import {dropLink, type Edited, enterInList, type Inline, LINK_ATTRS, linkAddress, linkAt, linkProblem, parseRich, putLink, refusedLink, toggleList, toggleMark} from '../../lib/rich-text';
import {Button, IconButton} from './button';
import {Field} from './form';
import type {IconName} from './icon';

const inline = (nodes: readonly Inline[]): ReactNode[] =>
  nodes.map((n, i) => {
    if (typeof n === 'string') return n;
    if (n.type === 'link') return <a key={i} href={n.href} {...LINK_ATTRS}>{inline(n.children)}</a>;
    return n.type === 'bold' ? <strong key={i}>{inline(n.children)}</strong> : <em key={i}>{inline(n.children)}</em>;
  });

/** A text with the little formatting of `src/lib/rich-text.ts`, as a page for clients shows it. `lang`: what it is written in, when that is known. */
export function FormattedText({text, lang}: {text: string; lang?: string}) {
  return (
    <div className="rich-text" lang={lang} dir={lang ? languageOf(lang as Parameters<typeof languageOf>[0]).dir : 'auto'}>
      {parseRich(text).map((b, i) => {
        if (b.type === 'text') return <p key={i}>{inline(b.children)}</p>;
        const items = b.items.map((item, k) => <li key={k}>{inline(item)}</li>);
        return b.ordered ? <ol key={i} start={b.start}>{items}</ol> : <ul key={i}>{items}</ul>;
      })}
    </div>
  );
}

type Tool = 'bold' | 'italic' | 'list' | 'numbers' | 'link';
const TOOLS: {tool: Tool; icon: IconName; label: string; key?: string}[] = [
  {tool: 'bold', icon: 'bold', label: 'Bold', key: 'b'},
  {tool: 'italic', icon: 'italic', label: 'Italic', key: 'i'},
  {tool: 'list', icon: 'list', label: 'List'},
  {tool: 'numbers', icon: 'list-numbered', label: 'Numbered list'},
  {tool: 'link', icon: 'link', label: 'Link', key: 'k'},
];

/**
 * A textarea with Bold, Italic, List, Numbered list and Link above it, and what clients will see under it. Spread
 * `form.field(name)` into it as into a `<textarea>`. Its value stays plain text (`src/lib/rich-text.ts`). The buttons are one
 * stop for the Tab key, the arrow keys go between them; Ctrl or ⌘ with B, I and K work while typing, and
 * Enter goes on with a list.
 */
export function FormattedTextarea({ref, ...props}: TextareaHTMLAttributes<HTMLTextAreaElement> & {id: string; value: string; onChange: (event: {target: {value: string}}) => void; ref?: (node: HTMLElement | null) => void}) {
  const {id, value, onChange, disabled} = props;
  const area = useRef<HTMLTextAreaElement | null>(null);
  const [current, setCurrent] = useState(0);
  /** What was selected when Link was pressed, while its address is asked for. `was`: it is in a link already. */
  const [linking, setLinking] = useState<{start: number; end: number; was: boolean} | null>(null);
  const [address, setAddress] = useState('');
  const [wrong, setWrong] = useState(false);
  const refused = refusedLink(value);

  /** Puts the edit in the box as if it was typed, so Undo takes it back. */
  const apply = (next: Edited) => {
    const node = area.current;
    if (!node) return;
    const now = node.value;
    let from = 0;
    while (from < now.length && from < next.text.length && now[from] === next.text[from]) from++;
    let same = 0;
    while (same < now.length - from && same < next.text.length - from && now[now.length - 1 - same] === next.text[next.text.length - 1 - same]) same++;
    const put = next.text.slice(from, next.text.length - same);
    node.focus();
    node.setSelectionRange(from, now.length - same);
    if (now !== next.text && !document.execCommand(put ? 'insertText' : 'delete', false, put)) onChange({target: {value: next.text}});
    // After the new value is drawn: a browser without execCommand puts the cursor at the end then.
    requestAnimationFrame(() => node.setSelectionRange(next.start, next.end));
  };

  const use = (tool: Tool) => {
    const node = area.current;
    if (!node || node.disabled || node.readOnly) return;
    const now = {text: node.value, start: node.selectionStart, end: node.selectionEnd};
    if (tool === 'link') {
      const link = linkAt(now);
      setAddress(link?.address.replace(/^mailto:/i, '') ?? '');
      setWrong(false);
      setLinking(linking ? null : {start: now.start, end: now.end, was: link !== null});
    } else apply(tool === 'list' || tool === 'numbers' ? toggleList(now, tool === 'numbers') : toggleMark(now, tool, `${tool} text`));
  };

  const stopLinking = () => {
    setLinking(null);
    area.current?.focus();
  };
  const addLink = () => {
    const href = linkAddress(address);
    if (!href) {
      setWrong(true);
      document.getElementById(`${id}-link`)?.focus();
      return;
    }
    setLinking(null);
    if (linking) apply(putLink({text: value, ...linking}, href));
  };

  const onToolbarKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const rtl = getComputedStyle(event.currentTarget).direction === 'rtl';
    const last = TOOLS.length - 1;
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : step ? (current + (rtl ? -step : step) + TOOLS.length) % TOOLS.length : -1;
    if (next < 0) return;
    event.preventDefault();
    setCurrent(next);
    event.currentTarget.querySelectorAll('button')[next]?.focus();
  };

  return (
    <div className="rich-field">
      <div className="rich-toolbar" role="toolbar" aria-label="Formatting" aria-controls={id} onKeyDown={onToolbarKey}>
        {TOOLS.map(({tool, icon, label, key}, i) => (
          <IconButton
            key={tool}
            icon={icon}
            label={label}
            size="sm"
            disabled={disabled}
            tabIndex={i === current ? 0 : -1}
            aria-keyshortcuts={key && `Control+${key.toUpperCase()} Meta+${key.toUpperCase()}`}
            aria-expanded={tool === 'link' ? linking !== null : undefined}
            onFocus={() => setCurrent(i)}
            onClick={() => use(tool)}
          />
        ))}
      </div>
      {linking && (
        <div className="rich-link">
          <Field id={`${id}-link`} label="Link address" error={wrong ? linkProblem(address) : undefined}>
            <input
              id={`${id}-link`}
              value={address}
              autoFocus
              inputMode="url"
              autoComplete="off"
              placeholder="https://example.com"
              aria-invalid={wrong || undefined}
              aria-describedby={wrong ? `${id}-link-error` : undefined}
              onChange={event => {
                setAddress(event.target.value);
                setWrong(false);
              }}
              onKeyDown={event => {
                if (event.key !== 'Enter' && event.key !== 'Escape') return;
                // Not the form's own Enter, nor its dialog's Escape.
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Enter') addLink();
                else stopLinking();
              }}
            />
          </Field>
          <div className="rich-link-actions">
            <Button size="sm" variant="secondary" onClick={addLink}>
              {linking.was ? 'Change link' : 'Add link'}
            </Button>
            {linking.was && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setLinking(null);
                  apply(dropLink({text: value, ...linking}));
                }}>
                Remove link
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={stopLinking}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      <textarea
        {...props}
        ref={node => {
          area.current = node;
          ref?.(node);
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && !event.nativeEvent.isComposing) {
            const node = event.currentTarget;
            const next = enterInList({text: node.value, start: node.selectionStart, end: node.selectionEnd});
            if (!next || (node.maxLength >= 0 && next.text.length > node.maxLength)) return;
            event.preventDefault();
            apply(next);
            return;
          }
          if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
          const tool = TOOLS.find(t => t.key === event.key.toLowerCase());
          if (!tool) return;
          event.preventDefault();
          use(tool.tool);
        }}
      />
      {value.trim() && (
        <div className="rich-preview" role="group" aria-label="Preview">
          <p className="rich-preview-label">Clients see</p>
          <FormattedText text={value} lang={props.lang} />
          {refused && <p className="field-error">{`The link to ${refused} doesn’t work, so clients see it as you typed it. ${linkProblem(refused)}`}</p>}
        </div>
      )}
    </div>
  );
}
