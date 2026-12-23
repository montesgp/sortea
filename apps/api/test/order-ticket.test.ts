import { loadTicketSite, orderTicketCampaigns, renderTicket, ticketBrand, ticketView } from '@sortea/ticket';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant, createTestContext, headers, openCampaign, orderByReference, placeOrder, webhookRequest, type TenantFixture, type TestContext } from './helpers';

// odd/tasks/hotfix-2026-12-20.md S3 (L3): the return page offers the purchase ticket, the same PNG the
// email carries (ADR 0023), rendered on demand from @sortea/ticket and authorised by the receipt only.

let ctx: TestContext;
let tenant: TenantFixture;
let paid: Awaited<ReturnType<typeof placeOrder>>;
let pending: Awaited<ReturnType<typeof placeOrder>>;
let withoutChances: Awaited<ReturnType<typeof placeOrder>>;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const ticket = (receipt: { reference: string; accessCode: string }, ip?: string) =>
	ctx.app.inject({ method: 'POST', url: '/checkout/orders/ticket', headers: headers(tenant, ip ? { 'x-client-ip': ip } : {}), payload: receipt });
const status = (receipt: { reference: string; accessCode: string }) =>
	ctx.app.inject({ method: 'POST', url: '/checkout/orders/status', headers: headers(tenant), payload: receipt });

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'ticket');
	await openCampaign(ctx, tenant);
	paid = await placeOrder(ctx, tenant);
	await ctx.app.inject(webhookRequest(tenant, ctx.simulator.pay(paid.checkoutId, 'approved').id));
	pending = await placeOrder(ctx, tenant);
	// The sticker gives no chances in the fixture rules.
	withoutChances = await placeOrder(ctx, tenant, { lines: [{ variantId: tenant.stickerVariantId, quantity: 1 }], delivery: { method: 'pickup' } });
	await ctx.app.inject(webhookRequest(tenant, ctx.simulator.pay(withoutChances.checkoutId, 'approved').id));
});
afterAll(() => ctx.close());

describe('the ticket of a paid order on the return page (hotfix 2026-12-20 S3)', () => {
	it('answers the PNG of a paid order with coupons, the same bytes @sortea/ticket draws for it, never cached', async () => {
		const response = await ticket(paid);
		expect(response.statusCode, response.body).toBe(200);
		expect(response.headers['content-type']).toBe('image/png');
		expect(response.headers['cache-control']).toBe('private, no-store');
		const png = response.rawPayload;
		expect([...png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);

		const order = await orderByReference(ctx, tenant, paid.reference);
		const expected = await ctx.db.withTenant(tenant.id, async (tx) => {
			const site = await loadTicketSite(tx, tenant.id, ctx.deps.config.WEB_FALLBACK_ORIGIN);
			const [campaign] = await orderTicketCampaigns(tx, order.id);
			return renderTicket(ticketView({ brand: await ticketBrand(site, async () => null), campaign: campaign!, order: { reference: order.reference, buyer: order.buyer }, numbers: campaign!.numbers }));
		});
		expect(png.equals(Buffer.from(expected))).toBe(true);
	});

	it('a wrong access code or an unknown reference gets the same 404 as the status check', async () => {
		const wrong = { reference: paid.reference, accessCode: 'ZZZZZZZZZZ' };
		const unknown = { reference: 'TT-NOPE0000', accessCode: paid.accessCode };
		for (const receipt of [wrong, unknown]) {
			const response = await ticket(receipt);
			expect(response.statusCode).toBe(404);
			const checked = await status(receipt);
			expect(checked.statusCode).toBe(404);
			expect(response.json()).toEqual(checked.json());
			expect(response.headers['content-type']).not.toBe('image/png');
		}
	});

	it('an order not paid yet, or paid without coupons, has no ticket: 409 ticket_unavailable', async () => {
		for (const receipt of [pending, withoutChances]) {
			const response = await ticket(receipt);
			expect(response.statusCode, receipt.reference).toBe(409);
			expect(response.json().error.code).toBe('ticket_unavailable');
		}
		expect((await status(withoutChances)).json()).toMatchObject({ status: 'paid', entries: [] });
	});

	it('another organization never gets the ticket, even with the right receipt: the same 404', async () => {
		const other = await createTenant(ctx, 'ticket-other');
		const response = await ctx.app.inject({ method: 'POST', url: '/checkout/orders/ticket', headers: headers(other), payload: { reference: paid.reference, accessCode: paid.accessCode } });
		expect(response.statusCode).toBe(404);
		expect(response.json().error.code).toBe('order_not_found');
	});

	it('is asked at most 30 times in five minutes per client (the page and the download each render it)', async () => {
		const wrong = { reference: paid.reference, accessCode: 'ZZZZZZZZZZ' };
		const statuses: number[] = [];
		for (let index = 0; index < 32; index++) statuses.push((await ticket(wrong, '198.51.100.40')).statusCode);
		expect(statuses.slice(0, 30).every((code) => code === 404)).toBe(true);
		expect(statuses.slice(30)).toEqual([429, 429]);
	});

	it('the status check keeps answering the paid order with its coupons', async () => {
		const response = await status(paid);
		expect(response.statusCode).toBe(200);
		expect(response.json()).toMatchObject({ reference: paid.reference, status: 'paid', chances: { count: 2, campaign: 'Moto 0 km' } });
	});
});
