import {useMutation, useQuery} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';
import {useState} from 'react';
import {createPortal} from 'react-dom';

import {rules} from '../lib/rules';
import {parseAmount} from '../platform/payment-providers/money';
import {ApiError} from './api';
import {bookingApi} from './booking-api';
import {paymentsQuery, pricesQuery} from './queries';
import {copyText} from './booking-shared';
import {useMe} from './shared';
import {Button, Drawer, ErrorNote, Field, useForm, useToast} from './ui';

/** The site owner, asked for a price by email: only they can add one to the built-in payments. */
function AskForPrice({currency, onClose}: {currency: string; onClose: () => void}) {
  const toast = useToast();
  const form = useForm(
    {name: '', amount: '', currency, note: ''},
    {
      name: [rules.required('Name the price.'), rules.maxLength(120, 'Keep the name under 120 characters.')],
      amount: [rules.required('Enter an amount like 50 or 49.50.')],
      currency: [rules.required('Choose a currency, like USD.'), rules.pattern(/^\s*[A-Za-z]{3}\s*$/, 'Use a three-letter code, like USD.')],
      note: [rules.maxLength(500, 'Keep the note under 500 characters.')],
    }
  );
  const ask = useMutation({
    mutationFn: bookingApi.askForPrice,
    onSuccess: () => {
      toast.success('The owner has been asked. The price shows here once they add it.');
      onClose();
    },
    onError: error => error instanceof ApiError && form.setServerErrors(error.fields),
  });
  /** The email could not go: the same words, to send them another way. */
  const copy = async () => {
    const {name, amount, currency: code, note} = form.values;
    const done = await copyText([`Please add a price to our booking site: ${name.trim()}, ${amount.trim()} ${code.trim().toUpperCase()}.`, note.trim(), 'In the dashboard where you manage the site: Payments, then Products, then Add product, and choose One-time.'].filter(Boolean).join('\n'));
    if (done) toast.success('Copied. Paste it in a message to the owner.');
    else toast.danger('Copy did not work.');
  };
  const submit = form.submit(values => {
    const parsed = parseAmount(values.amount, values.currency.trim().toUpperCase());
    if ('error' in parsed) return form.setServerErrors({amount: parsed.error});
    ask.mutate(values);
  });
  return (
    <Drawer
      open
      onClose={onClose}
      dismissible={!ask.isPending}
      title="Ask the owner for a price"
      description="Only the site owner can add or change a price. They get an email with this, and where to do it."
      onSubmit={event => {
        // React passes it on to the form this was opened from.
        event.stopPropagation();
        submit(event);
      }}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={ask.isPending}>
            Cancel
          </Button>
          <Button type="submit" icon="mail" pending={ask.isPending} pendingLabel="Sending…">
            Ask the owner
          </Button>
        </>
      }>
      <div className="form-stack">
        <Field id="f-name" label="Name" hint="What the client sees, like “30-minute consultation”." error={form.error('name')}>
          <input {...form.field('name')} maxLength={120} autoComplete="off" />
        </Field>
        <Field id="f-amount" label="Amount" hint="Like 50 or 49.50." error={form.error('amount')}>
          <input {...form.field('amount')} inputMode="decimal" autoComplete="off" />
        </Field>
        <Field id="f-currency" label="Currency" hint="Three letters, like USD, EUR or GBP." error={form.error('currency')}>
          <input {...form.field('currency')} maxLength={3} autoComplete="off" />
        </Field>
        <Field id="f-note" label="Note" optional hint="Changing a price? Say which one this is instead of." error={form.error('note')}>
          <textarea {...form.field('note')} rows={3} maxLength={500} />
        </Field>
        {ask.error && !(ask.error instanceof ApiError && Object.keys(ask.error.fields).length) && (
          <>
            <ErrorNote error={ask.error} />
            <div>
              <Button size="sm" variant="secondary" icon="copy" onClick={() => void copy()}>
                Copy the request
              </Button>
            </div>
          </>
        )}
      </div>
    </Drawer>
  );
}

/**
 * How this person gets a price to charge: on the owner's own provider, add it in Settings; on the built-in payments the
 * owner adds it where the site is managed, and everybody else asks them.
 */
export function AddPrice({onLeave}: {onLeave?: () => void}) {
  const me = useMe().data;
  const abilities = me?.abilities;
  const {data} = useQuery({...paymentsQuery, enabled: Boolean(abilities?.managePayments || abilities?.seePayments)});
  const prices = useQuery(pricesQuery).data;
  const currency = prices?.prices[0]?.currency ?? 'USD';
  // Who may not see Payments learns the provider from the price list.
  const provider = data?.provider ?? prices?.provider;
  const [asking, setAsking] = useState(false);
  if (provider && provider !== 'platform') {
    return abilities?.managePayments ? (
      <Link to="/settings" search={{tab: 'payments'}} onClick={onLeave}>
        Add a price
      </Link>
    ) : (
      <>Whoever manages payments adds a price first.</>
    );
  }
  if (me?.viewer.platformOwner) {
    return prices && !prices.ready && !prices.prices.length ? (
      <>To charge for this, open the dashboard where you manage this site and set up Payments first. Then add a price there: Products, then Add product, and choose One-time. Come back here and it is in the list.</>
    ) : (
      <>To add a price, open the dashboard where you manage this site: Payments, then Products, then Add product, and choose One-time. Come back here and it is in the list.{prices?.prices.length ? ' A price never changes its amount: add the new one, pick it here, then archive the old one there.' : ''}</>
    );
  }
  return (
    <>
      Only the site owner can add or change a price.{' '}
      {(abilities?.manageAppointments || abilities?.manageOwnAppointments) && (
        <Button variant="link" size="sm" onClick={() => setAsking(true)}>
          Ask the owner
        </Button>
      )}
      {/* Outside the form it was opened from: a form can't hold another. */}
      {asking && createPortal(<AskForPrice currency={currency.toUpperCase()} onClose={() => setAsking(false)} />, document.body)}
    </>
  );
}
