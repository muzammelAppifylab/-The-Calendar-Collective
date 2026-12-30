import {Link} from '@tanstack/react-router';

import {buttonClass, Notice} from '../ui';

/** On the overview and above the bookings: recordings nobody saved yet, before the platform deletes them. */
export function RecordingsToSave({count}: {count: number}) {
  if (!count) return null;
  return (
    <Notice
      tone="warning"
      title={count >= 100 ? '100 or more recordings wait to be saved' : count === 1 ? '1 recording waits to be saved' : `${count} recordings wait to be saved`}
      action={
        <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/bookings" search={{needs: 'recording'}}>
          See {count === 1 ? 'it' : 'them'}
        </Link>
      }>
      Each is deleted 30 days after its meeting unless somebody saves it.
    </Notice>
  );
}
