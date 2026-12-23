-- Where a tracking link lands (odd/tasks/sorteo-route.md T1, S3). Additive only: existing links keep every value
-- and land on the home page, as before; a link may also land on /enlaces or /sorteo.
ALTER TABLE "app"."tracking_links" ADD COLUMN "destination" text DEFAULT 'home' NOT NULL;--> statement-breakpoint
ALTER TABLE "app"."tracking_links" ADD CONSTRAINT "tracking_links_destination_check" CHECK ("app"."tracking_links"."destination" in ('home', 'links', 'raffle'));