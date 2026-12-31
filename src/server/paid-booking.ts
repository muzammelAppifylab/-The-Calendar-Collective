import {googleCalendarUrl} from '../domain/ics';
import {type BookingStatus, changeKind, entryNote, joinsOnline} from '../lib/booking';
import {afterBookingUrl, calendarWords, cleanUtm} from '../lib/booking-page';
import {inLanguage, textsOf} from '../lib/own-texts';
import type {PaidBooking} from '../lib/paid-booking';
import type {PrismaClient} from '../platform/db';
import {hostsOfBookings} from './booking-hosts';
import {backPath} from './claims';
import {bookingLanguage} from './client-language';
import {loadBookingSettings} from './routes/booking-settings';
import {bookingLocationOf, calendarLocation, clientLocationSelect, forInvitee, locationsOf, withPin} from './locations';
import {toBePaid} from './to-be-paid';

/**
 * The booking a payment was for, for the thanks pages. The buyer is part of the WHERE: a payment's address
 * can be shared, so anyone else (another account, or a browser without the guest's claim, claims.ts) gets null, the
 * same as for a payment that was for no booking. One query (`bookings.checkout_id` is unique, `id` the key).
 */
export async function paidBookingFor(db: PrismaClient, which: {id: number} | {checkoutId: string}, buyer: {id: number | null; email: string | null; claimed: number | null}): Promise<PaidBooking | null> {
  if (!buyer.id && !buyer.claimed) return null;
  const [row, settings] = await Promise.all([db.booking.findFirst({
    where: {AND: [which, {OR: [...(buyer.id ? [{userId: buyer.id}] : []), ...(buyer.claimed ? [{id: buyer.claimed, userId: null}] : [])]}]},
    select: {
      id: true,
      holdExpiresAt: true,
      payAskedAt: true,
      status: true,
      cancelReason: true,
      needsRefund: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      locale: true,
      locationKind: true,
      locationValue: true,
      firstName: true,
      lastName: true,
      email: true,
      utm: true,
      appointment: {
        select: {
          title: true,
          texts: true,
          slug: true,
          tag: true,
          oneOff: true,
          capacity: true,
          allowCancel: true,
          allowMove: true,
          cancelCutoffMin: true,
          calendarTitle: true,
          calendarText: true,
          confirmationRedirectUrl: true,
          redirectDetails: true,
          ...clientLocationSelect,
        },
      },
    },
  }), loadBookingSettings(db)]);
  if (!row) return null;
  const confirmed = row.status === 'CONFIRMED';
  const host = (await hostsOfBookings(db, [row.id])).get(row.id);
  const a = row.appointment;
  const location = bookingLocationOf(row, a);
  // The calendar entry is the booking's: in its language, as its emails.
  const {lang, t, own} = bookingLanguage(row.locale, settings);
  const words = calendarWords(inLanguage(a, lang), {client: a.capacity > 1 ? null : row.firstName, host: host || null});
  const later = entryNote(a, t, joinsOnline(location.kind), row.startsAt);
  return {
    id: row.id,
    status: row.status as BookingStatus,
    cancelReason: row.cancelReason,
    needsRefund: row.needsRefund,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    timezone: row.timezone,
    appointment: {title: row.appointment.title, ...textsOf(a.texts, ['title']), slug: row.appointment.slug, tag: row.appointment.tag, bookAgain: !a.oneOff, changes: changeKind(a, row.startsAt) !== null},
    location: forInvitee(withPin(location, locationsOf(a)), confirmed, a.hideAddress),
    host: host || null,
    heldUntil: row.status === 'PENDING_PAYMENT' ? (row.holdExpiresAt?.toISOString() ?? null) : null,
    backPath: toBePaid(row) && row.holdExpiresAt && row.holdExpiresAt.getTime() > Date.now() ? backPath(row.id) : null,
    googleUrl: confirmed
      ? googleCalendarUrl({
          title: words.title,
          startAt: row.startsAt,
          endAt: row.endsAt,
          timezone: row.timezone,
          location: calendarLocation(location, null, undefined, own),
          details: words.text ? `${words.text}\n\n${later}` : later,
        })
      : null,
    nextUrl: confirmed
      ? afterBookingUrl(a.confirmationRedirectUrl, a.redirectDetails, {
          service: a.title,
          startsAt: row.startsAt.toISOString(),
          endsAt: row.endsAt.toISOString(),
          timezone: row.timezone,
          host: host || null,
          firstName: row.firstName,
          lastName: row.lastName,
          email: row.email ?? buyer.email,
          utm: cleanUtm(row.utm),
        })
      : null,
  };
}
