import {durationText} from '../lib/booking';
import {type ComboChoice, COMBOS_MAX} from '../lib/combos';
import {SERIES_LIMITS} from '../lib/series';
import {Checkbox, Field, Select} from './ui';

/** Why a service can't be booked several times over in one go; null = it can. Said in the form instead of a setting that does nothing. */
export function notTogether(v: {paid: boolean; group: boolean; approval: boolean; offers: boolean}): string | null {
  if (v.paid) return 'This is for free services for now. Remove the price to use it.';
  if (v.group) return 'This is for one-to-one services.';
  if (v.approval) return 'This is for services booked at once. Turn off “Ask me to approve” to use it.';
  if (v.offers) return 'This is for services booked at once. Turn off “Let clients offer several times” to use it.';
  return null;
}

/** "Clients may repeat it": how many visits at once ('' = one at a time). */
export function RepeatField({value, onChange, why, windowDays, maxUpcoming, error}: {value: string; onChange: (value: string) => void; why: string | null; windowDays: number | null; maxUpcoming: number | null; error?: string}) {
  const max = Number(value);
  /** Dates past the booking window can't be booked: say so before a client finds out. */
  const weeks = windowDays === null ? null : Math.floor(windowDays / 7) + 1;
  const hint = !value
    ? 'For lessons or treatments people come back for.'
    : why
      ? why
      : [
          'Every week, every 2 weeks or every month, on dates they see before booking. They get one confirmation with all of them.',
          maxUpcoming && maxUpcoming < max ? `“Upcoming bookings per client” stops them at ${maxUpcoming}.` : '',
          weeks !== null && weeks < max ? `People can book ${windowDays} days ahead, so at most ${weeks} weekly visits fit. Raise that under “Time rules” for more.` : '',
        ]
          .filter(Boolean)
          .join(' ');
  return (
    <Field id="f-seriesMax" label="Clients may repeat it" error={error} hint={hint}>
      <Select
        id="f-seriesMax"
        value={value}
        onChange={event => onChange(event.target.value)}
        options={[{value: '', label: 'No, one visit at a time'}, ...Array.from({length: SERIES_LIMITS.max - SERIES_LIMITS.min + 1}, (_, i) => ({value: String(SERIES_LIMITS.min + i), label: `Up to ${SERIES_LIMITS.min + i} visits at once`}))]}
      />
    </Field>
  );
}

/** The ids kept in the form's `combos` ("3,8"), of those there are to choose from. */
export const combosOf = (value: string, choices: readonly ComboChoice[]): number[] => value.split(',').map(Number).filter(id => choices.some(c => c.id === id));

/** Why clients aren't offered this one with the service in the form (the server's rule: `extrasOf`); undefined = they are. */
const notOffered = (c: ComboChoice, signIn: boolean): string | undefined =>
  c.asks
    ? 'Clients can’t add it: it waits for your approval.'
    : c.requireAccount !== signIn
      ? `Clients can’t add it: “Clients sign in to book” is ${c.requireAccount ? 'on' : 'off'} there and ${signIn ? 'on' : 'off'} here.`
      : c.live
        ? undefined
        : 'A draft: clients see it here once it is published.';

/** "Can be combined with": the host's other services a client may add, done right after this one. */
export function ComboField({value, onChange, why, signIn, choices, error}: {value: string; onChange: (value: string) => void; why: string | null; signIn: boolean; choices: readonly ComboChoice[]; error?: string}) {
  const chosen = combosOf(value, choices);
  // Nothing to combine it with: nothing to ask.
  if (!choices.length) return null;
  return (
    <fieldset className="staff-times">
      <legend>Can be combined with</legend>
      <p className="field-hint">
        {why && chosen.length ? why : 'Clients can add these and have them one after the other, in one booking. Only the questions of this service are asked, and all meet at the place chosen for it.'}
      </p>
      {choices.map(c => (
        <Checkbox
          key={c.id}
          label={`${c.title}, ${durationText(c.durationMin)}`}
          description={notOffered(c, signIn)}
          checked={chosen.includes(c.id)}
          disabled={!chosen.includes(c.id) && (chosen.length >= COMBOS_MAX || c.asks || c.requireAccount !== signIn)}
          onChange={on => onChange((on ? [...chosen, c.id] : chosen.filter(id => id !== c.id)).join())}
        />
      ))}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </fieldset>
  );
}
