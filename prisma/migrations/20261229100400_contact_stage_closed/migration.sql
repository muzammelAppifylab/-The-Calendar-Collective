-- A deal's stage says itself that a deal in it is over, and how (`won` or `lost`); NULL = still going on. Until now automations
-- knew it by the English names "Won" and "Lost", so renaming one opened its finished deals again. The stages that have those
-- names now are marked, so nothing changes for them.
--
-- Locks: `deal_stages` gains a nullable column (no rewrite) and is updated once; it holds at most 12 rows.
BEGIN;

ALTER TABLE "deal_stages"
  ADD COLUMN "closed" VARCHAR(4),
  ADD CONSTRAINT "deal_stages_closed_check" CHECK ("closed" IN ('won', 'lost'));

UPDATE "deal_stages" SET "closed" = lower("name") WHERE lower("name") IN ('won', 'lost');

COMMIT;
