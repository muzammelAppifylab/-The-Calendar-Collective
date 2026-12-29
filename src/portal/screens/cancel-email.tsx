import {useState} from 'react';

import {Checkbox} from '../ui';

/**
 * "Email the client" in a dialog that cancels bookings. It keeps its own tick (a confirm dialog's body is drawn once) and says
 * each change with `onChange`. Left alone it says nothing: the server then goes by the service's own setting (`start`), and its
 * automations go out as ever. `owed`: what to say beside the empty box when a refund is owed; null = nothing to give back.
 */
export function CancelEmail({many = false, start, owed, hint, onChange}: {many?: boolean; start: boolean; owed: string | null; hint?: string; onChange: (on: boolean) => void}) {
  const [chosen, setChosen] = useState<boolean>();
  const on = chosen ?? start;
  return (
    <span className="cancel-email">
      <Checkbox
        label={many ? 'Email the clients' : 'Email the client'}
        description={on ? hint : chosen === undefined ? 'This service sends no cancellation email. Your own automations still go out.' : `${many ? 'They get' : 'The client gets'} no email or text about it, your own automations included.`}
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
