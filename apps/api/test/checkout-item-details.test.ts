import { eq, schema as s } from '@sortea/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProviderCheckoutRequest } from '../src/payments/provider';
import { adminHeaders, checkoutBody, createTenant, createTestContext, headers, openCampaign, type TenantFixture, type TestContext } from './helpers';

/**
 * odd/tasks/checkout-insights.md L11: every product item sent to Mercado Pago also carries, when known, the
 * product's image as an absolute public https address, a short description and its category (digital goods or
 * others), so Checkout Pro can show the product. The delivery fee carries none, and an order is created as
 * before when they are missing.
 */
let ctx: TestContext;
let tenant: TenantFixture;
const start = new Date('2026-10-25T15:00:00Z');

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'item-details');
	await openCampaign(ctx, tenant);
	const auth = await adminHeaders(ctx, tenant);
	const saved = await ctx.app.inject({
		method: 'PUT',
		url: '/admin/cms/blocks/links',
		headers: auth,
		payload: { content: { raffleCheckout: { mode: 'direct', variantId: tenant.manualVariantId } } }
	});
	expect(saved.statusCode, saved.body).toBe(200);
	const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth });
	expect(published.statusCode, published.body).toBe(200);
});
beforeEach(() => {
	ctx.clock.now = start;
});
afterAll(() => ctx.close());

const mediaPath = () => `${tenant.id}/${'ab'.repeat(32)}.webp`;

async function setProduct(slug: 'manual' | 'sticker', values: { imageUrl: string | null; description: string }) {
	await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.products).set(values).where(eq(s.products.slug, slug)));
}

/** Places an order and answers the items the API sent the provider. */
async function itemsSent(flow: 'cart' | 'direct', payload?: Record<string, unknown>) {
	const create = vi.spyOn(ctx.simulator, 'createCheckout');
	try {
		const response = await ctx.app.inject({
			method: 'POST',
			url: flow === 'cart' ? '/checkout/orders' : '/checkout/direct-orders',
			headers: headers(tenant),
			...(flow === 'cart' ? { payload: payload ?? checkoutBody(tenant) } : {})
		});
		expect(response.statusCode, response.body).toBe(201);
		const requests: ProviderCheckoutRequest[] = create.mock.calls.map(([, request]) => request);
		expect(requests).toHaveLength(1);
		return requests[0]!.items;
	} finally {
		create.mockRestore();
	}
}

const manualItem = (quantity: number) => ({ id: tenant.manualVariantId, title: 'Manual', quantity, unitPriceMinor: 1_200_000, currency: 'ARS' });

describe.each([
	['cart', 2],
	['direct', 1]
] as const)('the %s checkout describes a digital product to Mercado Pago', (flow, quantity) => {
	it('with an image on the site: its address on the host the purchase started on', async () => {
		await setProduct('manual', { imageUrl: `/tenants/${tenant.id}/manual.webp`, description: '  Manual de taller\nen PDF  ' });
		expect(await itemsSent(flow)).toEqual([
			{
				...manualItem(quantity),
				pictureUrl: `https://${tenant.host}/tenants/${tenant.id}/manual.webp`,
				description: 'Manual de taller\nen PDF',
				categoryId: 'virtual_goods'
			}
		]);
	});

	it('with an uploaded image: the media address', async () => {
		await setProduct('manual', { imageUrl: `media:${mediaPath()}`, description: 'Manual de taller en PDF' });
		expect(await itemsSent(flow)).toEqual([
			{ ...manualItem(quantity), pictureUrl: `https://media.test/${mediaPath()}`, description: 'Manual de taller en PDF', categoryId: 'virtual_goods' }
		]);
	});

	it('without an image, or with one that is not https, no picture; a blank description is not sent', async () => {
		await setProduct('manual', { imageUrl: null, description: 'PDF' });
		expect(await itemsSent(flow)).toEqual([{ ...manualItem(quantity), description: 'PDF', categoryId: 'virtual_goods' }]);
		await setProduct('manual', { imageUrl: 'http://cdn.example.com/manual.webp', description: '   ' });
		expect(await itemsSent(flow)).toEqual([{ ...manualItem(quantity), categoryId: 'virtual_goods' }]);
	});
});

describe('the local simulator', () => {
	it('takes the same items and charges the same total', async () => {
		await setProduct('manual', { imageUrl: `/tenants/${tenant.id}/manual.webp`, description: 'Manual de taller en PDF' });
		const placed = await ctx.app.inject({ method: 'POST', url: '/checkout/orders', headers: headers(tenant), payload: checkoutBody(tenant) });
		expect(placed.statusCode, placed.body).toBe(201);
		const order = placed.json() as { totalMinor: number; redirectUrl: string };
		const page = await ctx.app.inject({ method: 'GET', url: `/dev/simulator/orders/${new URL(order.redirectUrl).searchParams.get('order_id')}`, headers: headers(tenant) });
		expect(page.statusCode, page.body).toBe(200);
		expect(page.json()).toMatchObject({
			totalMinor: order.totalMinor,
			items: [{ ...manualItem(2), pictureUrl: `https://${tenant.host}/tenants/${tenant.id}/manual.webp`, description: 'Manual de taller en PDF', categoryId: 'virtual_goods' }]
		});
	});
});

describe('the cart checkout describes a physical product to Mercado Pago', () => {
	const shipped = () =>
		checkoutBody(tenant, {
			lines: [
				{ variantId: tenant.manualVariantId, quantity: 1 },
				{ variantId: tenant.stickerVariantId, quantity: 1 }
			],
			delivery: { method: 'shipping', address: { street: 'Av. Siempreviva 742', postalCode: '5800', city: 'Río Cuarto', province: 'Córdoba' } }
		});

	it('as others, with its image, and the delivery fee without picture, description or category', async () => {
		await setProduct('manual', { imageUrl: `/tenants/${tenant.id}/manual.webp`, description: 'Manual de taller en PDF' });
		await setProduct('sticker', { imageUrl: `media:${mediaPath()}`, description: 'Vinilo' });
		expect(await itemsSent('cart', shipped())).toEqual([
			{ ...manualItem(1), pictureUrl: `https://${tenant.host}/tenants/${tenant.id}/manual.webp`, description: 'Manual de taller en PDF', categoryId: 'virtual_goods' },
			{
				id: tenant.stickerVariantId,
				title: 'Calcomanía',
				quantity: 1,
				unitPriceMinor: 350_000,
				currency: 'ARS',
				pictureUrl: `https://media.test/${mediaPath()}`,
				description: 'Vinilo',
				categoryId: 'others'
			},
			{ id: 'delivery', title: 'Envío', quantity: 1, unitPriceMinor: 500_000, currency: 'ARS' }
		]);
	});

	it('without an image: no picture', async () => {
		await setProduct('sticker', { imageUrl: null, description: 'Vinilo' });
		const items = await itemsSent('cart', shipped());
		expect(items[1]).toEqual({ id: tenant.stickerVariantId, title: 'Calcomanía', quantity: 1, unitPriceMinor: 350_000, currency: 'ARS', description: 'Vinilo', categoryId: 'others' });
	});
});
