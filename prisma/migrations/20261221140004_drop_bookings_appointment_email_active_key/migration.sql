-- The old one-for-ever index, now covered by "bookings_appointment_email_upcoming_key". ALONE and CONCURRENTLY.
DROP INDEX CONCURRENTLY IF EXISTS "bookings_appointment_email_active_key";
