import { randomUUID } from 'node:crypto';
import { schema as s } from '@sortea/db';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ProviderCheckoutRequest } from '../src/payments/provider';
import { adminHeaders, checkoutBody, createTenant, createTestContext, headers, openCampaign, type TenantFixture, type TestContext } from './helpers';

// odd/tasks/direct-raffle-checkout.md S17: Mercado Pago sends the buyer back to the host the purchase
// started on, because the receipt cookie belongs to that host. Only a domain of the organization that
// served the purchase can be that host; anything else falls back to the primary domain as before.

let ctx: TestContext;
let tenant: TenantFixture;
let secondary: string;
let local: string;

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'return-host');
	await openCampaign(ctx, tenant);
	secondary = `tienda-${randomUUID().slice(0, 8)}.test`;
	local = `return-${randomUUID().slice(0, 8)}.localhost`;
	await ctx.db.withPlatform((db) =>
		db.insert(s.organizationDomains).values([
			{ organizationId: tenant.id, hostname: secondary, isPrimary: false },
			{ organizationId: tenant.id, hostname: local, isPrimary: false }
		])
	);
	const links = await ctx.app.inject({
		method: 'PUT',
		url: '/admin/cms/blocks/links',
		headers: await adminHeaders(ctx, tenant),
		payload: { content: { raffleCheckout: { mode: 'direct', variantId: tenant.manualVariantId } } }
	});
	expect(links.statusCode, links.body).toBe(200);
	const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: await adminHeaders(ctx, tenant) });
	expect(published.statusCode, published.body).toBe(200);
});
afterAll(() => ctx.close());

type Flow = 'cart' | 'direct';

/** Places an order through `host` and answers the return URLs the API sent Mercado Pago. */
async function returnUrlsThrough(flow: Flow, host: string, extra: Record<string, string> = {}) {
	const create = vi.spyOn(ctx.simulator, 'createCheckout');
	try {
		const response = await ctx.app.inject({
			method: 'POST',
			url: flow === 'cart' ? '/checkout/orders' : '/checkout/direct-orders',
			headers: headers({ host }, extra),
			...(flow === 'cart' ? { payload: checkoutBody(tenant) } : {})
		});
		const requests: ProviderCheckoutRequest[] = create.mock.calls.map(([, request]) => request);
		return { response, reference: response.statusCode === 201 ? (response.json() as { reference: string }).reference : null, returnUrls: requests.map((request) => request.returnUrls) };
	} finally {
		create.mockRestore();
	}
}

const onHost = (origin: string, reference: string) => {
	const url = `${origin}/checkout/resultado?ref=${reference}`;
	return { success: url, failure: url, pending: url };
};

describe.each<Flow>(['cart', 'direct'])('the %s checkout returns to the host the purchase started on (S17)', (flow) => {
	it('an order placed through the secondary domain returns to the secondary domain', async () => {
		const placed = await returnUrlsThrough(flow, secondary);
		expect(placed.response.statusCode, placed.response.body).toBe(201);
		expect(placed.returnUrls).toEqual([onHost(`https://${secondary}`, placed.reference!)]);
	});

	it('an order placed through the primary domain returns to the primary domain', async () => {
		const placed = await returnUrlsThrough(flow, tenant.host);
		expect(placed.response.statusCode, placed.response.body).toBe(201);
		expect(placed.returnUrls).toEqual([onHost(`https://${tenant.host}`, placed.reference!)]);
	});

	it('the host is the normalized domain, whatever case, port or trailing dot the request carried', async () => {
		const placed = await returnUrlsThrough(flow, `${secondary.toUpperCase()}.:443`);
		expect(placed.response.statusCode, placed.response.body).toBe(201);
		expect(placed.returnUrls).toEqual([onHost(`https://${secondary}`, placed.reference!)]);
	});

	it('a local domain of the organization keeps the primary-domain return, as before', async () => {
		const placed = await returnUrlsThrough(flow, local);
		expect(placed.response.statusCode, placed.response.body).toBe(201);
		expect(placed.returnUrls).toEqual([onHost(`https://${tenant.host}`, placed.reference!)]);
	});

	it('an unknown host starts no payment, and forged host headers never reach the return URL', async () => {
		const unknown = await returnUrlsThrough(flow, 'evil.example');
		expect(unknown.response.statusCode).toBe(404);
		expect(unknown.returnUrls).toEqual([]);

		const forged = await returnUrlsThrough(flow, secondary, { host: 'evil.example', 'x-forwarded-host': 'evil.example', origin: 'https://evil.example', referer: 'https://evil.example/tienda' });
		expect(forged.response.statusCode, forged.response.body).toBe(201);
		expect(forged.returnUrls).toEqual([onHost(`https://${secondary}`, forged.reference!)]);
		expect(JSON.stringify(forged.returnUrls)).not.toContain('evil');
	});
});
