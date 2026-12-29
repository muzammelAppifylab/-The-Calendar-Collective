import {useState} from 'react';

import {mapsLink, parsePin, PIN_PROBLEMS, PIN_TEXT_MAX, pinText} from '../../lib/map-pin';

/** "Map pin" under an address: a pasted link or two numbers, and what was read from it. `tried`: the form was sent. */
export function PinField({id, value, tried, onChange}: {id: string; value: string; tried: boolean; onChange: (value: string) => void}) {
  const [left, setLeft] = useState(false);
  const read = value.trim() ? parsePin(value) : null;
  const error = read && 'problem' in read && (left || tried) ? PIN_PROBLEMS[read.problem] : null;
  return (
    <div className="field">
      <label htmlFor={id}>Map pin (optional)</label>
      <input
        id={id}
        value={value}
        maxLength={PIN_TEXT_MAX + 20}
        placeholder="51.50335, -0.12764"
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error ${id}-hint` : `${id}-hint`}
        onBlur={() => setLeft(true)}
        onChange={e => onChange(e.target.value)}
      />
      {error && (
        <p className="field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
      <p className="field-hint" id={`${id}-hint`}>
        {read && 'pin' in read ? (
          <>
            Pin at {pinText(read.pin)}.{' '}
            <a href={mapsLink('', read.pin)} target="_blank" rel="noopener noreferrer">
              Check it on a map
            </a>
            . If the address changes, change the pin too.
          </>
        ) : (
          'Paste a Google Maps or OpenStreetMap link, or the latitude and longitude. Clients who see the address can then open a map.'
        )}
      </p>
    </div>
  );
}
