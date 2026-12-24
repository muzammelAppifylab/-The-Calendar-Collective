-- Money and ratings: a price for each length, paying at the location, payment links, prepaid packages, and stars after a visit.
--
-- `appointment_length_prices`: the one price of a length. A length without one keeps the service's own prices.
-- `appointments.pay_where`: ONLINE (as before), LOCATION (booked at once, paid there) or CHOICE (the client chooses).
-- `bookings.due_*`: what is paid at the location, as it was when it was booked, and when, how and by whom it was marked paid.
-- `bookings.client_package_id`: the package a visit was taken from (`client_packages.id`, no foreign key, like `one_off_link_id`).
-- `pay_links`: a link that asks for one of the prices. Its token is signed, never stored.
-- `packages`, `package_services`: what is sold. `client_packages`: one that was bought, with its services and visits as they were.
--   `visits_left` only changes in the statement that writes its `package_entries` line: that ledger adds up to it.
-- `sales`: one payment for a link or a package (a booking's payment stays on the booking).
-- `provider_checkouts`: a checkout at the owner's own provider is for a booking or for a sale.
-- `booking_ratings`: 1 to 5 stars and a comment about one visit. `platform_settings.ratings_*`: off.
--
-- Locks: new tables; columns without a default or with a constant one (no rewrite); on `bookings` the CHECK is NOT VALID and
-- checked by the next migration. `provider_checkouts` is small: its CHECK scans it.
BEGIN;

CREATE TABLE "appointment_length_prices" (
  "appointment_id" INTEGER NOT NULL,
  "duration_min" INTEGER NOT NULL,
  "price_key" VARCHAR(63) NOT NULL,
  CONSTRAINT "appointment_length_prices_pkey" PRIMARY KEY ("appointment_id", "duration_min"),
  CONSTRAINT "appointment_length_prices_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "appointments" ADD COLUMN "pay_where" VARCHAR(8) NOT NULL DEFAULT 'ONLINE';
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_pay_where_check" CHECK ("pay_where" IN ('ONLINE', 'LOCATION', 'CHOICE'));

ALTER TABLE "bookings"
  ADD COLUMN "due_minor" INTEGER,
  ADD COLUMN "due_currency" CHAR(3),
  ADD COLUMN "due_paid_at" TIMESTAMPTZ(3),
  ADD COLUMN "due_paid_how" VARCHAR(5),
  ADD COLUMN "due_paid_by_id" INTEGER,
  ADD COLUMN "client_package_id" INTEGER;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_due_check" CHECK (
  ("due_minor" IS NULL) = ("due_currency" IS NULL) AND ("due_minor" IS NULL OR "due_minor" >= 0)
  AND ("due_paid_at" IS NULL OR "due_minor" IS NOT NULL) AND ("due_paid_at" IS NULL) = ("due_paid_how" IS NULL)
  AND ("due_paid_how" IS NULL OR "due_paid_how" IN ('cash', 'card', 'other'))
) NOT VALID;

CREATE TABLE "pay_links" (
  "id" SERIAL NOT NULL,
  "title" VARCHAR(120) NOT NULL,
  "price_key" VARCHAR(63) NOT NULL,
  "email" VARCHAR(254),
  "reusable" BOOLEAN NOT NULL DEFAULT false,
  "valid_until" TIMESTAMPTZ(3),
  "closed_at" TIMESTAMPTZ(3),
  "sent_at" TIMESTAMPTZ(3),
  "created_by_id" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "pay_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "pay_links_email_check" CHECK ("email" = lower("email"))
);
CREATE INDEX "pay_links_email_idx" ON "pay_links" ("email");

CREATE TABLE "packages" (
  "id" SERIAL NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "description" VARCHAR(500) NOT NULL DEFAULT '',
  "visits" SMALLINT NOT NULL,
  "price_key" VARCHAR(63) NOT NULL,
  "valid_for" SMALLINT NOT NULL,
  "valid_unit" VARCHAR(6) NOT NULL,
  "on_sale" BOOLEAN NOT NULL DEFAULT false,
  "created_by_id" INTEGER NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "packages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "packages_visits_check" CHECK ("visits" BETWEEN 1 AND 100),
  CONSTRAINT "packages_valid_check" CHECK ("valid_for" BETWEEN 1 AND 730 AND "valid_unit" IN ('DAYS', 'MONTHS'))
);

CREATE TABLE "package_services" (
  "package_id" INTEGER NOT NULL,
  "appointment_id" INTEGER NOT NULL,
  CONSTRAINT "package_services_pkey" PRIMARY KEY ("package_id", "appointment_id"),
  CONSTRAINT "package_services_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "package_services_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "appointments" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "package_services_appointment_id_idx" ON "package_services" ("appointment_id");

-- Restrict: money was asked for it, so what it was for stays.
CREATE TABLE "sales" (
  "id" SERIAL NOT NULL,
  "kind" VARCHAR(7) NOT NULL,
  "pay_link_id" INTEGER,
  "package_id" INTEGER,
  "user_id" INTEGER,
  "email" VARCHAR(254),
  "title" VARCHAR(120) NOT NULL,
  "price_key" VARCHAR(63) NOT NULL,
  "amount_minor" INTEGER NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "gateway" VARCHAR(40),
  "status" VARCHAR(8) NOT NULL DEFAULT 'OPEN',
  "checkout_id" VARCHAR(80),
  "paid_at" TIMESTAMPTZ(3),
  "needs_refund" BOOLEAN NOT NULL DEFAULT false,
  "refunded_at" TIMESTAMPTZ(3),
  "erased_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sales_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sales_what_check" CHECK (("kind" = 'LINK' AND "pay_link_id" IS NOT NULL AND "package_id" IS NULL) OR ("kind" = 'PACKAGE' AND "package_id" IS NOT NULL AND "pay_link_id" IS NULL)),
  CONSTRAINT "sales_status_check" CHECK ("status" IN ('OPEN', 'PAID', 'FAILED', 'REFUNDED')),
  CONSTRAINT "sales_pay_link_id_fkey" FOREIGN KEY ("pay_link_id") REFERENCES "pay_links" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "sales_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "sales_checkout_id_key" ON "sales" ("checkout_id");
CREATE INDEX "sales_pay_link_id_id_idx" ON "sales" ("pay_link_id", "id");
CREATE INDEX "sales_package_id_id_idx" ON "sales" ("package_id", "id");
CREATE INDEX "sales_user_id_id_idx" ON "sales" ("user_id", "id");
CREATE INDEX "sales_email_idx" ON "sales" ("email");
-- Partial: Prisma's schema can't hold it, never let a later migration drop it.
CREATE INDEX "sales_needs_refund_idx" ON "sales" ("id") WHERE "needs_refund";

CREATE TABLE "client_packages" (
  "id" SERIAL NOT NULL,
  "package_id" INTEGER NOT NULL,
  "sale_id" INTEGER NOT NULL,
  "user_id" INTEGER,
  "name" VARCHAR(120) NOT NULL,
  "appointment_ids" INTEGER[] NOT NULL,
  "visits" SMALLINT NOT NULL,
  "visits_left" SMALLINT NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "refunded_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "client_packages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "client_packages_visits_left_check" CHECK ("visits_left" >= 0),
  CONSTRAINT "client_packages_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "client_packages_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
-- One package per payment, however often the payment is told.
CREATE UNIQUE INDEX "client_packages_sale_id_key" ON "client_packages" ("sale_id");
CREATE INDEX "client_packages_user_id_expires_at_idx" ON "client_packages" ("user_id", "expires_at");
CREATE INDEX "client_packages_package_id_id_idx" ON "client_packages" ("package_id", "id");

CREATE TABLE "package_entries" (
  "id" SERIAL NOT NULL,
  "client_package_id" INTEGER NOT NULL,
  "kind" VARCHAR(8) NOT NULL,
  "delta" SMALLINT NOT NULL,
  "booking_id" INTEGER,
  "note" VARCHAR(200),
  "by_id" INTEGER,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "package_entries_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "package_entries_kind_check" CHECK ("kind" IN ('BOUGHT', 'VISIT', 'BACK', 'STAFF', 'REFUNDED')),
  CONSTRAINT "package_entries_client_package_id_fkey" FOREIGN KEY ("client_package_id") REFERENCES "client_packages" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "package_entries_client_package_id_id_idx" ON "package_entries" ("client_package_id", "id");
-- A booking takes one visit and gives it back once. Partial: Prisma's schema can't hold it, never let a later migration drop it.
CREATE UNIQUE INDEX "package_entries_booking_id_kind_key" ON "package_entries" ("booking_id", "kind") WHERE "booking_id" IS NOT NULL;

ALTER TABLE "provider_checkouts" ALTER COLUMN "booking_id" DROP NOT NULL, ADD COLUMN "sale_id" INTEGER;
ALTER TABLE "provider_checkouts"
  ADD CONSTRAINT "provider_checkouts_for_check" CHECK (("booking_id" IS NULL) <> ("sale_id" IS NULL)),
  ADD CONSTRAINT "provider_checkouts_sale_id_fkey" FOREIGN KEY ("sale_id") REFERENCES "sales" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "provider_checkouts_sale_id_idx" ON "provider_checkouts" ("sale_id");

CREATE TABLE "booking_ratings" (
  "booking_id" INTEGER NOT NULL,
  "appointment_id" INTEGER NOT NULL,
  "stars" SMALLINT NOT NULL,
  "comment" VARCHAR(1000) NOT NULL DEFAULT '',
  "told_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "booking_ratings_pkey" PRIMARY KEY ("booking_id"),
  CONSTRAINT "booking_ratings_stars_check" CHECK ("stars" BETWEEN 1 AND 5),
  CONSTRAINT "booking_ratings_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "bookings" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "booking_ratings_appointment_id_created_at_idx" ON "booking_ratings" ("appointment_id", "created_at");
CREATE INDEX "booking_ratings_created_at_idx" ON "booking_ratings" ("created_at");

ALTER TABLE "notification_rules" ADD COLUMN "ask_rating" BOOLEAN NOT NULL DEFAULT false;
-- The site's own rating email is one row. Partial: Prisma's schema can't hold it, never let a later migration drop it.
CREATE UNIQUE INDEX "notification_rules_ask_rating_key" ON "notification_rules" ("ask_rating") WHERE "ask_rating";
ALTER TABLE "platform_settings" ADD COLUMN "ratings_enabled" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "ratings_public" BOOLEAN NOT NULL DEFAULT false;

COMMIT;
