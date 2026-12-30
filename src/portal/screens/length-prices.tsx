import {durationText, type PriceOption} from '../../lib/booking';
import type {LengthPrice} from '../../lib/prices';
import {formatMoney} from '../booking-shared';
import {Field, Select} from '../ui';

/** A price for each length (Payment, on a service with several lengths). "Same as ticked above" keeps the ticked prices. */
export function LengthPrices({lengths, prices, value, onChange, error}: {lengths: number[]; prices: PriceOption[]; value: LengthPrice[]; onChange: (value: LengthPrice[]) => void; error?: string}) {
  const keyOf = (minutes: number) => value.find(p => p.minutes === minutes)?.priceKey ?? '';
  return (
    <div className="form-stack">
      <p className="field-hint">Each length may have its own price. Without one, clients choose from the prices ticked above; none ticked, that length is free.</p>
      <div className="form-grid">
        {lengths.map(minutes => (
          <Field key={minutes} id={`f-length-price-${minutes}`} label={`Price for ${durationText(minutes)}`}>
            <Select
              id={`f-length-price-${minutes}`}
              value={keyOf(minutes)}
              onChange={event => onChange([...value.filter(p => p.minutes !== minutes), ...(event.target.value ? [{minutes, priceKey: event.target.value}] : [])])}
              options={[
                {value: '', label: 'Same as ticked above'},
                // One that is no longer in the catalogue stays until it is changed.
                ...(keyOf(minutes) && !prices.some(p => p.key === keyOf(minutes)) ? [{value: keyOf(minutes), label: `${keyOf(minutes)} (not for sale now)`}] : []),
                ...prices.map(p => ({value: p.key, label: `${p.name} · ${formatMoney(p.amountCents, p.currency)}`})),
              ]}
            />
          </Field>
        ))}
      </div>
      {error && (
        <p className="field-error editor-error" role="alert" tabIndex={-1}>
          {error}
        </p>
      )}
    </div>
  );
}
