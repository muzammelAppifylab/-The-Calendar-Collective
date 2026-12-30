import {type FormEvent, type ReactNode, useEffect, useId, useRef, useState} from 'react';

import {SearchInput, Select} from './form';
import {Icon, type IconName} from './icon';

/**
 * THE line above every list: search first, then the filters, then "Clear filters"; at the far end
 * (`end`) what acts on the whole list: Select, Export, List / Calendar. One place for each thing, on
 * every screen, in this order.
 */
export function Toolbar({
  children,
  filtered,
  onClear,
  end,
  label = 'Filters',
}: {
  children?: ReactNode;
  /** Something narrows the list: shows "Clear filters". */
  filtered?: boolean;
  onClear?: () => void;
  end?: ReactNode;
  label?: string;
}) {
  return (
    <div className="list-bar" role="group" aria-label={label}>
      <div className="list-bar-start">
        {children}
        {filtered && onClear && (
          <button type="button" className="link-button list-bar-clear" onClick={onClear}>
            Clear filters
          </button>
        )}
      </div>
      {end && <div className="list-bar-end">{end}</div>}
    </div>
  );
}

/**
 * A search box that searches by itself: a short pause after typing, or Enter at once; the box's ×
 * brings everything back. No Search button. `onSearch` gets the trimmed words, only when they changed.
 * `value`: the words the list is filtered by now, so "Clear filters" empties the box too.
 * `manual`: only on Enter (and when emptied), for a search that needs the whole word (an exact email).
 */
export function SearchBox({
  label,
  placeholder,
  value,
  onSearch,
  maxLength = 80,
  manual = false,
}: {
  label: string;
  placeholder: string;
  value: string;
  onSearch: (words: string) => void;
  maxLength?: number;
  manual?: boolean;
}) {
  const [typed, setTyped] = useState(value);
  // What was last sent: a `value` that differs was changed from outside.
  const sent = useRef(value);
  const search = useRef(onSearch);
  useEffect(() => {
    search.current = onSearch;
  });
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setTyped(value);
  }, [value]);

  const send = (text: string) => {
    const words = text.trim();
    if (words === sent.current) return;
    sent.current = words;
    search.current(words);
  };
  useEffect(() => {
    if (typed.trim() === sent.current || (manual && typed.trim())) return;
    const timer = window.setTimeout(() => send(typed), typed.trim() ? 350 : 0);
    return () => window.clearTimeout(timer);
  }, [typed, manual]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    send(typed);
  };
  return (
    <form className="list-search" role="search" onSubmit={onSubmit} noValidate>
      <SearchInput label={label} placeholder={placeholder} value={typed} maxLength={maxLength} autoComplete="off" onChange={event => setTyped(event.target.value)} />
    </form>
  );
}

/** A filter of a list: its icon, its name, then the choice, in one outlined box. */
export function FilterSelect({
  label,
  icon,
  value,
  onChange,
  options,
}: {
  /** One or two words: "When", "Host". */
  label: string;
  icon?: IconName;
  value: string;
  onChange: (value: string) => void;
  options: {value: string; label: string; disabled?: boolean}[];
}) {
  const id = useId();
  return (
    <div className="list-filter">
      {icon && <Icon name={icon} size={16} className="list-filter-icon" />}
      <label className="list-filter-label" htmlFor={id}>
        {label}
      </label>
      <Select id={id} value={value} onChange={event => onChange(event.target.value)} options={options} />
    </div>
  );
}

/** An empty cell of a table: a quiet dash, read out as `label`. */
export function Blank({label = 'None'}: {label?: string}) {
  return (
    <span className="cell-blank">
      <span aria-hidden="true">–</span>
      <span className="visually-hidden">{label}</span>
    </span>
  );
}
