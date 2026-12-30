import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {type ContactMemberships, membershipDate} from '../../lib/members';
import {formatDay} from '../booking-shared';
import {contactApi, contactMembershipsQuery} from '../contact-api';
import {Badge, Button, Card, ErrorNote, useToast} from '../ui';

type Plan = ContactMemberships['memberships'][number];
const STATES: Record<Plan['state'], {word: string; tone: 'success' | 'warning' | 'neutral'}> = {
  open: {word: 'Active', tone: 'success'},
  past_due: {word: 'Payment failed, still open', tone: 'warning'},
  ending: {word: 'Cancelled, still open', tone: 'warning'},
  over: {word: 'Ended', tone: 'neutral'},
};

/** "3 of 4 left, 1 used": in the billing period they are in. */
const visitsText = (s: Plan['services'][number]): string =>
  !s.free ? 'May book it' : s.left === null ? `Free every time, ${s.used} used this period` : `${s.left} left this period, ${s.used} used of ${s.visits}`;

/** The memberships of the person on a contact card: what they give, and one visit more or less for whoever manages payments. */
export function MembershipCard({id}: {id: string}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const query = contactMembershipsQuery(id);
  const {data, error} = useQuery(query);
  const correct = useMutation({
    mutationFn: (v: {membership: number; service: number; visits: 1 | -1}) => contactApi.correctVisits(id, v.membership, v.service, v.visits),
    onSuccess: (answer, v) => {
      queryClient.setQueryData(query.queryKey, answer);
      toast.success(v.visits > 0 ? 'One visit added.' : 'One visit taken.');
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
              <Badge tone={STATES[m.state].tone}>{STATES[m.state].word}</Badge>
            </li>,
            ...m.services.map(s => {
              const busy = correct.isPending && correct.variables.membership === m.id && correct.variables.service === s.id;
              const change = (visits: 1 | -1) => () => correct.mutate({membership: m.id, service: s.id, visits});
              return (
                <li key={`${m.id}-${s.id}`} className="list-row">
                  <span className="list-row-text">
                    <span>{s.title}</span>
                    <span className="list-row-sub num">{visitsText(s)}</span>
                  </span>
                  {data.canCorrect && m.theirs && s.left !== null && (
                    <>
                      <Button variant="secondary" size="sm" pending={busy && correct.variables.visits < 0} pendingLabel="Taking…" disabled={correct.isPending || s.left === 0} onClick={change(-1)} aria-label={`Take one visit of ${s.title}`}>
                        Take 1
                      </Button>
                      <Button variant="secondary" size="sm" pending={busy && correct.variables.visits > 0} pendingLabel="Adding…" disabled={correct.isPending} onClick={change(1)} aria-label={`Add one visit of ${s.title}`}>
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
