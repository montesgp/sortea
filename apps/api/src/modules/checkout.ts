import { and, eq, publishOpsEvent, schema as s, type BuyerSnapshot, type Tx } from '@sortea/db';
import {
	cartLineSchema,
	checkoutRequestSchema,
	countryName,
	couponShortfall,
	defaultEntryDigits,
	deliveryMethods,
	normalizeDocument,
	normalizeEmail,
	organizationCountry,
	PHONE_REQUIRED,
	priceCart,
	quoteChances,
	receiptLookupSchema,
	resolveMediaRefs,
	returnRecordSchema,
	shipsTo,
	type Attribution,
	type CheckoutRequest,
	type OrderOrigin,
	type PricedCart
} from '@sortea/domain';
import { generateOrderReference, generateReceiptCode, hashWithPepper, safeEqualHex } from '@sortea/domain/server';
import type { KeyRing } from '@sortea/domain/server';
import { fetchTicketImage, loadTicketSite, orderTicketCampaigns, renderTicket, ticketBrand, ticketView } from '@sortea/ticket';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AppDeps } from '../context';
import { audit } from '../lib/audit';
import { checkoutContextOf, recordCheckoutContext, recordPickerReturn, recordReturn, type CheckoutContextValues } from '../lib/checkout-context';
import { couponsRemaining, lockedRuleVersion, ORDER_TTL_MINUTES, participationCampaign } from '../lib/campaign-state';
import { ApiError, parse } from '../lib/errors';
import { requestOrigin, requireTenant, type Tenant } from '../lib/tenant';
import { requireMercadoPago, type ActiveIntegration } from '../payments/integrations';
import { isPublicHttpsUrl, ProviderError, type ProviderCheckoutItem, type ProviderCheckoutRequest } from '../payments/provider';
import { loadCatalogEntries, loadProductDetails } from './catalog';
import { recordAttribution } from './tracking-links';

/**
 * A missing or unusable phone is named on its own (S8): the web shows the message under the field.
 * When other fields are wrong too, the usual `invalid_request` lists every field, the phone among them.
 */
function phoneError(issues: readonly z.core.$ZodIssue[]): ApiError | null {
	if (!issues.every((issue) => issue.path.join('.') === 'buyer.phone')) return null;
	const phone = issues[0];
	if (!phone) return null;
	return phone.message === PHONE_REQUIRED ? new ApiError(400, 'phone_required', PHONE_REQUIRED) : new ApiError(400, 'invalid_phone', phone.message);
}

const quoteSchema = z.object({
	lines: z.array(cartLineSchema).min(1).max(20),
	deliveryMethod: z.enum(deliveryMethods).default('digital'),
	campaignSlug: z.string().max(80).optional()
});

export async function checkoutRoutes(app: FastifyInstance) {
	const { deps } = app;

	// Each quote reads the catalog and the campaign: bounded per client (owner feedback 2026-11-15b S11).
	app.post('/checkout/quote', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request) => {
		const tenant = await requireTenant(request);
		const body = parse(quoteSchema, request.body);
		return deps.db.withTenant(tenant.id, async (tx) => {
			const catalog = await loadCatalogEntries(tx, body.lines.map((line) => line.variantId));
			const priced = priceCart(body.lines, catalog, { now: deps.now(), deliveryFeeMinor: deliveryFee(tenant, body.deliveryMethod) });
			if (!priced.ok) return { ok: false, errors: priced.errors };
			// Chances come only from a locked rule of a campaign accepting participations, as the order will (FR-CAMP-05).
			const participation = await participationCampaign(tx, deps.now(), deps.config.COMPLIANCE_DEMO, body.campaignSlug);
			// Coupons left, so the cart can warn before paying (ADR 0014 §1).
			const remaining = participation ? await couponsRemaining(tx, participation.campaign, deps.now()) : 0;
			const chances = participation ? quoteChances(participation.rule.entryRule, priced.lines) : null;
			return {
				ok: true,
				currency: priced.currency,
				lines: priced.lines.map((line) => ({
					variantId: line.variantId,
					name: line.name,
					kind: line.kind,
					quantity: line.quantity,
					unitPriceMinor: line.unitPrice.amountMinor,
					lineTotalMinor: line.lineTotal.amountMinor
				})),
				subtotalMinor: priced.subtotal.amountMinor,
				deliveryFeeMinor: priced.deliveryFee.amountMinor,
				totalMinor: priced.total.amountMinor,
				requiresDelivery: priced.requiresDelivery,
				delivery: tenant.settings.delivery,
				chances:
					participation && chances
						? {
								campaign: { slug: participation.campaign.slug, title: participation.campaign.title },
								...chances,
								remaining,
								// What checkout would refuse (S3): more chances than coupons remain. Null while it fits.
								shortfall: couponShortfall({ title: participation.campaign.title, remaining, requested: chances.total })
							}
						: null
			};
		});
	});

	app.post('/checkout/orders', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (request, reply) => {
		const tenant = await requireTenant(request);
		const body = parse(checkoutRequestSchema, request.body, phoneError);
		const document = normalizeDocument(body.buyer.documentType, body.buyer.documentNumber);
		if (!document.ok) throw new ApiError(400, 'invalid_document', 'Revisá el número de documento');

		const accessCode = generateReceiptCode(10);
		const now = deps.now();
		// How the buyer reached the payment (odd/tasks/checkout-insights.md S2); the cart's only page is the checkout.
		const context = { values: checkoutContextOf(request, deps.geo, body.context, { implied: 'checkout', allowed: ['checkout'] }, now), log: request.log };
		const created = await deps.db.withTenant(tenant.id, async (tx) => {
			const integration = await lockPaymentAccount(tx, tenant.id, deps.keyRing);
			const accessCodeHash = hashWithPepper(deps.config.LOOKUP_PEPPER, accessCode);
			const order = await createPendingOrder(tx, tenant, body, document, accessCodeHash, now, deps.config.COMPLIANCE_DEMO, integration.id, context);
			return { order, integration };
		});

		return startCheckout(deps, request, reply, tenant, created, accessCode, {
			email: normalizeEmail(body.buyer.email),
			firstName: body.buyer.firstName,
			lastName: body.buyer.lastName,
			documentType: document.type,
			documentNumber: document.number
		});
	});

	/** Receipt-code status check used by the return page. It never changes state (AC-03). */
	app.post('/checkout/orders/status', { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } }, async (request) => {
		const tenant = await requireTenant(request);
		const body = parse(receiptLookupSchema, request.body);
		return deps.db.withTenant(tenant.id, async (tx) => {
			const order = await receiptOrder(tx, deps.config.LOOKUP_PEPPER, body);
			const items = await tx.select().from(s.orderItems).where(eq(s.orderItems.orderId, order.id));
			const entries = await tx
				.select({ entryNumber: s.participationEntries.entryNumber, status: s.participationEntries.status })
				.from(s.participationEntries)
				.where(eq(s.participationEntries.orderId, order.id));
			const [campaign] = order.campaignId
				? await tx.select({ entryDigits: s.campaigns.entryDigits, title: s.campaigns.title }).from(s.campaigns).where(eq(s.campaigns.id, order.campaignId))
				: [];
			// The chances this purchase gives, shown up to its end (console polish 2026-11-11, S7): the
			// coupons once allocated, the reservation while the payment is awaited.
			const chanceCount = entries.length > 0 ? entries.length : order.status === 'pending_payment' ? order.reservedEntries : 0;
			return {
				reference: order.reference,
				status: order.status,
				totalMinor: order.totalMinor,
				currency: order.currency,
				createdAt: order.createdAt,
				paidAt: order.paidAt,
				// Null while a direct-link order waits for its payment, or when its payer gave no email (odd/tasks/direct-raffle-checkout.md S6).
				email: order.buyer?.email ? maskedOrderEmail(order.buyer.email) : null,
				items: items.map((item) => ({ name: item.name, quantity: item.quantity, kind: item.kind, lineTotalMinor: item.lineTotalMinor })),
				entries: entries.map((entry) => entry.entryNumber).sort((a, b) => a - b),
				entryDigits: campaign?.entryDigits ?? defaultEntryDigits,
				chances: campaign && chanceCount > 0 ? { count: chanceCount, campaign: campaign.title } : null
			};
		});
	});

	/**
	 * The purchase ticket of a paid order, for the return page to show and download (hotfix 2026-12-20 S3):
	 * the PNG the purchase email carries, drawn again from the same inputs by @sortea/ticket and never stored
	 * (ADR 0023). Authorised by the receipt like the status check, with the same 404. An order with coupons
	 * in several campaigns gets the ticket of the first one its email shows. The ticket draws every coupon the
	 * buyer holds in the campaign up to this purchase (`campaign.held`, odd/tasks/raffle-upgrade-2026-12-23.md S3).
	 */
	app.post('/checkout/orders/ticket', { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } }, async (request, reply) => {
		const tenant = await requireTenant(request);
		const body = parse(receiptLookupSchema, request.body);
		const inputs = await deps.db.withTenant(tenant.id, async (tx) => {
			const order = await receiptOrder(tx, deps.config.LOOKUP_PEPPER, body);
			if (order.status !== 'paid') throw new ApiError(409, 'ticket_unavailable', 'Tu ticket todavía no está listo: aparece cuando se confirma el pago');
			const [campaign] = await orderTicketCampaigns(tx, order.id);
			if (!campaign) throw new ApiError(409, 'ticket_unavailable', 'Esta compra no suma chances, así que no tiene ticket');
			return { order, campaign, site: await loadTicketSite(tx, tenant.id, deps.config.WEB_FALLBACK_ORIGIN) };
		});
		const { order, campaign, site } = inputs;
		try {
			// The logo is fetched outside the transaction: it may take up to its 3 second budget.
			const brand = await ticketBrand(site, (url) => fetchTicketImage(url, fetch, deps.config.MEDIA_PUBLIC_ORIGIN ?? null));
			const png = await renderTicket(ticketView({ brand, campaign, order: { reference: order.reference, buyer: { firstName: order.buyer?.firstName ?? '' } }, numbers: campaign.numbers }));
			return reply.header('content-type', 'image/png').header('cache-control', 'private, no-store').send(Buffer.from(png));
		} catch {
			// The order reference only: never the buyer's data.
			request.log.error({ reference: order.reference }, 'ticket not rendered');
			throw new ApiError(503, 'ticket_failed', 'No pudimos preparar tu ticket ahora. Probá de nuevo en unos minutos');
		}
	});

	/**
	 * The return page says the buyer came back from Mercado Pago, with the status Mercado Pago put in the
	 * address (odd/tasks/checkout-insights.md S2). Authorised by the receipt, like the status check, never
	 * by the reference alone; repeating it never fails and keeps the first return time. It changes no order.
	 */
	app.post('/checkout/orders/return', { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } }, async (request, reply) => {
		const tenant = await requireTenant(request);
		const body = parse(returnRecordSchema, request.body);
		await deps.db.withTenant(tenant.id, async (tx) => {
			const order = await receiptOrder(tx, deps.config.LOOKUP_PEPPER, body);
			await recordReturn(tx, order.id, body.status, deps.now());
		});
		return reply.status(204).send();
	});

	/**
	 * The buyer is back on /sorteo or /enlaces without having paid (odd/tasks/picker-return-help.md S2): the web
	 * relays the receipt this browser holds and the order's purchase context counts one more return, only while
	 * the order is not paid. Authorised by the receipt like the return from Mercado Pago, with the same 404 and
	 * limits. It changes no order.
	 */
	app.post('/checkout/orders/picker-return', { config: { rateLimit: { max: 30, timeWindow: '5 minutes' } } }, async (request, reply) => {
		const tenant = await requireTenant(request);
		const body = parse(receiptLookupSchema, request.body);
		await deps.db.withTenant(tenant.id, async (tx) => {
			const order = await receiptOrder(tx, deps.config.LOOKUP_PEPPER, body);
			await recordPickerReturn(tx, order);
		});
		return reply.status(204).send();
	});
}

/** The order a receipt (reference and access code) opens; the same 404 for an unknown reference and a wrong code. */
async function receiptOrder(tx: Tx, pepper: string, receipt: { reference: string; accessCode: string }) {
	const [order] = await tx.select().from(s.orders).where(eq(s.orders.reference, receipt.reference));
	const valid = order && safeEqualHex(order.accessCodeHash, hashWithPepper(pepper, receipt.accessCode));
	if (!order || !valid) throw new ApiError(404, 'order_not_found', 'No encontramos una compra con esos datos');
	return order;
}

function deliveryFee(tenant: Tenant, method: (typeof deliveryMethods)[number]): number {
	return method === 'shipping' ? tenant.settings.delivery.shippingFeeMinor : 0;
}

function maskedOrderEmail(email: string): string {
	const [local = '', domain = ''] = email.split('@');
	return `${local.slice(0, 2)}***@${domain}`;
}

async function createPendingOrder(
	tx: Tx,
	tenant: Tenant,
	body: CheckoutRequest,
	document: { type: 'DNI' | 'CUIT' | 'PASSPORT'; number: string },
	accessCodeHash: string,
	now: Date,
	complianceDemo: boolean,
	paymentIntegrationId: string,
	context: PendingContext
) {
	const catalog = await loadCatalogEntries(tx, body.lines.map((line) => line.variantId), true);
	const priced = priceCart(body.lines, catalog, { now, deliveryFeeMinor: deliveryFee(tenant, body.delivery.method) });
	if (!priced.ok) throw new ApiError(409, 'cart_invalid', 'Algunos productos cambiaron. Revisá tu carrito', priced.errors);

	const { delivery } = tenant.settings;
	if (priced.requiresDelivery && body.delivery.method === 'digital') {
		throw new ApiError(400, 'delivery_required', 'Elegí cómo recibir los productos físicos');
	}
	if (!priced.requiresDelivery && body.delivery.method !== 'digital') {
		throw new ApiError(400, 'delivery_not_needed', 'Tu pedido es solo digital');
	}
	if ((body.delivery.method === 'shipping' && !delivery.shippingEnabled) || (body.delivery.method === 'pickup' && !delivery.pickupEnabled)) {
		throw new ApiError(400, 'delivery_unavailable', 'Ese método de entrega no está disponible');
	}
	const country = await buyerCountryOf(tx, body);
	if (body.delivery.method === 'shipping' && !shipsTo(country)) {
		throw new ApiError(
			400,
			'shipping_unavailable_country',
			`El envío a domicilio es solo dentro de ${countryName(organizationCountry)}. Podés retirar tu pedido o comprar productos digitales`
		);
	}

	// The contact's identifier before the campaign lock, the order payments take them in too, so a checkout and a
	// payment with the same document never wait on each other in a cycle (odd/tasks/cleanup-2026-11-28.md S4).
	const contactId = await upsertContact(tx, tenant.id, body, document, now);
	const campaign = await campaignForOrder(tx, body.campaignSlug, priced.lines, now, complianceDemo);
	const givesChances = Boolean(campaign && campaign.reservedEntries > 0);
	// Only adults may receive chances (S11); the refusal rolls back everything written so far.
	if (givesChances && !body.consents.adultDeclaration) {
		throw new ApiError(400, 'adult_declaration_required', 'Para recibir chances tenés que declarar que sos mayor de 18 años');
	}
	const order = await insertPendingOrder(tx, {
		tenant,
		priced,
		campaign,
		origin: 'cart',
		contactId,
		buyer: {
			firstName: body.buyer.firstName,
			lastName: body.buyer.lastName,
			email: normalizeEmail(body.buyer.email),
			phone: body.buyer.phone,
			country,
			province: body.buyer.province,
			city: body.buyer.city
		},
		deliveryMethod: body.delivery.method,
		deliveryAddress: body.delivery.method === 'shipping' ? (body.delivery.address ?? null) : null,
		accessCodeHash,
		now,
		paymentIntegrationId
	});

	// Read in this transaction, not from the tenant cache: the consent must name the version published right now.
	const [organization] = await tx.select({ settings: s.organizations.settings }).from(s.organizations).where(eq(s.organizations.id, tenant.id));
	const { legal } = organization!.settings;
	await tx.insert(s.contactConsents).values([
		{ organizationId: tenant.id, contactId, purpose: 'terms', granted: true, policyVersion: legal.termsVersion, source: 'checkout', orderId: order.id },
		{ organizationId: tenant.id, contactId, purpose: 'privacy', granted: true, policyVersion: legal.privacyVersion, source: 'checkout', orderId: order.id },
		{
			organizationId: tenant.id,
			contactId,
			purpose: 'marketing_email',
			granted: body.consents.marketingEmail,
			policyVersion: legal.privacyVersion,
			source: 'checkout',
			orderId: order.id
		},
		// The adult declaration is part of the terms of the purchase that gives chances (S11). Winners are published without
		// a consent to ask (owner-feedback-2026-11-14 S3), so no winner_publicity decision is recorded any more.
		...(givesChances
			? [
					{
						organizationId: tenant.id,
						contactId,
						purpose: 'adult_declaration' as const,
						granted: true,
						policyVersion: legal.termsVersion,
						source: 'checkout',
						orderId: order.id
					}
				]
			: [])
	]);
	return recordOrderCreated(tx, tenant.id, order, priced, body.attribution, now, context);
}

type PricedOk = Extract<PricedCart, { ok: true }>;

/** A pending order and its items, priced now: cart orders and direct-link orders alike. */
export async function insertPendingOrder(
	tx: Tx,
	input: {
		tenant: Tenant;
		priced: PricedOk;
		campaign: Awaited<ReturnType<typeof campaignForOrder>>;
		origin: OrderOrigin;
		/** Null only on a direct order (`isDirectOrigin`), whose buyer Mercado Pago tells once paid (odd/tasks/direct-raffle-checkout.md S1). */
		contactId: string | null;
		buyer: BuyerSnapshot | null;
		deliveryMethod: (typeof deliveryMethods)[number];
		deliveryAddress: CheckoutRequest['delivery']['address'] | null;
		accessCodeHash: string;
		now: Date;
		paymentIntegrationId: string;
	}
) {
	const { tenant, priced, campaign, now } = input;
	const reference = generateOrderReference(tenant.orderPrefix);
	const expiresAt = new Date(now.getTime() + ORDER_TTL_MINUTES * 60_000);

	const [order] = await tx
		.insert(s.orders)
		.values({
			organizationId: tenant.id,
			reference,
			accessCodeHash: input.accessCodeHash,
			contactId: input.contactId,
			origin: input.origin,
			buyer: input.buyer,
			campaignId: campaign?.id ?? null,
			ruleVersionId: campaign?.ruleVersionId ?? null,
			currency: priced.currency,
			subtotalMinor: priced.subtotal.amountMinor,
			deliveryFeeMinor: priced.deliveryFee.amountMinor,
			totalMinor: priced.total.amountMinor,
			deliveryMethod: input.deliveryMethod,
			deliveryAddress: input.deliveryAddress,
			pricingSnapshot: {
				lines: priced.lines.map((line) => ({
					variantId: line.variantId,
					name: line.name,
					quantity: line.quantity,
					unitPriceMinor: line.unitPrice.amountMinor,
					lineTotalMinor: line.lineTotal.amountMinor
				})),
				subtotalMinor: priced.subtotal.amountMinor,
				deliveryFeeMinor: priced.deliveryFee.amountMinor,
				totalMinor: priced.total.amountMinor,
				currency: priced.currency,
				pricedAt: now.toISOString()
			},
			paymentProvider: 'mercadopago',
			paymentIntegrationId: input.paymentIntegrationId,
			reservedEntries: campaign?.reservedEntries ?? 0,
			expiresAt
		})
		.returning();

	await tx.insert(s.orderItems).values(
		priced.lines.map((line) => ({
			organizationId: tenant.id,
			orderId: order!.id,
			productId: line.productId,
			variantId: line.variantId,
			name: line.name,
			kind: line.kind,
			quantity: line.quantity,
			unitPriceMinor: line.unitPrice.amountMinor,
			lineTotalMinor: line.lineTotal.amountMinor
		}))
	);
	return { ...order!, expiresAt };
}

/** The purchase context read from the request, stored with the order it belongs to (odd/tasks/checkout-insights.md S2). */
export interface PendingContext {
	values: CheckoutContextValues;
	log: FastifyRequest['log'];
}

/** The last writes of a new order, and the items Mercado Pago charges for it. */
export async function recordOrderCreated(
	tx: Tx,
	organizationId: string,
	order: { id: string; reference: string; totalMinor: number; expiresAt: Date },
	priced: PricedOk,
	attribution: Attribution | undefined,
	now: Date,
	context: PendingContext
) {
	// The links the buyer came through (odd/tasks/tracking-links.md S3); nothing above depends on them.
	await recordAttribution(tx, organizationId, order.id, attribution, now);
	// How the buyer reached the payment, in a savepoint: a failure never fails the order (S2).
	await recordCheckoutContext(tx, organizationId, order.id, context);
	await audit(tx, { organizationId, actorType: 'buyer', action: 'order.created', targetType: 'order', targetId: order.id, metadata: { totalMinor: order.totalMinor } });
	await publishOpsEvent(tx, organizationId, 'order.updated', order.id);

	// What Checkout Pro may show of each product (checkout-insights L11); the image is resolved with the return host.
	const details = await loadProductDetails(tx, priced.lines.map((line) => line.productId));
	const checkoutItems: CheckoutItem[] = priced.lines.map((line) => {
		const product = details.get(line.productId);
		const description = product?.description.trim();
		return {
			id: line.variantId,
			title: line.name,
			quantity: line.quantity,
			unitPriceMinor: line.unitPrice.amountMinor,
			currency: priced.currency,
			...(product?.imageUrl ? { image: product.imageUrl } : {}),
			...(description ? { description } : {}),
			categoryId: line.kind === 'digital' ? 'virtual_goods' : 'others'
		};
	});
	if (priced.deliveryFee.amountMinor > 0) {
		checkoutItems.push({ id: 'delivery', title: 'Envío', quantity: 1, unitPriceMinor: priced.deliveryFee.amountMinor, currency: priced.currency });
	}
	return { id: order.id, reference: order.reference, totalMinor: order.totalMinor, expiresAt: order.expiresAt, checkoutItems };
}

export type PendingOrder = Awaited<ReturnType<typeof recordOrderCreated>>;

/** An item for Mercado Pago with the product's image as stored: a site path, a media reference or an address. */
type CheckoutItem = Omit<ProviderCheckoutItem, 'pictureUrl'> & { readonly image?: string };

/**
 * The product image as an absolute address Mercado Pago can fetch, or null: a media reference through the
 * media resolver, a site path on `origin` (the return host), and only a public https result.
 */
export function pictureUrlOf(image: string, origin: string, mediaUrl: (storagePath: string) => string): string | null {
	const resolved = resolveMediaRefs(image, mediaUrl);
	const absolute = /^\/(?!\/)/.test(resolved) ? `${origin}${resolved}` : resolved;
	if (!isPublicHttpsUrl(absolute)) return null;
	return new URL(absolute).href;
}

/**
 * The organization's Mercado Pago account, for an order about to be created. Waits for a platform
 * admin switching or disconnecting the account, and makes them wait for this order: it is created
 * with the account active now and keeps it (S2), or it is seen by the disconnect's
 * payments-in-progress check.
 */
export async function lockPaymentAccount(tx: Tx, organizationId: string, keyRing: KeyRing): Promise<ActiveIntegration> {
	await tx.select({ id: s.organizations.id }).from(s.organizations).where(eq(s.organizations.id, organizationId)).for('share');
	const integration = await requireMercadoPago(tx, organizationId, keyRing);
	// Every payment is checked against the account's merchant; without it the check would be off (S4).
	if (!integration.collectorId && !integration.simulator) {
		throw new ApiError(503, 'payments_unavailable', 'Los pagos todavía no están habilitados para este sitio');
	}
	return integration;
}

/**
 * Creates the Mercado Pago order of a pending order and answers what the web needs to send the
 * buyer there. Without a payer (a direct-link order) Mercado Pago asks whoever pays.
 */
export async function startCheckout(
	deps: AppDeps,
	request: FastifyRequest,
	reply: FastifyReply,
	tenant: Tenant,
	created: { order: PendingOrder; integration: ActiveIntegration },
	accessCode: string,
	payer?: ProviderCheckoutRequest['payer']
) {
	// Back to the host the purchase started on: the receipt cookie is per host (S17).
	const origin = requestOrigin(request, tenant, deps.config.WEB_FALLBACK_ORIGIN);
	const resultUrl = `${origin}/checkout/resultado?ref=${encodeURIComponent(created.order.reference)}`;
	try {
		const checkout = await deps.payments.createCheckout(created.integration.credentials, {
			orderReference: created.order.reference,
			idempotencyKey: created.order.id,
			items: created.order.checkoutItems.map(({ image, ...item }) => {
				const pictureUrl = image ? pictureUrlOf(image, origin, deps.media.publicUrl) : null;
				return pictureUrl ? { ...item, pictureUrl } : item;
			}),
			...(payer ? { payer } : {}),
			sandbox: created.integration.mode === 'sandbox',
			returnUrls: { success: resultUrl, failure: resultUrl, pending: resultUrl },
			expiresAt: created.order.expiresAt,
			statementDescriptor: tenant.name
		});
		// Reconciliation re-reads the order by this id while it can still be paid (ADR 0018).
		await deps.db.withTenant(tenant.id, (tx) => tx.update(s.orders).set({ providerCheckoutId: checkout.id }).where(eq(s.orders.id, created.order.id)));
		return reply.status(201).send({
			reference: created.order.reference,
			accessCode,
			totalMinor: created.order.totalMinor,
			redirectUrl: checkout.redirectUrl
		});
	} catch (error) {
		// No payment can start without a Mercado Pago order, so the order stops holding coupons (ADR 0014 §1).
		await deps.db.withTenant(tenant.id, (tx) => tx.update(s.orders).set({ reservedEntries: 0 }).where(eq(s.orders.id, created.order.id)));
		if (error instanceof ProviderError) {
			request.log.warn({ status: error.status, reference: created.order.reference }, 'checkout creation failed');
			throw new ApiError(502, 'payment_provider_error', 'No pudimos iniciar el pago. Probá de nuevo en unos minutos');
		}
		throw error;
	}
}

/**
 * The buyer's country: the organization's when not given (ADR 0012). Any other must be in
 * the GeoNames reference data; the organization's own is accepted before it is imported.
 */
async function buyerCountryOf(tx: Tx, body: CheckoutRequest): Promise<string> {
	const country = body.buyer.country ?? organizationCountry;
	if (country === organizationCountry) return country;
	const [known] = await tx.select({ code: s.geoCountries.code }).from(s.geoCountries).where(eq(s.geoCountries.code, country));
	if (!known) throw new ApiError(400, 'unknown_country', 'Elegí un país de la lista');
	return country;
}

/**
 * Finds the buyer by normalized document. An existing contact keeps its
 * original email: lookup codes must not follow whatever email a later buyer
 * typed next to that document (see BuyerSnapshot).
 */
async function upsertContact(
	tx: Tx,
	organizationId: string,
	body: CheckoutRequest,
	document: { type: 'DNI' | 'CUIT' | 'PASSPORT'; number: string },
	now: Date
): Promise<string> {
	const [identifier] = await tx
		.select({ contactId: s.contactIdentifiers.contactId })
		.from(s.contactIdentifiers)
		.where(and(eq(s.contactIdentifiers.documentType, document.type), eq(s.contactIdentifiers.documentNumber, document.number)));
	if (identifier) return identifier.contactId;

	const [contact] = await tx
		.insert(s.contacts)
		.values({
			organizationId,
			firstName: body.buyer.firstName,
			lastName: body.buyer.lastName,
			email: normalizeEmail(body.buyer.email),
			phone: body.buyer.phone,
			createdAt: now
		})
		.returning({ id: s.contacts.id });
	const inserted = await tx
		.insert(s.contactIdentifiers)
		.values({ organizationId, contactId: contact!.id, documentType: document.type, documentNumber: document.number })
		.onConflictDoNothing()
		.returning({ contactId: s.contactIdentifiers.contactId });
	if (inserted.length > 0) return contact!.id;
	// A concurrent checkout registered the same document first: the order joins that contact, which keeps its
	// email, and the one created here, which nothing references yet, goes (odd/tasks/cleanup-2026-11-28.md S3).
	await tx.delete(s.contacts).where(eq(s.contacts.id, contact!.id));
	const [winner] = await tx
		.select({ contactId: s.contactIdentifiers.contactId })
		.from(s.contactIdentifiers)
		.where(and(eq(s.contactIdentifiers.documentType, document.type), eq(s.contactIdentifiers.documentNumber, document.number)));
	return winner!.contactId;
}

/**
 * Links the order to the campaign the cart quoted (FR-CAMP-05): the named one while it accepts
 * participations, else the open campaign closing first, with its locked rule pinned. When none
 * accepts participations, a named campaign is still linked, without a rule, so it earns nothing.
 *
 * The order reserves the chances the cart quoted. Under the campaign row lock, which payments
 * also take to allocate numbers, a cart asking for more chances than remain is refused (ADR 0014 §1).
 * New bases are announced under that same lock, so the rule pinned is the one in force once the lock
 * is held, read again after waiting for it: one read before could be superseded meanwhile and the
 * order would get no chances (odd/tasks/cleanup-2026-11-28.md S4).
 */
export async function campaignForOrder(tx: Tx, slug: string | undefined, lines: readonly { variantId: string; quantity: number }[], now: Date, complianceDemo: boolean) {
	const current = await participationCampaign(tx, now, complianceDemo, slug);
	if (current) {
		const [locked] = await tx.select().from(s.campaigns).where(eq(s.campaigns.id, current.campaign.id)).for('update');
		const rule = await lockedRuleVersion(tx, current.campaign.id);
		if (rule) {
			const requested = quoteChances(rule.entryRule, lines).total;
			if (requested > 0) {
				const remaining = await couponsRemaining(tx, locked!, now);
				const shortfall = couponShortfall({ title: current.campaign.title, remaining, requested });
				if (shortfall) throw new ApiError(409, 'pool_exhausted', shortfall, { remaining, requested });
			}
			return { id: current.campaign.id, ruleVersionId: rule.id, reservedEntries: requested };
		}
		// No locked bases any more: linked without a rule, like a campaign that stopped accepting participations.
		return { id: current.campaign.id, ruleVersionId: null, reservedEntries: 0 };
	}
	if (!slug) return null;
	const [campaign] = await tx.select({ id: s.campaigns.id }).from(s.campaigns).where(eq(s.campaigns.slug, slug));
	return campaign ? { id: campaign.id, ruleVersionId: null, reservedEntries: 0 } : null;
}
