-- Direct raffle checkout (odd/tasks/direct-raffle-checkout.md T1, S5-S7, S10). Additive only: existing
-- orders become cart orders with no missing email, and keep their buyer and contact, which the check
-- still requires of every cart order; only a direct-link order may wait for the payment without them.
-- The new document types are not used in this migration, so ADD VALUE may run inside its transaction.
CREATE TYPE "app"."order_origin" AS ENUM('cart', 'direct_link');--> statement-breakpoint
ALTER TYPE "app"."document_type" ADD VALUE 'CUIL';--> statement-breakpoint
ALTER TYPE "app"."document_type" ADD VALUE 'MP_PAYER';--> statement-breakpoint
ALTER TABLE "app"."orders" ALTER COLUMN "contact_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."orders" ALTER COLUMN "buyer" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."orders" ADD COLUMN "origin" "app"."order_origin" DEFAULT 'cart' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."orders" ADD COLUMN "buyer_email_missing" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."orders" ADD CONSTRAINT "orders_buyer_check" CHECK ("app"."orders"."origin" = 'direct_link' or ("app"."orders"."buyer" is not null and "app"."orders"."contact_id" is not null));