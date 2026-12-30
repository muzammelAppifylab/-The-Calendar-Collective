import {useState} from 'react';

import {mapsLink, parsePin, PIN_PROBLEMS, PIN_TEXT_MAX, pinText} from '../../lib/map-pin';
import {Button, Notice} from '../ui';

/** "Map pin" under an address: a pasted link or two numbers, and what was read from it. `tried`: the form was sent. `doubt`: the address changed since, so it asks. */
export function PinField({id, value, tried, doubt, onChange, onKeep}: {id: string; value: string; tried: boolean; doubt: boolean; onChange: (value: string) => void; onKeep: () => void}) {
  const [left, setLeft] = useState(false);
  const read = value.trim() ? parsePin(value) : null;
  const error = read && 'problem' in read && (left || tried || read.problem === 'short') ? PIN_PROBLEMS[read.problem] : null;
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
            .
          </>
        ) : (
          'Shows a map under the address. In Google Maps on a computer, right-click the place, click the two numbers to copy them, and paste them here. Without a pin, clients still get “Open in maps”, which searches for the address.'
        )}
      </p>
      {doubt && (
        <Notice tone="warning" title="The address changed. Is the map pin still right?">
          <p>The pin is where it was, and “Show map” and “Open in maps” take clients there.</p>
          <div className="toolbar-group">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                onChange('');
                document.getElementById(id)?.focus();
              }}>
              Remove pin
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                onKeep();
                document.getElementById(id)?.focus();
              }}>
              Keep it
            </Button>
          </div>
        </Notice>
      )}
    </div>
  );
}
