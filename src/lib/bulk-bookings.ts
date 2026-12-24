import type {BookingAdminRow, BulkAction} from './booking';

/** What may be done to all of these bookings at once: only what fits every one (the server checks each again). Pure. */
export function bulkChoices(rows: readonly Pick<BookingAdminRow, 'status' | 'startsAt' | 'endsAt'>[], now: number): BulkAction[] {
  if (!rows.length) return [];
  const all = (fits: (row: (typeof rows)[number]) => boolean) => rows.every(fits);
  return [
    ...(all(b => b.status === 'PENDING_APPROVAL') ? (['approve', 'decline'] as const) : []),
    ...(all(b => b.status === 'CONFIRMED' && Date.parse(b.startsAt) < now) ? (['no_show'] as const) : []),
    ...(all(b => b.status === 'CONFIRMED' && Date.parse(b.endsAt) > now) ? (['cancel'] as const) : []),
  ];
}
