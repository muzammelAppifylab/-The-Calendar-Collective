import {type ReactNode, useState} from 'react';

import {type AppointmentAdmin, type Assignment, BOOKING_LIMITS as L, isRotating, type LocationKind, normalizePhone, OWN_PLACE_KINDS, type OwnPlaceKind, type PoolHostInput, type PoolHostPlace, type RrMode} from '../lib/booking';
import {Button, Checkbox, Field, RadioCards, Select} from './ui';

/** The hosts of a team service (round robin, collective) in the service form: who is in, and how meetings are shared. */

export type PoolRow = {userId: number; name: string; priority: number; active: boolean; fixed: boolean; share: string; place: Record<keyof PoolHostPlace, string>};

export const poolRows = (a: Pick<AppointmentAdmin, 'hosts'>): PoolRow[] =>
  a.hosts.map(h => ({
    userId: h.userId,
    name: h.name,
    priority: h.priority,
    active: h.active,
    fixed: h.fixed,
    share: String(h.share),
    place: {link: h.place.link ?? '', phone: h.place.phone ?? '', address: h.place.address ?? ''},
  }));

const shareOf = (h: PoolRow) => (/^\d{1,3}$/.test(h.share.trim()) ? Number(h.share) : NaN);
const shareOk = (h: PoolRow) => shareOf(h) >= L.share.min && shareOf(h) <= L.share.max;

export const poolPayload = (pool: PoolRow[]): PoolHostInput[] =>
  pool.map(h => ({
    userId: h.userId,
    priority: h.priority,
    active: h.active,
    fixed: h.fixed,
    share: shareOk(h) ? shareOf(h) : L.share.default,
    place: {link: h.place.link.trim() || null, phone: h.place.phone.trim() || null, address: h.place.address.trim() || null},
  }));

/** The same checks as `parsePool` and `poolProblems` on the server. */
export function checkPool(assignment: string, pool: PoolRow[], rrMode: string): string | null {
  if (!pool.some(h => h.active)) return 'Add at least one host who takes bookings.';
  if (assignment === 'FIXED_ROTATING' && !pool.some(h => h.active && h.fixed)) return 'Choose who is always there.';
  if (assignment === 'FIXED_ROTATING' && !pool.some(h => h.active && !h.fixed)) return 'Add at least one host who takes turns.';
  if (rrMode === 'SHARE' && isRotating(assignment) && !pool.every(shareOk)) return `Each host’s share is a whole number from ${L.share.min} to ${L.share.max}.`;
  for (const h of pool) {
    const {link, phone} = h.place;
    if (link.trim() && !/^https:\/\/[^\s/]+/i.test(link.trim())) return `The own link of ${h.name} must be an https:// link.`;
    if (phone.trim() && !normalizePhone(phone)) return `Add the own number of ${h.name} with its country code, like +44 20 7946 0000.`;
  }
  return null;
}

const PLACES: Record<OwnPlaceKind, {key: keyof PoolHostPlace; label: string; add: string; placeholder: string; max: number}> = {
  LINK: {key: 'link', label: 'Own meeting link', add: 'link', placeholder: 'https://meet.example.com/ana', max: L.url},
  PHONE_HOST: {key: 'phone', label: 'Own phone number', add: 'number', placeholder: '+44 20 7946 0000', max: 32},
  IN_PERSON: {key: 'address', label: 'Own address', add: 'address', placeholder: '12 Market Street, Bristol BS1 1AA', max: L.locationText},
};

/** A rotating host's own link, number or address: one field for each such place the service has. */
function OwnPlaces({host, kinds, onChange}: {host: PoolRow; kinds: OwnPlaceKind[]; onChange: (place: PoolRow['place']) => void}) {
  const [open, setOpen] = useState(() => kinds.some(k => host.place[PLACES[k].key]));
  if (!kinds.length) return null;
  if (!open) {
    const words = kinds.map(k => PLACES[k].add);
    return (
      <Button type="button" variant="ghost" size="sm" icon="plus" onClick={() => setOpen(true)}>
        Own {words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words[0]}
      </Button>
    );
  }
  return (
    <div className="form-grid">
      {kinds.map(kind => {
        const {key, label, placeholder, max} = PLACES[kind];
        const id = `f-pool-${host.userId}-${key}`;
        return (
          <Field key={kind} id={id} label={label} optional hint={`Used when ${host.name} gets the booking. Empty: the appointment’s.`}>
            <input id={id} value={host.place[key]} maxLength={max} placeholder={placeholder} aria-describedby={`${id}-hint`} onChange={event => onChange({...host.place, [key]: event.target.value})} />
          </Field>
        );
      })}
    </div>
  );
}

const PRIORITY_OPTIONS = Array.from({length: L.priority.max - L.priority.min + 1}, (_, i) => {
  const n = L.priority.max - i;
  return {value: String(n), label: n === L.priority.max ? `${n} (highest)` : n === L.priority.min ? `${n} (lowest)` : String(n)};
});

const MODES: {value: RrMode; title: string; description: string}[] = [
  {value: 'AVAILABILITY', title: 'Most availability', description: 'Any free host: whoever waited longest.'},
  {value: 'EQUAL', title: 'Equal distribution', description: 'A host 3 meetings ahead waits until the others catch up.'},
  {value: 'SHARE', title: 'By share', description: 'You say how much of the meetings each host gets.'},
];

export function PoolEditor({
  assignment,
  rrMode,
  onMode,
  pool,
  setPool,
  people,
  places,
  loading,
  error,
  choose,
  onChoose,
}: {
  assignment: Exclude<Assignment, 'SINGLE'>;
  rrMode: string;
  onMode: (mode: RrMode) => void;
  pool: PoolRow[];
  setPool: (next: (current: PoolRow[]) => PoolRow[]) => void;
  /** Everyone who can be added. */
  people: {id: number; name: string}[];
  /** The kinds of place the service has. */
  places: readonly LocationKind[];
  loading: boolean;
  error?: string;
  /** Collective: clients choose who joins, from so many to so many ('' = every host does). */
  choose: {min: string; max: string};
  onChoose: (choose: {min: string; max: string}) => void;
}) {
  const active = pool.filter(h => h.active).length;
  const upTo = (n: number, saved: string) => Array.from({length: Math.max(n, Number(saved) || 0)}, (_, i) => ({value: String(i + 1), label: String(i + 1)}));
  const rotating = isRotating(assignment);
  /** Most teams never need it: shown once somebody has one, or it is asked for. */
  const [asked, setAsked] = useState(false);
  const priorities = asked || pool.some(h => h.priority !== L.priority.default);
  const beside = assignment === 'FIXED_ROTATING';
  /** They take turns: they have a priority or a share, and maybe their own place. */
  const turns = (h: PoolRow) => rotating && !(beside && h.fixed);
  const byShare = rotating && rrMode === 'SHARE';
  const setRow = (userId: number, patch: Partial<PoolRow>) => setPool(current => current.map(h => (h.userId === userId ? {...h, ...patch} : h)));
  const add = (value: string) => {
    const user = people.find(u => String(u.id) === value);
    if (!user || pool.length >= L.poolHosts) return;
    setPool(current => [...current, {userId: user.id, name: user.name || `User ${user.id}`, priority: L.priority.default, active: true, fixed: false, share: String(L.share.default), place: {link: '', phone: '', address: ''}}]);
  };
  const ownKinds = rotating ? OWN_PLACE_KINDS.filter(k => places.includes(k)) : [];
  const taken = new Set(pool.map(h => h.userId));
  const total = pool.reduce((sum, h) => sum + (h.active && turns(h) && shareOk(h) ? shareOf(h) : 0), 0);
  let words: ReactNode = 'Clients see a time only when every host is free; all of them join the meeting.';
  if (assignment === 'COLLECTIVE' && choose.min) words = 'Clients see a time when everyone they chose is free; those hosts join the meeting.';
  if (beside) words = 'Clients see a time when everyone who is always there is free, and one of the others; the meeting goes to them together. Changing who is in the pool starts the counts over.';
  else if (rotating) words = 'Clients see a time when any host is free; the meeting goes to one of them. Changing who is in the pool starts the counts over.';

  return (
    <>
      {rotating && <RadioCards legend="How meetings are shared" name="rr-mode" value={rrMode as RrMode} onChange={onMode} columns={3} options={MODES} />}
      <div className="form-stack" data-invalid={error ? '' : undefined}>
        <p className="muted">
          {words} The appointment’s hours apply to every host; each host’s own bookings, time off and limits count too.
          {byShare && ' A free host furthest below their share gets the meeting; a host who is not free is passed over and catches up later.'}
        </p>
        {pool.map(h => (
          <div key={h.userId} className="pool-row">
            <span className="pool-name">{h.name}</span>
            <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${h.name}`} onClick={() => setPool(current => current.filter(x => x.userId !== h.userId))}>
              Remove
            </Button>
            <div className="pool-controls">
              {beside && <Checkbox label="Always there" checked={h.fixed} onChange={on => setRow(h.userId, {fixed: on})} />}
              {turns(h) && !byShare && priorities && (
                <Select aria-label={`Priority of ${h.name}`} value={String(h.priority)} onChange={event => setRow(h.userId, {priority: Number(event.target.value)})} options={PRIORITY_OPTIONS} />
              )}
              {turns(h) && byShare && (
                <span className="pool-share">
                  <input
                    aria-label={`Share of ${h.name}`}
                    inputMode="numeric"
                    maxLength={3}
                    value={h.share}
                    aria-invalid={shareOk(h) ? undefined : true}
                    onChange={event => setRow(h.userId, {share: event.target.value})}
                  />
                  <span className="muted num">{h.active && shareOk(h) && total ? `= ${Math.round((shareOf(h) / total) * 100)}%` : ''}</span>
                </span>
              )}
              <Checkbox label="Takes bookings" checked={h.active} onChange={on => setRow(h.userId, {active: on})} />
            </div>
            <OwnPlaces host={h} kinds={turns(h) ? ownKinds : []} onChange={place => setRow(h.userId, {place})} />
          </div>
        ))}
        {rotating && !byShare && !priorities && pool.filter(turns).length > 1 && (
          <div>
            <Button type="button" variant="link" size="sm" onClick={() => setAsked(true)}>
              Set priorities: who gets a meeting first
            </Button>
          </div>
        )}
        <div className="pool-add">
          <Select
            aria-label="Add a host"
            value=""
            onChange={event => add(event.target.value)}
            options={[
              {value: '', label: pool.length >= L.poolHosts ? `At most ${L.poolHosts} hosts` : 'Add a host…'},
              ...people.filter(u => !taken.has(u.id)).map(u => ({value: String(u.id), label: u.name || `User ${u.id}`})),
            ]}
            disabled={loading || pool.length >= L.poolHosts}
          />
        </div>
        {error && (
          <p className="field-error editor-error" id="f-hosts-error" role="alert" tabIndex={-1}>
            {error}
          </p>
        )}
        {assignment === 'COLLECTIVE' && (active > 1 || choose.min) && (
          <>
            <Checkbox
              label="Clients choose who joins"
              description="They tick people on the booking page and see the times those are all free. Only the people they chose get the booking."
              checked={Boolean(choose.min)}
              onChange={on => onChoose(on ? {min: '1', max: String(Math.max(1, active))} : {min: '', max: ''})}
            />
            {choose.min && (
              <div className="form-grid">
                <Field id="f-chooseMin" label="At least">
                  <Select
                    id="f-chooseMin"
                    value={choose.min}
                    onChange={event => onChoose({min: event.target.value, max: String(Math.max(Number(choose.max), Number(event.target.value)))})}
                    options={upTo(active, choose.min)}
                  />
                </Field>
                <Field id="f-chooseMax" label="At most">
                  <Select
                    id="f-chooseMax"
                    value={choose.max}
                    onChange={event => onChoose({min: String(Math.min(Number(choose.min), Number(event.target.value))), max: event.target.value})}
                    options={upTo(active, choose.max)}
                  />
                </Field>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
