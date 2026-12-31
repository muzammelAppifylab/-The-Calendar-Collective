import {BULK_ACTIONS, type BookingAdminRow, type BulkAction} from './booking';

type State = Pick<BookingAdminRow, 'status' | 'startsAt' | 'endsAt' | 'toPay'>;
const FITS: Record<BulkAction, (b: State, now: number) => boolean> = {
  approve: b => b.status === 'PENDING_APPROVAL',
  decline: b => b.status === 'PENDING_APPROVAL',
  no_show: (b, now) => b.status === 'CONFIRMED' && Date.parse(b.startsAt) < now,
  // Approved and not paid yet: called off like a confirmed one.
  cancel: (b, now) => b.toPay || (b.status === 'CONFIRMED' && Date.parse(b.endsAt) > now),
};

/** Of the chosen bookings, those this action fits: the others are left out (the server checks each again). Pure. */
export const bookingsFor = <T extends State>(rows: readonly T[], action: BulkAction, now: number): T[] => rows.filter(b => FITS[action](b, now));

/** What may be done to at least one of these bookings. Pure. */
export const bulkChoices = (rows: readonly State[], now: number): BulkAction[] => BULK_ACTIONS.filter(action => rows.some(b => FITS[action](b, now)));

type Told = Pick<BookingAdminRow, 'toPay' | 'set'> & {invitee: {email: string | null}; appointment: {notifyCancelled: boolean}};
/**
 * Whose clients are emailed when these are cancelled and nobody touches the box: as each service says; one that waits for its
 * payment always, and those booked together when one of their services does (they get one email). Pure.
 */
export function toldOfCancel<T extends Told>(rows: readonly T[]): T[] {
  const sets = new Set(rows.flatMap(b => (b.set && !b.toPay && b.appointment.notifyCancelled ? [b.set.id] : [])));
  return rows.filter(b => b.invitee.email && (b.toPay || b.appointment.notifyCancelled || (b.set && sets.has(b.set.id))));
}

/** Cancelling it emails everybody who can come: a meeting poll's for several people, until it starts. Pure. */
export const cancelTellsAll = (b: Pick<BookingAdminRow, 'everybodyEmailed' | 'startsAt'>, now: number): boolean => b.everybodyEmailed && Date.parse(b.startsAt) > now;

/** Approving reads a calendar for each one, so many are sent a few at a time. */
export const APPROVE_AT_ONCE = 10;
