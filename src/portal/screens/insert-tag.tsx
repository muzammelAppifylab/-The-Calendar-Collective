import {useRef} from 'react';

import {Icon, Menu} from '../ui';

/**
 * "Insert": puts a `{{tag}}` where the cursor is, in the subject or the text of an email, whichever was used last (the end of
 * the text before either was). `form`: `useForm` with `subject` and `body`; spread `field(name)` into the two controls.
 */
type Part = 'subject' | 'body';

export function useInsertTag(form: {values: {subject: string; body: string}; set: (name: Part, value: string) => void; field: (name: Part) => {id: string}}) {
  const last = useRef<Part | null>(null);
  const insert = (tag: string) => {
    const part = last.current ?? 'body';
    const control = document.getElementById(form.field(part).id) as HTMLInputElement | HTMLTextAreaElement | null;
    const text = form.values[part];
    const from = last.current && control ? (control.selectionStart ?? text.length) : text.length;
    const to = last.current && control ? (control.selectionEnd ?? from) : from;
    const added = `{{${tag}}}`;
    form.set(part, `${text.slice(0, from)}${added}${text.slice(to)}`);
    last.current = part;
    // Once the new text is there: the cursor goes on after it.
    requestAnimationFrame(() => {
      control?.focus();
      control?.setSelectionRange(from + added.length, from + added.length);
    });
  };
  /** For a drawer that stays and is filled again: back to "at the end of the text". */
  const forget = () => void (last.current = null);
  return {insert, forget, used: (part: Part) => ({onFocus: () => void (last.current = part)})};
}

export function InsertTag({tags, onInsert, what = 'A name, a time or an answer'}: {tags: readonly {name: string; label: string}[]; onInsert: (name: string) => void; what?: string}) {
  return (
    <div className="insert-tag">
      <Menu
        label={`Insert: ${what.toLowerCase()}`}
        align="start"
        trigger={
          <>
            <Icon name="plus" size={16} /> Insert
          </>
        }
        items={tags.map(t => ({label: t.label, onSelect: () => onInsert(t.name)}))}
      />
      <span className="field-hint">{what}. Each reader gets their own.</span>
    </div>
  );
}
