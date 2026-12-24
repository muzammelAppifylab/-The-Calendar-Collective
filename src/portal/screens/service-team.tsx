import {useQuery} from '@tanstack/react-query';

import type {AppointmentAdmin} from '../../lib/booking';
import type {MyGroups} from '../../lib/groups';
import {useMe} from '../shared';
import {groupsQuery} from '../team-api';
import {Field, Select} from '../ui';

/**
 * The team a service belongs to, in the appointment form: its admins look after it, and it is on the team's page. A site
 * with no teams sees nothing. `mine`: the teams the viewer is an admin of (they choose among those only).
 */
export function ServiceTeam({value, onChange, current, mine, enabled, error}: {value: string; onChange: (value: string) => void; current: AppointmentAdmin['group']; mine: MyGroups['items']; enabled: boolean; error?: string}) {
  const abilities = useMe().data?.abilities;
  const all = useQuery({...groupsQuery, enabled: enabled && !mine.length && Boolean(abilities?.manageAppointments || abilities?.seeSetup) && Boolean(abilities?.manageGroups || abilities?.seeSetup)});
  const teams: {id: number; name: string}[] = mine.length ? mine : (all.data?.items ?? []);
  if (!teams.length) return current ? <p className="muted">{`Belongs to the team ${current.name}.`}</p> : null;
  const options = teams.map(t => ({value: String(t.id), label: t.name}));
  if (current && !options.some(o => o.value === String(current.id))) options.unshift({value: String(current.id), label: current.name});
  return (
    <Field id="f-teamId" label="Team" optional error={error} hint="The team’s admins look after it, and it is on the team’s page.">
      <Select id="f-teamId" value={value} onChange={event => onChange(event.target.value)} options={[{value: '', label: 'No team'}, ...options]} aria-invalid={error ? true : undefined} aria-describedby={error ? 'f-teamId-error' : 'f-teamId-hint'} />
    </Field>
  );
}
