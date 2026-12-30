import {useQuery} from '@tanstack/react-query';

import {MEMBER_LIMITS, type MemberPlan, type MemberRules, type MemberRulesInput, planPrice} from '../../lib/members';
import {formatMoney} from '../booking-shared';
import {memberPlansQuery} from '../queries';
import {useMe} from '../shared';
import {Checkbox, ErrorNote, Field, LoadingBlock, Notice, Select} from '../ui';

/** What the form holds: the rules, with the number as it is typed. */
export interface MembersValue {
  only: boolean;
  free: boolean;
  /** '' = every time. */
  visits: string;
  plans: MemberPlan[];
}
export const NO_MEMBERS: MembersValue = {only: false, free: false, visits: '', plans: []};
export const membersValue = (rules: MemberRules | null): MembersValue => (rules ? {...rules, visits: rules.visits === null ? '' : String(rules.visits)} : NO_MEMBERS);

/** As it is saved. "Free for members" means nothing on a service nobody pays for. */
export const membersPayload = (value: MembersValue, paid: boolean): MemberRulesInput | null => {
  const free = value.free && paid;
  return value.only || free ? {only: value.only, free, visits: free && value.visits ? Number(value.visits) : null, plans: value.plans.map(p => p.key)} : null;
};

/** What is wrong with it; null = nothing. */
export function membersProblem(value: MembersValue, paid: boolean): string | null {
  if (!membersPayload(value, paid)) return null;
  if (!value.plans.length) return 'Choose at least one membership.';
  return value.plans.length > MEMBER_LIMITS.plans ? `Choose at most ${MEMBER_LIMITS.plans} memberships.` : null;
}

export const membersSummary = (value: MembersValue, paid: boolean): string | false => {
  const said = [value.only && 'members only', value.free && paid && 'free for members'].filter(Boolean);
  return said.length > 0 && said.join(', ');
};

/** Members only, or included in a membership (Who can book). */
export function MembersField({value, onChange, paid, oneAtATime, apart, error}: {value: MembersValue; onChange: (value: MembersValue) => void; paid: boolean; oneAtATime: boolean; apart: string[]; error?: string}) {
  const on = value.only || (value.free && paid);
  const choices = useQuery({...memberPlansQuery, enabled: on});
  const offered = choices.data?.plans ?? [];
  const abilities = useMe().data?.abilities;
  // One that can't be read now, or is no longer sold, stays until it is unticked.
  const kept = value.plans.filter(p => !offered.some(o => o.key === p.key));
  const picked = (key: string) => value.plans.some(p => p.key === key);
  const tick = (plan: MemberPlan) => (ticked: boolean) => onChange({...value, plans: ticked ? [...value.plans, {key: plan.key, name: plan.name}] : value.plans.filter(p => p.key !== plan.key)});
  const intervals = new Set(offered.filter(p => picked(p.key)).map(p => p.interval));
  const full = value.plans.length >= MEMBER_LIMITS.plans;
  return (
    <>
      <Checkbox label="Only members can book" description="They sign in, and need an active membership. You can still book anybody yourself." checked={value.only} onChange={only => onChange({...value, only})} />
      {apart.length > 0 && <p className="field-hint">{`Clients can’t add ${apart.join(', ')} to this booking: only appointments for the same members can be booked together. Set “Only members can book” the same on both.`}</p>}
      <Checkbox
        label="Members book it free"
        description={paid ? 'Their membership includes it, so they pay nothing for the booking.' : 'Add a price under Payment first. Without one, nobody pays.'}
        checked={value.free && paid}
        disabled={!paid}
        onChange={free => onChange({...value, free})}
      />
      {value.free && paid && (
        <Field id="f-memberVisits" label="How often" hint={value.visits ? 'Counted for this appointment only. The count starts again when their membership renews: each month or each year. Used up, they pay the normal price.' : undefined}>
          <Select
            id="f-memberVisits"
            value={value.visits}
            onChange={event => onChange({...value, visits: event.target.value})}
            options={[{value: '', label: 'Every time'}, ...Array.from({length: MEMBER_LIMITS.visits}, (_, i) => ({value: String(i + 1), label: i ? `${i + 1} times a billing period` : 'Once a billing period'}))]}
          />
        </Field>
      )}
      {value.free && paid && value.visits !== '1' && oneAtATime && (
        <p className="field-hint">A client can have only one upcoming booking of this appointment, so members book the next visit after the last one. Change “Upcoming bookings per client” below to let them book ahead.</p>
      )}
      {on && (
        <fieldset className="checkbox-group">
          <legend>Which memberships</legend>
          {choices.isPending ? <LoadingBlock rows={1} /> : choices.error ? <ErrorNote error={choices.error} /> : null}
          {choices.data?.unavailable && <Notice tone="warning" title={choices.data.unavailable} />}
          {choices.data?.ownProvider && <p className="field-hint">Memberships are sold with the site’s built-in payments only, not through your own payment account.</p>}
          {choices.data && !choices.data.unavailable && !offered.length && (
            <p className="field-hint">
              You don’t sell a membership yet.{' '}
              {abilities?.managePayments || abilities?.seePayments ? (
                <>
                  <a href="/dashboard/payments" target="_blank" rel="noopener noreferrer">
                    See how to add one on Payments (opens a new tab)
                  </a>
                  . It shows here about a minute after you add it.
                </>
              ) : (
                'Ask the site’s owner to add a monthly or yearly price under Payments.'
              )}
            </p>
          )}
          {offered.map(p => (
            <Checkbox key={p.key} label={`${p.name} · ${planPrice(p, formatMoney(p.amountCents, p.currency))}`} checked={picked(p.key)} disabled={full && !picked(p.key)} onChange={tick(p)} />
          ))}
          {kept.map(p => (
            <Checkbox key={p.key} label={p.name} description={choices.data && !choices.data.unavailable ? 'Not on sale now. People who have it can still use it.' : undefined} checked onChange={tick(p)} />
          ))}
          {value.free && paid && value.visits && intervals.size > 1 && (
            <Notice tone="warning" title={`${value.visits === '1' ? 'Once' : `${value.visits} times`} a month for some, a year for others`}>
              You chose a monthly and a yearly membership. Monthly members get this many visits every month, yearly members the same number for the whole year.
            </Notice>
          )}
          {error && (
            <p className="field-error editor-error" role="alert" tabIndex={-1}>
              {error}
            </p>
          )}
        </fieldset>
      )}
    </>
  );
}
