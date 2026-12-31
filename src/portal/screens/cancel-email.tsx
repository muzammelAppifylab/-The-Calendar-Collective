import {useState} from 'react';

import {BOOKING_LIMITS as L} from '../../lib/booking';
import {Checkbox} from '../ui';

/**
 * "Email the client" in a dialog that cancels bookings. It keeps its own tick (a confirm dialog's body is drawn once) and says
 * each change with `onChange`. Left alone it says nothing: the server then goes by the service's own setting (`start`), and its
 * automations go out as ever. `everybody`: a meeting poll's booking, whose email goes to all who can come and has no reason in it. `off`: what an empty box says before anyone touches it. `ticked`: what a box ticked by hand says, when that differs from `hint`. `owed`: what to say beside the empty box when a refund is owed; null = nothing to give back.
 */
type Ask = {many?: boolean; everybody?: boolean; start: boolean; owed: string | null; hint?: string; ticked?: string; off?: string; onChange: (on: boolean) => void};

export function CancelEmail({many = false, everybody = false, start, owed, hint, ticked = hint, off = 'This appointment sends no cancellation email. Your own automations still go out.', onChange}: Ask) {
  const [chosen, setChosen] = useState<boolean>();
  const on = chosen ?? start;
  return (
    <span className="cancel-email">
      <Checkbox
        label={everybody ? 'Email everybody who can come' : many ? 'Email the clients' : 'Email the client'}
        description={on ? (chosen ? ticked : hint) : chosen === undefined ? off : `${many || everybody ? 'They get' : 'The client gets'} no email or text about it, your own automations included.`}
        checked={on}
        onChange={value => {
          setChosen(value);
          onChange(value);
        }}
      />
      <span className="cancel-email-owed" role="status">
        {chosen === false && owed}
      </span>
    </span>
  );
}

/** The reason and the box together: what the reason's label says follows the box. `reachable`: somebody has an address to write to. `unseen`: every email that goes is a poll's, which has no reason in it. */
export function CancelAsk({id, reachable = true, unseen = false, onReason, ...ask}: Ask & {id: string; reachable?: boolean; unseen?: boolean; onReason: (text: string) => void}) {
  const [on, setOn] = useState(ask.start);
  const seen = ask.many ? 'whoever is emailed sees it' : 'the client sees it';
  return (
    <>
      <span className="field">
        <label htmlFor={id}>{`Reason (optional, ${on && reachable && !ask.everybody && !unseen ? seen : `kept with the booking${ask.many ? 's' : ''}`})`}</label>
        <textarea id={id} rows={2} maxLength={L.cancelNote} onChange={e => onReason(e.target.value)} />
      </span>
      {reachable && (
        <CancelEmail
          {...ask}
          onChange={value => {
            setOn(value);
            ask.onChange(value);
          }}
        />
      )}
    </>
  );
}
