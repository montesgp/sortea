-- Mercado Pago operation number (odd/tasks/order-buyer-data.md T1, S2). Additive only: existing payments keep every
-- value and have none until `backfill-payments` reads it from Mercado Pago; the index serves the orders search.
ALTER TABLE "app"."payments" ADD COLUMN "provider_operation_id" text;--> statement-breakpoint
CREATE INDEX "payments_operation_idx" ON "app"."payments" USING btree ("organization_id","provider_operation_id");