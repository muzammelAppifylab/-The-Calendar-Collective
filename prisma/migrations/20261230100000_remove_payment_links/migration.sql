-- Payment links are gone from the app: their table, their column on `sales` (its index and foreign key with it), and `LINK` as
-- what a sale can be for.
--
-- Locks: both tables are held for the moment it takes; dropping a column rewrites nothing, and the new CHECK reads `sales` once.
BEGIN;

DO $$
BEGIN
  LOCK TABLE "sales", "pay_links" IN ACCESS EXCLUSIVE MODE;
  -- A site that used payment links keeps all of it as it is: a record of money that came in is never deleted.
  IF EXISTS (SELECT 1 FROM "pay_links") OR EXISTS (SELECT 1 FROM "sales" WHERE "kind" = 'LINK' OR "pay_link_id" IS NOT NULL) THEN
    RETURN;
  END IF;
  ALTER TABLE "sales" DROP CONSTRAINT "sales_what_check";
  ALTER TABLE "sales" DROP COLUMN "pay_link_id";
  ALTER TABLE "sales" ADD CONSTRAINT "sales_what_check" CHECK (
    ("kind" = 'PACKAGE' AND "package_id" IS NOT NULL AND "event_signup_id" IS NULL)
    OR ("kind" = 'EVENT' AND "event_signup_id" IS NOT NULL AND "package_id" IS NULL)
  );
  DROP TABLE "pay_links";
END
$$;

COMMIT;
