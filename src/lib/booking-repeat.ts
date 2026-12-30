import {whenText} from './booking-picker';
import type {SlotsAnswer} from './booking';
import {languageHeader, t} from './i18n/page';
import {START_HEADER} from './routing';
import {isEvery, type RepeatAnswer, type RepeatVisit} from './series';
import {siteFetch} from '../platform/browser';

/**
 * BROWSER: "Repeat" in the details step (`BookingForm.astro`), for a service whose clients may book several visits at
 * once: how often, how many times, and each date with whether it is free. A date can be left out, or given another time of
 * its day. The dates come from `GET /site-api/repeat/:slug`; the server checks every one again when it books them.
 */
export interface Repeat {
  /** Another time was chosen in the calendar (or the same one again): the dates follow it. */
  show: (start: string, timeZone: string, duration: number | null) => void;
  /** `{repeat}` of the booking; nothing when it is one visit. */
  body: () => Record<string, unknown>;
  /** Why it can't be sent as it is; null = it can. */
  problem: () => string | null;
  /** The server says one of them is gone: read them again, with this said above. */
  refresh: () => void;
  /** Not with other services ticked: the question goes away, and nothing is repeated. */
  away: (hidden: boolean) => void;
}

type Line = RepeatVisit & {out: boolean};
const NOTHING: Repeat = {show: () => {}, body: () => ({}), problem: () => null, refresh: () => {}, away: () => {}};

/** `asks`: what narrows whom they can meet, as the calendar sends it (`booking-ask.ts`). */
export function startRepeat(root: HTMLElement, slug: string, changed: () => void, asks: {match: () => number | null; startToken: string | null}): Repeat {
  const box = root.querySelector<HTMLElement>('[data-repeat]');
  if (!box) return NOTHING;
  const everySelect = box.querySelector<HTMLSelectElement>('[data-repeat-every]')!;
  const countSelect = box.querySelector<HTMLSelectElement>('[data-repeat-count]')!;
  const times = box.querySelector<HTMLElement>('[data-repeat-times]')!;
  const note = box.querySelector<HTMLElement>('[data-repeat-note]')!;
  const list = box.querySelector<HTMLElement>('[data-repeat-list]')!;

  let start = '';
  let zone = 'UTC';
  let duration: number | null = null;
  let lines: Line[] = [];
  let sameHost = true;
  let state: 'idle' | 'loading' | 'failed' = 'idle';
  /** Of several reads, only the last one counts. */
  let turn = 0;

  const on = () => everySelect.value !== '';
  const kept = () => lines.filter(line => !line.out);
  const say = (text: string) => {
    note.textContent = text;
    note.hidden = !text;
  };

  const reading = () => ({accept: 'application/json', ...languageHeader(), ...(asks.startToken ? {[START_HEADER]: asks.startToken} : {})});
  const narrow = (query: URLSearchParams) => {
    const place = asks.match();
    if (place !== null) query.set('match', String(place));
  };

  async function read(starts: string[] | null) {
    const mine = ++turn;
    state = 'loading';
    say(t('repeat.reading'));
    const query = new URLSearchParams(starts ? {starts: starts.join(',')} : {start, every: everySelect.value, count: countSelect.value});
    if (duration) query.set('duration', String(duration));
    narrow(query);
    let answer: RepeatAnswer | null = null;
    try {
      const res = await siteFetch(`/site-api/repeat/${encodeURIComponent(slug)}?${query}`, {headers: reading()});
      if (res.ok) answer = (await res.json()) as RepeatAnswer;
    } catch {
      // Said below.
    }
    if (mine !== turn) return;
    state = answer ? 'idle' : 'failed';
    if (answer) {
      const out = new Set(lines.filter(line => line.out).map(line => line.start));
      lines = answer.visits.map(visit => ({...visit, out: starts !== null && out.has(visit.start)}));
      sameHost = answer.sameHost;
    } else lines = [];
    draw();
  }

  function draw() {
    list.hidden = !on() || !lines.length;
    if (!on()) return say('');
    if (state === 'failed') return say(t('repeat.failed'));
    const bad = kept().filter(line => line.state !== 'free').length;
    say(
      [
        everySelect.value === 'MONTH' ? t('repeat.monthly') : '',
        lines[0]!.state !== 'free' ? t('repeat.firstGone') : bad ? t('repeat.notFree', {count: bad}) : t('repeat.allFree'),
        sameHost ? '' : t('repeat.sameHost'),
      ]
        .filter(Boolean)
        .join(' ')
    );
    list.replaceChildren(...lines.map(item));
    changed();
  }

  function item(line: Line, i: number): HTMLElement {
    const li = document.createElement('li');
    li.dataset.state = line.state;
    if (line.out) li.dataset.leftOut = '';
    const when = document.createElement('span');
    when.className = 'bk-visit-when';
    when.textContent = whenText(line.start, line.end, zone);
    const label = document.createElement('span');
    label.className = 'bk-visit-state';
    label.textContent = t(line.out ? 'repeat.leftOut' : line.state === 'free' ? 'repeat.free' : line.state === 'taken' ? 'repeat.taken' : 'repeat.closed');
    li.append(when, label);
    // The first is the time chosen in the calendar: "Change time" is for that one.
    if (i === 0) return li;
    const leave = button(t(line.out ? 'repeat.putBack' : 'repeat.leaveOut'), () => {
      line.out = !line.out;
      draw();
      list.children[i]?.querySelector<HTMLElement>('button')?.focus();
    });
    leave.setAttribute('aria-label', `${leave.textContent} ${when.textContent}`);
    li.append(leave);
    if (!line.out) {
      const other = button(t('repeat.other'), () => void openTimes(line, li, other));
      other.setAttribute('aria-label', t('repeat.instead', {when: when.textContent}));
      li.append(other);
    }
    return li;
  }

  /** The free times of that visit's own day, as a list to choose from. */
  async function openTimes(line: Line, li: HTMLElement, other: HTMLButtonElement) {
    other.disabled = true;
    const day = new Intl.DateTimeFormat('en-CA', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit'}).format(new Date(line.start));
    const query = new URLSearchParams({from: day, to: day, tz: zone, ...(duration ? {duration: String(duration)} : {})});
    narrow(query);
    let slots: SlotsAnswer['days'][number]['slots'] = [];
    let failed = false;
    try {
      const res = await siteFetch(`/site-api/appointments/${encodeURIComponent(slug)}/slots?${query}`, {headers: reading()});
      if (res.ok) slots = ((await res.json()) as SlotsAnswer).days.flatMap(d => d.slots);
      else failed = true;
    } catch {
      failed = true;
    }
    if (!li.isConnected) return;
    const taken = new Set(lines.map(l => l.start));
    const open = slots.filter(slot => !taken.has(slot.start));
    if (!open.length) {
      const none = document.createElement('span');
      none.className = 'bk-visit-state';
      none.setAttribute('role', 'status');
      none.textContent = t(failed ? 'repeat.dayFailed' : 'repeat.dayFull');
      if (failed) other.disabled = false;
      else other.remove();
      li.querySelector('[role="status"]')?.remove();
      li.append(none);
      return;
    }
    const select = document.createElement('select');
    select.setAttribute('aria-label', t('repeat.timeOn', {day}));
    select.append(new Option(t('repeat.choose'), ''), ...open.map(slot => new Option(whenText(slot.start, slot.end, zone), slot.start)));
    select.addEventListener('change', () => {
      if (!select.value) return;
      line.start = select.value;
      void read(lines.map(l => l.start));
    });
    other.replaceWith(select);
    select.focus();
  }

  everySelect.addEventListener('change', () => {
    times.hidden = !on();
    // Guests go with one booking, not with a repeat.
    const guests = root.querySelector<HTMLElement>('[data-guests]');
    if (guests) guests.hidden = on();
    lines = [];
    turn++;
    if (on()) void read(null);
    else draw();
    changed();
  });
  countSelect.addEventListener('change', () => {
    lines = [];
    void read(null);
  });

  return {
    show(nextStart, timeZone, nextDuration) {
      const same = start === nextStart && duration === nextDuration;
      const rezoned = zone !== timeZone;
      start = nextStart;
      zone = timeZone;
      duration = nextDuration;
      if (on() && !same) {
        lines = [];
        void read(null);
      } else if (rezoned && lines.length) draw(); // The same dates, said in the new zone; what is left out stays out.
    },
    body: () => (on() && kept().length > 1 ? {repeat: {every: isEvery(everySelect.value) ? everySelect.value : null, starts: kept().map(line => line.start)}} : {}),
    problem() {
      if (!on()) return null;
      if (state === 'loading') return t('repeat.wait');
      if (state === 'failed') return t('repeat.unread');
      if (lines[0] && lines[0].state !== 'free') return t('repeat.firstTaken');
      const bad = kept().filter(line => line.state !== 'free').length;
      return bad ? t('repeat.fix') : null;
    },
    away(hidden) {
      box.hidden = hidden;
      if (!hidden || !on()) return;
      everySelect.value = '';
      times.hidden = true;
      lines = [];
      turn++;
      draw();
    },
    refresh: () => (on() && lines.length ? void read(lines.map(line => line.start)) : undefined),
  };
}

function button(text: string, onClick: () => void): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'button link';
  el.textContent = text;
  el.addEventListener('click', onClick);
  return el;
}
