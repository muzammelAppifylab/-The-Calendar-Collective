-- A tick for news beside an address nobody proved yet: the words they ticked wait on the booking, and become a yes
-- (`email_consents`) when somebody presses the button behind the link in that booking's confirmation email. Nothing waits
-- for the bookings there are: their yeses stay as they are.
--
-- Locks: a nullable column without a default, so no row is rewritten.
BEGIN;

ALTER TABLE "bookings" ADD COLUMN "news_wording" VARCHAR(300);

COMMIT;
