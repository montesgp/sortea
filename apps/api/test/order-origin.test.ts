import { eq, schema as s } from '@sortea/db';
import { PENDING_BUYER_LABEL } from '@sortea/domain';
import { hashWithPepper } from '@sortea/domain/server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminHeaders, createTenant, createTestContext, headers, orderByReference, placeOrder, type TenantFixture, type TestContext } from './helpers';

// odd/tasks/direct-raffle-checkout.md S2, S7: every order records where it came from. The shop's
// checkout keeps working as it does: its orders are `cart` orders with the buyer and contact typed
// on the form, and nothing is marked as missing an email.

let ctx: TestContext;
let tenant: TenantFixture;

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'origin');
});
afterAll(() => ctx.close());

describe('order origin (S7)', () => {
	it('a checkout order is a cart order with its buyer and contact', async () => {
		const order = await placeOrder(ctx, tenant);
		const row = await orderByReference(ctx, tenant, order.reference);
		expect(row).toMatchObject({
			origin: 'cart',
			buyerEmailMissing: false,
			buyer: { firstName: 'Juana', lastName: 'Pérez', email: 'juana@example.com' }
		});
		const [identifier] = await ctx.db.withTenant(tenant.id, (tx) =>
			tx.select({ contactId: s.contactIdentifiers.contactId, type: s.contactIdentifiers.documentType }).from(s.contactIdentifiers).where(eq(s.contactIdentifiers.documentNumber, '30123456'))
		);
		expect(identifier).toEqual({ contactId: row.contactId, type: 'DNI' });
	});

	it('the panel shows the origin of a cart order, which never misses an email', async () => {
		const order = await placeOrder(ctx, tenant);
		const row = await orderByReference(ctx, tenant, order.reference);
		const auth = await adminHeaders(ctx, tenant);
		const list = await ctx.app.inject({ method: 'GET', url: `/admin/orders?q=${order.reference}`, headers: auth });
		expect(list.json().orders).toEqual([expect.objectContaining({ reference: order.reference, origin: 'cart', buyerEmailMissing: false })]);
		const detail = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${row.id}`, headers: auth });
		expect(detail.json()).toMatchObject({ origin: 'cart', buyerEmailMissing: false });
	});
});

// S1: a direct-link order is created before the payment, without a buyer; until Mercado Pago gives
// one, the panel names it as waiting and nobody can open purchases with its receipt code.
describe('a direct-link order waiting for its payment', () => {
	const accessCode = 'ABCDE12345';
	let orderId: string;

	beforeAll(async () => {
		const [order] = await ctx.db.withTenant(tenant.id, (tx) =>
			tx
				.insert(s.orders)
				.values({
					organizationId: tenant.id,
					reference: 'OR-DIRECT1',
					accessCodeHash: hashWithPepper('lookup-pepper-for-tests-only', accessCode),
					origin: 'direct_link',
					currency: 'ARS',
					subtotalMinor: 550_000,
					deliveryFeeMinor: 0,
					totalMinor: 550_000,
					deliveryMethod: 'digital',
					pricingSnapshot: { lines: [], subtotalMinor: 550_000, deliveryFeeMinor: 0, totalMinor: 550_000, currency: 'ARS', pricedAt: '2026-11-26T12:00:00.000Z' },
					paymentProvider: 'mercadopago',
					expiresAt: new Date(Date.now() + 30 * 60_000)
				})
				.returning({ id: s.orders.id })
		);
		orderId = order!.id;
	});

	it('is listed and opens in the panel as waiting for the buyer', async () => {
		const auth = await adminHeaders(ctx, tenant);
		const list = await ctx.app.inject({ method: 'GET', url: '/admin/orders?q=OR-DIRECT1', headers: auth });
		expect(list.statusCode).toBe(200);
		expect(list.json().orders).toEqual([
			expect.objectContaining({ reference: 'OR-DIRECT1', buyer: PENDING_BUYER_LABEL, email: '', province: null, origin: 'direct_link', buyerEmailMissing: false })
		]);
		const detail = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${orderId}`, headers: auth });
		expect(detail.statusCode).toBe(200);
		expect(detail.json()).toMatchObject({ origin: 'direct_link', buyerEmailMissing: false });
		expect(detail.json().buyer).toEqual({ firstName: PENDING_BUYER_LABEL, lastName: '', email: '', phone: null, province: null, city: null, document: null, address: null });
	});

	it('the return page shows it without an email, and its receipt code opens no purchases', async () => {
		const status = await ctx.app.inject({ method: 'POST', url: '/checkout/orders/status', headers: headers(tenant), payload: { reference: 'OR-DIRECT1', accessCode } });
		expect(status.statusCode).toBe(200);
		expect(status.json()).toMatchObject({ reference: 'OR-DIRECT1', status: 'pending_payment', email: null });
		const receipt = await ctx.app.inject({ method: 'POST', url: '/lookup/receipt', headers: headers(tenant), payload: { reference: 'OR-DIRECT1', accessCode } });
		expect(receipt.statusCode).toBe(404);
		expect(receipt.json().error).toMatchObject({ code: 'order_not_found' });
	});
});

// S6, S7: a paid direct-link order whose Mercado Pago payer gave no email says so in the panel,
// with its origin; a payer without a name is not shown as a dangling initial.
describe('a paid direct-link order without an email', () => {
	async function paidDirect(reference: string, firstName: string, lastName: string) {
		const [order] = await ctx.db.withTenant(tenant.id, (tx) =>
			tx
				.insert(s.orders)
				.values({
					organizationId: tenant.id,
					reference,
					accessCodeHash: hashWithPepper('lookup-pepper-for-tests-only', 'ABCDE12345'),
					origin: 'direct_link',
					buyer: { firstName, lastName, email: null, phone: null },
					buyerEmailMissing: true,
					status: 'paid',
					paidAt: new Date(),
					currency: 'ARS',
					subtotalMinor: 550_000,
					deliveryFeeMinor: 0,
					totalMinor: 550_000,
					deliveryMethod: 'digital',
					pricingSnapshot: { lines: [], subtotalMinor: 550_000, deliveryFeeMinor: 0, totalMinor: 550_000, currency: 'ARS', pricedAt: '2026-11-26T12:00:00.000Z' },
					paymentProvider: 'mercadopago',
					expiresAt: new Date(Date.now() + 30 * 60_000)
				})
				.returning({ id: s.orders.id })
		);
		return order!.id;
	}

	it('is listed and opens with its origin and the missing email', async () => {
		const id = await paidDirect('OR-NOMAIL1', 'Pedro', 'Sosa');
		const auth = await adminHeaders(ctx, tenant);
		const list = await ctx.app.inject({ method: 'GET', url: '/admin/orders?q=OR-NOMAIL1', headers: auth });
		expect(list.json().orders).toEqual([expect.objectContaining({ reference: 'OR-NOMAIL1', buyer: 'Pedro S.', email: '', origin: 'direct_link', buyerEmailMissing: true })]);
		const detail = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${id}`, headers: auth });
		expect(detail.json()).toMatchObject({ origin: 'direct_link', buyerEmailMissing: true, buyer: { firstName: 'Pedro', email: '' } });
	});

	it('names a payer Mercado Pago gave no name for without a dangling initial', async () => {
		await paidDirect('OR-NONAME1', '', '');
		const list = await ctx.app.inject({ method: 'GET', url: '/admin/orders?q=OR-NONAME1', headers: await adminHeaders(ctx, tenant) });
		expect(list.json().orders).toEqual([expect.objectContaining({ reference: 'OR-NONAME1', buyer: 'Sin nombre' })]);
	});
});
