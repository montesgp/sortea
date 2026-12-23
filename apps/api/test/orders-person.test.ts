import { randomUUID } from 'node:crypto';
import { eq, schema as s } from '@sortea/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminHeaders, createTenant, createTestContext, openCampaign, orderByReference, placeOrder, webhookRequest, type TenantFixture, type TestContext } from './helpers';

// odd/tasks/direct-raffle-checkout.md S12, S13: staff holding `orders.pii` find a buyer's orders by
// DNI, CUIT or CUIL, and an order's detail lists the same person's other purchases and totals every
// chance that person holds per campaign, across receipts. "Same person" is the same contact (its
// document identity, ADR 0027). Without `orders.pii` nothing of this is returned.

let ctx: TestContext;
let tenant: TenantFixture;
let other: TenantFixture;

const buyer = (document: string, firstName: string) => ({
	documentType: 'DNI',
	documentNumber: document,
	firstName,
	lastName: 'Compradora',
	email: `${firstName.toLowerCase()}@example.com`,
	phone: '+54 9 11 5555-0000',
	province: 'Neuquén',
	city: 'Zapala'
});
const lines = (quantity: number, target = tenant) => [{ variantId: target.manualVariantId, quantity }];

async function paidOrder(target: TenantFixture, overrides: Record<string, unknown>) {
	ctx.clock.now = new Date(ctx.clock.now.getTime() + 60_000);
	const order = await placeOrder(ctx, target, overrides);
	const payment = ctx.simulator.pay(order.checkoutId, 'approved');
	expect((await ctx.app.inject(webhookRequest(target, payment.id))).statusCode).toBe(200);
	return { ...order, paymentId: payment.id, id: (await orderByReference(ctx, target, order.reference)).id };
}

async function entriesOf(target: TenantFixture, orderId: string): Promise<number[]> {
	const rows = await ctx.db.withTenant(target.id, (tx) => tx.select({ number: s.participationEntries.entryNumber }).from(s.participationEntries).where(eq(s.participationEntries.orderId, orderId)));
	return rows.map((row) => row.number).sort((a, b) => a - b);
}

async function search(q: string, userId = tenant.ownerId, target = tenant) {
	const params = new URLSearchParams({ q, page: '1' });
	const response = await ctx.app.inject({ method: 'GET', url: `/admin/orders?${params}`, headers: await adminHeaders(ctx, target, userId) });
	expect(response.statusCode).toBe(200);
	const body = response.json() as { orders: { reference: string }[]; total: number };
	return { references: body.orders.map((order) => order.reference).sort(), total: body.total };
}

interface LinkedOrder {
	id: string;
	reference: string;
	status: string;
	origin: string;
	totalMinor: number;
	createdAt: string;
	items: { name: string; quantity: number }[];
	entries: { number: number; status: string }[];
	entryDigits: number;
	campaignTitle: string | null;
}
interface Person {
	otherOrders: LinkedOrder[];
	otherOrdersTruncated: boolean;
	chances: { campaignId: string; campaignTitle: string; entryDigits: number; count: number; numbers: number[] }[];
}

async function detail(orderId: string, userId = tenant.ownerId, target = tenant) {
	const response = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${orderId}`, headers: await adminHeaders(ctx, target, userId) });
	expect(response.statusCode, response.body).toBe(200);
	return response.json() as { reference: string; person: Person | null };
}

const ana = {} as Record<'first' | 'second' | 'refunded' | 'pending', { id: string; reference: string }>;
const anaEntries = {} as Record<'first' | 'second' | 'refunded', number[]>;
let berta: { id: string; reference: string };
let otherAna: { id: string; reference: string };
let renamed: { id: string; reference: string };

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'person');
	other = await createTenant(ctx, 'person-other');
	await openCampaign(ctx, tenant);
	await openCampaign(ctx, other);

	// Ana buys four times with the same DNI: 2 chances, 1 chance, a refunded purchase and one still waiting.
	ana.first = await paidOrder(tenant, { buyer: buyer('31.000.001', 'Ana'), lines: lines(2) });
	berta = await paidOrder(tenant, { buyer: buyer('31.000.002', 'Berta'), lines: lines(1) });
	ana.second = await paidOrder(tenant, { buyer: buyer('31000001', 'Ana'), lines: lines(1) });
	const refunded = await paidOrder(tenant, { buyer: buyer('31.000.001', 'Ana'), lines: lines(1) });
	ctx.simulator.setStatus(refunded.paymentId, 'refunded');
	expect((await ctx.app.inject(webhookRequest(tenant, refunded.paymentId))).statusCode).toBe(200);
	ana.refunded = refunded;
	ctx.clock.now = new Date(ctx.clock.now.getTime() + 60_000);
	const pending = await placeOrder(ctx, tenant, { buyer: buyer('31.000.001', 'Ana'), lines: lines(1) });
	ana.pending = { reference: pending.reference, id: (await orderByReference(ctx, tenant, pending.reference)).id };
	for (const key of ['first', 'second', 'refunded'] as const) anaEntries[key] = await entriesOf(tenant, ana[key].id);

	// The same DNI in another organization is another person there.
	otherAna = await paidOrder(other, { buyer: buyer('31.000.001', 'Ana'), lines: lines(3, other) });

	// An order whose reference holds Ana's digits, bought by someone else.
	const carla = await paidOrder(tenant, { buyer: buyer('32.000.003', 'Carla'), lines: lines(1) });
	await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.orders).set({ reference: 'TT-31000001' }).where(eq(s.orders.id, carla.id)));
	renamed = { id: carla.id, reference: 'TT-31000001' };
});
afterAll(() => ctx.close());

describe('orders search by document (S12)', () => {
	const anaReferences = () => [ana.first.reference, ana.second.reference, ana.refunded.reference, ana.pending.reference];

	it('a holder of orders.pii finds every order of the DNI, typed with or without dots', async () => {
		for (const q of ['31.000.001', '31-000-001', ' 31 000 001 ']) {
			expect(await search(q)).toEqual({ references: anaReferences().sort(), total: 4 });
		}
		// Typed as the digits alone, it also matches the reference that holds them.
		expect(await search('31000001')).toEqual({ references: [...anaReferences(), renamed.reference].sort(), total: 5 });
		expect(await search('31.000.002')).toEqual({ references: [berta.reference], total: 1 });
	});

	it('a DNI nobody bought with finds nothing', async () => {
		expect(await search('30.999.999')).toEqual({ references: [], total: 0 });
	});

	it('without orders.pii a DNI matches only a reference that contains it', async () => {
		expect(await search('31.000.001', tenant.operatorId)).toEqual({ references: [], total: 0 });
		expect(await search('31000001', tenant.operatorId)).toEqual({ references: [renamed.reference], total: 1 });
		expect(await search('31000002', tenant.operatorId)).toEqual({ references: [], total: 0 });
	});

	it("never finds another organization's orders", async () => {
		expect(await search('31.000.001', other.ownerId, other)).toEqual({ references: [otherAna.reference], total: 1 });
	});
});

describe("an order's linked purchases and the person's chances (S13)", () => {
	it("lists the same contact's other orders, newest first, read-only with their lines and coupons", async () => {
		const { person } = await detail(ana.first.id);
		expect(person).not.toBeNull();
		expect(person!.otherOrdersTruncated).toBe(false);
		expect(person!.otherOrders.map((order) => order.reference)).toEqual([ana.pending.reference, ana.refunded.reference, ana.second.reference]);
		const [pending, refunded, second] = person!.otherOrders;
		expect(second).toMatchObject({ id: ana.second.id, status: 'paid', origin: 'cart', totalMinor: 1_200_000, items: [{ name: 'Manual', quantity: 1 }], entryDigits: 4, campaignTitle: 'Moto 0 km' });
		expect(second!.entries).toEqual(anaEntries.second.map((number) => ({ number, status: 'eligible' })));
		expect(refunded!.status).toBe('refunded');
		expect(refunded!.entries).toEqual(anaEntries.refunded.map((number) => ({ number, status: 'void' })));
		expect(pending).toMatchObject({ id: ana.pending.id, status: 'pending_payment', entries: [] });
	});

	it("totals the person's eligible chances per campaign across every order, refunded coupons left out", async () => {
		const { person } = await detail(ana.second.id);
		const numbers = [...anaEntries.first, ...anaEntries.second].sort((a, b) => a - b);
		expect(person!.chances).toEqual([{ campaignId: tenant.campaignId, campaignTitle: 'Moto 0 km', entryDigits: 4, count: 3, numbers }]);
		for (const voided of anaEntries.refunded) expect(person!.chances[0]!.numbers).not.toContain(voided);
		// The current order is not listed among the other orders, and the totals are the same from any of them.
		expect(person!.otherOrders.map((order) => order.id)).not.toContain(ana.second.id);
		expect((await detail(ana.pending.id)).person!.chances).toEqual(person!.chances);
	});

	it('links both ways: each of two paid orders of the person lists the other and the same totals (S15)', async () => {
		const fromFirst = (await detail(ana.first.id)).person!;
		const fromSecond = (await detail(ana.second.id)).person!;
		expect(fromFirst.otherOrders.map((order) => order.id)).toContain(ana.second.id);
		expect(fromSecond.otherOrders.map((order) => order.id)).toContain(ana.first.id);
		expect(fromSecond.otherOrders.find((order) => order.id === ana.first.id)!.entries).toEqual(anaEntries.first.map((number) => ({ number, status: 'eligible' })));
		expect(fromFirst.chances).toEqual(fromSecond.chances);
		expect(fromFirst.chances).toEqual([expect.objectContaining({ count: 3, numbers: [...anaEntries.first, ...anaEntries.second].sort((a, b) => a - b) })]);
		// Every order of the person reaches all the others, the current one aside.
		const all = [ana.first, ana.second, ana.refunded, ana.pending].map((order) => order.id);
		for (const id of all) {
			const others = (await detail(id)).person!.otherOrders.map((order) => order.id).sort();
			expect(others).toEqual(all.filter((candidate) => candidate !== id).sort());
		}
	});

	it("never includes another contact's or another organization's orders", async () => {
		const bertas = (await detail(berta.id)).person!;
		expect(bertas.otherOrders).toEqual([]);
		expect(bertas.chances).toEqual([expect.objectContaining({ count: 1, numbers: await entriesOf(tenant, berta.id) })]);
		const anaThere = (await detail(otherAna.id, other.ownerId, other)).person!;
		expect(anaThere.otherOrders).toEqual([]);
		expect(anaThere.chances).toEqual([expect.objectContaining({ campaignId: other.campaignId, count: 3, numbers: await entriesOf(other, otherAna.id) })]);
		const references = (await detail(ana.first.id)).person!.otherOrders.map((order) => order.reference);
		expect(references).not.toContain(berta.reference);
		expect(references).not.toContain(renamed.reference);
		expect(references).not.toContain(otherAna.reference);
	});

	it('without orders.pii the detail has no linked purchases and no person totals', async () => {
		const shown = await detail(ana.first.id, tenant.operatorId);
		expect(shown.person).toBeNull();
		expect(JSON.stringify(shown)).not.toContain(ana.second.reference);
	});

	it('lists at most the 50 most recent other orders and says the list is cut', async () => {
		const row = await orderByReference(ctx, tenant, ana.pending.reference);
		const { id: _id, reference: _reference, createdAt: _createdAt, updatedAt: _updatedAt, providerCheckoutId: _checkout, ...copy } = row;
		await ctx.db.withTenant(tenant.id, (tx) =>
			tx.insert(s.orders).values(
				Array.from({ length: 50 }, (_, index) => ({ ...copy, id: randomUUID(), reference: `TT-MANY${String(index).padStart(4, '0')}`, status: 'expired' as const, reservedEntries: 0, createdAt: new Date(Date.UTC(2026, 9, 1, 0, index)) }))
			)
		);
		const { person } = await detail(ana.first.id);
		expect(person!.otherOrders).toHaveLength(50);
		expect(person!.otherOrdersTruncated).toBe(true);
		// The newest are kept: Ana's own purchases are newer than the copies.
		expect(person!.otherOrders.slice(0, 3).map((order) => order.reference)).toEqual([ana.pending.reference, ana.refunded.reference, ana.second.reference]);
		expect(person!.chances[0]!.count).toBe(3);
	});
});
