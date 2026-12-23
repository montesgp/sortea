import { and, eq, inArray, isNotNull, schema as s, sql, type Tx } from '@sortea/db';
import { bundleContents, directOrderRequestSchema, optionBadges, priceCart, raffleCheckoutOf, type CurrencyCode, type LinksContent, type OptionBadges } from '@sortea/domain';
import { generateReceiptCode, hashWithPepper } from '@sortea/domain/server';
import type { FastifyInstance } from 'fastify';
import { couponsRemaining, participationCampaign } from '../lib/campaign-state';
import { checkoutContextOf } from '../lib/checkout-context';
import { ApiError, parse } from '../lib/errors';
import { requireTenant } from '../lib/tenant';
import { loadCatalogEntries } from './catalog';
import { campaignForOrder, insertPendingOrder, lockPaymentAccount, recordOrderCreated, startCheckout } from './checkout';

/**
 * Direct raffle checkout (odd/tasks/direct-raffle-checkout.md S1, S3, S8-S10): the raffle link of
 * /enlaces, when the published link page says so, creates a pending order of one unit of the
 * configured product, without buyer, contact or consents, and sends the buyer to Mercado Pago,
 * which tells who paid. The gate and the pool are the cart's (S9). /sorteo may name one of the
 * options `directOptions` lists instead (odd/tasks/sorteo-route.md S4, S6): that order's origin is
 * the chance selection, `raffle_picker` (odd/tasks/checkout-insights.md S1).
 */
export async function directCheckoutRoutes(app: FastifyInstance) {
	const { deps } = app;

	// A form POST, never a link a preview could follow (L4); bounded per client like the cart's checkout.
	app.post('/checkout/direct-orders', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (request, reply) => {
		const tenant = await requireTenant(request);
		const body = parse(directOrderRequestSchema, request.body ?? undefined);
		const accessCode = generateReceiptCode(10);
		const now = deps.now();
		// How the buyer reached the payment (checkout-insights S2): only /sorteo names an option.
		const context = {
			values: checkoutContextOf(request, deps.geo, body.context, { implied: body.variantId ? 'sorteo' : 'enlaces', allowed: ['enlaces', 'sorteo'] }, now),
			log: request.log
		};
		const created = await deps.db.withTenant(tenant.id, async (tx) => {
			const setting = raffleCheckoutOf(await publishedLinks(tx));
			if (setting.mode !== 'direct') throw new ApiError(409, 'direct_checkout_off', 'El pago directo del sorteo no está habilitado');

			const integration = await lockPaymentAccount(tx, tenant.id, deps.keyRing);
			// A chosen option must be one /sorteo offers now (sorteo-route S6); its price and chances come from here.
			if (body.variantId) {
				const offered = await directOptions(tx, now, deps.config.COMPLIANCE_DEMO);
				if (!offered) throw new ApiError(409, 'raffle_unavailable', 'El sorteo no está recibiendo participaciones en este momento');
				if (!offered.some((option) => option.variantId === body.variantId)) {
					throw new ApiError(409, 'direct_product_unavailable', 'El producto del sorteo no está disponible en este momento');
				}
			}
			const variantId = body.variantId ?? setting.variantId;
			const lines = [{ variantId, quantity: 1 }];
			const catalog = await loadCatalogEntries(tx, [variantId], true);
			const priced = priceCart(lines, catalog, { now, deliveryFeeMinor: 0 });
			if (!priced.ok || priced.requiresDelivery) {
				throw new ApiError(409, 'direct_product_unavailable', 'El producto del sorteo no está disponible en este momento');
			}
			// The buyer pays to participate: without chances to reserve there is nothing to sell here.
			const campaign = await campaignForOrder(tx, undefined, lines, now, deps.config.COMPLIANCE_DEMO);
			if (!campaign || campaign.reservedEntries === 0) {
				throw new ApiError(409, 'raffle_unavailable', 'El sorteo no está recibiendo participaciones en este momento');
			}

			const order = await insertPendingOrder(tx, {
				tenant,
				priced,
				campaign,
				// The option chosen on /sorteo is the chance selection; the link page's product, the direct link (S1).
				origin: body.variantId ? 'raffle_picker' : 'direct_link',
				contactId: null,
				buyer: null,
				deliveryMethod: 'digital',
				deliveryAddress: null,
				accessCodeHash: hashWithPepper(deps.config.LOOKUP_PEPPER, accessCode),
				now,
				paymentIntegrationId: integration.id
			});
			// S8: no consent is recorded; the buyers accepted the rules where they came from (owner decision).
			return { order: await recordOrderCreated(tx, tenant.id, order, priced, body.attribution, now, context), integration };
		});

		return startCheckout(deps, request, reply, tenant, created, accessCode);
	});

	// What /sorteo offers (sorteo-route S4): public and read-only, bounded per client like the quote. Each option
	// carries its badges, computed from the options and the campaign's paid orders so they are always true
	// (odd/tasks/raffle-upgrade-2026-12-23.md S2, L3).
	app.get('/checkout/direct-options', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (request) => {
		const tenant = await requireTenant(request);
		return deps.db.withTenant(tenant.id, async (tx) => {
			if (raffleCheckoutOf(await publishedLinks(tx)).mode !== 'direct') return { options: [], reason: 'direct_checkout_off' };
			const now = deps.now();
			const options = await directOptions(tx, now, deps.config.COMPLIANCE_DEMO);
			if (!options) return { options: [], reason: 'raffle_unavailable' };
			const participation = (await participationCampaign(tx, now, deps.config.COMPLIANCE_DEMO))!;
			const paid = await paidOrdersByVariant(tx, participation.campaign.id, options.map((option) => option.variantId));
			const badges = optionBadges(options.map((option) => ({ ...option, paidOrders: paid.get(option.variantId) ?? 0 })));
			return { options: options.map((option, index): DirectOption & { badges: OptionBadges } => ({ ...option, badges: badges[index]! })), reason: null };
		});
	});
}

export interface DirectOption {
	variantId: string;
	name: string;
	chances: number;
	unitPriceMinor: number;
	currency: CurrencyCode;
	imageUrl: string | null;
	/** What a bundle holds, short, from the "Incluye:" line of its product description (`bundleContents`); empty otherwise. */
	contents: string[];
}

/**
 * The options /sorteo offers and the direct payment accepts (odd/tasks/sorteo-route.md S4, S6): the
 * products to which the locked rule of the campaign taking participations gives chances, that one
 * unit of can be sold without delivery data now (active, digital, available, in stock), fewest
 * chances first, then cheapest. Null while no campaign takes participations or none of its coupons
 * remain, as the shop promises no chances then.
 */
export async function directOptions(tx: Tx, now: Date, complianceDemo: boolean): Promise<DirectOption[] | null> {
	const participation = await participationCampaign(tx, now, complianceDemo);
	if (!participation || (await couponsRemaining(tx, participation.campaign, now)) === 0) return null;
	const perUnit = participation.rule.entryRule.entriesPerUnit;
	const catalog = await loadCatalogEntries(
		tx,
		Object.keys(perUnit).filter((variantId) => (perUnit[variantId] ?? 0) > 0)
	);
	const sellable = [...catalog.values()].filter((entry) => {
		const priced = priceCart([{ variantId: entry.variantId, quantity: 1 }], catalog, { now, deliveryFeeMinor: 0 });
		return priced.ok && !priced.requiresDelivery;
	});
	if (sellable.length === 0) return [];
	const products = await tx
		.select({ id: s.products.id, imageUrl: s.products.imageUrl, description: s.products.description })
		.from(s.products)
		.where(inArray(s.products.id, sellable.map((entry) => entry.productId)));
	const productOf = new Map(products.map((product) => [product.id, product]));
	return sellable
		.map((entry) => ({
			variantId: entry.variantId,
			name: entry.name,
			chances: perUnit[entry.variantId]!,
			unitPriceMinor: entry.unitPriceMinor,
			currency: entry.currency,
			imageUrl: productOf.get(entry.productId)?.imageUrl ?? null,
			contents: bundleContents(productOf.get(entry.productId)?.description ?? '')
		}))
		.sort((a, b) => a.chances - b.chances || a.unitPriceMinor - b.unitPriceMinor || a.name.localeCompare(b.name, 'es'));
}

/** How many paid orders of the campaign bought each variant (an order counts once, whatever the quantity). */
async function paidOrdersByVariant(tx: Tx, campaignId: string, variantIds: readonly string[]): Promise<Map<string, number>> {
	if (variantIds.length === 0) return new Map();
	const rows = await tx
		.select({ variantId: s.orderItems.variantId, orders: sql<number>`count(distinct ${s.orders.id})::int` })
		.from(s.orderItems)
		.innerJoin(s.orders, eq(s.orders.id, s.orderItems.orderId))
		.where(and(eq(s.orders.campaignId, campaignId), eq(s.orders.status, 'paid'), inArray(s.orderItems.variantId, [...variantIds])))
		.groupBy(s.orderItems.variantId);
	return new Map(rows.map((row) => [row.variantId, row.orders]));
}

async function publishedLinks(tx: Tx): Promise<Partial<LinksContent> | undefined> {
	const [block] = await tx
		.select({ content: s.cmsBlocks.content })
		.from(s.cmsBlocks)
		.where(and(eq(s.cmsBlocks.key, 'links'), isNotNull(s.cmsBlocks.publishedAt)));
	return (block?.content ?? undefined) as Partial<LinksContent> | undefined;
}

/**
 * Why a product cannot be the direct payment of the raffle link (S3, S10), or null when it can:
 * it is the organization's (RLS hides another's), active, digital (no delivery data is asked) and
 * gives chances in one of its campaigns. Checked on save and again on publish.
 */
export async function directProductIssue(tx: Tx, variantId: string): Promise<string | null> {
	const entry = (await loadCatalogEntries(tx, [variantId])).get(variantId);
	if (!entry) return 'Elegí un producto del catálogo';
	if (!entry.active) return 'Elegí un producto activo';
	if (entry.kind !== 'digital') return 'Elegí un producto digital: el pago directo no pide datos de entrega';
	const [rule] = await tx
		.select({ id: s.campaignRuleVersions.id })
		.from(s.campaignRuleVersions)
		.where(sql`coalesce((${s.campaignRuleVersions.entryRule} -> 'entriesPerUnit' ->> ${variantId})::numeric, 0) > 0`)
		.limit(1);
	return rule ? null : 'Elegí un producto que dé chances en una campaña';
}

/** Refuses a link page whose direct payment names a product that cannot be sold that way. */
export async function assertLinksSetting(tx: Tx, content: Record<string, unknown>): Promise<void> {
	const setting = raffleCheckoutOf(content as Partial<LinksContent>);
	if (setting.mode !== 'direct') return;
	const issue = await directProductIssue(tx, setting.variantId);
	if (issue) throw new ApiError(400, 'invalid_content', 'Revisá los datos marcados', { issues: [{ path: 'raffleCheckout.variantId', message: issue }] });
}
