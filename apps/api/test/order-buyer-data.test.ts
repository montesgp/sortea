import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, inArray, schema as s, type BuyerSnapshot } from '@sortea/db';
import { sealSecret } from '@sortea/domain/server';
import { vi } from 'vitest';
import { integrationOwner } from '../src/payments/integrations';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BackfillRefusedError, backfillPayments, parseBackfillArgs } from '../src/payments/backfill';
import type { ProviderPayer } from '../src/payments/provider';
import { simulatedPayer, simulatorCollectorId } from '../src/payments/simulator';
import { adminHeaders, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, placeOrder, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * Buyer data from Mercado Pago (odd/tasks/order-buyer-data.md T1, S1, S2): a direct-link order keeps the
 * payer's name with where it came from (the payer, else the card holder) and the payer's phone; every
 * payment keeps its Mercado Pago operation number, shown in the order detail and searchable; and an
 * operator command re-reads Mercado Pago to fill both on orders paid before.
 */
let ctx: TestContext;
let tenant: TenantFixture;
const start = new Date('2026-10-25T15:00:00Z');
const slugOf = (target: TenantFixture) => target.host.replace(/\.test$/, '');

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'buyer-data');
	await openCampaign(ctx, tenant);
	const auth = await adminHeaders(ctx, tenant);
	await ctx.app.inject({ method: 'PUT', url: '/admin/cms/blocks/links', headers: auth, payload: { content: { raffleCheckout: { mode: 'direct', variantId: tenant.manualVariantId } } } });
	const published = await ctx.app.inject({ method: 'POST', url: '/admin/cms/blocks/links/publish', headers: auth });
	expect(published.statusCode, published.body).toBe(200);
});
beforeEach(() => {
	ctx.clock.now = start;
});
afterAll(() => ctx.close());

async function directOrder() {
	const response = await ctx.app.inject({ method: 'POST', url: '/checkout/direct-orders', headers: headers(tenant) });
	expect(response.statusCode, response.body).toBe(201);
	const body = response.json() as { reference: string; redirectUrl: string };
	return { ...body, checkoutId: checkoutIdOf(body.redirectUrl) };
}

const variant = (checkoutId: string, kind: Parameters<typeof simulatedPayer>[1]) => simulatedPayer(ctx.simulator.orders.get(checkoutId)!, kind);

async function pay(checkoutId: string, who?: ProviderPayer | null) {
	const payment = ctx.simulator.pay(checkoutId, 'approved', who);
	const response = await ctx.app.inject(webhookRequest(tenant, payment.id));
	expect(response.statusCode, response.body).toBe(200);
	return payment;
}

async function orderRow(reference: string) {
	const [order] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, reference)));
	return order!;
}

async function paymentRow(orderId: string) {
	const [payment] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.payments).where(eq(s.payments.orderId, orderId)));
	return payment!;
}

async function contactRow(contactId: string) {
	const [contact] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.contacts).where(eq(s.contacts.id, contactId)));
	return contact!;
}

async function detail(orderId: string, userId = tenant.ownerId) {
	const response = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${orderId}`, headers: await adminHeaders(ctx, tenant, userId) });
	expect(response.statusCode, response.body).toBe(200);
	return response.json() as { buyer: Record<string, unknown>; payments: { providerPaymentId: string; operationId: string | null }[] };
}

describe('the payer of a direct-link order (S1)', () => {
	it('keeps the payer name as the payer\'s, and the payer\'s phone', async () => {
		const order = await directOrder();
		await pay(order.checkoutId, variant(order.checkoutId, 'with_phone'));
		const row = await orderRow(order.reference);
		expect(row.buyer).toMatchObject({ firstName: 'Comprador', lastName: 'De Prueba', nameSource: 'payer', phone: '11 23456789' });
		expect(await contactRow(row.contactId!)).toMatchObject({ firstName: 'Comprador', lastName: 'De Prueba', phone: '11 23456789' });
	});

	it('without a payer name, keeps the card holder name, marked as the card\'s', async () => {
		const order = await directOrder();
		await pay(order.checkoutId, variant(order.checkoutId, 'card_holder'));
		const row = await orderRow(order.reference);
		expect(row.buyer).toMatchObject({ firstName: 'COMPRADOR DE PRUEBA', lastName: '', nameSource: 'card', phone: null });
		expect(await contactRow(row.contactId!)).toMatchObject({ firstName: 'COMPRADOR DE PRUEBA', lastName: '' });
	});

	it('a payer Mercado Pago gives no name for has no name source', async () => {
		const order = await directOrder();
		await pay(order.checkoutId, { ...variant(order.checkoutId, 'payer'), firstName: null, lastName: null, nameSource: null });
		const buyer = (await orderRow(order.reference)).buyer!;
		expect([buyer.firstName, buyer.lastName, 'nameSource' in buyer]).toEqual(['', '', false]);
	});

	it('a cart order keeps the buyer typed at checkout, without a name source', async () => {
		const cart = await placeOrder(ctx, tenant, { buyer: { documentType: 'DNI', documentNumber: '30.999.111', firstName: 'Ana', lastName: 'Cart', email: 'ana.cart@example.com', phone: '+54 9 11 5555-0000', province: 'Córdoba', city: 'Río Cuarto' } });
		const placed = await orderRow(cart.reference);
		await pay(cart.checkoutId, variant(cart.checkoutId, 'card_holder'));
		const row = await orderRow(cart.reference);
		expect(row.buyer).toEqual(placed.buyer);
		expect('nameSource' in row.buyer!).toBe(false);
	});
});

describe('the Mercado Pago operation number (S2)', () => {
	it('is stored with the payment, and a later read without it keeps it', async () => {
		const order = await directOrder();
		const payment = await pay(order.checkoutId);
		expect(payment.operationId).toMatch(/^\d{11}$/);
		const row = await orderRow(order.reference);
		expect((await paymentRow(row.id)).providerOperationId).toBe(payment.operationId);

		ctx.simulator.tamper(order.checkoutId, { operationId: null });
		expect((await ctx.app.inject(webhookRequest(tenant, order.checkoutId))).statusCode).toBe(200);
		expect((await paymentRow(row.id)).providerOperationId).toBe(payment.operationId);
	});

	it('the order detail shows it to every admin; name source too, phone only with orders.pii', async () => {
		const order = await directOrder();
		const payment = await pay(order.checkoutId, variant(order.checkoutId, 'card_holder_with_phone'));
		const row = await orderRow(order.reference);
		const owner = await detail(row.id);
		expect(owner.payments).toEqual([expect.objectContaining({ providerPaymentId: order.checkoutId, operationId: payment.operationId })]);
		expect(owner.buyer).toMatchObject({ firstName: 'COMPRADOR DE PRUEBA', nameSource: 'card', phone: '11 23456789' });
		const operator = await detail(row.id, tenant.operatorId);
		expect(operator.payments).toEqual([expect.objectContaining({ operationId: payment.operationId })]);
		// Masked like any name: the card holder's first word and the next one's initial.
		expect(operator.buyer).toMatchObject({ firstName: 'COMPRADOR', lastName: 'D.', nameSource: 'card', phone: null });
		const listed = await ctx.app.inject({ method: 'GET', url: `/admin/orders?${new URLSearchParams({ q: order.reference, status: 'paid' })}`, headers: await adminHeaders(ctx, tenant, tenant.operatorId) });
		expect((listed.json() as { orders: { buyer: string }[] }).orders.map((found) => found.buyer)).toEqual(['COMPRADOR D.']);
	});

	it('the orders list finds the order by its exact operation number, for any admin with orders.view', async () => {
		const order = await directOrder();
		const payment = await pay(order.checkoutId);
		const search = async (q: string, userId: string) => {
			const response = await ctx.app.inject({ method: 'GET', url: `/admin/orders?${new URLSearchParams({ q, status: 'paid' })}`, headers: await adminHeaders(ctx, tenant, userId) });
			expect(response.statusCode).toBe(200);
			return (response.json() as { orders: { reference: string }[] }).orders.map((found) => found.reference);
		};
		for (const userId of [tenant.ownerId, tenant.operatorId]) {
			expect(await search(payment.operationId!, userId)).toEqual([order.reference]);
			// Exact: a part of the number finds nothing.
			expect(await search(payment.operationId!.slice(0, 6), userId)).toEqual([]);
		}
	});
});

describe('backfill-payments (S1, S2)', () => {
	/** Puts a paid order back as it was stored before this feature: no operation number, and optionally another buyer. */
	async function asBefore(orderId: string, buyer?: BuyerSnapshot, contactName?: { firstName: string; lastName: string }) {
		await ctx.db.withTenant(tenant.id, async (tx) => {
			await tx.update(s.payments).set({ providerOperationId: null }).where(eq(s.payments.orderId, orderId));
			if (buyer) await tx.update(s.orders).set({ buyer }).where(eq(s.orders.id, orderId));
			if (contactName) {
				const [order] = await tx.select({ contactId: s.orders.contactId }).from(s.orders).where(eq(s.orders.id, orderId));
				await tx.update(s.contacts).set({ ...contactName, phone: null }).where(eq(s.contacts.id, order!.contactId!));
			}
		});
	}

	const run = (apply: boolean) => backfillPayments({ db: ctx.db, payments: ctx.simulator, keyRing: ctx.deps.keyRing }, slugOf(tenant), { apply });

	it('counts without --apply, fills only what is missing with --apply, audits it, and is idempotent', async () => {
		// Settle every order the earlier tests left: the counts below are only of these.
		await run(true);

		const noName = await directOrder();
		await pay(noName.checkoutId, { ...variant(noName.checkoutId, 'payer'), firstName: null, lastName: null, nameSource: null });
		const noNameRow = await orderRow(noName.reference);
		await asBefore(noNameRow.id, { ...noNameRow.buyer!, firstName: '', lastName: '', phone: null }, { firstName: '', lastName: '' });
		ctx.simulator.tamper(noName.checkoutId, { payer: variant(noName.checkoutId, 'card_holder_with_phone') });

		const named = await directOrder();
		await pay(named.checkoutId, variant(named.checkoutId, 'payer'));
		const namedRow = await orderRow(named.reference);
		await asBefore(namedRow.id, { ...namedRow.buyer!, firstName: 'Puesto', lastName: 'A Mano', nameSource: 'manual' });
		ctx.simulator.tamper(named.checkoutId, { payer: variant(named.checkoutId, 'card_holder') });

		const manualEmpty = await directOrder();
		await pay(manualEmpty.checkoutId, variant(manualEmpty.checkoutId, 'payer'));
		const manualRow = await orderRow(manualEmpty.reference);
		await asBefore(manualRow.id, { ...manualRow.buyer!, firstName: '', lastName: '', nameSource: 'manual' });

		const cart = await placeOrder(ctx, tenant, { buyer: { documentType: 'DNI', documentNumber: '31.000.222', firstName: 'Ana', lastName: 'Cart', email: 'ana.c@example.com', phone: '+54 9 11 5555-0001', province: 'Córdoba', city: 'Río Cuarto' } });
		await pay(cart.checkoutId);
		const cartRow = await orderRow(cart.reference);
		await asBefore(cartRow.id, { ...cartRow.buyer!, phone: null });
		ctx.simulator.tamper(cart.checkoutId, { payer: variant(cart.checkoutId, 'card_holder_with_phone') });

		// A Mercado Pago order that can no longer be read is counted and skipped.
		const gone = await directOrder();
		await pay(gone.checkoutId);
		const goneRow = await orderRow(gone.reference);
		await asBefore(goneRow.id);
		ctx.simulator.orders.delete(gone.checkoutId);

		const snapshot = async () => ({
			orders: await Promise.all([noNameRow, namedRow, manualRow, cartRow, goneRow].map(async (row) => ({ buyer: (await orderRow(row.reference)).buyer, operation: (await paymentRow(row.id)).providerOperationId }))),
			contact: await contactRow(noNameRow.contactId!)
		});
		const before = await snapshot();

		// Orders whose payer gives no phone are read again on every run, so the orders read are at least these five.
		const counted = await run(false);
		expect(counted).toMatchObject({ unreadable: 1, operationIds: 4, names: 1, cardNames: 1, phones: 1, contactNames: 1 });
		expect(counted.orders).toBeGreaterThanOrEqual(5);
		expect(await snapshot()).toEqual(before);

		ctx.clock.now = new Date(start.getTime() + 60_000);
		expect(await run(true)).toEqual(counted);
		for (const row of [noNameRow, namedRow, manualRow, cartRow]) {
			const stored = (await paymentRow(row.id)).providerOperationId;
			const reported = [...ctx.simulator.orders.values()].find((order) => order.facts.externalReference === row.reference)!.facts.operationId;
			expect([row.reference, stored]).toEqual([row.reference, reported]);
		}
		expect((await paymentRow(goneRow.id)).providerOperationId).toBeNull();
		expect((await orderRow(noName.reference)).buyer).toMatchObject({ firstName: 'COMPRADOR DE PRUEBA', lastName: '', nameSource: 'card', phone: '11 23456789' });
		expect(await contactRow(noNameRow.contactId!)).toMatchObject({ firstName: 'COMPRADOR DE PRUEBA', lastName: '' });
		// Never over a name set by hand, even an empty one, and never over a cart buyer.
		expect((await orderRow(named.reference)).buyer).toMatchObject({ firstName: 'Puesto', lastName: 'A Mano', nameSource: 'manual' });
		expect((await orderRow(manualEmpty.reference)).buyer).toMatchObject({ firstName: '', lastName: '', nameSource: 'manual' });
		expect((await orderRow(cart.reference)).buyer).toEqual({ ...cartRow.buyer!, phone: null });

		const audits = await ctx.db.withTenant(tenant.id, (tx) =>
			tx
				.select({ actorType: s.auditEvents.actorType, targetId: s.auditEvents.targetId, metadata: s.auditEvents.metadata })
				.from(s.auditEvents)
				.where(and(eq(s.auditEvents.action, 'order.payment_backfilled'), inArray(s.auditEvents.targetId, [noNameRow.id, cartRow.id, goneRow.id])))
		);
		const byOrder = new Map(audits.map((event) => [event.targetId, event]));
		expect(audits).toHaveLength(2);
		expect(byOrder.get(noNameRow.id)).toEqual({ actorType: 'system', targetId: noNameRow.id, metadata: { operationId: true, name: 'card', phone: true, contactName: true } });
		expect(byOrder.get(cartRow.id)?.metadata).toEqual({ operationId: true, name: null, phone: false, contactName: false });
		expect(byOrder.has(goneRow.id)).toBe(false);
		// No buyer data in the audit.
		expect(JSON.stringify(audits)).not.toMatch(/COMPRADOR|23456789/);

		// Idempotent: nothing left to change; the order that cannot be read stays as it was.
		expect(await run(true)).toMatchObject({ unreadable: 1, operationIds: 0, names: 0, cardNames: 0, phones: 0, contactNames: 0 });
	});

	it('a payment stored with a numeric Payments API id is its own operation number, without a read', async () => {
		await run(true);
		const order = await directOrder();
		await pay(order.checkoutId);
		const row = await orderRow(order.reference);
		await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.payments).set({ providerPaymentId: '123456789012', providerOperationId: null }).where(eq(s.payments.orderId, row.id)));
		expect(await run(true)).toMatchObject({ operationIds: 1, names: 0, phones: 0 });
		expect((await paymentRow(row.id)).providerOperationId).toBe('123456789012');
	});

	it('a dry run takes no lock: a confirmation holding the order does not make it wait, and the counts are the same', async () => {
		await run(true);
		const order = await directOrder();
		await pay(order.checkoutId);
		const row = await orderRow(order.reference);
		await asBefore(row.id);

		let release!: () => void;
		const held = new Promise<void>((resolve) => (release = resolve));
		let locked!: () => void;
		const lockTaken = new Promise<void>((resolve) => (locked = resolve));
		const holder = ctx.db.withTenant(tenant.id, async (tx) => {
			await tx.select().from(s.orders).where(eq(s.orders.id, row.id)).for('update');
			locked();
			await held;
		});
		await lockTaken;
		try {
			const timeout = new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 3_000));
			const counted = await Promise.race([run(false), timeout]);
			// The order an earlier test made unreadable is still counted; this one is the only operation number to fill.
			expect(counted).toMatchObject({ operationIds: 1 });
		} finally {
			release();
			await holder;
		}
		expect((await paymentRow(row.id)).providerOperationId).toBeNull();
		expect(await run(true)).toMatchObject({ operationIds: 1 });
		expect((await paymentRow(row.id)).providerOperationId).toMatch(/^\d{11}$/);
	});

	it('reads an order with the retired account it was created with, not the active one', async () => {
		const retiredTenant = await createTenant(ctx, 'buyer-data-retired');
		await openCampaign(ctx, retiredTenant);
		const cart = await placeOrder(ctx, retiredTenant);
		const payment = ctx.simulator.pay(cart.checkoutId, 'approved');
		expect((await ctx.app.inject(webhookRequest(retiredTenant, payment.id))).statusCode).toBe(200);
		const retiredToken = ctx.simulator.orders.get(cart.checkoutId)!.accessToken;

		// The first account is retired and a second one is active; the order keeps its own.
		const activeToken = `TEST-${randomBytes(16).toString('hex')}`;
		const activeId = randomUUID();
		await ctx.db.withPlatform(async (db) => {
			await db.update(s.organizationIntegrations).set({ isActive: false, retiredAt: ctx.clock.now }).where(eq(s.organizationIntegrations.organizationId, retiredTenant.id));
			await db.insert(s.organizationIntegrations).values({
				id: activeId,
				organizationId: retiredTenant.id,
				provider: 'mercadopago',
				mode: 'sandbox',
				publicConfig: { collectorId: simulatorCollectorId(activeToken), simulator: 'true' },
				sealedSecrets: sealSecret(ctx.deps.keyRing, JSON.stringify({ accessToken: activeToken, webhookSecret: 'whsec-active' }), integrationOwner(retiredTenant.id, activeId)),
				keyVersion: 1,
				secretHint: 'TEST••••'
			});
		});
		const [stored] = await ctx.db.withTenant(retiredTenant.id, (tx) => tx.select().from(s.payments).where(eq(s.payments.providerPaymentId, cart.checkoutId)));
		await ctx.db.withTenant(retiredTenant.id, (tx) => tx.update(s.payments).set({ providerOperationId: null }).where(eq(s.payments.id, stored!.id)));

		const getOrder = vi.spyOn(ctx.simulator, 'getOrder');
		try {
			const counts = await backfillPayments({ db: ctx.db, payments: ctx.simulator, keyRing: ctx.deps.keyRing }, slugOf(retiredTenant), { apply: true });
			expect(counts).toMatchObject({ unreadable: 0, operationIds: 1 });
			expect(getOrder.mock.calls.map(([credentials, id]) => [credentials.accessToken, id])).toEqual([[retiredToken, cart.checkoutId]]);
		} finally {
			getOrder.mockRestore();
		}
		const [filled] = await ctx.db.withTenant(retiredTenant.id, (tx) => tx.select().from(s.payments).where(eq(s.payments.id, stored!.id)));
		expect(filled!.providerOperationId).toBe(payment.operationId);
	});

	it('refuses an unknown organization and an organization without an active account', async () => {
		await expect(backfillPayments({ db: ctx.db, payments: ctx.simulator, keyRing: ctx.deps.keyRing }, 'no-such-org', { apply: false })).rejects.toBeInstanceOf(BackfillRefusedError);
		const bare = await createTenant(ctx, 'buyer-data-bare', { mercadoPago: false });
		await expect(backfillPayments({ db: ctx.db, payments: ctx.simulator, keyRing: ctx.deps.keyRing }, slugOf(bare), { apply: false })).rejects.toThrow(
			'has no active Mercado Pago account'
		);
	});

	it('reads its arguments: the organization slug and --apply', () => {
		expect(parseBackfillArgs(['taller-demo'])).toEqual({ organizationSlug: 'taller-demo', apply: false });
		expect(parseBackfillArgs(['taller-demo', '--apply'])).toEqual({ organizationSlug: 'taller-demo', apply: true });
		for (const wrong of [[], ['--apply'], ['a', 'b'], ['a', '--force']]) expect(() => parseBackfillArgs(wrong)).toThrow(BackfillRefusedError);
	});
});
