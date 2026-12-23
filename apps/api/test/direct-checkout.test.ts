import { randomUUID } from 'node:crypto';
import { and, count, eq, inArray, schema as s } from '@sortea/db';
import { hashWithPepper } from '@sortea/domain/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderCheckoutRequest } from '../src/payments/provider';
import { adminHeaders, checkoutBody, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, placeOrder, type TenantFixture, type TestContext } from './helpers';

/**
 * Direct raffle checkout (odd/tasks/direct-raffle-checkout.md S1, S3, S8-S10): with the link page
 * set to the direct payment of one product, /enlaces creates a pending order of that product without
 * buyer, contact or consents, and sends the buyer to Mercado Pago, which will say who paid. The
 * setting is off unless the owner turns it on, and the campaign rules (gate, pool) stay the cart's.
 */
let ctx: TestContext;
let tenant: TenantFixture;
const start = new Date('2026-10-25T15:00:00Z');

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'direct');
	await openCampaign(ctx, tenant);
});
beforeEach(() => {
	ctx.clock.now = start;
});
afterAll(() => ctx.close());

const direct = (variantId: string) => ({ raffleCheckout: { mode: 'direct', variantId } });
const noBadges = { savingsPercent: null, multiplier: null, bestPrice: false, mostChosen: false };

async function saveLinks(target: TenantFixture, content: Record<string, unknown>) {
	return ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: await adminHeaders(ctx, target), payload: { content } });
}

async function publishLinks(target: TenantFixture, content: Record<string, unknown>) {
	const saved = await saveLinks(target, content);
	expect(saved.statusCode, saved.body).toBe(200);
	const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: await adminHeaders(ctx, target) });
	expect(published.statusCode, published.body).toBe(200);
}

function directOrder(target: TenantFixture, payload?: Record<string, unknown>, extra: Record<string, string> = {}) {
	return ctx.app.inject({ method: 'POST', url: '/checkout/direct-orders', headers: headers(target, extra), ...(payload ? { payload } : {}) });
}

async function orderCount(target: TenantFixture) {
	return ctx.db.withTenant(target.id, async (tx) => (await tx.select({ value: count() }).from(s.orders))[0]!.value);
}

/** The checkout request the API sent the provider while `run` ran. */
async function checkoutRequests(run: () => Promise<unknown>): Promise<ProviderCheckoutRequest[]> {
	const create = vi.spyOn(ctx.simulator, 'createCheckout');
	try {
		await run();
		return create.mock.calls.map(([, request]) => request);
	} finally {
		create.mockRestore();
	}
}

describe('the setting is off by default (S10)', () => {
	it('refuses with 409 direct_checkout_off without a links block, or with the shop, and creates nothing', async () => {
		const off = await createTenant(ctx, 'direct-off');
		await openCampaign(ctx, off);
		const refused = await directOrder(off);
		expect(refused.statusCode).toBe(409);
		expect(refused.json().error).toMatchObject({ code: 'direct_checkout_off' });

		await publishLinks(off, { featured: 'raffle' });
		expect((await directOrder(off)).json().error).toMatchObject({ code: 'direct_checkout_off' });
		await publishLinks(off, { raffleCheckout: { mode: 'shop' } });
		expect((await directOrder(off)).json().error).toMatchObject({ code: 'direct_checkout_off' });
		expect(await orderCount(off)).toBe(0);
	});

	it('serves the setting with the published link page, the shop when it was never set', async () => {
		const site = async (target: TenantFixture) => (await ctx.app.inject({ method: 'GET', url: '/public/site', headers: headers(target) })).json().content.links;
		const shop = await createTenant(ctx, 'direct-site');
		await publishLinks(shop, { featured: 'raffle' });
		expect((await site(shop)).raffleCheckout).toEqual({ mode: 'shop' });
	});

	it('a draft does not turn it on: only the published link page counts', async () => {
		const draft = await createTenant(ctx, 'direct-draft');
		await openCampaign(ctx, draft);
		expect((await saveLinks(draft, direct(draft.manualVariantId))).statusCode).toBe(200);
		expect((await directOrder(draft)).json().error).toMatchObject({ code: 'direct_checkout_off' });
	});
});

describe('a direct order (S1, S3, S8)', () => {
	beforeAll(async () => {
		await publishLinks(tenant, direct(tenant.manualVariantId));
	});

	it('creates a pending direct-link order of one unit of the product, priced from the catalog, without buyer, contact or consents', async () => {
		let response!: Awaited<ReturnType<typeof directOrder>>;
		// Whatever the client sends about the cart, the buyer or the price is ignored.
		const requests = await checkoutRequests(async () => {
			response = await directOrder(tenant, { lines: [{ variantId: tenant.manualVariantId, quantity: 5 }], totalMinor: 1, buyer: { email: 'otra@example.com' } });
		});
		expect(response.statusCode, response.body).toBe(201);
		const body = response.json() as { reference: string; accessCode: string; totalMinor: number; redirectUrl: string };
		expect(Object.keys(body).sort()).toEqual(['accessCode', 'redirectUrl', 'reference', 'totalMinor']);
		expect(body.totalMinor).toBe(1_200_000);
		expect(body.accessCode).toMatch(/^[A-Z0-9]{10}$/);

		const [order] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, body.reference)));
		expect(order).toMatchObject({
			origin: 'direct_link',
			status: 'pending_payment',
			buyer: null,
			contactId: null,
			buyerEmailMissing: false,
			campaignId: tenant.campaignId,
			currency: 'ARS',
			subtotalMinor: 1_200_000,
			deliveryFeeMinor: 0,
			totalMinor: 1_200_000,
			deliveryMethod: 'digital',
			deliveryAddress: null,
			reservedEntries: 1,
			paymentProvider: 'mercadopago',
			providerCheckoutId: checkoutIdOf(body.redirectUrl)
		});
		expect(order!.ruleVersionId).not.toBeNull();
		// Only the hash of the receipt code is kept, as for a cart order.
		expect(order!.accessCodeHash).toBe(hashWithPepper('lookup-pepper-for-tests-only', body.accessCode));
		expect(order!.expiresAt).toEqual(new Date(start.getTime() + 60 * 60_000));

		const items = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orderItems).where(eq(s.orderItems.orderId, order!.id)));
		expect(items.map((item) => [item.variantId, item.quantity, item.unitPriceMinor, item.lineTotalMinor, item.kind])).toEqual([[tenant.manualVariantId, 1, 1_200_000, 1_200_000, 'digital']]);
		// S8: the buyers of the direct link accepted the rules where they came from; no consent is recorded.
		const consents = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.contactConsents).where(eq(s.contactConsents.orderId, order!.id)));
		expect(consents).toEqual([]);

		expect(requests).toHaveLength(1);
		const [request] = requests;
		expect(request).not.toHaveProperty('payer');
		expect(request).toMatchObject({
			orderReference: body.reference,
			idempotencyKey: order!.id,
			items: [{ id: tenant.manualVariantId, title: 'Manual', quantity: 1, unitPriceMinor: 1_200_000, currency: 'ARS' }],
			sandbox: true,
			expiresAt: order!.expiresAt,
			statementDescriptor: 'direct'
		});
		// S4: the same return page as a cart order, on the organization's own domain.
		const resultUrl = `https://${tenant.host}/checkout/resultado?ref=${body.reference}`;
		expect(request!.returnUrls).toEqual({ success: resultUrl, failure: resultUrl, pending: resultUrl });
		expect(new URL(body.redirectUrl).pathname).toBe('/pago-simulado');
	});

	it('the return page reads it with its receipt code, waiting for the payment, without an email', async () => {
		const placed = (await directOrder(tenant)).json() as { reference: string; accessCode: string };
		const status = await ctx.app.inject({ method: 'POST', url: '/checkout/orders/status', headers: headers(tenant), payload: placed });
		expect(status.statusCode).toBe(200);
		expect(status.json()).toMatchObject({ reference: placed.reference, status: 'pending_payment', email: null, chances: { count: 1, campaign: 'Moto 0 km' } });
	});

	it('records the links the buyer came through, as a cart order does', async () => {
		const created = await ctx.app.inject({ method: 'POST', url: `/admin/campaigns/${tenant.campaignId}/tracking-links`, headers: await adminHeaders(ctx, tenant), payload: { name: 'Reel', channel: 'instagram' } });
		expect(created.statusCode, created.body).toBe(201);
		const { code } = created.json().link as { code: string };
		ctx.clock.now = new Date(start.getTime() + 60 * 60_000);
		const touchedAt = new Date(ctx.clock.now.getTime() - 5 * 60_000);
		const placed = await directOrder(tenant, { attribution: { touches: [{ code, at: touchedAt.toISOString() }], channel: 'instagram' } });
		expect(placed.statusCode, placed.body).toBe(201);
		const rows = await ctx.db.withTenant(tenant.id, (tx) =>
			tx
				.select({ code: s.trackingLinks.code, touchedAt: s.orderAttributions.touchedAt, isLast: s.orderAttributions.isLast })
				.from(s.orderAttributions)
				.innerJoin(s.trackingLinks, eq(s.trackingLinks.id, s.orderAttributions.trackingLinkId))
				.innerJoin(s.orders, eq(s.orders.id, s.orderAttributions.orderId))
				.where(eq(s.orders.reference, placed.json().reference))
		);
		expect(rows).toEqual([{ code, touchedAt, isLast: true }]);
	});

	it('drops a malformed attribution without refusing the order', async () => {
		const placed = await directOrder(tenant, { attribution: { touches: 'nope' } });
		expect(placed.statusCode, placed.body).toBe(201);
	});

	it('refuses with 409 direct_product_unavailable when the product stopped being sold, and creates nothing', async () => {
		const own = await createTenant(ctx, 'direct-unavailable');
		await openCampaign(ctx, own);
		await publishLinks(own, direct(own.manualVariantId));
		await ctx.db.withTenant(own.id, (tx) => tx.update(s.productVariants).set({ active: false }).where(eq(s.productVariants.id, own.manualVariantId)));
		const refused = await directOrder(own);
		expect(refused.statusCode).toBe(409);
		expect(refused.json().error).toMatchObject({ code: 'direct_product_unavailable', message: 'El producto del sorteo no está disponible en este momento' });
		expect(await orderCount(own)).toBe(0);
	});
});

// S9: the gate and the pool are the cart's.
describe('the campaign rules stay the same (S9)', () => {
	it('refuses with 409 raffle_unavailable while no campaign accepts participations, where a cart would get no chances', async () => {
		const closed = await createTenant(ctx, 'direct-gate');
		await openCampaign(ctx, closed);
		await publishLinks(closed, direct(closed.manualVariantId));
		// The compliance gate closes: an approval is no longer in force.
		await ctx.db.withPlatform((db) =>
			db.update(s.campaignApprovals).set({ status: 'pending', reference: null, decidedAt: null }).where(and(eq(s.campaignApprovals.campaignId, closed.campaignId), eq(s.campaignApprovals.kind, 'psp')))
		);
		const refused = await directOrder(closed);
		expect(refused.statusCode).toBe(409);
		expect(refused.json().error).toMatchObject({ code: 'raffle_unavailable', message: 'El sorteo no está recibiendo participaciones en este momento' });
		expect(await orderCount(closed)).toBe(0);
		const cart = await placeOrder(ctx, closed, { lines: [{ variantId: closed.manualVariantId, quantity: 1 }] });
		const [row] = await ctx.db.withTenant(closed.id, (tx) => tx.select({ reservedEntries: s.orders.reservedEntries }).from(s.orders).where(eq(s.orders.reference, cart.reference)));
		expect(row!.reservedEntries).toBe(0);
	});

	it('refuses with the same 409 pool_exhausted as the cart when no coupon remains, and creates nothing', async () => {
		const full = await createTenant(ctx, 'direct-pool');
		await openCampaign(ctx, full);
		await ctx.db.withTenant(full.id, (tx) => tx.update(s.campaigns).set({ entryDigits: 1 }).where(eq(s.campaigns.id, full.campaignId)));
		await publishLinks(full, direct(full.manualVariantId));
		for (const documentNumber of ['31000001', '31000002']) {
			await placeOrder(ctx, full, { lines: [{ variantId: full.manualVariantId, quantity: 5 }], buyer: { ...checkoutBody(full).buyer, documentNumber } });
		}
		const before = await orderCount(full);

		const refused = await directOrder(full);
		expect(refused.statusCode).toBe(409);
		const cart = await ctx.app.inject({
			method: 'POST',
			url: '/checkout/orders',
			headers: headers(full),
			payload: checkoutBody(full, { lines: [{ variantId: full.manualVariantId, quantity: 1 }], buyer: { ...checkoutBody(full).buyer, documentNumber: '31222333' } })
		});
		expect(cart.statusCode).toBe(409);
		expect(refused.json().error).toEqual(cart.json().error);
		expect(refused.json().error.code).toBe('pool_exhausted');
		expect(await orderCount(full)).toBe(before);
	});
});

describe('the setting is checked when it is saved and published (S3, S10)', () => {
	let setting: TenantFixture;
	let other: TenantFixture;
	const inactive = randomUUID();
	const noChances = randomUUID();

	beforeAll(async () => {
		setting = await createTenant(ctx, 'direct-setting');
		other = await createTenant(ctx, 'direct-setting-other');
		const product = randomUUID();
		await ctx.db.withPlatform(async (db) => {
			await db.insert(s.products).values({ id: product, organizationId: setting.id, slug: 'wallpaper', name: 'Fondo de pantalla', description: 'PNG', kind: 'digital', status: 'active' });
			await db.insert(s.productVariants).values([
				{ id: inactive, organizationId: setting.id, productId: product, sku: 'W1', name: 'Viejo', priceMinor: 100_000, active: false },
				{ id: noChances, organizationId: setting.id, productId: product, sku: 'W2', name: 'Nuevo', priceMinor: 100_000 }
			]);
		});
	});

	it('takes an active digital product of the organization that gives chances in a campaign', async () => {
		const saved = await saveLinks(setting, direct(setting.manualVariantId));
		expect(saved.statusCode, saved.body).toBe(200);
		expect(saved.json().draft.raffleCheckout).toEqual({ mode: 'direct', variantId: setting.manualVariantId });
	});

	it('refuses another organization’s, an inactive, a physical or a chance-less product, saying why', async () => {
		const refusals = [
			[other.manualVariantId, 'Elegí un producto del catálogo'],
			[randomUUID(), 'Elegí un producto del catálogo'],
			[inactive, 'Elegí un producto activo'],
			[setting.stickerVariantId, 'Elegí un producto digital: el pago directo no pide datos de entrega'],
			[noChances, 'Elegí un producto que dé chances en una campaña']
		] as const;
		for (const [variantId, message] of refusals) {
			const refused = await saveLinks(setting, direct(variantId));
			expect(refused.statusCode, message).toBe(400);
			expect(refused.json().error).toMatchObject({ code: 'invalid_content', details: { issues: [{ path: 'raffleCheckout.variantId', message }] } });
		}
	});

	it('re-checks on publish: a product that stopped being sold since the draft is refused', async () => {
		const own = await createTenant(ctx, 'direct-publish');
		expect((await saveLinks(own, direct(own.manualVariantId))).statusCode).toBe(200);
		await ctx.db.withTenant(own.id, (tx) => tx.update(s.productVariants).set({ active: false }).where(eq(s.productVariants.id, own.manualVariantId)));
		const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: await adminHeaders(ctx, own) });
		expect(published.statusCode).toBe(400);
		expect(published.json().error).toMatchObject({ code: 'invalid_content', details: { issues: [{ path: 'raffleCheckout.variantId', message: 'Elegí un producto activo' }] } });
	});
});

/**
 * odd/tasks/sorteo-route.md S4, S6: /sorteo lets the buyer pick one of the campaign's chance-giving
 * active digital products; the browser sends only which one and the API checks, prices and reserves it.
 */
describe('a chosen option of /sorteo (sorteo-route S4, S6)', () => {
	let pick: TenantFixture;
	let stranger: TenantFixture;
	const ids = { checklist: randomUUID(), template: randomUUID(), course: randomUUID(), inactive: randomUUID(), noChances: randomUUID(), closedOnly: randomUUID() };

	const options = (target: TenantFixture, extra: Record<string, string> = {}) => ctx.app.inject({ method: 'GET', url: '/checkout/direct-options', headers: headers(target, extra) });

	beforeAll(async () => {
		pick = await createTenant(ctx, 'direct-pick');
		stranger = await createTenant(ctx, 'direct-pick-other');
		const [guides, course, closedCampaign] = [randomUUID(), randomUUID(), randomUUID()];
		await ctx.db.withPlatform(async (db) => {
			await db.insert(s.products).values([
				{ id: guides, organizationId: pick.id, slug: 'guias', name: 'Guías', description: 'PDF', kind: 'digital', status: 'active' },
				{ id: course, organizationId: pick.id, slug: 'curso', name: 'Curso', description: 'Video', kind: 'digital', status: 'active', imageUrl: '/media/demo/curso.jpg' }
			]);
			await db.insert(s.productVariants).values([
				{ id: ids.checklist, organizationId: pick.id, productId: guides, sku: 'G1', name: 'Checklist', priceMinor: 500_000 },
				{ id: ids.template, organizationId: pick.id, productId: guides, sku: 'G2', name: 'Plantilla', priceMinor: 900_000 },
				{ id: ids.inactive, organizationId: pick.id, productId: guides, sku: 'G3', name: 'Vieja', priceMinor: 100_000, active: false },
				{ id: ids.noChances, organizationId: pick.id, productId: guides, sku: 'G4', name: 'Gratis', priceMinor: 100_000 },
				{ id: ids.closedOnly, organizationId: pick.id, productId: guides, sku: 'G5', name: 'Anterior', priceMinor: 100_000 },
				{ id: ids.course, organizationId: pick.id, productId: course, sku: 'C1', name: 'Curso', priceMinor: 2_000_000 }
			]);
			// The campaign taking participations gives chances to these; the sticker is physical.
			await db
				.update(s.campaignRuleVersions)
				.set({
					entryRule: {
						mode: 'per_unit',
						entriesPerUnit: { [pick.manualVariantId]: 3, [ids.checklist]: 1, [ids.template]: 3, [ids.course]: 15, [ids.inactive]: 5, [pick.stickerVariantId]: 2, [ids.noChances]: 0 },
						maxEntriesPerIdentity: null
					}
				})
				.where(eq(s.campaignRuleVersions.campaignId, pick.campaignId));
			// A product that gave chances only in a campaign already closed.
			await db.insert(s.campaigns).values({
				id: closedCampaign,
				organizationId: pick.id,
				slug: 'anterior',
				title: 'Sorteo anterior',
				summary: 'Ya cerró',
				status: 'closed',
				timezone: 'America/Argentina/Buenos_Aires',
				opensAt: new Date('2026-09-01T00:00:00Z'),
				closesAt: new Date('2026-10-01T00:00:00Z')
			});
			await db.insert(s.campaignRuleVersions).values({
				organizationId: pick.id,
				campaignId: closedCampaign,
				version: 1,
				bodyMarkdown: 'Bases anteriores con texto suficiente.',
				eligibility: { minAge: 18, residency: 'AR', excluded: [] },
				entryRule: { mode: 'per_unit', entriesPerUnit: { [ids.closedOnly]: 4 }, maxEntriesPerIdentity: null }
			});
		});
		await openCampaign(ctx, pick);
		await publishLinks(pick, direct(pick.manualVariantId));
	});

	it('lists the options fewest chances first, then cheapest, from the catalog, without personal data', async () => {
		const listed = await options(pick);
		expect(listed.statusCode, listed.body).toBe(200);
		expect(listed.json()).toEqual({
			reason: null,
			// The badges against the checklist's $5.000 a chance (odd/tasks/raffle-upgrade-2026-12-23.md S2): the
			// template $3.000 (40 %), the manual $4.000 (20 %), the course $1.333 (73 %, x3, the best price).
			options: [
				{ variantId: ids.checklist, name: 'Guías · Checklist', chances: 1, unitPriceMinor: 500_000, currency: 'ARS', imageUrl: null, contents: [], badges: noBadges },
				{ variantId: ids.template, name: 'Guías · Plantilla', chances: 3, unitPriceMinor: 900_000, currency: 'ARS', imageUrl: null, contents: [], badges: { ...noBadges, savingsPercent: 40 } },
				{ variantId: pick.manualVariantId, name: 'Manual', chances: 3, unitPriceMinor: 1_200_000, currency: 'ARS', imageUrl: null, contents: [], badges: { ...noBadges, savingsPercent: 20 } },
				{
					variantId: ids.course,
					name: 'Curso',
					chances: 15,
					unitPriceMinor: 2_000_000,
					currency: 'ARS',
					imageUrl: '/media/demo/curso.jpg',
					contents: [],
					badges: { savingsPercent: 73, multiplier: 3, bestPrice: true, mostChosen: false }
				}
			]
		});
	});

	// odd/tasks/raffle-upgrade-2026-12-23.md S2: what a pack holds, from its description, and the most chosen option
	// from the campaign's paid orders only.
	it('lists what a bundle holds and marks the option with strictly the most paid orders of the campaign', async () => {
		const courseProduct = await ctx.db.withTenant(pick.id, async (tx) => (await tx.select({ productId: s.productVariants.productId }).from(s.productVariants).where(eq(s.productVariants.id, ids.course)))[0]!.productId);
		const closedCampaign = await ctx.db.withTenant(pick.id, async (tx) => (await tx.select({ id: s.campaigns.id }).from(s.campaigns).where(eq(s.campaigns.slug, 'anterior')))[0]!.id);
		const inserted: string[] = [];
		const order = async (variantId: string, status: 'paid' | 'refunded' | 'pending_payment', campaignId = pick.campaignId, quantity = 1) => {
			await ctx.db.withPlatform(async (db) => {
				const [variant] = await db.select({ productId: s.productVariants.productId }).from(s.productVariants).where(eq(s.productVariants.id, variantId));
				const [row] = await db
					.insert(s.orders)
					.values({
						organizationId: pick.id,
						reference: `TD-${randomUUID().slice(0, 8)}`,
						accessCodeHash: 'x',
						origin: 'direct_link',
						campaignId,
						status,
						currency: 'ARS',
						subtotalMinor: 100,
						deliveryFeeMinor: 0,
						totalMinor: 100,
						deliveryMethod: 'digital',
						pricingSnapshot: { lines: [], subtotalMinor: 100, deliveryFeeMinor: 0, totalMinor: 100, currency: 'ARS', pricedAt: '' },
						paymentProvider: 'mercadopago',
						expiresAt: new Date(start.getTime() - 60_000)
					})
					.returning({ id: s.orders.id });
				inserted.push(row!.id);
				await db.insert(s.orderItems).values({ organizationId: pick.id, orderId: row!.id, productId: variant!.productId, variantId, name: 'x', kind: 'digital', quantity, unitPriceMinor: 100, lineTotalMinor: 100 * quantity });
			});
		};
		const mostChosen = async () => ((await options(pick)).json() as { options: { variantId: string; badges: { mostChosen: boolean } }[] }).options.filter((option) => option.badges.mostChosen).map((option) => option.variantId);
		const description = ['Video del curso.', 'Incluye: Curso en video, Checklist de viaje y Voucher 10% en mano de obra.'].join('\n');
		await ctx.db.withTenant(pick.id, (tx) => tx.update(s.products).set({ description }).where(eq(s.products.id, courseProduct)));
		try {
			const listed = (await options(pick)).json() as { options: { variantId: string; contents: string[] }[] };
			expect(listed.options.map((option) => [option.variantId, option.contents])).toEqual([
				[ids.checklist, []],
				[ids.template, []],
				[pick.manualVariantId, []],
				[ids.course, ['Curso en video', 'Checklist de viaje', 'Voucher 10% en mano de obra']]
			]);

			// Refunded, unpaid and another campaign's orders do not count; nor does the quantity, only the orders.
			await order(ids.checklist, 'refunded');
			await order(ids.checklist, 'pending_payment');
			await order(ids.checklist, 'paid', closedCampaign);
			expect(await mostChosen()).toEqual([]);
			await order(ids.course, 'paid');
			await order(ids.course, 'paid');
			await order(ids.checklist, 'paid', pick.campaignId, 4);
			expect(await mostChosen()).toEqual([ids.course]);
			// A tie marks none.
			await order(ids.checklist, 'paid');
			expect(await mostChosen()).toEqual([]);
		} finally {
			await ctx.db.withTenant(pick.id, (tx) => tx.update(s.products).set({ description: 'Video' }).where(eq(s.products.id, courseProduct)));
			await ctx.db.withPlatform(async (db) => {
				await db.delete(s.orderItems).where(inArray(s.orderItems.orderId, inserted));
				await db.delete(s.orders).where(inArray(s.orders.id, inserted));
			});
		}
	});

	it('follows a catalog price change: the list shows the new price and the order charges it', async () => {
		await ctx.db.withTenant(pick.id, (tx) => tx.update(s.productVariants).set({ priceMinor: 650_000 }).where(eq(s.productVariants.id, ids.checklist)));
		try {
			const listed = (await options(pick)).json() as { options: { variantId: string; unitPriceMinor: number }[] };
			expect(listed.options.find((option) => option.variantId === ids.checklist)?.unitPriceMinor).toBe(650_000);
			const placed = await directOrder(pick, { variantId: ids.checklist });
			expect(placed.statusCode, placed.body).toBe(201);
			expect(placed.json().totalMinor).toBe(650_000);
		} finally {
			await ctx.db.withTenant(pick.id, (tx) => tx.update(s.productVariants).set({ priceMinor: 500_000 }).where(eq(s.productVariants.id, ids.checklist)));
		}
	});

	it('lists nothing, saying why, with the direct payment off or no campaign taking participations', async () => {
		const off = await createTenant(ctx, 'direct-pick-off');
		await openCampaign(ctx, off);
		expect((await options(off)).json()).toEqual({ options: [], reason: 'direct_checkout_off' });
		await publishLinks(off, { raffleCheckout: { mode: 'shop' } });
		expect((await options(off)).json()).toEqual({ options: [], reason: 'direct_checkout_off' });

		const closed = await createTenant(ctx, 'direct-pick-closed');
		await publishLinks(closed, direct(closed.manualVariantId));
		expect((await options(closed)).json()).toEqual({ options: [], reason: 'raffle_unavailable' });
	});

	it('creates one unit of each option, priced from the catalog with its chances, ignoring any price or chances sent', async () => {
		const expected = [
			[ids.checklist, 500_000, 1],
			[ids.template, 900_000, 3],
			[pick.manualVariantId, 1_200_000, 3],
			[ids.course, 2_000_000, 15]
		] as const;
		for (const [variantId, priceMinor, chances] of expected) {
			const placed = await directOrder(pick, { variantId, unitPriceMinor: 1, totalMinor: 1, chances: 99, quantity: 4 });
			expect(placed.statusCode, placed.body).toBe(201);
			expect(placed.json().totalMinor).toBe(priceMinor);
			const [order] = await ctx.db.withTenant(pick.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, placed.json().reference)));
			// A chosen option is the chance selection (odd/tasks/checkout-insights.md S1).
			expect(order).toMatchObject({ origin: 'raffle_picker', totalMinor: priceMinor, reservedEntries: chances, campaignId: pick.campaignId, buyer: null });
			const items = await ctx.db.withTenant(pick.id, (tx) => tx.select().from(s.orderItems).where(eq(s.orderItems.orderId, order!.id)));
			expect(items.map((item) => [item.variantId, item.quantity, item.unitPriceMinor])).toEqual([[variantId, 1, priceMinor]]);
		}
	});

	it('without a choice, still sells the link page’s product', async () => {
		const placed = await directOrder(pick, {});
		expect(placed.statusCode, placed.body).toBe(201);
		expect(placed.json().totalMinor).toBe(1_200_000);
	});

	it('refuses another organization’s, an unknown, an inactive, a physical, a chance-less or a closed campaign’s product, and creates nothing', async () => {
		const before = await orderCount(pick);
		for (const variantId of [stranger.manualVariantId, randomUUID(), ids.inactive, pick.stickerVariantId, ids.noChances, ids.closedOnly]) {
			const refused = await directOrder(pick, { variantId });
			expect(refused.statusCode, variantId).toBe(409);
			expect(refused.json().error).toMatchObject({ code: 'direct_product_unavailable', message: 'El producto del sorteo no está disponible en este momento' });
		}
		expect(await orderCount(pick)).toBe(before);
		expect((await directOrder(pick, { variantId: 'manual' })).statusCode).toBe(400);
		expect(await orderCount(pick)).toBe(before);
	});

	it('refuses a choice with the direct payment off, and with no campaign taking participations, creating nothing', async () => {
		const off = await createTenant(ctx, 'direct-pick-switch');
		await openCampaign(ctx, off);
		await publishLinks(off, { raffleCheckout: { mode: 'shop' } });
		const refused = await directOrder(off, { variantId: off.manualVariantId });
		expect(refused.statusCode).toBe(409);
		expect(refused.json().error).toMatchObject({ code: 'direct_checkout_off' });
		expect(await orderCount(off)).toBe(0);

		const closed = await createTenant(ctx, 'direct-pick-gate');
		await publishLinks(closed, direct(closed.manualVariantId));
		const unavailable = await directOrder(closed, { variantId: closed.manualVariantId });
		expect(unavailable.statusCode).toBe(409);
		expect(unavailable.json().error).toMatchObject({ code: 'raffle_unavailable' });
		expect(await orderCount(closed)).toBe(0);
	});

	it('lists the options at most 60 times a minute per client, like the quote', async () => {
		const statuses: number[] = [];
		for (let index = 0; index < 61; index++) statuses.push((await options(pick, { 'x-client-ip': '198.51.100.41' })).statusCode);
		expect(statuses.slice(0, 60)).toEqual(Array(60).fill(200));
		expect(statuses[60]).toBe(429);
	});
});

describe('abuse limits (S1, L4)', () => {
	it('creates at most 10 direct orders per client in ten minutes', async () => {
		const limited = await createTenant(ctx, 'direct-limit');
		const statuses: number[] = [];
		for (let index = 0; index < 12; index++) statuses.push((await directOrder(limited, undefined, { 'x-client-ip': '198.51.100.40' })).statusCode);
		expect(statuses.slice(0, 10)).toEqual(Array(10).fill(409));
		expect(statuses.slice(10)).toEqual([429, 429]);
	});
});

// S2: the shop's checkout keeps sending the buyer it typed to Mercado Pago.
describe('the cart checkout is unchanged (S2)', () => {
	it('still sends the payer with a cart order', async () => {
		let placed!: Awaited<ReturnType<typeof placeOrder>>;
		const requests = await checkoutRequests(async () => {
			placed = await placeOrder(ctx, tenant, { buyer: { ...checkoutBody(tenant).buyer, documentNumber: '32444555' } });
		});
		expect(requests).toHaveLength(1);
		expect(requests[0]).toMatchObject({
			orderReference: placed.reference,
			payer: { email: 'juana@example.com', firstName: 'Juana', lastName: 'Pérez', documentType: 'DNI', documentNumber: '32444555' }
		});
	});
});

// odd/tasks/enlaces-via-sorteo.md S1: through /sorteo the direct payment stays on, so /sorteo offers its
// options and takes the chosen one exactly as before; the setting is kept as saved and served to the web.
describe('the direct payment through /sorteo (enlaces-via-sorteo S1)', () => {
	it('keeps the choice, serves it, lists the options and takes a chosen one', async () => {
		const via = await createTenant(ctx, 'direct-via-sorteo');
		await openCampaign(ctx, via);
		const setting = { raffleCheckout: { mode: 'direct', variantId: via.manualVariantId, via: 'sorteo' } };
		const saved = await saveLinks(via, setting);
		expect(saved.statusCode, saved.body).toBe(200);
		expect(saved.json().draft.raffleCheckout).toEqual(setting.raffleCheckout);
		await publishLinks(via, setting);
		const site = (await ctx.app.inject({ method: 'GET', url: '/public/site', headers: headers(via) })).json().content.links;
		expect(site.raffleCheckout).toEqual(setting.raffleCheckout);

		const listed = await ctx.app.inject({ method: 'GET', url: '/checkout/direct-options', headers: headers(via) });
		expect(listed.json()).toMatchObject({ reason: null, options: [{ variantId: via.manualVariantId }] });
		const placed = await directOrder(via, { variantId: via.manualVariantId });
		expect(placed.statusCode, placed.body).toBe(201);
		expect(await orderCount(via)).toBe(1);
	});

	it('refuses an unknown way, under its field, and keeps the published setting', async () => {
		const refused = await saveLinks(tenant, { raffleCheckout: { mode: 'direct', variantId: tenant.manualVariantId, via: 'cart' } });
		expect(refused.statusCode).toBe(400);
		expect(refused.json().error).toMatchObject({ code: 'invalid_content', details: { issues: [{ path: 'raffleCheckout.via', message: 'Destino desconocido' }] } });
		const site = (await ctx.app.inject({ method: 'GET', url: '/public/site', headers: headers(tenant) })).json().content.links;
		expect(site.raffleCheckout).toEqual({ mode: 'direct', variantId: tenant.manualVariantId });
	});
});
