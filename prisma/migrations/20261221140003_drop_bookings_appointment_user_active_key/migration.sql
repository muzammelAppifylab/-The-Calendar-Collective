-- The old one-for-ever index, now covered by "bookings_appointment_user_upcoming_key". ALONE and CONCURRENTLY.
DROP INDEX CONCURRENTLY IF EXISTS "bookings_appointment_user_active_key";
