import {useQuery} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';

import {paymentsQuery} from './queries';

/** Where somebody who manages payments adds a price: where the site is managed, or on Settings for the owner's own provider. */
export function AddPrice({onLeave}: {onLeave?: () => void}) {
  const {data} = useQuery(paymentsQuery);
  if (data && data.provider !== 'platform') {
    return (
      <Link to="/settings" hash="get-paid" onClick={onLeave}>
        Add a price
      </Link>
    );
  }
  return <>To add a price, open the dashboard where you manage this site: Payments, then Products, then Add product, and choose One-time. Come back here and it is in the list.</>;
}
