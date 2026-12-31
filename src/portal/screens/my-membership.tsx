import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';

import {type MembershipCard as Mine, membershipDate} from '../../lib/members';
import {slotsText} from '../../lib/sales';
import {bookingApi} from '../booking-api';
import {formatDay} from '../booking-shared';
import {myMembershipsQuery} from '../queries';
import {Badge, Button, buttonClass, Card, ErrorNote, Notice, useConfirm, useToast} from '../ui';

const STATES: Record<Mine['state'], {word: string; tone: 'success' | 'warning' | 'neutral'}> = {
  open: {word: 'Active', tone: 'success'},
  past_due: {word: 'Last payment failed', tone: 'warning'},
  ending: {word: 'Cancelled', tone: 'warning'},
  over: {word: 'Ended', tone: 'neutral'},
};
/** "2 of 4 slots left"; with more left than it gives (staff added some), "5 slots left". */
export const slotsLeft = (left: number, of: number): string => (left > of ? `${slotsText(left, false)} left` : `${left} of ${slotsText(of, false)} left`);

/** The slots of a membership's package: "2 of 4 slots left, new ones on 15 Feb." */
export function packageSlots(m: Pick<Mine, 'state' | 'endsAt'>, s: NonNullable<Mine['slots']>): string {
  const left = slotsLeft(s.left, s.visits);
  if (m.state === 'past_due') return `${left}, until ${formatDay(s.until)}. New ones come once the payment goes through.`;
  // Cancelled: new ones come only while the time that is paid for goes on.
  if (m.state === 'ending' && !(m.endsAt && Date.parse(m.endsAt) > Date.parse(s.until))) return `${left}, until ${formatDay(s.until)}. No new ones after that.`;
  return `${left}, new ones on ${formatDay(s.until)}.`;
}

const givesText = (s: Mine['services'][number]): string => (!s.free ? 'You can book it' : s.left === null ? 'Included every time' : `${slotsLeft(s.left, s.visits!)} this month`);

/** "Your membership" in the account screen: until when, the slots left, and Cancel. Nothing at all for somebody who never had one. */
export function YourMembership() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const {data, error} = useQuery(myMembershipsQuery);
  const cancel = useMutation({mutationFn: (id: string) => bookingApi.cancelMembership(id), onSuccess: () => queryClient.invalidateQueries({queryKey: ['my-memberships']})});
  if (error && !data) return <Card title="Your membership"><ErrorNote error={error} /></Card>;
  if (!data?.memberships.length) return null;
  const ask = (m: Mine) =>
    void confirm({
      title: `Cancel ${m.name}?`,
      body: `It won’t renew, and nothing more is charged. ${m.renewsAt ? `You can use it until ${formatDay(m.renewsAt)}. ${m.slots ? 'Slots you haven’t used by then are gone. ' : ''}` : ''}Bookings you have made stay.`,
      confirmLabel: 'Cancel membership',
      cancelLabel: 'Keep it',
      pendingLabel: 'Cancelling…',
      action: () => cancel.mutateAsync(m.subscriptionId),
    }).then(ok => ok && toast.success(`${m.name} is cancelled.`));
  return (
    <Card title={data.memberships.length === 1 ? 'Your membership' : 'Your memberships'} flush>
      <ul className="list" aria-label="Your memberships">
        {data.memberships.flatMap(m => [
          <li key={m.id} className="list-row">
            <span className="list-row-text">
              <span className="list-row-title">{m.name}</span>
              <span className="list-row-sub">{membershipDate(m, formatDay)}</span>
            </span>
            <Badge tone={STATES[m.state].tone}>{m.trial ? 'Free trial' : STATES[m.state].word}</Badge>
            {(m.state === 'open' || m.state === 'past_due') && (
              <Button variant="secondary" size="sm" onClick={() => ask(m)} aria-label={`Cancel ${m.name}`}>
                Cancel
              </Button>
            )}
          </li>,
          ...(m.slots
            ? [
                <li key={`${m.id}-slots`} className="list-row">
                  <span className="list-row-text">
                    <span>{m.slots.name}</span>
                    <span className="list-row-sub num">{packageSlots(m, m.slots)}</span>
                  </span>
                  <a className={buttonClass({variant: 'secondary', size: 'sm'})} href="/packages/" aria-label={`See ${m.slots.name}`}>
                    See it
                  </a>
                </li>,
              ]
            : []),
          ...m.services.map(s => (
            <li key={`${m.id}-${s.id}`} className="list-row">
              <span className="list-row-text">
                <span>{s.title}</span>
                <span className="list-row-sub num">{givesText(s)}</span>
              </span>
              <a className={buttonClass({variant: 'secondary', size: 'sm'})} href={`/book/${s.slug}/`} aria-label={`Book ${s.title}`}>
                Book
              </a>
            </li>
          )),
        ])}
      </ul>
    </Card>
  );
}

/** The same in one line above "Your bookings", while there is one to use. One that only gives a package's slots is said there already (`MyPackages`), unless it is cancelled or its payment is late. */
export function MembershipNotice() {
  const {data} = useQuery(myMembershipsQuery);
  const open = data?.memberships.filter(m => m.state !== 'over' && !(m.state === 'open' && m.slots && !m.services.length)) ?? [];
  if (!open.length) return null;
  const line = (m: Mine) => {
    const left = m.services.filter(s => s.left !== null).map(s => `${s.title}: ${slotsLeft(s.left!, s.visits!)} this month`);
    const late = m.state === 'past_due' ? `The last payment failed.${m.slots ? ' New slots come once it goes through.' : ''} ` : '';
    return `${m.name}. ${late}${membershipDate(m, formatDay)}${left.length ? ` ${left.join(', ')}.` : ''}`;
  };
  return (
    <Notice
      title={open.length === 1 ? 'Your membership' : 'Your memberships'}
      action={
        <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/account">
          See {open.length === 1 ? 'it' : 'them'}
        </Link>
      }>
      {open.map(line).join(' ')}
    </Notice>
  );
}
