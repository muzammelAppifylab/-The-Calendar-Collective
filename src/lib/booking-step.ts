import type {TransitionBeforePreparationEvent} from 'astro:transitions/client';

/**
 * BROWSER: the details step of a booking page has its own place in the tab's history: Back goes to the calendar instead of
 * off the page, and a reload (or coming back later) still knows the chosen time. Kept in `history.state`, beside what the
 * client router keeps there; the address stays the same.
 */
const KEY = 'bookingStep';

const state = () => (history.state ?? {}) as Record<string, unknown>;

/** The time chosen when this page was left at its details step, as its address says it (`?start=…`); null = it wasn't. */
export const keptStep = (): string | null => {
  const kept = state()[KEY];
  return typeof kept === 'string' ? kept : null;
};

/** Booked, or taken over by the page: this place in the history is an ordinary one again. */
export function forgetStep(): void {
  if (keptStep() === null) return;
  const {[KEY]: _gone, ...rest} = state();
  history.replaceState(Object.keys(rest).length ? rest : null, '');
}

export interface Steps {
  /** The details step is shown now, for this time. */
  enter: (query: string) => void;
  /** The calendar is shown again, by a button or because the time is gone. */
  leave: () => void;
}

/** `inDetails`: the details step is on the page. `toDetails`: Forward was pressed; false = there is no time to go on with. */
export function bindSteps({inDetails, toCalendar, toDetails}: {inDetails: () => boolean; toCalendar: () => void; toDetails: () => boolean}): Steps {
  /** The next move in the history is our own `leave`. */
  let ours = false;
  /** Was this move between the two steps of this page? Then the right one is shown. */
  const moved = (): boolean => {
    const details = keptStep() !== null;
    if (ours) {
      ours = false;
      return true;
    }
    if (!details && inDetails()) {
      toCalendar();
      return true;
    }
    return details && !inDetails() && toDetails();
  };
  // Then the page stays: there is nothing for the client router to load. Browsers differ in who hears of a move first.
  // Before the router, `popstate` goes no further. After it, the router already asks for the page and is left waiting: its
  // next navigation ends that. Each move is looked at once, by whichever of the two comes first.
  let seen: {by: 'move' | 'router'; handled: boolean} | null = null;
  const look = (by: 'move' | 'router'): boolean => {
    if (seen && seen.by !== by) {
      const {handled} = seen;
      seen = null;
      return handled;
    }
    const handled = moved();
    seen = {by, handled};
    return handled;
  };
  const onPop = (event: PopStateEvent) => {
    // A link to a part of this page (skip to content) isn't a step.
    if (!event.state && window.location.hash) return;
    if (look('move')) event.stopImmediatePropagation();
  };
  const onRouter = (event: TransitionBeforePreparationEvent) => {
    if (event.navigationType !== 'traverse' || event.to.pathname !== event.from.pathname || !look('router')) return;
    event.stopImmediatePropagation();
    event.loader = () => new Promise(done => event.signal.addEventListener('abort', () => done(), {once: true}));
  };
  window.addEventListener('popstate', onPop, true);
  document.addEventListener('astro:before-preparation', onRouter, true);
  document.addEventListener(
    'astro:before-swap',
    () => {
      window.removeEventListener('popstate', onPop, true);
      document.removeEventListener('astro:before-preparation', onRouter, true);
    },
    {once: true}
  );
  return {
    enter(query) {
      if (keptStep() === null) history.pushState({...state(), [KEY]: query}, '');
      else history.replaceState({...state(), [KEY]: query}, '');
    },
    leave() {
      if (keptStep() === null) return;
      ours = true;
      history.back();
    },
  };
}
