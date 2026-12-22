import {googleCalendarUrl} from '../domain/ics';
import type {BookingStatus} from '../lib/booking';
import type {PaidBooking} from '../lib/paid-booking';
import type {PrismaClient} from '../platform/db';
import {hostsOfBookings} from './booking-hosts';
import {appointmentLocationSelect, bookingLocationOf, calendarLocation, forInvitee} from './locations';

/**
 * The booking a payment was for, for the thanks pages. The buyer is part of the WHERE: a payment's address
 * can be shared, so anyone else (signed out, or another account) gets null, the same as for a payment that
 * was for no booking. One query (`bookings.checkout_id` is unique, `id` the key).
 */
export async function paidBookingFor(db: PrismaClient, which: {id: number} | {checkoutId: string}, buyerId: number): Promise<PaidBooking | null> {
  const row = await db.booking.findFirst({
    where: {...which, userId: buyerId},
    select: {
      id: true,
      holdExpiresAt: true,
      status: true,
      cancelReason: true,
      needsRefund: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      locationKind: true,
      locationValue: true,
      appointment: {select: {title: true, slug: true, tag: true, ...appointmentLocationSelect}},
    },
  });
  if (!row) return null;
  const confirmed = row.status === 'CONFIRMED';
  const host = (await hostsOfBookings(db, [row.id])).get(row.id);
  const location = bookingLocationOf(row, row.appointment);
  return {
    status: row.status as BookingStatus,
    cancelReason: row.cancelReason,
    needsRefund: row.needsRefund,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    timezone: row.timezone,
    appointment: {title: row.appointment.title, slug: row.appointment.slug, tag: row.appointment.tag},
    location: forInvitee(location, confirmed),
    host: host || null,
    heldUntil: row.status === 'PENDING_PAYMENT' ? (row.holdExpiresAt?.toISOString() ?? null) : null,
    googleUrl: confirmed
      ? googleCalendarUrl({
          title: row.appointment.title,
          startAt: row.startsAt,
          endAt: row.endsAt,
          timezone: row.timezone,
          location: calendarLocation(location, null),
          details: 'Join, change or cancel this booking from your confirmation email.',
        })
      : null,
  };
}
