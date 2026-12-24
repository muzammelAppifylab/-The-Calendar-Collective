import type {ReactNode} from 'react';

import {Icon} from '../ui';

/** A part of a service an admin set in its template: there to read, not to change. Everything in it is disabled. */
export function Locked({when, children}: {when: boolean; children: ReactNode}) {
  if (!when) return <>{children}</>;
  return (
    <fieldset className="form-locked" disabled>
      <legend className="form-locked-note">
        <Icon name="lock" size={14} /> Set by your admin
      </legend>
      {children}
    </fieldset>
  );
}
