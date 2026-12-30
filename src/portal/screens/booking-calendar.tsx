import {keepPreviousData, useQuery} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import type {CalendarBooking} from '../../lib/booking';
import {BOOKING_STATUS, formatTime, formatTimeRange, localDateKey, tagClass} from '../booking-shared';
import {CALENDAR_MODES, type CalendarMode, calendarTitle, firstMode, stepAnchor, visibleDays, visibleRange} from '../calendar-dates';
import {bookingCalendarQuery, bookingSettingsQuery} from '../queries';
import {Button, ErrorNote, IconButton, LoadingBlock, Notice, SegmentedControl} from '../ui';
import {useBookingDrag} from './calendar-drag';

const MODE_LABELS: Record<CalendarMode, string> = {
  month: 'Month',
  week: 'Week',
  day: 'Day',
};
const STEP_LABELS: Record<CalendarMode, string> = {
  month: 'month',
  week: 'week',
  day: 'day',
};
/** Chips a month cell shows before "+N more". */
const MONTH_CHIPS = 3;
/** More hours than this scroll inside the grid (its height in bookings-calendar.css). */
const GRID_HOURS = 12;
/** Shorter than this: a one-line chip in the time grid. */
const COMPACT_MIN = 45;
/** The least a booking takes in the time grid, so its one line can be read; what starts within it goes beside it. */
const SHOWN_MIN = 25;

const weekdayShort = new Intl.DateTimeFormat(undefined, {weekday: 'short'});
const dayLong = new Intl.DateTimeFormat(undefined, {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
});
const hourLabel = new Intl.DateTimeFormat(undefined, {hour: 'numeric'});

const describe = (b: CalendarBooking) =>
  `${formatTimeRange(b.startsAt, b.endsAt)}, ${b.appointment.title} with ${b.invitee.name}, ${BOOKING_STATUS[b.status]?.label ?? b.status}`;

/** Positions a time-grid event through CSS variables (the CSSOM; the CSP forbids `style=""`). */
const place = (vars: Record<string, number>) => (el: HTMLElement | null) => {
  if (!el) return;
  for (const [name, value] of Object.entries(vars)) el.style.setProperty(`--${name}`, String(value));
};

/** The time now, once a minute: the now line and today's highlight. */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * The bookings calendar (`/dashboard/bookings?view=calendar`): Month, Week and Day, in the
 * admin's zone. Cancelled bookings are left out. A booking opens the same details drawer as the
 * list (`onOpen`). One request per visible range, at most 42 days and 500 bookings. In Week and Day a
 * booking can be dragged to another time (calendar-drag.tsx).
 */
export function BookingCalendar({tz, onOpen}: {tz: string; onOpen: (id: number) => void}) {
  const [mode, setMode] = useState<CalendarMode>(firstMode);
  const [anchor, setAnchor] = useState(() => new Date());
  const now = useNow();
  const settings = useQuery(bookingSettingsQuery);
  const weekStartsOn = settings.data?.settings.weekStartsOn ?? 1;
  const range = visibleRange(mode, anchor, weekStartsOn);
  const query = useQuery({
    ...bookingCalendarQuery({...range, tz}),
    // The first day of the week decides which days to ask for.
    enabled: !settings.isPending,
    placeholderData: keepPreviousData,
  });
  const items = query.data?.items ?? [];

  const byDay = new Map<string, CalendarBooking[]>();
  for (const b of items) {
    const key = localDateKey(b.startsAt);
    const list = byDay.get(key);
    if (list) list.push(b);
    else byDay.set(key, [b]);
  }

  const days = visibleDays(mode, anchor, weekStartsOn);
  const todayKey = localDateKey(now);
  const openDay = (day: Date) => {
    setAnchor(day);
    setMode('day');
  };
  const has = (status: string) => items.some(b => BOOKING_STATUS[b.status]?.data === status);
  const hints = [
    `Times in ${tz.replaceAll('_', ' ')}.`,
    has('pending') && 'Dashed: not confirmed yet.',
    has('no-show') && 'Crossed out: no-show.',
    mode !== 'month' && items.some(b => b.canMove) && 'Drag a booking to move it (on a touch screen, hold it first), or open it and choose Move.',
  ].filter(Boolean);
  const inView = items.filter(b => mode !== 'month' || new Date(b.startsAt).getMonth() === anchor.getMonth()).length;

  return (
    <section className="cal" aria-label="Bookings calendar" aria-busy={query.isFetching || undefined}>
      <div className="cal-toolbar">
        <div className="cal-nav">
          <Button variant="secondary" size="sm" onClick={() => setAnchor(new Date())}>
            Today
          </Button>
          <IconButton icon="chevron-left" size="sm" label={`Previous ${STEP_LABELS[mode]}`} onClick={() => setAnchor(a => stepAnchor(mode, a, -1))} />
          <IconButton icon="chevron-right" size="sm" label={`Next ${STEP_LABELS[mode]}`} onClick={() => setAnchor(a => stepAnchor(mode, a, 1))} />
          <h3 className="cal-title" aria-live="polite">
            {calendarTitle(mode, anchor, weekStartsOn)}
          </h3>
          {query.data && (
            <span className="cal-count">
              <span className="num">{inView}</span> booking
              {inView === 1 ? '' : 's'}
            </span>
          )}
        </div>
        <SegmentedControl
          label="Calendar view"
          value={mode}
          onChange={setMode}
          options={CALENDAR_MODES.map(m => ({
            value: m,
            label: MODE_LABELS[m],
          }))}
        />
      </div>

      {query.data?.truncated && (
        <Notice tone="warning" title="Too many bookings to show at once">
          Only the first 500 are on the calendar. {mode === 'month' ? 'Switch to Week or Day, or use the list.' : 'The list has them all.'}
        </Notice>
      )}

      {query.error && !query.data ? (
        <ErrorNote error={query.error} />
      ) : query.isPending ? (
        <LoadingBlock rows={6} />
      ) : mode === 'month' ? (
        <MonthGrid days={days} anchor={anchor} todayKey={todayKey} byDay={byDay} onOpen={onOpen} onOpenDay={openDay} />
      ) : (
        <TimeGrid days={days} todayKey={todayKey} now={now} byDay={byDay} onOpen={onOpen} onOpenDay={openDay} single={mode === 'day'} range={{...range, tz}} />
      )}
      {query.data && <p className="cal-hint">{hints.join(' ')}</p>}
      {query.error && query.data && <ErrorNote error={query.error} />}
    </section>
  );
}

function MonthGrid({
  days,
  anchor,
  todayKey,
  byDay,
  onOpen,
  onOpenDay,
}: {
  days: Date[];
  anchor: Date;
  todayKey: string;
  byDay: Map<string, CalendarBooking[]>;
  onOpen: (id: number) => void;
  onOpenDay: (day: Date) => void;
}) {
  const weeks = Array.from({length: days.length / 7}, (_, i) => days.slice(i * 7, i * 7 + 7));
  return (
    <div className="cal-month-wrap">
      <table className="cal-month">
        <thead>
          <tr>
            {weeks[0]!.map(day => (
              <th
                key={day.getDay()}
                scope="col"
                abbr={new Intl.DateTimeFormat(undefined, {
                  weekday: 'long',
                }).format(day)}>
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
                const outside = day.getMonth() !== anchor.getMonth();
                const shown = list.length > MONTH_CHIPS + 1 ? list.slice(0, MONTH_CHIPS) : list;
                const more = list.length - shown.length;
                return (
                  <td key={key} className="cal-cell" data-outside={outside || undefined} data-today={key === todayKey || undefined}>
                    <button
                      type="button"
                      className="cal-daynum num"
                      aria-label={`${dayLong.format(day)}${key === todayKey ? ' (today)' : ''}: ${list.length} booking${list.length === 1 ? '' : 's'}. Open the day.`}
                      onClick={() => onOpenDay(day)}>
                      {day.getDate()}
                    </button>
                    {shown.length > 0 && (
                      <ul className="cal-chips">
                        {shown.map(b => (
                          <li key={b.id}>
                            <button
                              type="button"
                              className={`cal-chip ${tagClass(b.appointment)}`}
                              data-status={BOOKING_STATUS[b.status]?.data}
                              aria-label={describe(b)}
                              title={describe(b)}
                              onClick={() => onOpen(b.id)}>
                              <i className="cal-dot" aria-hidden="true" />
                              <span className="cal-chip-time num">{formatTime(b.startsAt)}</span>
                              <span className="cal-chip-text">{b.invitee.name}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {more > 0 && (
                      <button
                        type="button"
                        className="cal-more"
                        onClick={() => onOpenDay(day)}
                        aria-label={`${more} more on ${dayLong.format(day)}. Open the day.`}>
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
  );
}

type Laid = {
  b: CalendarBooking;
  top: number;
  len: number;
  lane: number;
  lanes: number;
};

/** Side-by-side lanes for overlapping bookings of one day (minutes from the grid's start). */
function layDay(list: CalendarBooking[], day: Date, startHour: number, endHour: number): Laid[] {
  const key = localDateKey(day);
  const min = startHour * 60;
  const max = endHour * 60;
  // Wall-clock minutes of that day (right on a daylight-saving day too); past midnight = the day's end.
  const minuteOf = (d: Date, fallback: number) => (localDateKey(d) === key ? d.getHours() * 60 + d.getMinutes() : fallback);
  const spans = list
    .map(b => {
      const s = Math.max(min, minuteOf(new Date(b.startsAt), min));
      const e = Math.min(max, minuteOf(new Date(b.endsAt), max));
      return {b, s, e: Math.max(e, s + SHOWN_MIN)};
    })
    .sort((x, y) => x.s - y.s || y.e - x.e);
  const out: Laid[] = [];
  let cluster: {item: Laid; e: number}[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const lanes = Math.max(1, ...cluster.map(c => c.item.lane + 1));
    for (const c of cluster) c.item.lanes = lanes;
    cluster = [];
  };
  for (const span of spans) {
    if (span.s >= clusterEnd) {
      flush();
      clusterEnd = -1;
    }
    const taken = new Set(cluster.filter(c => c.e > span.s).map(c => c.item.lane));
    let lane = 0;
    while (taken.has(lane)) lane++;
    const item: Laid = {
      b: span.b,
      top: (span.s - min) / 60,
      len: (span.e - span.s) / 60,
      lane,
      lanes: 1,
    };
    cluster.push({item, e: span.e});
    out.push(item);
    clusterEnd = Math.max(clusterEnd, span.e);
  }
  flush();
  return out;
}

function TimeGrid({
  days,
  todayKey,
  now,
  byDay,
  onOpen,
  onOpenDay,
  single,
  range,
}: {
  days: Date[];
  todayKey: string;
  now: Date;
  byDay: Map<string, CalendarBooking[]>;
  onOpen: (id: number) => void;
  onOpenDay: (day: Date) => void;
  single: boolean;
  range: {from: string; to: string; tz: string};
}) {
  // 8:00–18:00 by default, widened to fit every booking in view.
  let startHour = 8;
  let endHour = 18;
  for (const day of days) {
    for (const b of byDay.get(localDateKey(day)) ?? []) {
      const s = new Date(b.startsAt);
      const e = new Date(b.endsAt);
      startHour = Math.min(startHour, s.getHours());
      endHour = Math.max(endHour, localDateKey(e) !== localDateKey(s) ? 24 : e.getHours() + (e.getMinutes() ? 1 : 0));
    }
  }
  const hours = Array.from({length: endHour - startHour}, (_, i) => startHour + i);
  const nowHours = now.getHours() + now.getMinutes() / 60;
  const body = useRef<HTMLDivElement | null>(null);
  const {dragged, onPointerDown} = useBookingDrag({body, startHour, endHour, range});

  return (
    <div className="cal-time" data-days={days.length} data-scrolls={hours.length > GRID_HOURS || undefined}>
      <div className="cal-time-head">
        <span className="cal-gutter-head" aria-hidden="true" />
        {days.map(day => {
          const key = localDateKey(day);
          const count = byDay.get(key)?.length ?? 0;
          const label = `${dayLong.format(day)}${key === todayKey ? ' (today)' : ''}: ${count} booking${count === 1 ? '' : 's'}`;
          return single ? (
            <span key={key} className="cal-col-head" data-today={key === todayKey || undefined}>
              <span className="cal-col-weekday">{weekdayShort.format(day)}</span>
              <span className="cal-col-date num">{day.getDate()}</span>
            </span>
          ) : (
            <button
              key={key}
              type="button"
              className="cal-col-head"
              data-today={key === todayKey || undefined}
              aria-label={`${label}. Open the day.`}
              onClick={() => onOpenDay(day)}>
              <span className="cal-col-weekday">{weekdayShort.format(day)}</span>
              <span className="cal-col-date num">{day.getDate()}</span>
            </button>
          );
        })}
      </div>
      <div
        className="cal-time-body"
        data-dragging={(dragged && !dragged.dropped) || undefined}
        ref={el => {
          body.current = el;
          place({hours: hours.length})(el);
        }}>
        <div className="cal-gutter" aria-hidden="true">
          {hours.map(h => (
            <span key={h} className="cal-hour">
              {hourLabel.format(new Date(2000, 0, 1, h))}
            </span>
          ))}
        </div>
        {days.map(day => {
          const key = localDateKey(day);
          const laid = layDay(byDay.get(key) ?? [], day, startHour, endHour);
          const isToday = key === todayKey;
          return (
            <div key={key} className="cal-col" data-day={key} data-today={isToday || undefined}>
              <ul className="cal-events" aria-label={dayLong.format(day)}>
                {laid.map(({b, top, len, lane, lanes}) => {
                  const compact = len * 60 < COMPACT_MIN;
                  return (
                    <li key={b.id} className="cal-event-slot" ref={place({top, len, lane, lanes})}>
                      <button
                        type="button"
                        className={`cal-event ${tagClass(b.appointment)}`}
                        data-status={BOOKING_STATUS[b.status]?.data}
                        data-compact={compact || undefined}
                        data-movable={b.canMove || undefined}
                        data-lifted={dragged?.booking.id === b.id || undefined}
                        onPointerDown={event => onPointerDown(event, b)}
                        aria-label={describe(b)}
                        title={describe(b)}
                        onClick={() => onOpen(b.id)}>
                        <span className="cal-event-title">{compact ? `${formatTime(b.startsAt)} · ${b.invitee.name}` : b.invitee.name}</span>
                        {!compact && (
                          <>
                            <span className="cal-event-time num">{formatTimeRange(b.startsAt, b.endsAt)}</span>
                            <span className="cal-event-sub">{b.appointment.title}</span>
                          </>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {dragged?.at.day === key && (
                <div
                  className={`cal-drop ${tagClass(dragged.booking.appointment)}`}
                  data-state={dragged.at.state}
                  ref={place({top: dragged.at.minute / 60 - startHour, len: Math.min(endHour - dragged.at.minute / 60, Math.max(SHOWN_MIN / 60, (Date.parse(dragged.booking.endsAt) - Date.parse(dragged.booking.startsAt)) / 3_600_000))})}>
                  <strong className="num">{formatTime(dragged.at.start)}</strong>
                  <span>{dragged.at.state === 'taken' ? 'Not free' : dragged.booking.invitee.name}</span>
                </div>
              )}
              {isToday && nowHours >= startHour && nowHours < endHour && (
                <span className="cal-now" aria-hidden="true" ref={place({top: nowHours - startHour})} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
