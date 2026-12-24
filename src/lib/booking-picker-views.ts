/**
 * BROWSER: the picker in the layout the owner chose for the service (`openPicker`): the month calendar of
 * booking-picker.ts, or one of two weeks at a glance, with the same options, answers and shell (`[data-cal]`, `[data-slots]`):
 * - WEEK: a table, the week's days across and the hours with open times down;
 * - COLUMN: a list of times under each of the seven days.
 *
 * Weeks start on the owner's day. One request per week shown, kept per week, zone and duration. Too narrow for seven
 * columns (a phone, a slim embed): the week's days as a row of buttons, and the chosen day's times under them.
 *
 * Choosing a time shows it with "Next" under the week (`[data-slots]`, hidden until then).
 *
 * Keyboard (one time is tabbable): arrows between times and days, Home/End the day's first and last time,
 * PageUp/PageDown previous/next week, Enter/Space choose. In the narrow list every time is an ordinary button.
 */
import type {BookingLayout, Slot, SlotDay} from './booking';
import {addDays, bookableDays, chevron, createPicker, dateIn, detectTimeZone, el, extraKey, fmt, hour12, hourToggle, longDate, pad, type Picker, type PickerOptions, readingKey, readSlots, shortDate, slotButton, timeOf, toDate, whenText, zoneControls} from './booking-picker';
import {t} from './i18n/page';
import {weekStartOf} from './week';
import {hoursOfWeek, moveTime, slotsAt} from './week-view';

/** Seven columns need this much room (px). */
const WIDE = 560;
/** One read covers this many days (`BOOKING_LIMITS.slotRangeDays`). */
const READ_DAYS = 42;

/** The service's picker. `layout`, `weekStart`: `data-layout` and `data-week-start` of the page. */
export function openPicker(options: PickerOptions & {layout?: string}): Picker | null {
  const {layout, ...rest} = options;
  return layout === 'WEEK' || layout === 'COLUMN' ? createWeekPicker(rest, layout) : createPicker(rest);
}

const weekdayShort = (iso: string) => fmt({weekday: 'short', timeZone: 'UTC'}).format(toDate(iso));
const dayOfMonth = (iso: string) => String(toDate(iso).getUTCDate());

/** "12–18 Jan 2027", as the visitor's language writes it. */
const weekTitle = (week: string) => fmt({day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'}).formatRange(toDate(week), toDate(addDays(week, 6)));

/** "9 am" or "09:00". */
const hourText = (hour: number) => (hour12() ? fmt({hour: 'numeric', hourCycle: 'h12', timeZone: 'UTC'}).format(new Date(Date.UTC(2024, 0, 1, hour))) : `${pad(hour)}:00`);

function createWeekPicker(options: PickerOptions, layout: Exclude<BookingLayout, 'MONTH'>): Picker | null {
  const calHost = options.root.querySelector<HTMLElement>('[data-cal]');
  const slotsHost = options.root.querySelector<HTMLElement>('[data-slots]');
  if (!calHost || !slotsHost) return null;
  // The week takes the whole width; the chosen time goes under it (book-page.css).
  calHost.parentElement?.classList.add('is-week-view');

  const weekStartsOn = options.weekStartsOn ?? 1;
  const weekOf = (date: string) => weekStartOf(date, weekStartsOn);
  let tz = options.fixedZone || detectTimeZone();
  let {today, firstDay, lastDay} = bookableDays(options, tz);
  let pendingStart = options.initialStart ?? null;
  /** `onInitial` was called (or there was nothing to restore). */
  let told = !pendingStart;
  let autoAdvance = !pendingStart; // jump past an empty first week, once
  let week = weekOf(firstDay);
  let selected: Slot | null = null;
  /** The tabbable time. */
  let focusStart: string | null = null;
  /** The day whose times are listed, where seven columns don't fit. */
  let openDay: string | null = null;
  let narrow = false;
  let state: 'loading' | 'error' | 'ready' = 'loading';
  let days: SlotDay[] = [];
  let loadToken = 0;
  const cache = new Map<string, SlotDay[]>();
  const uid = `cal-${Math.random().toString(36).slice(2, 8)}`;

  /* ---- static shell ---- */
  const section = el('section', 'cal wk');
  section.setAttribute('aria-labelledby', `${uid}-title`);
  const head = el('div', 'cal-head');
  const title = el('h2', 'cal-title');
  title.id = `${uid}-title`;
  title.setAttribute('aria-live', 'polite');
  const nav = el('div', 'cal-nav');
  const arrow = (dir: 'left' | 'right', label: string, step: 1 | -1) => {
    const button = el('button', 'bk-icon-button');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.append(chevron(dir));
    button.addEventListener('click', () => changeWeek(step, false));
    return button;
  };
  const prev = arrow('left', t('cal.previousWeek'), -1);
  const next = arrow('right', t('cal.nextWeek'), 1);
  const toggle = (): HTMLElement => {
    const seg = hourToggle(value => {
      const fresh = toggle();
      seg.replaceWith(fresh);
      fresh.querySelector<HTMLButtonElement>(`[data-hour12="${value}"]`)?.focus();
      options.onSelect?.(selected, tz);
      render();
    });
    return seg;
  };
  nav.append(toggle(), prev, next);
  head.append(title, nav);
  const help = el('p', 'visually-hidden', t('cal.weekHelp'));
  help.id = `${uid}-help`;
  const body = el('div', 'wk-body');
  const status = el('p', 'bk-cal-status');
  status.setAttribute('role', 'status');
  status.hidden = true;
  section.append(
    head,
    help,
    body,
    status,
    ...zoneControls(options, uid, tz, zone => {
      tz = zone;
      ({today, firstDay, lastDay} = bookableDays(options, tz));
      // Keep the chosen instant, if any, and show it in the new zone.
      pendingStart = selected?.start ?? null;
      told = true;
      choose(null);
      openDay = null;
      if (week < weekOf(firstDay)) week = weekOf(firstDay);
      if (week > weekOf(lastDay)) week = weekOf(lastDay);
      void load();
    })
  );
  calHost.replaceChildren(section);

  /* ---- data ---- */
  async function readWeek(shown: string, opening: boolean): Promise<SlotDay[] | null> {
    const key = `${tz}|${shown}|${options.duration?.() ?? ''}|${options.match?.() ?? ''}|${extraKey(options)}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const from = shown < firstDay ? firstDay : shown;
    const to = addDays(shown, 6) > lastDay ? lastDay : addDays(shown, 6);
    const found = from > to ? [] : await readSlots(options, {from, to, tz}, opening);
    if (found) cache.set(key, found);
    return found;
  }

  /** The first day with an open time after this week; at most `reads` requests. Null: none, or it couldn't be read. */
  async function nextOpenDay(reads: number, opening = false): Promise<string | null> {
    let from = addDays(week, 7);
    for (let i = 0; i < reads && from <= lastDay; i++) {
      const to = addDays(from, READ_DAYS - 1) > lastDay ? lastDay : addDays(from, READ_DAYS - 1);
      const found = await readSlots(options, {from, to, tz}, opening);
      if (!found) return null;
      if (found.length) return found[0]!.date;
      from = addDays(to, 1);
    }
    return null;
  }

  /** `opening`: the page's own first look, not one the visitor asked for. */
  async function load(moveFocus = false, opening = false) {
    const token = ++loadToken;
    state = 'loading';
    days = [];
    status.hidden = true;
    render();
    // A time to restore (after sign-in, or a zone change): its week first.
    const wanted = pendingStart ? dateIn(pendingStart, tz) : null;
    if (wanted && wanted >= firstDay && wanted <= lastDay) week = weekOf(wanted);
    // An empty first week looks further ahead: that look is the one that counts.
    const found = await readWeek(week, opening && (!autoAdvance || week >= weekOf(lastDay)));
    if (token !== loadToken) return;
    if (!found) {
      state = 'error';
      render();
      return;
    }
    let restored = false;
    if (wanted) {
      const slot = found.find(day => day.date === wanted)?.slots.find(s => s.start === pendingStart) ?? null;
      pendingStart = null;
      const initial = !told;
      told = true;
      openDay = wanted;
      choose(slot);
      restored = Boolean(slot);
      if (!slot && !(initial && options.onInitial)) {
        status.textContent = t('cal.gone');
        status.hidden = false;
      }
      // Gone, and its day isn't one this calendar shows: open on the first week with something in it.
      if (!slot && weekOf(wanted) !== week) autoAdvance = true;
      if (initial) options.onInitial?.(slot, tz);
    }
    // Nothing open in the first week shown: go to the first one with times, once.
    if (autoAdvance && !found.length && week < weekOf(lastDay)) {
      autoAdvance = false;
      const open = await nextOpenDay(1, opening);
      if (token !== loadToken) return;
      if (open) {
        week = weekOf(open);
        void load(moveFocus);
        return;
      }
    }
    autoAdvance = false;
    days = found;
    state = 'ready';
    render();
    if (restored) slotsHost!.querySelector<HTMLButtonElement>('.slot-next')?.focus();
    else if (moveFocus) focusTime();
  }

  /* ---- behaviour ---- */
  function choose(slot: Slot | null) {
    selected = slot;
    if (slot) focusStart = slot.start;
    options.onSelect?.(slot, tz);
  }

  function changeWeek(step: 1 | -1, moveFocus: boolean) {
    const target = addDays(week, 7 * step);
    if (target < weekOf(firstDay) || target > weekOf(lastDay)) return;
    week = target;
    openDay = null;
    focusStart = null;
    choose(null);
    void load(moveFocus);
  }

  const timeButton = (start: string | null) => (start ? body.querySelector<HTMLButtonElement>(`.slot[data-start="${CSS.escape(start)}"]`) : null);
  /** Never lost: the tabbable time, else what the empty week offers, else a week button. */
  const focusTime = () => (timeButton(focusStart) ?? body.querySelector<HTMLButtonElement>('button') ?? (next.disabled ? prev : next)).focus();

  function timeOfDay(slot: Slot, date: string) {
    const button = slotButton(slot, tz, options.capacity, selected?.start === slot.start, longDate(date));
    if (!narrow) button.tabIndex = slot.start === focusStart ? 0 : -1;
    button.addEventListener('click', () => {
      choose(selected?.start === slot.start ? null : slot);
      focusStart = slot.start;
      render();
      (slotsHost!.querySelector<HTMLButtonElement>('.slot-next') ?? timeButton(slot.start))?.focus();
    });
    return button;
  }

  body.addEventListener('keydown', event => {
    const start = narrow ? undefined : (event.target as HTMLElement).closest<HTMLButtonElement>('.slot')?.dataset.start;
    if (!start || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      changeWeek(event.key === 'PageUp' ? -1 : 1, true);
      return;
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const target = moveTime(days, start, readingKey(event.key));
    if (!target) return;
    const from = timeButton(start);
    const to = timeButton(target);
    if (from) from.tabIndex = -1;
    if (to) to.tabIndex = 0;
    focusStart = target;
    to?.focus();
  });

  /* ---- render ---- */
  function render() {
    title.textContent = weekTitle(week);
    prev.disabled = week <= weekOf(firstDay);
    next.disabled = week >= weekOf(lastDay);
    body.setAttribute('aria-busy', String(state === 'loading'));
    if (state === 'ready' && !days.some(day => day.slots.some(slot => slot.start === focusStart))) focusStart = days[0]?.slots[0]?.start ?? null;
    body.replaceChildren(...(state === 'loading' ? loadingRows() : state === 'error' ? [failed()] : !days.length ? [emptyWeek()] : narrow ? dayList() : [layout === 'WEEK' ? weekTable() : dayColumns()]));
    renderChosen();
  }

  /** The chosen time and "Next", under the week. */
  function renderChosen() {
    slotsHost!.hidden = !selected;
    if (!selected) return slotsHost!.replaceChildren();
    const slot = selected;
    const label = options.nextLabel ?? t('cal.next');
    const go = el('button', 'button slot-next', label);
    go.type = 'button';
    go.setAttribute('aria-label', t('cal.nextAt', {label, time: whenText(slot.start, slot.end, tz)}));
    go.addEventListener('click', () => options.onNext(slot, tz));
    const bar = el('div', 'wk-chosen');
    bar.append(el('p', '', whenText(slot.start, slot.end, tz)), go);
    slotsHost!.replaceChildren(bar);
  }

  function loadingRows(): Node[] {
    const label = el('p', 'visually-hidden', t('cal.loading'));
    label.setAttribute('role', 'status');
    const list = el('div', 'wk-loading');
    list.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < (narrow ? 5 : 21); i++) list.append(el('span', 'slot-skeleton'));
    return [label, list];
  }

  function failed() {
    const box = el('div', 'slots-empty');
    box.setAttribute('role', 'alert');
    const retry = el('button', 'button ghost small-button', t('tryAgain'));
    retry.type = 'button';
    retry.addEventListener('click', () => void load(true));
    box.append(el('p', '', t('cal.failed')), retry);
    return box;
  }

  function emptyWeek() {
    const box = el('div', 'slots-empty');
    const words = el('p', '', t(lastDay < today ? 'cal.closed' : 'cal.emptyWeek'));
    words.setAttribute('role', 'status');
    box.append(words);
    if (next.disabled) return box;
    const go = el('button', 'button link', t('cal.nextOpen'));
    go.type = 'button';
    go.addEventListener('click', async () => {
      if (go.disabled) return;
      go.disabled = true;
      const token = loadToken;
      const open = await nextOpenDay(9);
      if (token !== loadToken) return;
      if (open) {
        week = weekOf(open);
        void load(true);
        return;
      }
      go.remove();
      words.textContent = t('cal.emptyUntil', {day: longDate(lastDay)});
    });
    box.append(go);
    return box;
  }

  const datesOfWeek = () => Array.from({length: 7}, (_, i) => addDays(week, i));

  /** "Tue 3", said in full to a screen reader. */
  function dayHead(tag: 'th' | 'h3', date: string) {
    const cell = el(tag, 'wk-day');
    if (date === today) cell.dataset.today = '';
    const seen = el('span', 'wk-day-seen');
    seen.setAttribute('aria-hidden', 'true');
    seen.append(el('span', 'wk-day-name', weekdayShort(date)), el('span', 'wk-day-num', dayOfMonth(date)));
    cell.append(seen, el('span', 'visually-hidden', date === today ? t('cal.today', {day: longDate(date)}) : longDate(date)));
    return cell;
  }

  function weekTable() {
    const table = el('table', 'wk-table');
    table.setAttribute('role', 'grid');
    table.setAttribute('aria-labelledby', title.id);
    table.setAttribute('aria-describedby', help.id);
    const top = el('tr');
    const corner = el('td', 'wk-corner');
    top.append(corner);
    const dates = datesOfWeek();
    for (const date of dates) {
      const th = dayHead('th', date) as HTMLTableCellElement;
      th.scope = 'col';
      top.append(th);
    }
    const thead = el('thead');
    thead.append(top);
    const tbody = el('tbody');
    for (const hour of hoursOfWeek(days)) {
      const row = el('tr');
      const th = el('th', 'wk-hour', hourText(hour));
      th.scope = 'row';
      row.append(th);
      for (const date of dates) {
        const cell = el('td', 'wk-cell');
        for (const slot of slotsAt(days.find(day => day.date === date), hour)) cell.append(timeOfDay(slot, date));
        row.append(cell);
      }
      tbody.append(row);
    }
    table.append(thead, tbody);
    const scroll = el('div', 'wk-scroll');
    scroll.append(table);
    return scroll;
  }

  function dayColumns() {
    const scroll = el('div', 'wk-scroll');
    const columns = el('div', 'wk-columns');
    columns.setAttribute('role', 'group');
    columns.setAttribute('aria-labelledby', title.id);
    columns.setAttribute('aria-describedby', help.id);
    for (const date of datesOfWeek()) {
      const column = el('div', 'wk-column');
      column.append(dayHead('h3', date));
      const slots = days.find(day => day.date === date)?.slots ?? [];
      if (slots.length) {
        const list = el('ul', 'wk-list');
        for (const slot of slots) {
          const li = el('li');
          li.append(timeOfDay(slot, date));
          list.append(li);
        }
        column.append(list);
      } else {
        const none = el('p', 'wk-none');
        const dash = el('span', '', '–');
        dash.setAttribute('aria-hidden', 'true');
        none.append(dash, el('span', 'visually-hidden', t('cal.none')));
        column.append(none);
      }
      columns.append(column);
    }
    scroll.append(columns);
    return scroll;
  }

  /** Too narrow for seven columns: the days as buttons, and one day's times. */
  function dayList(): Node[] {
    if (!openDay || !days.some(day => day.date === openDay)) openDay = days[0]!.date;
    const strip = el('div', 'cal-week wk-strip');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', t('cal.daysOfWeek'));
    for (const date of datesOfWeek()) {
      const count = days.find(day => day.date === date)?.slots.length ?? 0;
      const button = el('button', 'cal-day');
      button.type = 'button';
      button.dataset.date = date;
      if (date === today) button.dataset.today = '';
      button.setAttribute('aria-pressed', String(date === openDay));
      if (!count) button.setAttribute('aria-disabled', 'true');
      button.setAttribute('aria-label', t('cal.day', {day: date === today ? t('cal.today', {day: longDate(date)}) : longDate(date), what: count ? t('cal.times', {count}) : t('cal.noTimes')}));
      button.append(el('span', 'cal-week-name', weekdayShort(date)), el('span', '', dayOfMonth(date)));
      button.addEventListener('click', () => {
        if (!count || date === openDay) return;
        openDay = date;
        choose(null);
        render();
        body.querySelector<HTMLButtonElement>(`[data-date="${date}"]`)?.focus();
      });
      strip.append(button);
    }
    const list = el('ul', 'slots is-2col');
    list.setAttribute('aria-label', t('cal.timesOn', {day: longDate(openDay)}));
    for (const slot of days.find(day => day.date === openDay)!.slots) {
      const li = el('li', 'slot-row');
      li.append(timeOfDay(slot, openDay));
      list.append(li);
    }
    return [strip, el('p', 'slots-date', shortDate(openDay)), list];
  }

  narrow = calHost.clientWidth < WIDE;
  new ResizeObserver(() => {
    const now = calHost.clientWidth < WIDE;
    // Hidden (another step is shown): nothing to fit into.
    if (now === narrow || !calHost.clientWidth) return;
    narrow = now;
    if (selected) openDay = dateIn(selected.start, tz);
    const held = body.contains(document.activeElement);
    render();
    if (held) focusTime();
  }).observe(calHost);
  void load(false, !pendingStart);

  return {
    timezone: () => tz,
    refresh() {
      cache.clear();
      choose(null);
      void load();
    },
    reload() {
      choose(null);
      void load();
    },
    focusSelected() {
      (slotsHost.querySelector<HTMLButtonElement>('.slot-next') ?? timeButton(focusStart) ?? next).focus();
    },
  };
}
