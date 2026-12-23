# ADR 0010: Buyer data is kept, never deleted, and used for marketing only with opt-in

Status: accepted, 2026-10-16

## Context

Every order stores a buyer snapshot (`orders.buyer`: document, name, email, phone, province and city) and its consents (`terms`, `privacy`, `marketing_email`, each with version and time, FR-COM-06). Amendment, 2026-10-28: orders that give chances also record `winner_publicity`, the optional consent to publish the buyer's name, city and chances if a coupon of that order wins (S5). It is the only buyer data a public endpoint returns, and only for consenting winners once results are published (SECURITY.md). The consent is revocable (Ley 25.326): a refusal on a later purchase, or a withdrawal on request that an admin with `orders.pii` records from the order detail, withdraws every earlier consent of that person. The withdrawal is a `winner_publicity` refusal with no order (`source` `support`), audited without personal data; a later purchase that grants it again covers that purchase only (S9). Amendment, 2026-10-28: the same orders also record `adult_declaration`, the buyer's required declaration of being 18 or older (S11), under the terms version; the API refuses a purchase that gives chances without it and stores nothing for it. The specs asked for "a retention policy" and the organization settings carried a `retentionDays` value ("retention for buyer PII after the campaign is archived"), but nothing ever applied it.

The owner decided that buyer data is not deleted when a period ends: the history of what happened (orders, payments, entries, draws, awards, deliveries) must be preserved and fully audited. They also wanted the data to serve email marketing. Argentine law (Ley 25.326, art. 4) lets personal data be used only for the purpose it was collected for, so marketing cannot be the reason to keep it, and writing to buyers who did not opt in, even to ask for consent, is itself marketing.

This records the rules the platform follows. It is not legal advice: the organization's counsel validates it in phase 0 of compliance, together with the draw rules (PRD §10).

## Decision

- **No deletion.** The platform never deletes or anonymizes buyer data on a schedule. Orders, buyer snapshots, consents, entries, draw evidence and the audit log are kept for the life of the organization. The legal basis for keeping them is the record of the sale and the auditable evidence of the draw (DRAW-INTEGRITY), not marketing.
- **Restricted and audited access.** Buyer data stays behind RBAC and tenant RLS: lists show what an operator needs (province, masked email), and full personal data needs `orders.pii`. Sensitive access and changes are written to the append-only audit log (FR-OPS-05). Public endpoints never return buyer data.
- **Marketing only with opt-in.** Only buyers whose order carries a granted `marketing_email` consent may receive marketing email, and only on the channel they accepted. A buyer without that consent is not contacted to ask for it. Transactional email (receipt, files, entries, award notices) is not marketing.
- **Suppression blocks, it does not destroy.** When a buyer exercises the right of suppression (Ley 25.326, art. 16) and the records must still be kept, the data is blocked: kept and audited, but excluded from any use other than the legal obligation and the draw evidence. Withdrawing marketing consent stops marketing at once. Building the blocking flow is future work; until then such requests are handled by the organization and recorded.
- **No retention setting.** `OrganizationSettings.retentionDays` is removed: it promised a deletion that will not happen. Values already stored in `organizations.settings` are left as they are and ignored, since rewriting stored data for a field nobody reads adds risk without benefit.

## Consequences

- The privacy policy each organization publishes must say that purchase and draw records are kept and why, and that marketing needs the opt-in. The platform cannot write it for them.
- Exports for marketing, when they exist, must filter by granted `marketing_email` consent and skip blocked buyers.
- A later blocking flow needs a per-buyer flag (or table), checks in exports and notifications, and audit events; it does not delete rows.
- Storage grows with every order; that is accepted.

## Amendment, 2026-11-14: winners are always named

Owner feedback 2026-11-14 S3 (L2: "Público: nombre y localidad") replaces the optional `winner_publicity` consent described in the context above. Once a round's results are published, every winner and alternate holding a unit is shown with name, last name, city and chances, on the site and in the draw broadcast, with no opt-out: the identity must match the delivery, which may be recorded on video. The document and the address stay in the panel (`orders.pii`) and at the delivery; email and phone are never public. Checkout no longer asks for or records `winner_publicity`, and the withdrawal route is removed. The decisions already stored (per order and the withdrawals with no order) stay in `contact_consents`, readable in the order detail, and nothing consults them; the enum value and its migration are kept.

## Amendment, 2026-11-26: the city is not public

The owner (odd/tasks/direct-raffle-checkout.md S25, L19) replaces "Público: nombre y localidad" of the 2026-11-14 amendment: winners and alternates are shown with name, last name and chances only, on every public surface (the site's winners table, the draw room's winners table and winner card, the live coupon lookup). Direct-link purchases bring no address from Mercado Pago (S20), so some winners would show a city and others not. The city stays in the panel: the awards board shows it to admins with `orders.pii` (province only without it), and staff asks the winner for the address to arrange the delivery.

## Amendment, 2026-11-28: consents of an abandoned cart order go with it

The owner (odd/tasks/hotfix-2026-11-28.md S1, L2) chose that the panel deletes expired cart orders that were never paid, such as their own test purchases, even though checkout recorded their consents. Such an order is no sale and no draw evidence, so the consents it recorded (what that buyer accepted for a purchase that never happened) are deleted with it, by the owner (`orders.manage`), from the orders list, under every other rule of the deletion (SECURITY.md: expired, no payment, coupons, reconciliation difference, download link or Consultar session, and Mercado Pago confirms nobody tried to pay). The audit records the order's reference and how many consents went with it, without personal data. In every other case `contact_consents` stays append-only: the database refuses any update, any deletion outside one order's deletion (a transaction-local marker naming that order), the consents of an order that is not expired or has a payment row, and a consent with no order (migration 0037).
