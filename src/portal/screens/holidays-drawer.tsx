import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useEffect, useMemo, useState} from 'react';

import {BOOKING_LIMITS as L, type ScheduleSummary} from '../../lib/booking';
import {holidayCountriesQuery, holidaysQuery, hoursApi} from '../hours-api';
import {scheduleQuery} from '../queries';
import {Button, Checkbox, Drawer, EmptyState, ErrorNote, Field, LoadingBlock, Notice, Select, useToast} from '../ui';

/**
 * "Add public holidays" on Availability: a country and years, the list with ticks, and the ticked ones become closed
 * dates of every schedule, or of one (`POST /site-api/schedules/:id/holidays`, once per schedule). A date a schedule already has is shown as done and
 * never added again. Holidays only some regions keep start without a tick.
 */

const dayFormat = new Intl.DateTimeFormat(undefined, {weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'});
const countryName = (code: string) => {
  try {
    return new Intl.DisplayNames(undefined, {type: 'region'}).of(code) ?? code;
  } catch {
    return code;
  }
};
/** The browser's own country, when its language says one (`en-GB`). */
const homeCountry = () => /-([A-Z]{2})\b/.exec(navigator.language)?.[1] ?? '';

export function HolidaysDrawer({open, schedules, onClose}: {open: boolean; schedules: ScheduleSummary[]; onClose: () => void}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const thisYear = new Date().getFullYear();
  const [scheduleId, setScheduleId] = useState(0);
  /** Into every schedule of this host: a holiday is one for all their hours. */
  const [all, setAll] = useState(true);
  const everywhere = all && schedules.length > 1;
  const [country, setCountry] = useState('');
  const [years, setYears] = useState<number[]>([]);
  /** What the host changed by hand, by date; else a whole-country holiday is ticked. */
  const [ticks, setTicks] = useState<Record<string, boolean>>({});

  const countries = useQuery({...holidayCountriesQuery, enabled: open});
  const offered = useMemo(() => [...(countries.data?.countries ?? [])].map(value => ({value, label: countryName(value)})).sort((a, b) => a.label.localeCompare(b.label)), [countries.data]);
  const yearChoices = [thisYear, thisYear + 1, thisYear + 2].filter(y => countries.data && y >= countries.data.from && y <= countries.data.to);
  const list = useQuery({...holidaysQuery(country, years), enabled: open && Boolean(country) && years.length > 0});
  const schedule = useQuery({...scheduleQuery(scheduleId), enabled: open && scheduleId > 0 && !everywhere});

  const save = useMutation({
    // One after the other: a second press after a failure adds only what is missing.
    mutationFn: async (dates: string[]) => {
      let added = 0;
      for (const id of everywhere ? schedules.map(s => s.id) : [scheduleId]) added = Math.max(added, (await hoursApi.addHolidays(id, dates)).added);
      return {added};
    },
    onSettled: () => queryClient.invalidateQueries({queryKey: ['schedules']}),
    onSuccess: ({added}) => {
      const days = added === 1 ? '1 day' : `${added} days`;
      if (everywhere) {
        toast.success(added ? `${days} off added to all schedules.` : 'Those days were already in the schedules.');
        onClose();
        return;
      }
      const name = schedules.find(s => s.id === scheduleId)?.name ?? 'the schedule';
      toast.success(added ? `${days} off added to “${name}”.` : 'Those days were already in this schedule.');
      onClose();
    },
  });

  useEffect(() => {
    if (!open) return;
    setScheduleId((schedules.find(s => s.isDefault) ?? schedules[0])?.id ?? 0);
    // Late in the year, the next one is what people came for.
    setYears(new Date().getMonth() >= 9 ? [thisYear, thisYear + 1] : [thisYear]);
    setTicks({});
    setAll(true);
    save.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!country && countries.data?.countries.includes(homeCountry())) setCountry(homeCountry());
  }, [country, countries.data]);

  /** One line per date still to come: two holidays on one day are one day off. */
  const days = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    const out = new Map<string, {date: string; names: string[]; regions: string[] | null}>();
    for (const h of list.data?.items ?? []) {
      if (h.date < today) continue;
      const day = out.get(h.date) ?? {date: h.date, names: [], regions: []};
      if (!day.names.includes(h.name)) day.names.push(h.name);
      day.regions = h.regions.length && day.regions ? [...new Set([...day.regions, ...h.regions])] : null;
      out.set(h.date, day);
    }
    return [...out.values()];
  }, [list.data]);
  const has = useMemo(() => new Set(everywhere ? [] : schedule.data?.schedule.dateOverrides.map(o => o.date)), [schedule.data, everywhere]);
  /** Changed to other hours, not closed. */
  const otherHours = useMemo(() => new Set(everywhere ? [] : schedule.data?.schedule.dateOverrides.filter(o => !o.closed).map(o => o.date)), [schedule.data, everywhere]);
  const ticked = (d: (typeof days)[number]) => !has.has(d.date) && (ticks[d.date] ?? d.regions === null);
  const chosen = days.filter(ticked).map(d => d.date);
  const free = days.filter(d => !has.has(d.date));
  const tooMany = chosen.length + has.size > L.dateOverrides;

  const close = () => {
    if (!save.isPending) onClose();
  };
  return (
    <Drawer
      open={open}
      onClose={close}
      dismissible={!save.isPending}
      title="Add public holidays"
      description="The days you tick become days off in the schedules, where you can change them later. Appointments with their own custom hours are not changed."
      onSubmit={event => {
        event.preventDefault();
        if (chosen.length && !tooMany) save.mutate(chosen);
      }}
      footer={
        <>
          <Button variant="secondary" onClick={close} disabled={save.isPending}>
            Cancel
          </Button>
          <Button type="submit" pending={save.isPending} pendingLabel="Adding…" disabled={!chosen.length || tooMany || (!everywhere && !schedule.data) || list.isPending}>
            {chosen.length ? `Add ${chosen.length} as days off` : 'Add as days off'}
          </Button>
        </>
      }>
      {countries.isLoadingError ? (
        <ErrorNote error={countries.error} title="The countries could not load" />
      ) : countries.isPending ? (
        <LoadingBlock rows={4} />
      ) : (
        <div className="form-stack">
          {schedules.length > 1 && <Checkbox label="Add to all schedules" description="A day a schedule already has stays as it is." checked={all} onChange={setAll} />}
          {!everywhere && (
            <Field id="f-holiday-schedule" label="Schedule">
              <Select id="f-holiday-schedule" value={String(scheduleId)} onChange={event => setScheduleId(Number(event.target.value))} options={schedules.map(s => ({value: String(s.id), label: s.name}))} />
            </Field>
          )}
          <Field id="f-holiday-country" label="Country">
            <Select
              id="f-holiday-country"
              value={country}
              onChange={event => {
                setCountry(event.target.value);
                setTicks({});
              }}
              options={[{value: '', label: 'Choose a country'}, ...offered]}
            />
          </Field>
          <fieldset className="holiday-years">
            <legend>Years</legend>
            {yearChoices.map(y => (
              <Checkbox key={y} label={String(y)} checked={years.includes(y)} onChange={on => setYears(current => (on ? [...current, y].sort() : current.filter(x => x !== y)))} />
            ))}
          </fieldset>
          {schedule.error && <ErrorNote error={schedule.error} title="The schedule could not load" />}
          {!country || !years.length ? null : list.error ? (
            <ErrorNote error={list.error} title="The holidays could not load" />
          ) : list.isPending || (!everywhere && schedule.isPending) ? (
            <LoadingBlock rows={6} />
          ) : !days.length ? (
            <EmptyState icon="calendar" title="No holidays left in these years">
              Choose another year.
            </EmptyState>
          ) : (
            <>
              <p className="muted">Check the list before you add it: governments sometimes move or add a day, and “estimated” ones depend on the moon.</p>
              {free.length > 0 && (
                <div className="holiday-all">
                  <Button size="sm" variant="ghost" onClick={() => setTicks(Object.fromEntries(free.map(d => [d.date, true])))}>
                    Tick all
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setTicks(Object.fromEntries(free.map(d => [d.date, false])))}>
                    Untick all
                  </Button>
                </div>
              )}
              <ul className="holiday-list">
                {days.map(d => (
                  <li key={d.date}>
                    <Checkbox
                      label={d.names.join(' / ')}
                      description={[
                        dayFormat.format(new Date(`${d.date}T00:00:00Z`)),
                        d.regions ? `Only in ${d.regions.slice(0, 4).join(', ')}${d.regions.length > 4 ? ` and ${d.regions.length - 4} more` : ''}` : '',
                        has.has(d.date) ? (otherHours.has(d.date) ? 'This schedule has its own hours that day, so you stay open' : 'Already in this schedule') : '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                      checked={(has.has(d.date) && !otherHours.has(d.date)) || ticked(d)}
                      disabled={has.has(d.date)}
                      onChange={on => setTicks(current => ({...current, [d.date]: on}))}
                    />
                  </li>
                ))}
              </ul>
              {tooMany && <Notice tone="warning" title="Too many dates">{`A schedule keeps at most ${L.dateOverrides} special dates. Untick some, or remove past ones from the schedule.`}</Notice>}
            </>
          )}
          {save.error && <ErrorNote error={save.error} title="Not added" />}
        </div>
      )}
    </Drawer>
  );
}
