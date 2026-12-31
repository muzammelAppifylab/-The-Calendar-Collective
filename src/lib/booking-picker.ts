/**
 * BROWSER: the month calendar + time list of the booking pages (`/book/<slug>/`, the
 * reschedule step of `/book/manage/<token>/`, `/embed/<slug>/`). Markup and classes follow
 * docs/design/DESIGN-SYSTEM.md › 6.2–6.4 (`src/styles/booking.css`).
 *
 * The server renders the empty shell (`[data-cal]`, `[data-slots]`); this fills it in with
 * `textContent` / `createElement` only (never HTML from data). Times come from the public
 * slots route (`GET /site-api/appointments/:slug/slots?from=&to=&tz=`) in the visitor's own
 * time zone (Intl), one request per month shown, cached per month + zone.
 *
 * Times read in 12 h or 24 h: the visitor's choice from the toggle in the times column,
 * remembered in localStorage (`bk:time-format`), else their locale's habit.
 *
 * Keyboard (roving tabindex, one day tabbable): ←/→ day, ↑/↓ week, Home/End start/end of
 * week, PageUp/PageDown previous/next month (same day, clamped), Enter/Space select. Moving
 * into another month loads it.
 */
import type {AwayNotice, Slot, SlotDay, SlotsAnswer} from './booking';
import {showNobody} from './booking-ask';
import {weekdaySpan} from './booking-window';
import {LANG_PARAM, languageOf} from './i18n/languages';
import {isRtl, languageHeader, pageTag, SLOT, t, withNodes} from './i18n/page';
import {LINK_HEADER} from './one-off-link';
import {siteFetch} from '../platform/browser';

export interface PickerOptions {
  /** The element holding `[data-cal]` and `[data-slots]`. */
  root: HTMLElement;
  slug: string;
  /** Another address to read the times from (moving one's own booking); the service's public one otherwise. */
  slotsPath?: string;
  /** The single-use link the page was opened with: a one-off meeting shows no times without it. */
  linkToken?: () => string | null;
  /** Seats per time (1 = one-to-one): group times show the seat meter. */
  capacity: number;
  /** The day a week starts on, 0 = Sunday … 6 = Saturday (Booking settings). Default Monday. */
  weekStartsOn?: number;
  /** Days ahead people may book (the calendar stops there). */
  windowDays: number;
  /** The service's zone when `windowDays` counts Mondays to Fridays there. */
  weekdaysIn?: string | null;
  /**
   * The service's own first and last bookable day (`YYYY-MM-DD`, in ITS zone): both set, they replace `windowDays`. A
   * visitor elsewhere may see a time of theirs a day off, so the calendar reaches one day further each way.
   */
  firstDay?: string | null;
  lastDay?: string | null;
  /** No time from this moment on is offered (a move: the membership it was booked with ends): the calendar stops there. */
  endsAt?: string | null;
  /** The one zone its times are shown in, whatever the visitor's own: no select. */
  fixedZone?: string | null;
  /** The zone its times are first shown in, when not the visitor's own (a move: the booking's); they can still choose another. */
  startZone?: string | null;
  /** Two-column time list (embed). */
  twoColumns?: boolean;
  /** Label of the in-row button on the selected time. */
  nextLabel?: string;
  /** A time to select once its month has loaded (`?start=` after signing in). */
  initialStart?: string | null;
  /** What became of `initialStart`: its slot, or null when it is gone. Without it, the calendar says so itself. */
  onInitial?: (slot: Slot | null, timezone: string) => void;
  /**
   * The duration the times are for (one of the appointment's, minutes; `?duration=` on the slots read);
   * null or missing = its default. Read on every load: call `refresh()` after it changes.
   */
  duration?: () => number | null;
  /** More of what the times are for (who joins, …): added to every read. Call `reload()` after it changes. */
  extra?: () => Record<string, string>;
  /** The place of the answer that picks who the client can meet (`src/lib/booking-ask.ts`). */
  match?: () => number | null;
  /**
   * Where the time zone select lives (the booking page's details column: a globe row with
   * an always-visible select). Without it, a "Times in … · change" line sits under the grid.
   */
  tzHost?: HTMLElement | null;
  onSelect?: (slot: Slot | null, timezone: string) => void;
  onNext: (slot: Slot, timezone: string) => void;
}

export interface Picker {
  timezone: () => string;
  /** Forget loaded times (after "that time was just taken") and load the month again. */
  refresh: () => void;
  /** The duration changed: deselect the time and load the month for it (times already read for it are kept). */
  reload: () => void;
  /** Move keyboard focus back to the selected time (after "Change time"). */
  focusSelected: () => void;
}

/* ------------------------------------------------------------------ dates -- */

/** The visitor's zone, as the browser reports it; UTC when it can't. */
export function detectTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The zone the times open in: the only one, the one asked for (when this browser knows it), else the visitor's own. */
export function openingZone({fixedZone, startZone}: Pick<PickerOptions, 'fixedZone' | 'startZone'>): string {
  if (fixedZone) return fixedZone;
  try {
    if (startZone) {
      new Intl.DateTimeFormat('en', {timeZone: startZone});
      return startZone;
    }
  } catch {
    // Not known here.
  }
  return detectTimeZone();
}

/** Every zone the browser knows (for the "change" select), or just the given ones. */
export function timeZones(current: string): string[] {
  const supported = (Intl as unknown as {supportedValuesOf?: (key: string) => string[]}).supportedValuesOf;
  let list: string[] = [];
  try {
    list = supported ? supported('timeZone') : [];
  } catch {
    list = [];
  }
  if (!list.includes(current)) list = [current, ...list];
  if (!list.includes('UTC')) list.push('UTC');
  return list;
}

export const pad = (n: number) => String(n).padStart(2, '0');
export const toDate = (iso: string) => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
export const addDays = (iso: string, days: number) => {
  const d = toDate(iso);
  d.setUTCDate(d.getUTCDate() + days);
  return toIso(d);
};
const monthOf = (iso: string) => iso.slice(0, 7);
const daysInMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).getUTCDate();
};
const addMonths = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m! - 1 + n, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
};
/** How far into its week a day is: 0 = the first day of the week … 6. */
const weekdayOf = (iso: string, weekStartsOn: number) => (toDate(iso).getUTCDay() - weekStartsOn + 7) % 7;

/** Today's date in a zone, `YYYY-MM-DD`. */
export function todayIn(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date());
  } catch {
    return toIso(new Date());
  }
}

/** The calendar date of an instant in a zone. */
export function dateIn(instant: string | Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(instant));
  } catch {
    return toIso(new Date(instant));
  }
}

export const fmt = (options: Intl.DateTimeFormatOptions) => {
  try {
    return new Intl.DateTimeFormat(pageTag(), options);
  } catch {
    return new Intl.DateTimeFormat('en-GB', options);
  }
};

/** "Thursday 6 November" (a calendar date, no zone maths). */
export const longDate = (iso: string) => fmt({weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC'}).format(toDate(iso));
/** "Thu 6 Nov". */
export const shortDate = (iso: string) => fmt({weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC'}).format(toDate(iso));
/* ---- 12 h / 24 h: the visitor's choice, remembered; else the locale's habit ---- */
const HOUR_KEY = 'bk:time-format';
let hourPref: boolean | null = null;

function localeHour12(): boolean {
  try {
    const cycle = new Intl.DateTimeFormat(pageTag(), {hour: 'numeric'}).resolvedOptions().hourCycle;
    return cycle === 'h11' || cycle === 'h12';
  } catch {
    return false;
  }
}

/** True when times read "9:30 am", false for "09:30". */
export function hour12(): boolean {
  if (hourPref === null) {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(HOUR_KEY);
    } catch {
      saved = null;
    }
    hourPref = saved === '12h' ? true : saved === '24h' ? false : localeHour12();
  }
  return hourPref;
}

export function setHour12(value: boolean) {
  hourPref = value;
  try {
    window.localStorage.setItem(HOUR_KEY, value ? '12h' : '24h');
  } catch {
    /* private mode or blocked storage: the choice lasts for this page only */
  }
}

/** "9:30 am" or "09:30" (the visitor's 12 h / 24 h choice), in a zone. */
export const timeOf = (instant: string, timeZone: string) => {
  const h12 = hour12();
  try {
    return fmt({hour: h12 ? 'numeric' : '2-digit', minute: '2-digit', hourCycle: h12 ? 'h12' : 'h23', timeZone}).format(new Date(instant));
  } catch {
    return instant.slice(11, 16);
  }
};
/** "Thu 6 Nov, 10:30–11:00". */
export const whenText = (start: string, end: string, timeZone: string) =>
  t('when.short', {date: shortDate(dateIn(start, timeZone)), from: timeOf(start, timeZone), to: timeOf(end, timeZone)});
/** "10:30–11:00". */
const rangeText = (start: string, end: string, timeZone: string) => t('when.range', {from: timeOf(start, timeZone), to: timeOf(end, timeZone)});
/** The confirmation's date ticket: "Nov" / "12" / "Thursday" / "10:30–11:00", in a zone. */
export function ticketParts(start: string, end: string, timeZone: string) {
  const d = toDate(dateIn(start, timeZone));
  return {
    month: fmt({month: 'short', timeZone: 'UTC'}).format(d),
    day: String(d.getUTCDate()),
    weekday: fmt({weekday: 'long', timeZone: 'UTC'}).format(d),
    time: rangeText(start, end, timeZone),
  };
}
/** "Tue 3": the times column header. */
const columnDate = (iso: string) => {
  const d = toDate(iso);
  return `${fmt({weekday: 'short', timeZone: 'UTC'}).format(d)} ${d.getUTCDate()}`;
};
const monthTitle = (month: string) => fmt({month: 'long', year: 'numeric', timeZone: 'UTC'}).format(toDate(`${month}-01`));
const weekdayNames = (weekStartsOn: number) => {
  const long = fmt({weekday: 'long', timeZone: 'UTC'});
  const short = fmt({weekday: languageOf(t.lang).narrowDays ? 'narrow' : 'short', timeZone: 'UTC'});
  // 2024-01-07 was a Sunday.
  return Array.from({length: 7}, (_, i) => {
    const d = toDate(addDays('2024-01-07', weekStartsOn + i));
    return {long: long.format(d), short: short.format(d)};
  });
};

/* ------------------------------------------------------------------- DOM -- */

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const SVG = 'http://www.w3.org/2000/svg';
/** A stroke chevron (decorative): back or on, the way the page reads; or down, on a list that opens. */
export function chevron(to: 'left' | 'right' | 'down') {
  const dir = to !== 'down' && isRtl() ? (to === 'left' ? 'right' : 'left') : to;
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', dir === 'down' ? 'm6 9 6 6 6-6' : dir === 'left' ? 'm15 18-6-6 6-6' : 'm9 18 6-6-6-6');
  svg.append(path);
  return svg;
}

/** The arrow pressed, as the page reads: on a right-to-left page the left one goes on to the next day. */
export const readingKey = (key: string): string => (!isRtl() ? key : key === 'ArrowLeft' ? 'ArrowRight' : key === 'ArrowRight' ? 'ArrowLeft' : key);

/** As far ahead as anything is bookable (`BOOKING_LIMITS.bookingWindowDays.max`). */
const MAX_AHEAD_DAYS = 365;

/* ---------------------------------------- parts shared with the week views -- */

/** Today, and the first and last day shown, in the zone the times are in. */
export function bookableDays(options: PickerOptions, tz: string): {today: string; firstDay: string; lastDay: string} {
  const today = todayIn(tz);
  const margin = options.fixedZone ? 0 : 1;
  const from = options.firstDay && options.lastDay ? addDays(options.firstDay, -margin) : today;
  // Weekdays are counted, and end, in the service's own zone.
  const last = options.weekdaysIn ? addDays(addDays(todayIn(options.weekdaysIn), weekdaySpan(todayIn(options.weekdaysIn), options.windowDays)), tz === options.weekdaysIn ? 0 : margin) : addDays(today, Math.max(0, options.windowDays));
  const window = options.firstDay && options.lastDay ? addDays(options.lastDay, margin) : last;
  const end = options.endsAt ? dateIn(new Date(Date.parse(options.endsAt) - 1), tz) : null;
  const until = end && end < window ? end : window;
  return {today, firstDay: from > today ? from : today, lastDay: until > addDays(today, MAX_AHEAD_DAYS) ? addDays(today, MAX_AHEAD_DAYS) : until};
}

/** What `extra` says now, as part of a key: times read for one choice are not shown for another. */
export const extraKey = (options: PickerOptions): string => new URLSearchParams(options.extra?.()).toString();

/**
 * The days with open times in a range (at most `BOOKING_LIMITS.slotRangeDays`), for the duration chosen; null = it failed.
 * `opening`: what a visitor sees before turning a page (the site counts how often that is empty).
 */
export async function readSlots(options: PickerOptions, range: {from: string; to: string; tz: string}, opening = false): Promise<SlotDay[] | null> {
  try {
    const qs = new URLSearchParams({...range, ...options.extra?.()});
    const duration = options.duration?.() ?? null;
    if (duration) qs.set('duration', String(duration));
    const match = options.match?.() ?? null;
    if (match !== null) qs.set('match', String(match));
    if (opening && !options.slotsPath) qs.set('first', '1');
    const link = options.linkToken?.() ?? null;
    const path = options.slotsPath ?? `/site-api/appointments/${encodeURIComponent(options.slug)}/slots`;
    const res = await siteFetch(`${path}?${qs}`, {headers: {accept: 'application/json', ...languageHeader(), ...(link ? {[LINK_HEADER]: link} : {})}});
    if (!res.ok) return null;
    const answer = (await res.json()) as SlotsAnswer;
    applyTag(options.root, answer.tag);
    showAway(answer.away ?? null);
    // Paused while this page was open: said, instead of empty days.
    showNobody(answer.paused ? {nobody: t('away.paused')} : answer);
    return answer.days.filter(day => day.slots.length > 0);
  } catch {
    return null;
  }
}

/** One read covers this many days (`BOOKING_LIMITS.slotRangeDays`). */
const READ_DAYS = 42;

/** The first day with an open time from `from` on; at most `reads` requests. Null: none; undefined: it couldn't be read. */
export async function findOpenDay(options: PickerOptions, {from, lastDay, tz}: {from: string; lastDay: string; tz: string}, reads: number, opening = false): Promise<string | null | undefined> {
  for (let i = 0; i < reads && from <= lastDay; i++) {
    const to = addDays(from, READ_DAYS - 1) > lastDay ? lastDay : addDays(from, READ_DAYS - 1);
    const found = await readSlots(options, {from, to, tz}, opening);
    if (!found) return undefined;
    if (found.length) return found[0]!.date;
    from = addDays(to, 1);
  }
  return null;
}

/** "Go to the next open time" in an empty month or week: goes there, or `words` say that nothing is. `stale`: the calendar moved on meanwhile. */
export function nextOpenButton(words: HTMLElement, lastDay: string, find: () => Promise<string | null | undefined>, stale: () => boolean, go: (day: string) => void): HTMLButtonElement {
  const button = el('button', 'button link', t('cal.nextOpen'));
  button.type = 'button';
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    button.setAttribute('aria-disabled', 'true');
    button.setAttribute('aria-busy', 'true');
    const spinner = el('span', 'spinner');
    spinner.setAttribute('aria-hidden', 'true');
    button.replaceChildren(spinner, ` ${t('cal.loading')}`);
    const open = await find();
    if (stale()) return;
    button.removeAttribute('aria-disabled');
    button.removeAttribute('aria-busy');
    button.textContent = t('cal.nextOpen');
    if (open) go(open);
    else if (open === undefined) words.textContent = t('cal.failed');
    else {
      button.remove();
      words.textContent = t('cal.emptyUntil', {day: longDate(lastDay)});
    }
  });
  return button;
}

/** "Ana is away until 5 January. Book with Ben": where the page has a place for it, for the days being shown. */
function showAway(away: AwayNotice | null) {
  const line = document.querySelector<HTMLElement>('[data-away]');
  if (!line) return;
  line.hidden = !away;
  if (!away) return line.replaceChildren();
  const day = (iso: string) => fmt({day: 'numeric', month: 'long', timeZone: 'UTC'}).format(toDate(iso));
  const host = away.host ?? t('away.yourHost');
  const said =
    away.from === away.until
      ? t('away.day', {host, day: day(away.from), link: SLOT})
      : away.started
        ? t('away.until', {host, day: day(away.until), link: SLOT})
        : t('away.range', {host, from: day(away.from), to: day(away.until), link: SLOT});
  const link = el('a', '', t('away.link', {name: away.colleague}));
  link.href = away.service ? `/book/${encodeURIComponent(away.service)}/` : `/u/${encodeURIComponent(away.page ?? '')}/`;
  // Inside another website's frame the other page opens on its own.
  if (window.location.pathname.startsWith('/embed/')) {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (Object.keys(languageHeader()).length) link.search = `?${LANG_PARAM}=${t.lang}`;
  }
  line.replaceChildren(...withNodes(said, link));
}

/** The type's colour (`.tag-N`, booking.css) on the picker's root, unless it has one. */
function applyTag(root: HTMLElement, tag: number | null | undefined) {
  if (typeof tag !== 'number' || !Number.isInteger(tag) || tag < 1 || tag > 6) return;
  if ([...root.classList].some(c => /^tag-[1-6]$/.test(c))) return;
  root.classList.add(`tag-${tag}`);
}

/** The 12h / 24h toggle. The choice is saved before `onChange`. */
export function hourToggle(onChange: (value: boolean) => void): HTMLElement {
  const seg = el('div', 'bk-seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', t('cal.timeFormat'));
  for (const [label, value] of [
    [t('cal.h12'), true],
    [t('cal.h24'), false],
  ] as const) {
    const b = el('button', 'bk-seg-option', label);
    b.type = 'button';
    b.dataset.hour12 = String(value);
    b.setAttribute('aria-pressed', String(hour12() === value));
    b.addEventListener('click', () => {
      if (hour12() === value) return;
      setHour12(value);
      onChange(value);
    });
    seg.append(b);
  }
  return seg;
}

/** One open time: its mark, the time and, in a group session, the seats left. `day`: said before the time ("Tuesday 3 March"). */
export function slotButton(slot: Slot, tz: string, seats: number, selected: boolean, day = ''): HTMLButtonElement {
  const button = el('button', 'slot');
  button.type = 'button';
  button.dataset.start = slot.start;
  button.setAttribute('aria-pressed', String(selected));
  const dot = el('i', 'type-dot slot-dot');
  dot.setAttribute('aria-hidden', 'true');
  const time = el('span', 'slot-time', timeOf(slot.start, tz));
  button.append(dot, time);
  const capacity = Math.max(1, seats);
  const range = t('cal.slot', {from: timeOf(slot.start, tz), to: timeOf(slot.end, tz)});
  let label = day ? t('cal.day', {day, what: range}) : range;
  if (capacity > 1) {
    const meta = el('span', 'slot-meta');
    if (capacity <= 10) {
      const meter = el('span', 'seat-meter');
      meter.setAttribute('role', 'img');
      meter.setAttribute('aria-label', t('cal.seats', {count: slot.remaining, capacity}));
      for (let i = 0; i < capacity; i++) meter.append(el('span', `seat${i < capacity - slot.remaining ? ' is-taken' : ''}`));
      meta.append(meter);
    }
    if (slot.remaining <= 3 || capacity > 10) {
      meta.append(el('span', `seat-chip${slot.remaining === 1 ? ' is-last' : ''}`, slot.remaining === 1 ? t('cal.lastSeat') : t('cal.left', {count: slot.remaining})));
    }
    label = t('cal.day', {day: label, what: t('cal.seats', {count: slot.remaining, capacity})});
    button.append(meta);
  }
  button.setAttribute('aria-label', label);
  return button;
}

/** The time zone's own controls: put into `tzHost` when there is one, else returned to go under the calendar. */
export function zoneControls(options: PickerOptions, uid: string, tz: string, onChange: (zone: string) => void): Node[] {
  const tzHost = options.tzHost ?? null;
  const nameOf = (zone: string) => zone.replaceAll('_', ' ');
  if (options.fixedZone) {
    // Its own zone, said once: nothing to choose.
    const line = el('span', '', t('cal.timesIn', {zone: nameOf(tz)}));
    if (tzHost) {
      tzHost.replaceChildren(line);
      return [];
    }
    const p = el('p', 'cal-tz');
    p.append(line);
    return [p];
  }
  const tzLine = el('p', 'cal-tz');
  const tzName = el('span', 'bk-tz-name', nameOf(tz));
  const tzButton = el('button', 'button link', t('cal.change'));
  tzButton.type = 'button';
  tzButton.setAttribute('aria-expanded', 'false');
  tzLine.append(...withNodes(t('cal.timesIn', {zone: SLOT}), tzName), ' · ', tzButton);
  const tzField = el('div', tzHost ? 'bk-tz-field is-inline' : 'field bk-tz-field');
  tzField.hidden = !tzHost;
  // Beside its globe it reads by itself.
  const tzLabel = el('label', tzHost ? 'visually-hidden' : '', t(tzHost ? 'cal.zone' : 'cal.yourZone'));
  tzLabel.htmlFor = `${uid}-tz`;
  const tzSelect = el('select', tzHost ? 'bk-tz-select' : '');
  tzSelect.id = `${uid}-tz`;
  const tzPick = el('span', 'bk-tz-pick');
  tzPick.append(tzSelect, chevron('down'));
  tzField.append(tzLabel, tzPick);
  tzButton.setAttribute('aria-controls', tzSelect.id);
  for (const zone of timeZones(tz)) {
    const option = el('option', '', nameOf(zone));
    option.value = zone;
    tzSelect.append(option);
  }
  tzSelect.value = tz;
  tzButton.addEventListener('click', () => {
    tzField.hidden = !tzField.hidden;
    tzButton.setAttribute('aria-expanded', String(!tzField.hidden));
    if (!tzField.hidden) tzSelect.focus();
  });
  tzSelect.addEventListener('change', () => {
    tzName.textContent = nameOf(tzSelect.value);
    onChange(tzSelect.value);
  });
  if (!tzHost) return [tzLine, tzField];
  // The details column's globe row: the select is always there, no "change" step.
  tzHost.replaceChildren(tzField);
  return [];
}

/* ---------------------------------------------------------------- picker -- */

export function createPicker(options: PickerOptions): Picker | null {
  const calHost = options.root.querySelector<HTMLElement>('[data-cal]');
  const slotsHost = options.root.querySelector<HTMLElement>('[data-slots]');
  if (!calHost || !slotsHost) return null;

  let tz = openingZone(options);
  let today = '';
  let firstDay = '';
  let lastDay = '';
  /** Today, and the first and last day shown, in the zone the times are in. */
  const setDays = () => {
    ({today, firstDay, lastDay} = bookableDays(options, tz));
  };
  setDays();
  /** Its last day has gone by: nothing will open again. */
  const over = () => lastDay < today;
  let month = monthOf(firstDay);
  let selectedDate: string | null = null;
  let selectedSlot: Slot | null = null;
  let focusDate: string | null = null;
  let pendingStart = options.initialStart ?? null;
  /** `onInitial` was called (or there was nothing to restore). */
  let told = !pendingStart;
  let autoAdvance = !pendingStart; // jump past an empty first month, once
  let dir: 'next' | 'prev' | '' = '';
  let loadToken = 0;
  const cache = new Map<string, Map<string, Slot[]> | 'error'>();
  const durationNow = () => options.duration?.() ?? null;
  const key = (m: string) => `${tz}|${m}|${durationNow() ?? ''}|${options.match?.() ?? ''}|${extraKey(options)}`;
  const firstWeekday = options.weekStartsOn ?? 1;
  const names = weekdayNames(firstWeekday);
  const uid = `cal-${Math.random().toString(36).slice(2, 8)}`;

  /* ---- static shell ---- */
  const section = el('section', 'cal');
  section.setAttribute('aria-labelledby', `${uid}-title`);
  const head = el('div', 'cal-head');
  const title = el('h2', 'cal-title');
  title.id = `${uid}-title`;
  title.setAttribute('aria-live', 'polite');
  const nav = el('div', 'cal-nav');
  const prev = el('button', 'bk-icon-button');
  prev.type = 'button';
  prev.setAttribute('aria-label', t('cal.previousMonth'));
  prev.append(chevron('left'));
  const next = el('button', 'bk-icon-button');
  next.type = 'button';
  next.setAttribute('aria-label', t('cal.nextMonth'));
  next.append(chevron('right'));
  nav.append(prev, next);
  head.append(title, nav);

  const grid = el('table', 'cal-grid');
  grid.setAttribute('role', 'grid');
  grid.setAttribute('aria-labelledby', `${uid}-title`);
  const thead = el('thead');
  const headRow = el('tr');
  for (const name of names) {
    const th = el('th', 'cal-weekday', name.short.slice(0, 3));
    th.setAttribute('abbr', name.long);
    th.scope = 'col';
    headRow.append(th);
  }
  thead.append(headRow);
  const tbody = el('tbody');
  grid.append(thead, tbody);

  const status = el('p', 'bk-cal-status');
  status.setAttribute('role', 'status');
  status.hidden = true;

  section.append(
    head,
    grid,
    status,
    ...zoneControls(options, uid, tz, zone => {
      tz = zone;
      setDays();
      // Keep the chosen instant, if any, and show it in the new zone.
      pendingStart = selectedSlot?.start ?? null;
      told = true;
      selectedSlot = null;
      selectedDate = null;
      options.onSelect?.(null, tz);
      if (monthOf(firstDay) > month) month = monthOf(firstDay);
      void load();
    })
  );
  calHost.replaceChildren(section);

  /* ---- data ---- */
  async function fetchMonth(m: string, opening: boolean): Promise<Map<string, Slot[]> | 'error'> {
    const hit = cache.get(key(m));
    if (hit && hit !== 'error') return hit;
    const first = `${m}-01`;
    const last = `${m}-${pad(daysInMonth(m))}`;
    const from = first < firstDay ? firstDay : first;
    const to = last > lastDay ? lastDay : last;
    const days = new Map<string, Slot[]>();
    if (from > to) {
      cache.set(key(m), days);
      return days;
    }
    const asked = key(m);
    const answer = await readSlots(options, {from, to, tz}, opening);
    if (!answer) return 'error';
    for (const day of answer) days.set(day.date, day.slots);
    cache.set(asked, days);
    return days;
  }

  const monthDays = () => {
    const hit = cache.get(key(month));
    return hit && hit !== 'error' ? hit : null;
  };

  /* ---- render: calendar ---- */
  function renderGrid(loading: boolean) {
    title.textContent = monthTitle(month);
    prev.disabled = month <= monthOf(firstDay);
    next.disabled = month >= monthOf(lastDay);
    const days = monthDays();
    const first = `${month}-01`;
    const count = daysInMonth(month);
    const lead = weekdayOf(first, firstWeekday);
    // The one tabbable day: focus target, else selected, else today, else first available.
    const inMonth = (d: string | null) => (d && monthOf(d) === month ? d : null);
    const available = days ? [...days.keys()].sort() : [];
    const tabbable = inMonth(focusDate) ?? inMonth(selectedDate) ?? inMonth(today) ?? available[0] ?? first;

    const rows: HTMLTableRowElement[] = [];
    let row = el('tr');
    for (let i = 0; i < lead; i++) row.append(emptyCell());
    for (let day = 1; day <= count; day++) {
      const iso = `${month}-${pad(day)}`;
      const slots = days?.get(iso) ?? [];
      const cell = el('td', 'cal-cell');
      cell.setAttribute('role', 'presentation');
      const button = el('button', 'cal-day');
      button.type = 'button';
      button.setAttribute('role', 'gridcell');
      button.dataset.date = iso;
      button.tabIndex = iso === tabbable ? 0 : -1;
      if (iso === today) button.dataset.today = '';
      const what = loading ? t('cal.loadingDay') : slots.length ? t('cal.times', {count: slots.length}) : t('cal.noTimes');
      if (loading || !slots.length) button.setAttribute('aria-disabled', 'true');
      button.setAttribute('aria-label', t('cal.day', {day: iso === today ? t('cal.today', {day: longDate(iso)}) : longDate(iso), what}));
      button.setAttribute('aria-selected', String(iso === selectedDate));
      const numeral = el('span', '', String(day));
      numeral.setAttribute('aria-hidden', 'true');
      // Open days read as soft filled squares (booking.css); today carries a small dot.
      button.append(numeral);
      cell.append(button);
      row.append(cell);
      if (row.children.length === 7) {
        rows.push(row);
        row = el('tr');
      }
    }
    if (row.children.length) {
      while (row.children.length < 7) row.append(emptyCell());
      rows.push(row);
    }
    if (dir) grid.dataset.dir = dir;
    else delete grid.dataset.dir;
    grid.setAttribute('aria-busy', String(loading));
    tbody.replaceChildren(...rows);
    dir = '';
  }

  function emptyCell() {
    const td = el('td', 'cal-cell');
    td.setAttribute('role', 'presentation');
    return td;
  }

  /* ---- render: times ---- */
  /** Column header: "Tue 3" (the long date for screen readers) + the 12h / 24h toggle. */
  function slotsHead(date: string | null) {
    const head = el('div', 'slots-head');
    const h = el('h3', 'slots-date');
    if (date) {
      const short = el('span', '', columnDate(date));
      short.setAttribute('aria-hidden', 'true');
      h.append(short, el('span', 'visually-hidden', longDate(date)));
    } else {
      h.textContent = t('cal.timesTitle');
    }
    const seg = hourToggle(value => {
      options.onSelect?.(selectedSlot, tz);
      renderSlots('ready');
      slotsHost!.querySelector<HTMLButtonElement>(`.bk-seg-option[data-hour12="${value}"]`)?.focus();
    });
    head.append(h, seg);
    return head;
  }

  function renderSlots(state: 'loading' | 'error' | 'ready') {
    if (state === 'loading') {
      const list = el('ul', 'slots');
      list.setAttribute('aria-hidden', 'true');
      for (let i = 0; i < 6; i++) list.append(el('li', 'slot-skeleton'));
      const label = el('p', 'visually-hidden', t('cal.loading'));
      label.setAttribute('role', 'status');
      slotsHost!.replaceChildren(slotsHead(selectedDate), label, list);
      return;
    }
    if (state === 'error') {
      const box = el('div', 'slots-empty');
      box.append(el('p', '', t('cal.failed')));
      const retry = el('button', 'button ghost small-button', t('tryAgain'));
      retry.type = 'button';
      retry.addEventListener('click', () => {
        cache.delete(key(month));
        void load();
      });
      box.append(retry);
      box.setAttribute('role', 'alert');
      slotsHost!.replaceChildren(slotsHead(null), box);
      return;
    }
    const days = monthDays();
    if (!selectedDate) {
      const box = el('div', 'slots-empty');
      const nextOpen = days ? [...days.keys()].sort()[0] : undefined;
      const words = el('p', '', t(nextOpen ? 'cal.chooseDay' : over() ? 'cal.closed' : 'cal.emptyMonth'));
      box.append(words);
      if (!nextOpen && !next.disabled) {
        const token = loadToken;
        const from = `${addMonths(month, 1)}-01`;
        box.append(nextOpenButton(words, lastDay, () => findOpenDay(options, {from, lastDay, tz}, 9), () => token !== loadToken, day => selectDate(day, true)));
      }
      slotsHost!.replaceChildren(slotsHead(null), box);
      return;
    }
    const slots = days?.get(selectedDate) ?? [];
    const head = slotsHead(selectedDate);
    if (!slots.length) {
      const box = el('div', 'slots-empty');
      const weekday = fmt({weekday: 'long', timeZone: 'UTC'}).format(toDate(selectedDate));
      const after = days ? [...days.keys()].sort().find(d => d > selectedDate!) : undefined;
      box.append(el('p', '', [t('cal.nothingOn', {weekday}), after ? t('cal.nextOpening', {date: shortDate(after)}) : ''].filter(Boolean).join(' ')));
      if (after) {
        const go = el('button', 'button link', t('cal.goTo', {date: shortDate(after)}));
        go.type = 'button';
        go.addEventListener('click', () => selectDate(after, true));
        box.append(go);
      }
      slotsHost!.replaceChildren(head, box);
      return;
    }
    const list = el('ul', `slots is-scroll${options.twoColumns ? ' is-2col' : ''}${options.capacity > 1 ? ' is-group' : ''}`);
    list.setAttribute('aria-label', t('cal.timesOn', {day: longDate(selectedDate)}));
    for (const slot of slots) list.append(slotRow(slot));
    slotsHost!.replaceChildren(head, list);
  }

  function slotRow(slot: Slot) {
    const selected = selectedSlot?.start === slot.start;
    const li = el('li', `slot-row${selected ? ' is-selected' : ''}`);
    const button = slotButton(slot, tz, options.capacity, selected);
    button.addEventListener('click', () => {
      selectedSlot = selected ? null : slot;
      options.onSelect?.(selectedSlot, tz);
      renderSlots('ready');
      slotsHost!.querySelector<HTMLButtonElement>(selectedSlot ? '.slot-next' : `.slot[data-start="${CSS.escape(slot.start)}"]`)?.focus();
    });
    li.append(button);
    if (selected) {
      const go = el('button', 'button slot-next', options.nextLabel ?? t('cal.next'));
      go.type = 'button';
      go.setAttribute('aria-label', t('cal.nextAt', {label: options.nextLabel ?? t('cal.next'), time: timeOf(slot.start, tz)}));
      go.addEventListener('click', () => options.onNext(slot, tz));
      li.append(go);
    }
    return li;
  }

  /* ---- behaviour ---- */
  function selectDate(iso: string, moveFocus: boolean) {
    if (monthOf(iso) !== month) {
      focusDate = iso;
      selectedDate = iso;
      dir = iso > `${month}-31` ? 'next' : 'prev';
      month = monthOf(iso);
      void load(moveFocus);
      return;
    }
    selectedDate = iso;
    focusDate = iso;
    if (selectedSlot && dateIn(selectedSlot.start, tz) !== iso) {
      selectedSlot = null;
      options.onSelect?.(null, tz);
    }
    renderGrid(false);
    renderSlots('ready');
    if (moveFocus) tbody.querySelector<HTMLButtonElement>(`[data-date="${iso}"]`)?.focus();
  }

  function changeMonth(step: number, keepFocus: boolean) {
    const target = addMonths(month, step);
    if (target < monthOf(firstDay) || target > monthOf(lastDay)) return;
    dir = step > 0 ? 'next' : 'prev';
    month = target;
    if (selectedDate && monthOf(selectedDate) !== month) selectedDate = null;
    if (!keepFocus) focusDate = null;
    void load(keepFocus);
  }

  /** `opening`: the page's own first look, not one the visitor asked for. */
  async function load(moveFocus = false, opening = false) {
    const token = ++loadToken;
    const shown = month;
    renderGrid(true);
    renderSlots('loading');
    status.hidden = true;
    // An empty first month moves on to the next one: only the month they end on is their first look.
    const days = await fetchMonth(shown, opening && (!autoAdvance || shown >= monthOf(lastDay)));
    if (token !== loadToken) return;
    if (days === 'error') {
      renderGrid(false);
      renderSlots('error');
      return;
    }
    // A time to restore (after sign-in, or a zone change): its day, then the time itself.
    let restored = false;
    if (pendingStart) {
      const date = dateIn(pendingStart, tz);
      if (monthOf(date) !== shown && date >= firstDay && date <= lastDay) {
        month = monthOf(date);
        void load(moveFocus);
        return;
      }
      const slot = days.get(date)?.find(s => s.start === pendingStart) ?? null;
      pendingStart = null;
      const initial = !told;
      told = true;
      if (monthOf(date) === shown) {
        selectedDate = date;
        focusDate = date;
        selectedSlot = slot;
        restored = Boolean(slot);
        options.onSelect?.(slot, tz);
        if (!slot && !(initial && options.onInitial)) {
          status.textContent = t('cal.gone');
          status.hidden = false;
        }
      }
      // Gone, and its month isn't one this calendar shows: open on the first month with something in it.
      if (!slot && monthOf(date) !== shown) autoAdvance = true;
      if (initial) options.onInitial?.(slot, tz);
    }
    // Nothing open in the first month shown: look at the next one, once.
    if (autoAdvance && !days.size && shown < monthOf(lastDay)) {
      autoAdvance = false;
      month = addMonths(shown, 1);
      void load(moveFocus, opening);
      return;
    }
    autoAdvance = false;
    // Pick the first open day of the month when none is chosen yet.
    if ((!selectedDate || monthOf(selectedDate) !== shown) && days.size) {
      selectedDate = [...days.keys()].sort()[0]!;
      if (!focusDate || monthOf(focusDate) !== shown) focusDate = selectedDate;
    }
    // Another day is shown now: the time chosen on the last one is let go, as when a day is pressed.
    if (selectedSlot && dateIn(selectedSlot.start, tz) !== selectedDate) {
      selectedSlot = null;
      options.onSelect?.(null, tz);
    }
    renderGrid(false);
    renderSlots('ready');
    if (moveFocus && focusDate) tbody.querySelector<HTMLButtonElement>(`[data-date="${focusDate}"]`)?.focus();
    if (restored) slotsHost!.querySelector<HTMLButtonElement>('.slot-next')?.focus();
  }

  prev.addEventListener('click', () => changeMonth(-1, false));
  next.addEventListener('click', () => changeMonth(1, false));

  tbody.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.cal-day');
    if (!button?.dataset.date || button.getAttribute('aria-disabled') === 'true') return;
    selectDate(button.dataset.date, false);
  });

  tbody.addEventListener('keydown', event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('.cal-day');
    const current = button?.dataset.date;
    if (!current) return;
    let target: string | null = null;
    switch (readingKey(event.key)) {
      case 'ArrowLeft':
        target = addDays(current, -1);
        break;
      case 'ArrowRight':
        target = addDays(current, 1);
        break;
      case 'ArrowUp':
        target = addDays(current, -7);
        break;
      case 'ArrowDown':
        target = addDays(current, 7);
        break;
      case 'Home':
        target = addDays(current, -weekdayOf(current, firstWeekday));
        break;
      case 'End':
        target = addDays(current, 6 - weekdayOf(current, firstWeekday));
        break;
      case 'PageUp':
      case 'PageDown': {
        const m = addMonths(monthOf(current), event.key === 'PageUp' ? -1 : 1);
        const day = Math.min(Number(current.slice(8)), daysInMonth(m));
        target = `${m}-${pad(day)}`;
        break;
      }
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (button.getAttribute('aria-disabled') !== 'true') selectDate(current, true);
        return;
      default:
        return;
    }
    event.preventDefault();
    if (!target) return;
    const firstAllowed = `${monthOf(firstDay)}-01`;
    const lastAllowed = `${monthOf(lastDay)}-${pad(daysInMonth(monthOf(lastDay)))}`;
    if (target < firstAllowed || target > lastAllowed) return;
    focusDate = target;
    if (monthOf(target) !== month) {
      dir = target > current ? 'next' : 'prev';
      month = monthOf(target);
      if (selectedDate && monthOf(selectedDate) !== month) selectedDate = null;
      void load(true);
      return;
    }
    for (const b of tbody.querySelectorAll<HTMLButtonElement>('.cal-day')) b.tabIndex = b.dataset.date === target ? 0 : -1;
    tbody.querySelector<HTMLButtonElement>(`[data-date="${target}"]`)?.focus();
  });

  void load(false, !pendingStart);

  return {
    timezone: () => tz,
    refresh() {
      cache.clear();
      selectedSlot = null;
      options.onSelect?.(null, tz);
      void load();
    },
    reload() {
      selectedSlot = null;
      options.onSelect?.(null, tz);
      void load();
    },
    focusSelected() {
      const target =
        slotsHost.querySelector<HTMLButtonElement>('.slot-next') ??
        slotsHost.querySelector<HTMLButtonElement>('.slot') ??
        tbody.querySelector<HTMLButtonElement>('.cal-day[tabindex="0"]');
      target?.focus();
    },
  };
}
