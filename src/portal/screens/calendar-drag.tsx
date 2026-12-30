import {useQueryClient} from '@tanstack/react-query';
import {type PointerEvent as ReactPointerEvent, type RefObject, useCallback, useEffect, useRef, useState} from 'react';

import type {CalendarBooking, SlotDay} from '../../lib/booking';
import {bookingApi} from '../booking-api';
import {formatWhen} from '../booking-shared';
import {type DropTime, dropTime} from '../drag-time';
import {staffSlotsQuery} from '../queries';
import {useConfirm, useToast} from '../ui';
import {keptQuestion} from './take-kept';

/** A mouse drags after this many pixels; a finger after holding still this long (before that, it scrolls the page). */
const MOUSE_PX = 5;
const HOLD_MS = 350;
const HOLD_PX = 8;
/** This near an edge, the calendar scrolls along. */
const EDGE_PX = 36;
const EDGE_STEP = 9;

export type Dragged = {booking: CalendarBooking; at: DropTime; /** Let go: waits for the answer to "Move it?". */ dropped: boolean};

type Press = {
  booking: CalendarBooking;
  pointerId: number;
  touch: boolean;
  x: number;
  y: number;
  /** Minutes between the booking's start and the pointer. */
  grab: number;
  started: boolean;
  timer: number;
  frame: number;
  at: DropTime | null;
  free: SlotDay[] | null;
};

/**
 * Dragging a booking to another time in the week or day grid: mouse, pen, or a finger held still first. The times it may
 * go to are read when the drag starts (`GET …/:id/slots`); after the drop one question, then the ordinary move
 * (`POST …/:id/move`), which decides. Escape, a drop outside the grid or on a time that isn't free leaves it where it was.
 * Without dragging: open the booking, "Move".
 *
 * `body`: the scrolling grid, whose day columns carry `data-day`.
 */
export function useBookingDrag({body, startHour, endHour, range}: {body: RefObject<HTMLElement | null>; startHour: number; endHour: number; range: {from: string; to: string; tz: string}}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const press = useRef<Press | null>(null);
  const stop = useRef<() => void>(() => undefined);
  const dropped = useRef(false);

  const ask = useCallback(
    async (booking: CalendarBooking, at: DropTime) => {
      const when = formatWhen(at.start);
      const again = () => queryClient.invalidateQueries({queryKey: ['bookings']});
      /** Its new time is kept for somebody on a waiting list: a second question. */
      let kept: ReturnType<typeof keptQuestion> = null;
      const move = async (take: boolean) => {
        try {
          await bookingApi.moveBooking(booking.id, {start: at.start, ...(take ? {takeKept: true as const} : {})});
        } catch (error) {
          kept = take ? null : keptQuestion(error);
          if (kept) return;
          // Refused: back where it was, the reason in the dialog, and the calendar as it is now.
          setDragged(null);
          void again();
          throw error;
        }
        void queryClient.invalidateQueries({queryKey: ['contacts']});
        // The booking stays at its new place until the calendar says so too.
        await again().catch(() => undefined);
      };
      try {
        let moved = await confirm({
          title: `Move ${booking.appointment.title} with ${booking.invitee.name} to ${when}?`,
          body: booking.emailed ? 'They are emailed.' : 'They have no email address here, so tell them yourself.',
          confirmLabel: 'Move booking',
          pendingLabel: 'Moving…',
          tone: 'primary',
          action: () => move(false),
        });
        if (moved && kept) moved = await confirm({...(kept as NonNullable<ReturnType<typeof keptQuestion>>), cancelLabel: 'Leave it where it was', pendingLabel: 'Moving…', action: () => move(true)});
        if (moved) toast.success(`Moved ${booking.invitee.name}'s booking to ${when}.`);
      } finally {
        dropped.current = false;
        setDragged(null);
      }
    },
    [confirm, queryClient, toast]
  );

  // A finger that drags must not scroll the page. The listener is there before the touch starts, or Safari ignores it.
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const hold = (event: Event) => {
      if (press.current?.started && event.cancelable) event.preventDefault();
    };
    const menu = (event: Event) => {
      if (press.current?.touch) event.preventDefault();
    };
    el.addEventListener('touchmove', hold, {passive: false});
    el.addEventListener('contextmenu', menu);
    return () => {
      el.removeEventListener('touchmove', hold);
      el.removeEventListener('contextmenu', menu);
    };
  }, [body]);

  useEffect(() => () => stop.current(), []);

  /** On a booking's button. */
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>, booking: CalendarBooking) => {
    const grid = body.current;
    if (!booking.canMove || !grid || press.current || dropped.current || event.button !== 0 || !event.isPrimary) return;
    const hourPx = (column: Element) => column.getBoundingClientRect().height / (endHour - startHour);
    const own = event.currentTarget.closest('[data-day]');
    if (!own) return;
    const p: Press = {
      booking,
      pointerId: event.pointerId,
      touch: event.pointerType === 'touch',
      x: event.clientX,
      y: event.clientY,
      grab: ((event.clientY - event.currentTarget.getBoundingClientRect().top) / hourPx(own)) * 60,
      started: false,
      timer: 0,
      frame: 0,
      at: null,
      free: null,
    };
    press.current = p;
    let {clientX: x, clientY: y} = event;

    const follow = () => {
      const columns = [...grid.querySelectorAll<HTMLElement>('[data-day]')];
      const box = grid.getBoundingClientRect();
      const column = columns.find(c => x >= c.getBoundingClientRect().left && x < c.getBoundingClientRect().right);
      if (!column || y < box.top - EDGE_PX || y > box.bottom + EDGE_PX) p.at = null;
      else {
        const minute = startHour * 60 + ((y - column.getBoundingClientRect().top) / hourPx(column)) * 60 - p.grab;
        p.at = dropTime(p.free, column.dataset.day!, Math.min(endHour * 60 - 15, Math.max(startHour * 60, minute)));
      }
      const at = p.at;
      setDragged(was => (at ? (was?.at.start === at.start && was.at.state === at.state ? was : {booking, at, dropped: false}) : null));
    };
    const scroll = () => {
      const box = grid.getBoundingClientRect();
      const wide = grid.parentElement!;
      const sides = wide.getBoundingClientRect();
      const step = (at: number, from: number, to: number) => (at < from + EDGE_PX ? -EDGE_STEP : at > to - EDGE_PX ? EDGE_STEP : 0);
      const down = step(y, Math.max(box.top, 0), Math.min(box.bottom, window.innerHeight));
      const across = step(x, Math.max(sides.left, 0), Math.min(sides.right, window.innerWidth));
      const before = grid.scrollTop + wide.scrollLeft;
      if (down) {
        const top = grid.scrollTop;
        grid.scrollTop += down;
        // The grid is at its end: the rest of it may be below (or above) the window.
        if (grid.scrollTop === top && (down > 0 ? box.bottom > window.innerHeight : box.top < 0)) {
          window.scrollBy(0, down);
          follow();
        }
      }
      if (across) wide.scrollLeft += across;
      if (grid.scrollTop + wide.scrollLeft !== before) follow();
      p.frame = requestAnimationFrame(scroll);
    };
    const begin = () => {
      p.started = true;
      follow();
      p.frame = requestAnimationFrame(scroll);
      queryClient
        .fetchQuery(staffSlotsQuery({kind: 'booking', id: booking.id, hostId: null}, range))
        .then(answer => {
          p.free = answer.days;
          if (press.current === p) follow();
        })
        // Not known: the server decides after the drop, and says why.
        .catch(() => undefined);
    };
    const end = () => {
      window.clearTimeout(p.timer);
      cancelAnimationFrame(p.frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      press.current = null;
      stop.current = () => undefined;
    };
    const cancel = (e?: Event) => {
      if (e instanceof PointerEvent && e.pointerId !== p.pointerId) return;
      end();
      setDragged(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !p.started) return;
      e.preventDefault();
      swallowClick();
      cancel();
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== p.pointerId) return;
      ({clientX: x, clientY: y} = e);
      if (p.started) return follow();
      const far = Math.hypot(x - p.x, y - p.y);
      if (p.touch) {
        if (far > HOLD_PX) cancel();
      } else if (far > MOUSE_PX) begin();
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== p.pointerId) return;
      const {started, at} = p;
      end();
      if (!started) return;
      swallowClick();
      if (!at || at.start === booking.startsAt || Date.parse(at.start) === Date.parse(booking.startsAt)) return setDragged(null);
      if (at.state === 'taken') {
        setDragged(null);
        toast.info(`${formatWhen(at.start)} isn’t free for ${booking.appointment.title}, so the booking stays where it was.`);
        return;
      }
      dropped.current = true;
      setDragged({booking, at, dropped: true});
      void ask(booking, at);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
    if (p.touch) p.timer = window.setTimeout(begin, HOLD_MS);
    stop.current = end;
  };

  return {dragged, onPointerDown};
}

/** The click that follows a drag doesn't open the booking. */
function swallowClick() {
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const off = () => window.removeEventListener('click', swallow, true);
  window.addEventListener('click', swallow, {capture: true, once: true});
  // No click came (the pointer let go over something else): the next real one counts. Escape waits for the button to come up.
  const later = () => window.setTimeout(off, 0);
  window.addEventListener('pointerup', later, {once: true});
  window.setTimeout(() => {
    off();
    window.removeEventListener('pointerup', later);
  }, 400);
}
