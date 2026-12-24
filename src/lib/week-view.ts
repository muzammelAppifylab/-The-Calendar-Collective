/** Pure rules of the week and column views of a service's open times (booking-picker-views.ts). */
import type {Slot, SlotDay} from './booking';

/** The hours of the week's rows: each with at least one time, in order. */
export const hoursOfWeek = (days: readonly SlotDay[]): number[] => [...new Set(days.flatMap(day => day.slots.map(slot => Number(slot.time.slice(0, 2)))))].sort((a, b) => a - b);

/** A day's times that start within an hour of the clock. */
export const slotsAt = (day: SlotDay | undefined, hour: number): Slot[] => day?.slots.filter(slot => Number(slot.time.slice(0, 2)) === hour) ?? [];

const minutes = (slot: Slot) => Number(slot.time.slice(0, 2)) * 60 + Number(slot.time.slice(3, 5));

/**
 * The time an arrow key goes to: up and down within the day, left and right to the nearest time of the next day that has
 * any, Home and End the day's first and last. Null when there is nothing that way. `days`: only those with times, in order.
 */
export function moveTime(days: readonly SlotDay[], start: string, key: string): string | null {
  const d = days.findIndex(day => day.slots.some(slot => slot.start === start));
  const slots = days[d]?.slots;
  if (!slots) return null;
  const at = slots.findIndex(slot => slot.start === start);
  switch (key) {
    case 'ArrowUp':
      return slots[at - 1]?.start ?? null;
    case 'ArrowDown':
      return slots[at + 1]?.start ?? null;
    case 'Home':
      return slots[0]!.start;
    case 'End':
      return slots.at(-1)!.start;
    case 'ArrowLeft':
    case 'ArrowRight': {
      const next = days[d + (key === 'ArrowLeft' ? -1 : 1)]?.slots;
      if (!next?.length) return null;
      const wanted = minutes(slots[at]!);
      return next.reduce((best, slot) => (Math.abs(minutes(slot) - wanted) < Math.abs(minutes(best) - wanted) ? slot : best)).start;
    }
    default:
      return null;
  }
}
