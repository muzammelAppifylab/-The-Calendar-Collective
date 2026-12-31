import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {Link} from '@tanstack/react-router';

import {type ContactMemberships, membershipDate} from '../../lib/members';
import {formatDay} from '../booking-shared';
import {contactApi, contactMembershipsQuery} from '../contact-api';
import {Badge, Button, buttonClass, Card, ErrorNote, useToast} from '../ui';
import {packageSlots, slotsLeft} from './my-membership';

type Plan = ContactMemberships['memberships'][number];
const STATES: Record<Plan['state'], {word: string; tone: 'success' | 'warning' | 'neutral'}> = {
  open: {word: 'Active', tone: 'success'},
  past_due: {word: 'Payment failed, still open', tone: 'warning'},
  ending: {word: 'Cancelled, still open', tone: 'warning'},
  over: {word: 'Ended', tone: 'neutral'},
};

/** "3 of 4 slots left this month": of this service. */
const givesText = (s: Plan['services'][number]): string =>
  !s.free ? 'May book it' : s.left === null ? `Free every time, used ${s.used === 1 ? 'once' : `${s.used} times`} this month` : `${slotsLeft(s.left, s.visits!)} this month`;

/** The memberships of the person on a contact card: what they give, and one slot more or less for whoever manages payments (a package's: on Payments, Packages). */
export function MembershipCard({id}: {id: string}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const query = contactMembershipsQuery(id);
  const {data, error} = useQuery(query);
  const correct = useMutation({
    mutationFn: (v: {membership: number; service: number; visits: 1 | -1}) => contactApi.correctVisits(id, v.membership, v.service, v.visits),
    onSuccess: (answer, v) => {
      queryClient.setQueryData(query.queryKey, answer);
      toast.success(v.visits > 0 ? 'One slot added.' : 'One slot taken.');
    },
    onError: problem => {
      toast.danger(problem.message);
      void queryClient.invalidateQueries({queryKey: query.queryKey});
    },
  });
  if (error && !data) return <Card title="Membership"><ErrorNote error={error} /></Card>;
  if (!data || (!data.memberships.length && !data.offered)) return null;
  return (
    <Card title="Membership" flush={data.memberships.length > 0}>
      {!data.memberships.length ? (
        <p className="muted">None. They can’t book services for members, and pay the normal price elsewhere.</p>
      ) : (
        <ul className="list" aria-label="Memberships">
          {data.memberships.flatMap(m => [
            <li key={m.id} className="list-row">
              <span className="list-row-text">
                <span className="list-row-title">{m.name}</span>
                <span className="list-row-sub">
                  {membershipDate(m, formatDay)}
                  {!m.theirs && ' Bought with this address, which no account has confirmed: they sign up with it to use the membership.'}
                </span>
              </span>
              <Badge tone={STATES[m.state].tone}>{m.trial ? 'Free trial' : STATES[m.state].word}</Badge>
            </li>,
            ...(m.slots
              ? [
                  <li key={`${m.id}-slots`} className="list-row">
                    <span className="list-row-text">
                      <span>{m.slots.name}</span>
                      <span className="list-row-sub num">{packageSlots(m, m.slots)}</span>
                    </span>
                    {data.canCorrect && (
                      <Link className={buttonClass({variant: 'secondary', size: 'sm'})} to="/payments" search={{tab: 'packages'}} aria-label={`Change the slots of ${m.slots.name} under Payments, Packages`}>
                        Change in Packages
                      </Link>
                    )}
                  </li>,
                ]
              : []),
            ...m.services.map(s => {
              const busy = correct.isPending && correct.variables.membership === m.id && correct.variables.service === s.id;
              const change = (visits: 1 | -1) => () => correct.mutate({membership: m.id, service: s.id, visits});
              return (
                <li key={`${m.id}-${s.id}`} className="list-row">
                  <span className="list-row-text">
                    <span>{s.title}</span>
                    <span className="list-row-sub num">{givesText(s)}</span>
                  </span>
                  {data.canCorrect && m.theirs && s.left !== null && (
                    <>
                      <Button variant="secondary" size="sm" pending={busy && correct.variables.visits < 0} pendingLabel="Taking…" disabled={correct.isPending || s.left === 0} onClick={change(-1)} aria-label={`Take one slot of ${s.title}`}>
                        Take 1
                      </Button>
                      <Button variant="secondary" size="sm" pending={busy && correct.variables.visits > 0} pendingLabel="Adding…" disabled={correct.isPending} onClick={change(1)} aria-label={`Add one slot of ${s.title}`}>
                        Add 1
                      </Button>
                    </>
                  )}
                </li>
              );
            }),
          ])}
        </ul>
      )}
    </Card>
  );
}
