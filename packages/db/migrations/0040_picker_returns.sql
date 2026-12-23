-- Returns to /sorteo or /enlaces without having paid (odd/tasks/picker-return-help.md T1, S2; ADR 0028, amendment
-- 2026-12-21). Additive only: stored contexts count none. The table keeps its tenant policy (0038).
ALTER TABLE "app"."order_checkout_contexts" ADD COLUMN "picker_returns" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."order_checkout_contexts" ADD CONSTRAINT "order_checkout_contexts_picker_returns_check" CHECK ("app"."order_checkout_contexts"."picker_returns" >= 0);