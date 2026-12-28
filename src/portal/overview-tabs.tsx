import {useNavigate} from '@tanstack/react-router';
import type {ReactNode} from 'react';

import {useMe} from './shared';
import {Tabs} from './ui';

/** Overview and Analytics are one place in the menu: a tab each, at their own addresses. No tabs for who sees no bookings. */
export function OverviewTabs({value, children}: {value: 'today' | 'numbers'; children: ReactNode}) {
  const abilities = useMe().data?.abilities;
  const navigate = useNavigate();
  if (!abilities?.seeBookings && !abilities?.seeOwnBookings) return children;
  return (
    <Tabs
      label="Overview"
      value={value}
      onChange={next => void navigate({to: next === 'numbers' ? '/analytics' : '/'})}
      items={[
        {value: 'today', label: 'Today'},
        {value: 'numbers', label: 'Analytics'},
      ]}>
      {children}
    </Tabs>
  );
}
