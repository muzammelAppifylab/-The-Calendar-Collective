import {keepPreviousData, useQuery} from '@tanstack/react-query';
import {type KeyboardEvent, type ReactNode, useEffect, useRef, useState} from 'react';

import type {MyBooking} from '../../lib/booking';
import {BOOKING_STATUS, BookingStatusBadge, formatDay, formatTime, formatTimeRange, localDateKey} from '../booking-shared';
import {addDays, calendarTitle, startOfDay, stepAnchor, visibleDays, visibleRange} from '../calendar-dates';
import {bookingSettingsQuery, browserTimeZone, myCalendarQuery} from '../queries';
import {Button, Card, DefinitionList, Drawer, ErrorNote, IconButton, LoadingBlock, Notice} from '../ui';

/** Bookings a cell shows before "+N more", and dots on a phone. */
const CHIPS = 3;
const ARROWS: Record<string, number> = {ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7};

const weekdayShort = new Intl.DateTimeFormat(undefined, {weekday: 'short'});
const weekdayLong = new Intl.DateTimeFormat(undefined, {weekday: 'long'});
const dayLong = new Intl.DateTimeFormat(undefined, {weekday: 'long', day: 'numeric', month: 'long'});

const countOf = (n: number) => `${n} booking${n === 1 ? '' : 's'}`;
const describe = (b: MyBooking) => `${formatTimeRange(b.startsAt, b.endsAt)}, ${b.appointment.title}${b.host ? ` with ${b.host}` : ''}, ${BOOKING_STATUS[b.status]?.label ?? b.status}`;

/**
 * `/dashboard/my-bookings?view=calendar`: the signed-in person's own bookings on a month, in their browser's zone,
 * cancelled ones muted. Choosing a day lists its bookings under the month, as in the list; pressing a booking opens
 * it with the same buttons. One request per month shown.
 */
export function MyBookingsCalendar({
  row,
  actions,
  whereOf,
  joinError,
}: {
  row: (b: MyBooking) => ReactNode;
  actions: (b: MyBooking) => ReactNode;
  whereOf: (b: MyBooking) => string;
  joinError: Error | null;
}) {
  // The chosen day decides the month too.
  const [chosen, setChosen] = useState(() => startOfDay(new Date()));
  const [openId, setOpenId] = useState<number | null>(null);
  const settings = useQuery(bookingSettingsQuery);
  const weekStartsOn = settings.data?.settings.weekStartsOn ?? 1;
  const query = useQuery({
    ...myCalendarQuery({...visibleRange('month', chosen, weekStartsOn), tz: browserTimeZone()}),
    // The first day of the week decides which days to ask for.
    enabled: !settings.isPending,
    placeholderData: keepPreviousData,
  });

  // An arrow key moves the focus with the day, also into another month.
  const chosenButton = useRef<HTMLButtonElement | null>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    if (moveFocus.current) chosenButton.current?.focus();
    moveFocus.current = false;
  }, [chosen]);
  const onDayKey = (event: KeyboardEvent) => {
    const by = ARROWS[event.key];
    if (!by || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    moveFocus.current = true;
    setChosen(day => addDays(day, by));
  };

  const today = startOfDay(new Date());
  const todayKey = localDateKey(today);
  const chosenKey = localDateKey(chosen);
  /** Another month opens on today when it holds it, else on its first day. */
  const step = (by: 1 | -1) => {
    setOpenId(null);
    setChosen(day => {
      const first = stepAnchor('month', day, by);
      return first.getMonth() === today.getMonth() && first.getFullYear() === today.getFullYear() ? today : first;
    });
  };

  const items = query.data?.items ?? [];
  const byDay = new Map<string, MyBooking[]>();
  for (const b of items) {
    const key = localDateKey(b.startsAt);
    const list = byDay.get(key);
    if (list) list.push(b);
    else byDay.set(key, [b]);
  }
  const days = visibleDays('month', chosen, weekStartsOn);
  const weeks = Array.from({length: days.length / 7}, (_, i) => days.slice(i * 7, i * 7 + 7));
  const ofDay = byDay.get(chosenKey) ?? [];
  // Read from the answer, so it follows a cancel or a move.
  const open = items.find(b => b.id === openId);

  if (query.error && !query.data) return <ErrorNote error={query.error} />;
  if (settings.isPending || query.isPending) return <LoadingBlock rows={6} />;
  return (
    <section className="cal cal-mine" aria-label="Your bookings by month" aria-busy={query.isFetching || undefined}>
      <div className="cal-toolbar">
        <div className="cal-nav">
          <Button variant="secondary" size="sm" onClick={() => {
              setOpenId(null);
              setChosen(today);
            }}>
            Today
          </Button>
          <IconButton icon="chevron-left" size="sm" label="Previous month" onClick={() => step(-1)} />
          <IconButton icon="chevron-right" size="sm" label="Next month" onClick={() => step(1)} />
          <h3 className="cal-title" aria-live="polite">
            {calendarTitle('month', chosen)}
          </h3>
        </div>
      </div>
      {query.data?.truncated && (
        <Notice tone="warning" title="Too many bookings to show at once">
          Only the first ones of these weeks are on the calendar. The list has them all.
        </Notice>
      )}
      {query.error && <ErrorNote error={query.error} />}

      <div className="cal-month-wrap">
        <table className="cal-month">
          <thead>
            <tr>
              {weeks[0]!.map(day => (
                <th key={day.getDay()} scope="col" abbr={weekdayLong.format(day)}>
                  {weekdayShort.format(day)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map(week => (
              <tr key={localDateKey(week[0]!)}>
                {week.map(day => {
                  const key = localDateKey(day);
                  const list = byDay.get(key) ?? [];
                  const shown = list.length > CHIPS + 1 ? list.slice(0, CHIPS) : list;
                  const more = list.length - shown.length;
                  const isChosen = key === chosenKey;
                  return (
                    <td key={key} className="cal-cell" data-outside={day.getMonth() !== chosen.getMonth() || undefined} data-today={key === todayKey || undefined}>
                      <button
                        type="button"
                        ref={isChosen ? chosenButton : undefined}
                        className="cal-daynum num"
                        aria-pressed={isChosen}
                        // One stop for Tab; the arrow keys go from day to day.
                        tabIndex={isChosen ? 0 : -1}
                        aria-label={`${dayLong.format(day)}${key === todayKey ? ' (today)' : ''}: ${countOf(list.length)}`}
                        onKeyDown={onDayKey}
                        onClick={() => setChosen(day)}>
                        {day.getDate()}
                        <span className="cal-marks" aria-hidden="true">
                          {list.slice(0, CHIPS).map(b => (
                            <i key={b.id} className="cal-dot" data-status={BOOKING_STATUS[b.status]?.data} />
                          ))}
                        </span>
                      </button>
                      {shown.length > 0 && (
                        <ul className="cal-chips">
                          {shown.map(b => (
                            <li key={b.id}>
                              <button type="button" className="cal-chip" data-status={BOOKING_STATUS[b.status]?.data} aria-label={describe(b)} title={describe(b)} onClick={() => setOpenId(b.id)}>
                                <i className="cal-dot" aria-hidden="true" />
                                <span className="cal-chip-time num">{formatTime(b.startsAt)}</span>
                                <span className="cal-chip-text">{b.appointment.title}</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      {more > 0 && (
                        <button type="button" className="cal-more" onClick={() => setChosen(day)} aria-label={`${more} more on ${dayLong.format(day)}. Show the day under the calendar.`}>
                          +{more} more
                        </button>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="cal-day-title" aria-live="polite">
        {`${dayLong.format(chosen)}: ${ofDay.length ? countOf(ofDay.length) : 'no bookings'}`}
      </h3>
      {joinError && !open && <ErrorNote error={joinError} />}
      {ofDay.length > 0 && (
        <Card flush>
          <ul className="list" aria-label={`Your bookings on ${dayLong.format(chosen)}`}>
            {ofDay.map(row)}
          </ul>
        </Card>
      )}

      {open && (
        <Drawer open onClose={() => setOpenId(null)} title={open.appointment.title} description={`${formatDay(open.startsAt)}, ${formatTimeRange(open.startsAt, open.endsAt)}`}>
          <div className="form-stack">
            <DefinitionList
              items={[
                {label: 'Status', value: <BookingStatusBadge status={open.status} />},
                ...(open.host ? [{label: 'With', value: open.host}] : []),
                {label: 'Where', value: whereOf(open)},
              ]}
            />
            {joinError && <ErrorNote error={joinError} />}
            <div className="my-booking-actions">{actions(open)}</div>
          </div>
        </Drawer>
      )}
    </section>
  );
}
