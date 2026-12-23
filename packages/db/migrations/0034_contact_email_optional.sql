-- Direct raffle checkout (odd/tasks/direct-raffle-checkout.md T3, S6, L6). Additive only: existing contacts keep
-- their email; a direct-link payer Mercado Pago gave no email for is stored without one, never with a placeholder.
ALTER TABLE "app"."contacts" ALTER COLUMN "email" DROP NOT NULL;
