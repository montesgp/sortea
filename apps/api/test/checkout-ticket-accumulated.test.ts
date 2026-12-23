import { loadTicketSite, orderTicketCampaigns, renderTicket, ticketBrand, ticketView } from '@sortea/ticket';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant, createTestContext, headers, openCampaign, orderByReference, placeOrder, webhookRequest, type TenantFixture, type TestContext } from './helpers';

// odd/tasks/raffle-upgrade-2026-12-23.md S3: the return page's ticket of a purchase shows every coupon the same
// person (one contact per normalized document) holds in the campaign up to that purchase.

let ctx: TestContext;
let tenant: TenantFixture;
type Receipt = Awaited<ReturnType<typeof placeOrder>>;
let first: Receipt;
let other: Receipt;
let second: Receipt;

const ticket = (receipt: Receipt) => ctx.app.inject({ method: 'POST', url: '/checkout/orders/ticket', headers: headers(tenant), payload: receipt });
const couponsOf = async (receipt: Receipt) => (await ctx.app.inject({ method: 'POST', url: '/checkout/orders/status', headers: headers(tenant), payload: receipt })).json().entries as number[];

async function paid(overrides: Record<string, unknown> = {}) {
	const receipt = await placeOrder(ctx, tenant, overrides);
	await ctx.app.inject(webhookRequest(tenant, ctx.simulator.pay(receipt.checkoutId, 'approved').id));
	return receipt;
}

/** The ticket @sortea/ticket draws for `receipt` when its buyer holds `held`. */
async function expected(receipt: Receipt, held: { numbers: number[]; orders: number }) {
	const order = await orderByReference(ctx, tenant, receipt.reference);
	return ctx.db.withTenant(tenant.id, async (tx) => {
		const site = await loadTicketSite(tx, tenant.id, ctx.deps.config.WEB_FALLBACK_ORIGIN);
		const [campaign] = await orderTicketCampaigns(tx, order.id);
		return renderTicket(ticketView({ brand: await ticketBrand(site, async () => null), campaign: { ...campaign!, held }, order: { reference: order.reference, buyer: order.buyer }, numbers: campaign!.numbers }));
	});
}

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'ticket-accumulated');
	await openCampaign(ctx, tenant);
	first = await paid();
	const buyer = { documentType: 'DNI', documentNumber: '40.111.222', firstName: 'Beto', lastName: 'Ruiz', email: 'beto@example.com', phone: '+54 9 11 5555-0000', province: 'Córdoba', city: 'Río Cuarto' };
	other = await paid({ buyer });
	// The same document typed without dots is the same person.
	second = await paid({ buyer: { documentType: 'DNI', documentNumber: '30123456', firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com', phone: '+54 9 11 2345-6789', province: 'Córdoba', city: 'Río Cuarto' } });
});
afterAll(() => ctx.close());

describe('the accumulated ticket on the return page (raffle upgrade S3)', () => {
	it("the second purchase's ticket draws both purchases' coupons and never another person's", async () => {
		const [mine, theirs, now] = [await couponsOf(first), await couponsOf(other), await couponsOf(second)];
		expect(mine).toHaveLength(2);
		expect(now).toHaveLength(2);
		const response = await ticket(second);
		expect(response.statusCode, response.body).toBe(200);
		const png = response.rawPayload;
		expect(png.equals(Buffer.from(await expected(second, { numbers: [...mine, ...now], orders: 2 })))).toBe(true);
		// Not the ticket of this purchase alone, nor one with the other buyer's coupons.
		expect(png.equals(Buffer.from(await expected(second, { numbers: now, orders: 1 })))).toBe(false);
		expect(png.equals(Buffer.from(await expected(second, { numbers: [...mine, ...theirs, ...now], orders: 3 })))).toBe(false);
	});

	it('the first purchase downloaded later still shows only itself', async () => {
		const response = await ticket(first);
		expect(response.statusCode).toBe(200);
		expect(response.rawPayload.equals(Buffer.from(await expected(first, { numbers: await couponsOf(first), orders: 1 })))).toBe(true);
	});
});
