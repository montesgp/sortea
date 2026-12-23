import { randomUUID } from 'node:crypto';
import { eq, schema as s } from '@sortea/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminHeaders, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * A buyer back on /sorteo or /enlaces without having paid (odd/tasks/picker-return-help.md S2): the web relays
 * the receipt this browser holds, and each return adds one to the order's purchase context, only while the order
 * is not paid. Authorised by the receipt like the return from Mercado Pago (ADR 0028); it never changes the order.
 * Platform staff read the count in the order detail.
 */
let ctx: TestContext;
let tenant: TenantFixture;
let other: TenantFixture;
const platformAdmin = randomUUID();

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'pickerreturn');
	other = await createTenant(ctx, 'pickerreturnother');
	await openCampaign(ctx, tenant);
	const auth = await adminHeaders(ctx, tenant);
	await ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: auth, payload: { content: { raffleCheckout: { mode: 'direct', variantId: tenant.manualVariantId } } } });
	const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth });
	expect(published.statusCode, published.body).toBe(200);
	await ctx.db.withPlatform((db) => db.insert(s.platformAdmins).values({ userId: platformAdmin, email: 'picker-return-platform@test' }).onConflictDoNothing());
});
afterAll(() => ctx.close());

async function directOrder() {
	const response = await ctx.app.inject({ method: 'POST', url: '/checkout/direct-orders', headers: headers(tenant), payload: { variantId: tenant.manualVariantId } });
	expect(response.statusCode, response.body).toBe(201);
	const body = response.json() as { reference: string; accessCode: string; redirectUrl: string };
	return { ...body, checkoutId: checkoutIdOf(body.redirectUrl), id: (await orderRow(body.reference)).id };
}

async function orderRow(reference: string) {
	const [order] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, reference)));
	return order!;
}

async function contextRow(orderId: string) {
	const [row] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orderCheckoutContexts).where(eq(s.orderCheckoutContexts.orderId, orderId)));
	return row ?? null;
}

const pickerReturn = (payload: Record<string, unknown>, on: TenantFixture = tenant) => ctx.app.inject({ method: 'POST', url: '/checkout/orders/picker-return', headers: headers(on), payload });

describe('a return to the page without paying (S2)', () => {
	it('an order that expired without payment still counts: the buyer never paid', async () => {
		const order = await directOrder();
		await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.orders).set({ status: 'expired' }).where(eq(s.orders.id, order.id)));
		expect((await pickerReturn({ reference: order.reference, accessCode: order.accessCode })).statusCode).toBe(204);
		expect((await contextRow(order.id))!.pickerReturns).toBe(1);
	});

	it('counts every return of a pending order and never changes the order', async () => {
		const order = await directOrder();
		const before = await orderRow(order.reference);
		const first = await pickerReturn({ reference: order.reference, accessCode: order.accessCode });
		expect(first.statusCode).toBe(204);
		expect(first.body).toBe('');
		expect(await contextRow(order.id)).toMatchObject({ pickerReturns: 1, returnCount: 0, returnedAt: null });
		expect((await pickerReturn({ reference: order.reference, accessCode: order.accessCode })).statusCode).toBe(204);
		expect((await contextRow(order.id))!.pickerReturns).toBe(2);
		expect(await orderRow(order.reference)).toEqual(before);
	});

	it('needs the receipt like the return from Mercado Pago: a reference alone is 400, a wrong code 404, and nothing counts', async () => {
		const order = await directOrder();
		const before = await contextRow(order.id);
		expect((await pickerReturn({ reference: order.reference })).statusCode).toBe(400);
		const wrong = await pickerReturn({ reference: order.reference, accessCode: 'ZZZZZZZZZZ' });
		expect(wrong.statusCode).toBe(404);
		expect(wrong.json().error).toMatchObject({ code: 'order_not_found', message: 'No encontramos una compra con esos datos' });
		const unknown = await pickerReturn({ reference: 'XX-UNKNOWN', accessCode: order.accessCode });
		expect(unknown.statusCode).toBe(404);
		expect(unknown.json()).toEqual(wrong.json());
		expect(await contextRow(order.id)).toEqual(before);
	});

	it("another organization's site does not open the order", async () => {
		const order = await directOrder();
		const elsewhere = await pickerReturn({ reference: order.reference, accessCode: order.accessCode }, other);
		expect(elsewhere.statusCode).toBe(404);
		expect(elsewhere.json().error).toMatchObject({ code: 'order_not_found' });
		expect((await contextRow(order.id))!.pickerReturns).toBe(0);
	});

	it('a paid order answers the same and does not count', async () => {
		const order = await directOrder();
		const paid = ctx.simulator.pay(order.checkoutId, 'approved', { id: '321', email: 'pago@example.com', firstName: 'Lía', lastName: 'Sosa', nameSource: null, phone: null, identification: { type: 'DNI', number: '33.444.556' } });
		expect((await ctx.app.inject(webhookRequest(tenant, paid.id))).statusCode).toBe(200);
		const before = await orderRow(order.reference);
		expect(before.status).toBe('paid');
		expect((await pickerReturn({ reference: order.reference, accessCode: order.accessCode })).statusCode).toBe(204);
		expect((await contextRow(order.id))!.pickerReturns).toBe(0);
		expect(await orderRow(order.reference)).toEqual(before);
	});

	it('an order without context answers the same and gets none', async () => {
		const order = await directOrder();
		await ctx.db.withTenant(tenant.id, (tx) => tx.delete(s.orderCheckoutContexts).where(eq(s.orderCheckoutContexts.orderId, order.id)));
		expect((await pickerReturn({ reference: order.reference, accessCode: order.accessCode })).statusCode).toBe(204);
		expect(await contextRow(order.id)).toBeNull();
	});

	it('leaves the return from Mercado Pago as it counts it', async () => {
		const order = await directOrder();
		await pickerReturn({ reference: order.reference, accessCode: order.accessCode });
		const back = await ctx.app.inject({ method: 'POST', url: '/checkout/orders/return', headers: headers(tenant), payload: { reference: order.reference, accessCode: order.accessCode, status: 'rejected' } });
		expect(back.statusCode).toBe(204);
		expect(await contextRow(order.id)).toMatchObject({ pickerReturns: 1, returnCount: 1, returnStatus: 'rejected' });
	});
});

describe('who sees the returns (S2)', () => {
	it('platform staff read the count in the order detail; the owner and other roles get no context', async () => {
		const order = await directOrder();
		await pickerReturn({ reference: order.reference, accessCode: order.accessCode });
		await pickerReturn({ reference: order.reference, accessCode: order.accessCode });
		const staff = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${order.id}`, headers: await adminHeaders(ctx, tenant, platformAdmin) });
		expect(staff.statusCode).toBe(200);
		expect(staff.json().checkoutContext).toMatchObject({ pickerReturns: 2, returnCount: 0 });
		for (const userId of [tenant.ownerId, tenant.operatorId]) {
			const detail = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${order.id}`, headers: await adminHeaders(ctx, tenant, userId) });
			expect(detail.statusCode).toBe(200);
			expect(detail.json().checkoutContext).toBeNull();
		}
	});
});
