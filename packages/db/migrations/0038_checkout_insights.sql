-- Checkout insights (odd/tasks/checkout-insights.md T1, S1, S2, S4; ADR 0028). Additive: past orders keep their origin.
-- The new origin is not named in this migration (a value added by ADD VALUE cannot be used in the transaction that
-- adds it, and the migrator applies every pending migration in one): the buyer check now says "every origin but
-- the cart may wait for the payment without buyer and contact", which is what it meant for direct_link.
ALTER TYPE "app"."order_origin" ADD VALUE 'raffle_picker';--> statement-breakpoint
CREATE TABLE "app"."order_checkout_contexts" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"page" text NOT NULL,
	"referrer_host" text,
	"user_agent" text,
	"in_app" text,
	"browser" text,
	"device" text,
	"os" text,
	"ip_address" "inet",
	"country" text,
	"region" text,
	"city" text,
	"seconds_on_page" integer,
	"returned_at" timestamp with time zone,
	"return_status" text,
	"return_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_checkout_contexts_page_check" CHECK (page in ('enlaces', 'sorteo', 'checkout')),
	CONSTRAINT "order_checkout_contexts_in_app_check" CHECK (in_app in ('instagram', 'facebook', 'messenger', 'tiktok', 'whatsapp', 'other')),
	CONSTRAINT "order_checkout_contexts_device_check" CHECK (device in ('mobile', 'tablet', 'desktop')),
	CONSTRAINT "order_checkout_contexts_seconds_check" CHECK ("app"."order_checkout_contexts"."seconds_on_page" between 0 and 86400),
	CONSTRAINT "order_checkout_contexts_return_count_check" CHECK ("app"."order_checkout_contexts"."return_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "app"."orders" DROP CONSTRAINT "orders_buyer_check";--> statement-breakpoint
ALTER TABLE "app"."order_checkout_contexts" ADD CONSTRAINT "order_checkout_contexts_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "app"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."order_checkout_contexts" ADD CONSTRAINT "order_checkout_contexts_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "app"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_checkout_contexts_org_idx" ON "app"."order_checkout_contexts" USING btree ("organization_id","created_at");--> statement-breakpoint
ALTER TABLE "app"."orders" ADD CONSTRAINT "orders_buyer_check" CHECK ("app"."orders"."origin" <> 'cart' or ("app"."orders"."buyer" is not null and "app"."orders"."contact_id" is not null));--> statement-breakpoint

-- Custom: tenant isolation for purchase contexts. The app role's table grants come from the default privileges of
-- 0001. Contexts are updated (the return from Mercado Pago, the retention that erases the address and the city) and
-- deleted with their order (ON DELETE CASCADE, so the owner's deletion of an expired order keeps working).
SELECT app.apply_tenant_policy('order_checkout_contexts');
