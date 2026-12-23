import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, orgRoles, schema as s, sql, type Tx } from '@sortea/db';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProviderError, type ProviderPayer } from '../src/payments/provider';
import { simulatedPayer } from '../src/payments/simulator';
import { adminHeaders, checkoutIdOf, createTenant, createTestContext, headers, openCampaign, placeOrder, webhookRequest, type TenantFixture, type TestContext } from './helpers';

/**
 * The owner's tools on an order (odd/tasks/order-buyer-data.md T2): set the buyer's first and last name
 * by hand (S3), delete an expired order nothing depends on (S4), and the dashboard's recent activity
 * says what each time is and links to the order (S5). `orders.manage` is the owner's only.
 */
let ctx: TestContext;
let tenant: TenantFixture;
let other: TenantFixture;
const start = new Date('2026-10-25T15:00:00Z');

beforeAll(async () => {
	ctx = await createTestContext();
	tenant = await createTenant(ctx, 'order-manage');
	other = await createTenant(ctx, 'order-manage-other');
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
	const checkoutId = checkoutIdOf(body.redirectUrl);
	return { ...body, checkoutId, id: (await orderRow(body.reference)).id };
}

async function pay(checkoutId: string, who?: ProviderPayer | null, outcome: 'approved' | 'rejected' = 'approved') {
	const payment = ctx.simulator.pay(checkoutId, outcome, who);
	const response = await ctx.app.inject(webhookRequest(tenant, payment.id));
	expect(response.statusCode, response.body).toBe(200);
}

/** A paid direct-link order whose Mercado Pago payer gave no name, like MG-J3T53T69 before the card holder fallback. */
async function namelessPaidOrder() {
	const order = await directOrder();
	const payer = simulatedPayer(ctx.simulator.orders.get(order.checkoutId)!, 'payer');
	await pay(order.checkoutId, { ...payer, firstName: null, lastName: null, nameSource: null });
	return order;
}

const cartBuyer = (documentNumber: string, firstName: string, lastName: string) => ({
	buyer: { documentType: 'DNI', documentNumber, firstName, lastName, email: `${documentNumber}@example.com`, phone: '+54 9 11 2345-6789', province: 'Córdoba', city: 'Río Cuarto' }
});

async function cartOrder(documentNumber: string, firstName = 'Juana', lastName = 'Pérez') {
	const placed = await placeOrder(ctx, tenant, cartBuyer(documentNumber, firstName, lastName));
	return { ...placed, id: (await orderRow(placed.reference)).id };
}

async function orderRow(reference: string, target = tenant) {
	const [order] = await ctx.db.withTenant(target.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.reference, reference)));
	return order!;
}

async function orderById(id: string) {
	const [order] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.orders).where(eq(s.orders.id, id)));
	return order ?? null;
}

async function contactRow(contactId: string) {
	const [contact] = await ctx.db.withTenant(tenant.id, (tx) => tx.select().from(s.contacts).where(eq(s.contacts.id, contactId)));
	return contact!;
}

async function expire(orderId: string, target = tenant) {
	await ctx.db.withTenant(target.id, (tx) => tx.update(s.orders).set({ status: 'expired' }).where(eq(s.orders.id, orderId)));
}

async function consentCount(orderId: string) {
	const [row] = await ctx.db.withTenant(tenant.id, (tx) => tx.select({ value: count() }).from(s.contactConsents).where(eq(s.contactConsents.orderId, orderId)));
	return row!.value;
}

async function auditRows(orderId: string, action: string) {
	return ctx.db.withTenant(tenant.id, (tx) =>
		tx
			.select()
			.from(s.auditEvents)
			.where(and(eq(s.auditEvents.action, action), eq(s.auditEvents.targetId, orderId)))
			.orderBy(desc(s.auditEvents.createdAt))
	);
}

async function addMember(target: TenantFixture, role: (typeof orgRoles)[number]) {
	const userId = randomUUID();
	await ctx.db.withPlatform((db) => db.insert(s.organizationMembers).values({ organizationId: target.id, userId, email: `${role}-${userId.slice(0, 4)}@${target.host}`, role }));
	return adminHeaders(ctx, target, userId);
}

const setName = async (orderId: string, payload: unknown, auth?: Record<string, string>) =>
	ctx.app.inject({ method: 'PATCH', url: `/admin/orders/${orderId}/buyer-name`, headers: auth ?? (await adminHeaders(ctx, tenant)), payload: payload as Record<string, unknown> });

const remove = async (orderId: string, auth?: Record<string, string>) =>
	ctx.app.inject({ method: 'DELETE', url: `/admin/orders/${orderId}`, headers: auth ?? (await adminHeaders(ctx, tenant)) });

async function detail(orderId: string, auth?: Record<string, string>) {
	const response = await ctx.app.inject({ method: 'GET', url: `/admin/orders/${orderId}`, headers: auth ?? (await adminHeaders(ctx, tenant)) });
	expect(response.statusCode, response.body).toBe(200);
	return response.json() as { hasBuyer: boolean; buyer: Record<string, unknown>; deletion: { allowed: boolean; reason: string | null } | null };
}

describe('setting the buyer name by hand (S3)', () => {
	it('the owner sets a nameless buyer\'s name: the order says it was set by hand and the empty contact takes it', async () => {
		const order = await namelessPaidOrder();
		ctx.clock.now = new Date(start.getTime() + 60_000);
		const response = await setName(order.id, { firstName: '  Juana Inés ', lastName: ' Pérez  ' });
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json()).toEqual({ firstName: 'Juana Inés', lastName: 'Pérez', nameSource: 'manual', contactNameUpdated: true });

		const row = await orderById(order.id);
		expect(row!.buyer).toMatchObject({ firstName: 'Juana Inés', lastName: 'Pérez', nameSource: 'manual' });
		expect(row!.updatedAt).toEqual(ctx.clock.now);
		expect(await contactRow(row!.contactId!)).toMatchObject({ firstName: 'Juana Inés', lastName: 'Pérez' });
		expect((await detail(order.id)).buyer).toMatchObject({ firstName: 'Juana Inés', lastName: 'Pérez', nameSource: 'manual' });

		const [entry] = await auditRows(order.id, 'order.buyer_name_set');
		expect(entry).toMatchObject({ actorType: 'admin', targetType: 'order', metadata: { previousSource: null, contactNameUpdated: true } });
		// The audit never carries the names.
		expect(JSON.stringify(entry!.metadata)).not.toMatch(/Juana|Pérez/);
	});

	it('a card holder name becomes a name set by hand, and the contact named after that card follows', async () => {
		const order = await directOrder();
		await pay(order.checkoutId, simulatedPayer(ctx.simulator.orders.get(order.checkoutId)!, 'card_holder'));
		const response = await setName(order.id, { firstName: 'Comprador', lastName: 'De Prueba' });
		expect(response.statusCode, response.body).toBe(200);
		const row = await orderById(order.id);
		expect(row!.buyer).toMatchObject({ firstName: 'Comprador', lastName: 'De Prueba', nameSource: 'manual' });
		expect(await contactRow(row!.contactId!)).toMatchObject({ firstName: 'Comprador', lastName: 'De Prueba' });
		expect((await auditRows(order.id, 'order.buyer_name_set'))[0]!.metadata).toEqual({ previousSource: 'card', contactNameUpdated: true });
	});

	it('corrects a typo in a cart order, and its contact only when the typo is the contact\'s and no other order holds it', async () => {
		// The contact was named after this order's typo; a later order spelled it right.
		const typo = await cartOrder('30.400.001', 'Juana', 'Peres');
		const later = await cartOrder('30.400.001', 'Juana', 'Pérez');
		const contactId = (await orderById(typo.id))!.contactId!;
		expect(await contactRow(contactId)).toMatchObject({ firstName: 'Juana', lastName: 'Peres' });
		const fixed = await setName(typo.id, { firstName: 'Juana', lastName: 'Pérez' });
		expect(fixed.json()).toMatchObject({ nameSource: 'manual', contactNameUpdated: true });
		expect(await contactRow(contactId)).toMatchObject({ firstName: 'Juana', lastName: 'Pérez' });

		// A typo on the later order is not the contact's name: the contact keeps it.
		const misspelt = await setName(later.id, { firstName: 'Juanna', lastName: 'Pérez' });
		expect(misspelt.json()).toMatchObject({ contactNameUpdated: false });
		expect(await contactRow(contactId)).toMatchObject({ firstName: 'Juana', lastName: 'Pérez' });
		expect((await orderById(later.id))!.buyer).toMatchObject({ firstName: 'Juanna', lastName: 'Pérez', nameSource: 'manual' });
	});

	it('never renames a contact whose name another order of the same person still holds', async () => {
		const first = await cartOrder('30.400.002', 'Martín', 'Gómez');
		const second = await cartOrder('30.400.002', 'Martín', 'Gómez');
		const contactId = (await orderById(first.id))!.contactId!;
		const response = await setName(second.id, { firstName: 'Martina', lastName: 'Gómez' });
		expect(response.json()).toMatchObject({ contactNameUpdated: false });
		expect(await contactRow(contactId)).toMatchObject({ firstName: 'Martín', lastName: 'Gómez' });
		expect((await orderById(first.id))!.buyer).toMatchObject({ firstName: 'Martín', lastName: 'Gómez' });
	});

	it('every role but the owner gets 403 and nothing changes', async () => {
		const order = await namelessPaidOrder();
		for (const role of orgRoles.filter((candidate) => candidate !== 'org_owner')) {
			const response = await setName(order.id, { firstName: 'Nadie', lastName: 'Nunca' }, await addMember(tenant, role));
			expect(response.statusCode, role).toBe(403);
		}
		expect((await orderById(order.id))!.buyer).toMatchObject({ firstName: '', lastName: '' });
		expect(await auditRows(order.id, 'order.buyer_name_set')).toHaveLength(0);
	});

	it('checks both names, trimmed, from 1 to 80 characters, in Spanish', async () => {
		const order = await namelessPaidOrder();
		const cases: [unknown, string][] = [
			[{ firstName: '   ', lastName: 'Pérez' }, 'Ingresá el nombre'],
			[{ firstName: 'Juana', lastName: '' }, 'Ingresá el apellido'],
			[{ lastName: 'Pérez' }, 'Ingresá el nombre'],
			[{ firstName: 'a'.repeat(81), lastName: 'Pérez' }, 'El nombre puede tener hasta 80 caracteres'],
			[{ firstName: 'Juana', lastName: 'b'.repeat(81) }, 'El apellido puede tener hasta 80 caracteres']
		];
		for (const [payload, message] of cases) {
			const response = await setName(order.id, payload);
			expect(response.statusCode, message).toBe(400);
			expect(response.json().error, message).toMatchObject({ code: 'invalid_name', message });
		}
		expect((await setName(order.id, { firstName: 'a'.repeat(80), lastName: 'b'.repeat(80) })).statusCode).toBe(200);
	});

	it('refuses a direct-link order still waiting for its payment: it has no buyer yet', async () => {
		const order = await directOrder();
		const response = await setName(order.id, { firstName: 'Juana', lastName: 'Pérez' });
		expect(response.statusCode).toBe(409);
		expect(response.json().error).toMatchObject({ code: 'order_without_buyer', message: 'Este pedido todavía no tiene comprador: el nombre se carga cuando se acredita el pago.' });
		expect((await orderById(order.id))!.buyer).toBeNull();
		expect((await detail(order.id)).hasBuyer).toBe(false);
	});

	it('another organization\'s order is not found', async () => {
		const order = await namelessPaidOrder();
		const response = await setName(order.id, { firstName: 'Juana', lastName: 'Pérez' }, await adminHeaders(ctx, other));
		expect(response.statusCode).toBe(404);
		expect((await orderById(order.id))!.buyer).toMatchObject({ firstName: '' });
	});
});

describe('deleting an expired order (S4)', () => {
	it('deletes an expired direct-link order with nothing depending on it, its items and attributions with it, audited', async () => {
		const order = await directOrder();
		const link = await ctx.db.withTenant(tenant.id, async (tx) => {
			const [created] = await tx
				.insert(s.trackingLinks)
				.values({ organizationId: tenant.id, campaignId: tenant.campaignId, name: 'Reel', channel: 'instagram', code: `del${randomUUID().slice(0, 6)}` })
				.returning();
			await tx.insert(s.orderAttributions).values({ organizationId: tenant.id, orderId: order.id, trackingLinkId: created!.id, touchedAt: start, isLast: true });
			return created!;
		});
		await expire(order.id);
		expect(await detail(order.id)).toMatchObject({ deletion: { allowed: true, reason: null } });

		const response = await remove(order.id);
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json()).toEqual({ deleted: true, reference: order.reference });
		expect(await orderById(order.id)).toBeNull();
		const [[items], [attributions], [links]] = await ctx.db.withTenant(tenant.id, (tx) =>
			Promise.all([
				tx.select({ value: count() }).from(s.orderItems).where(eq(s.orderItems.orderId, order.id)),
				tx.select({ value: count() }).from(s.orderAttributions).where(eq(s.orderAttributions.orderId, order.id)),
				tx.select({ value: count() }).from(s.trackingLinks).where(eq(s.trackingLinks.id, link.id))
			])
		);
		expect([items!.value, attributions!.value, links!.value]).toEqual([0, 0, 1]);
		const [entry] = await auditRows(order.id, 'order.deleted');
		expect(entry).toMatchObject({ actorType: 'admin', targetType: 'order', metadata: { reference: order.reference, origin: 'direct_link' } });
		// The audit of the order stays: it has no foreign key.
		expect((await remove(order.id)).statusCode).toBe(404);
	});

	it('deletes an expired cart order with its signed consents, audited with how many (hotfix S1)', async () => {
		const order = await cartOrder('30.400.010');
		await expire(order.id);
		const consents = await consentCount(order.id);
		expect(consents).toBeGreaterThan(0);
		const { contactId } = (await orderById(order.id))!;
		expect(await detail(order.id)).toMatchObject({ deletion: { allowed: true, reason: null } });
		const response = await remove(order.id);
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json()).toEqual({ deleted: true, reference: order.reference });
		expect(await orderById(order.id)).toBeNull();
		expect(await consentCount(order.id)).toBe(0);
		const [items] = await ctx.db.withTenant(tenant.id, (tx) => tx.select({ value: count() }).from(s.orderItems).where(eq(s.orderItems.orderId, order.id)));
		expect(items!.value).toBe(0);
		// The contact stays.
		expect(await contactRow(contactId!)).toBeTruthy();
		const [entry] = await auditRows(order.id, 'order.deleted');
		expect(entry!.metadata).toEqual({ reference: order.reference, origin: 'cart', createdAt: expect.any(String), consentsDeleted: consents });
	});

	it('refuses an expired cart order with a payment row, and keeps its consents', async () => {
		const order = await cartOrder('30.400.011');
		await ctx.db.withTenant(tenant.id, (tx) =>
			tx.insert(s.payments).values({ organizationId: tenant.id, orderId: order.id, provider: 'mercadopago', providerPaymentId: `del-${order.id}`, status: 'rejected', amountMinor: 100, currency: 'ARS' })
		);
		await expire(order.id);
		const consents = await consentCount(order.id);
		const response = await remove(order.id);
		expect(response.statusCode).toBe(409);
		expect(response.json().error).toMatchObject({ code: 'order_not_deletable', message: 'Tiene pagos registrados: queda como registro.' });
		expect(await orderById(order.id)).toMatchObject({ status: 'expired' });
		expect(await consentCount(order.id)).toBe(consents);
		expect(await auditRows(order.id, 'order.deleted')).toHaveLength(0);
	});

	it('refuses paid and pending cart orders and keeps their consents', async () => {
		const pending = await cartOrder('30.400.012');
		const paid = await cartOrder('30.400.013');
		await pay(paid.checkoutId);
		for (const order of [paid, pending]) {
			const consents = await consentCount(order.id);
			expect(consents).toBeGreaterThan(0);
			const response = await remove(order.id);
			expect(response.statusCode).toBe(409);
			expect(response.json().error).toMatchObject({ code: 'order_not_deletable', message: 'Solo se eliminan pedidos vencidos.' });
			expect(await consentCount(order.id)).toBe(consents);
		}
		expect(await orderById(paid.id)).toMatchObject({ status: 'paid' });
	});

	it('the database refuses deleting or changing an expired order\'s consents outside its deletion', async () => {
		const order = await cartOrder('30.400.014');
		await expire(order.id);
		const consents = await consentCount(order.id);
		for (const statement of [
			(tx: Tx) => tx.delete(s.contactConsents).where(eq(s.contactConsents.orderId, order.id)),
			(tx: Tx) => tx.update(s.contactConsents).set({ granted: false }).where(eq(s.contactConsents.orderId, order.id))
		]) {
			const error = await ctx.db.withTenant(tenant.id, statement).then(
				() => null,
				(caught: Error & { cause?: Error }) => `${caught.message} ${caught.cause?.message ?? ''}`
			);
			expect(error).toMatch(/append-only/);
		}
		expect(await consentCount(order.id)).toBe(consents);
	});

	it('refuses an expired order with a payment row', async () => {
		const order = await directOrder();
		await pay(order.checkoutId, undefined, 'rejected');
		await expire(order.id);
		const response = await remove(order.id);
		expect(response.statusCode).toBe(409);
		expect(response.json().error.message).toBe('Tiene pagos registrados: queda como registro.');
		expect(await orderById(order.id)).not.toBeNull();
	});

	it('refuses paid and pending orders: only expired ones are deleted', async () => {
		const paid = await namelessPaidOrder();
		const pending = await directOrder();
		for (const order of [paid, pending]) {
			const response = await remove(order.id);
			expect(response.statusCode).toBe(409);
			expect(response.json().error).toMatchObject({ code: 'order_not_deletable', message: 'Solo se eliminan pedidos vencidos.' });
			expect(await orderById(order.id)).not.toBeNull();
			expect(await detail(order.id)).toMatchObject({ deletion: { allowed: false, reason: 'Solo se eliminan pedidos vencidos.' } });
		}
	});

	it('every role but the owner gets 403, and sees no deletion in the detail', async () => {
		const order = await directOrder();
		await expire(order.id);
		for (const role of orgRoles.filter((candidate) => candidate !== 'org_owner')) {
			const auth = await addMember(tenant, role);
			expect((await remove(order.id, auth)).statusCode, role).toBe(403);
			if (role !== 'draw_host') expect((await detail(order.id, auth)).deletion, role).toBeNull();
		}
		expect(await orderById(order.id)).not.toBeNull();
	});

	it('another organization\'s order is not found and stays', async () => {
		const order = await directOrder();
		await expire(order.id);
		expect((await remove(order.id, await adminHeaders(ctx, other))).statusCode).toBe(404);
		expect(await orderById(order.id)).not.toBeNull();
	});
});

describe('what keeps an expired order (S4)', () => {
	it('every table pointing to orders is a known one', async () => {
		// A new foreign key to app.orders requires reviewing deletionBlocker and deleteOrder: either it is
		// evidence that keeps the order (a blocker) or part of the order that is deleted with it.
		const rows = await ctx.db.withPlatform((db) =>
			db.execute<{ table_name: string }>(sql`
				select distinct tc.table_name
				from information_schema.table_constraints tc
				join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name and ccu.constraint_schema = tc.constraint_schema
				where tc.constraint_type = 'FOREIGN KEY' and tc.table_schema = 'app' and ccu.table_schema = 'app' and ccu.table_name = 'orders'
				order by tc.table_name`)
		);
		expect([...rows].map((row) => row.table_name)).toEqual([
			'download_grants',
			'entry_allocations',
			'entry_ledger_events',
			'lookup_sessions',
			'order_attributions',
			// The purchase context is part of the order: ON DELETE CASCADE (odd/tasks/checkout-insights.md S2).
			'order_checkout_contexts',
			'order_items',
			'participation_entries',
			'payments',
			'reconciliation_items'
		]);
	});

	const dependents: [string, string, (orderId: string) => Promise<void>][] = [
		[
			'reconciliation_items',
			'Tiene diferencias de conciliación: queda como registro.',
			(orderId) =>
				ctx.db.withTenant(tenant.id, async (tx) => {
					await tx.insert(s.reconciliationItems).values({ organizationId: tenant.id, kind: 'payment_missing_in_system', severity: 'critical', fingerprint: `del:${orderId}`, orderId, expected: {}, observed: {} });
				})
		],
		[
			'download_grants',
			'Tiene enlaces de descarga emitidos: queda como registro.',
			(orderId) =>
				ctx.db.withTenant(tenant.id, async (tx) => {
					const [asset] = await tx.select({ id: s.productAssets.id }).from(s.productAssets).limit(1);
					await tx.insert(s.downloadGrants).values({ organizationId: tenant.id, orderId, productAssetId: asset!.id, tokenHash: randomUUID(), expiresAt: start });
				})
		],
		[
			'lookup_sessions',
			'Quien compró lo abrió desde Consultar: queda como registro.',
			(orderId) =>
				ctx.db.withTenant(tenant.id, async (tx) => {
					const [contact] = await tx.insert(s.contacts).values({ organizationId: tenant.id, firstName: 'Ana', lastName: 'Consulta', email: null }).returning({ id: s.contacts.id });
					await tx.insert(s.lookupSessions).values({ organizationId: tenant.id, contactId: contact!.id, orderId, tokenHash: randomUUID(), expiresAt: start });
				})
		],
		[
			'entry_allocations',
			'Tiene cupones: queda como registro.',
			(orderId) =>
				ctx.db.withTenant(tenant.id, async (tx) => {
					const [rule] = await tx.select({ id: s.campaignRuleVersions.id }).from(s.campaignRuleVersions).where(eq(s.campaignRuleVersions.campaignId, tenant.campaignId)).limit(1);
					await tx.insert(s.entryAllocations).values({ organizationId: tenant.id, campaignId: tenant.campaignId, orderId, ruleVersionId: rule!.id, entryCount: 1 });
				})
		]
	];

	for (const [table, reason, add] of dependents) {
		it(`refuses an expired order with a row in ${table}, and changes nothing`, async () => {
			const order = await directOrder();
			await expire(order.id);
			await add(order.id);
			const before = await orderById(order.id);
			expect(await detail(order.id)).toMatchObject({ deletion: { allowed: false, reason } });
			const response = await remove(order.id);
			expect(response.statusCode).toBe(409);
			expect(response.json().error).toMatchObject({ code: 'order_not_deletable', message: reason });
			expect(await orderById(order.id)).toEqual(before);
			expect(await auditRows(order.id, 'order.deleted')).toHaveLength(0);
		});
	}
});

/**
 * A cash payment (Pago Fácil, Rapipago) can be approved days after the order expired, and a late approval
 * still confirms it: before deleting, Mercado Pago must say nobody tried to pay (S4).
 */
describe('deleting an expired order checks Mercado Pago first (S4)', () => {
	afterEach(() => vi.restoreAllMocks());
	const attempted = 'Mercado Pago tiene un intento de pago de este pedido: queda como registro.';

	async function unchanged(order: { id: string }, before: Awaited<ReturnType<typeof orderById>>) {
		expect(await orderById(order.id)).toEqual(before);
		expect(await auditRows(order.id, 'order.deleted')).toHaveLength(0);
	}

	it('reads the order with the account it was created with and deletes it when nobody tried to pay', async () => {
		const order = await directOrder();
		await expire(order.id);
		const getOrder = vi.spyOn(ctx.simulator, 'getOrder');
		expect((await remove(order.id)).statusCode).toBe(200);
		expect(getOrder).toHaveBeenCalledTimes(1);
		expect(getOrder.mock.calls[0]![1]).toBe(order.checkoutId);
		expect(await orderById(order.id)).toBeNull();
	});

	for (const outcome of ['rejected', 'in_process'] as const) {
		it(`refuses with 409 when Mercado Pago has a ${outcome} attempt our database never heard of`, async () => {
			const order = await directOrder();
			await expire(order.id);
			// The notification has not arrived (or was lost): no payment row, only Mercado Pago knows.
			ctx.simulator.pay(order.checkoutId, outcome);
			const before = await orderById(order.id);
			const response = await remove(order.id);
			expect(response.statusCode).toBe(409);
			expect(response.json().error).toMatchObject({ code: 'order_not_deletable', message: attempted });
			await unchanged(order, before);
		});
	}

	it('refuses with 409 when Mercado Pago reports a status other than created, expired or canceled', async () => {
		const order = await directOrder();
		await expire(order.id);
		const facts = ctx.simulator.orders.get(order.checkoutId)!.facts;
		vi.spyOn(ctx.simulator, 'getOrder').mockResolvedValue({ ...facts, status: 'action_required', attempts: 0 });
		const before = await orderById(order.id);
		expect((await remove(order.id)).json().error.message).toBe(attempted);
		await unchanged(order, before);
	});

	it('deletes one Mercado Pago reports expired or canceled with no attempt', async () => {
		for (const status of ['expired', 'canceled']) {
			const order = await directOrder();
			await expire(order.id);
			const facts = ctx.simulator.orders.get(order.checkoutId)!.facts;
			vi.spyOn(ctx.simulator, 'getOrder').mockResolvedValueOnce({ ...facts, status, attempts: 0 });
			expect((await remove(order.id)).statusCode, status).toBe(200);
		}
	});

	// Mercado Pago discards an order that expired without any payment attempt: asked with the account the
	// order was created with, it answers 404, so nothing was ever paid there (odd/tasks/hotfix-2026-11-28.md S3).
	it('deletes an order Mercado Pago no longer has (404 with its own account)', async () => {
		const order = await directOrder();
		await expire(order.id);
		vi.spyOn(ctx.simulator, 'getOrder').mockRejectedValueOnce(new ProviderError('Mercado Pago GET /v1/orders failed', 404));
		const response = await remove(order.id);
		expect(response.statusCode, response.body).toBe(200);
		expect(await orderById(order.id)).toBeNull();
	});

	it('refuses with 503 when Mercado Pago cannot be read, and changes nothing', async () => {
		const order = await directOrder();
		await expire(order.id);
		vi.spyOn(ctx.simulator, 'getOrder').mockRejectedValue(new ProviderError('upstream down', 502));
		const before = await orderById(order.id);
		const response = await remove(order.id);
		expect(response.statusCode).toBe(503);
		expect(response.json().error).toMatchObject({ code: 'provider_unavailable', message: 'No pudimos confirmar con Mercado Pago que nadie lo pagó. Probá de nuevo en unos minutos.' });
		await unchanged(order, before);
	});

	it('refuses with 409 an order of the previous payment system, whose id Mercado Pago cannot be asked about', async () => {
		const order = await directOrder();
		await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.orders).set({ status: 'expired', providerCheckoutId: '1234567890-abcdef12-3456-7890-abcd-ef1234567890' }).where(eq(s.orders.id, order.id)));
		const getOrder = vi.spyOn(ctx.simulator, 'getOrder');
		const before = await orderById(order.id);
		const response = await remove(order.id);
		expect(response.statusCode).toBe(409);
		expect(response.json().error).toMatchObject({
			code: 'order_not_deletable',
			message: 'Este pedido es del sistema de pago anterior: no se puede confirmar con Mercado Pago que nadie lo pagó, así que queda como registro.'
		});
		expect(getOrder).not.toHaveBeenCalled();
		await unchanged(order, before);
	});

	it('skips the read for an order Mercado Pago never created', async () => {
		const order = await directOrder();
		await ctx.db.withTenant(tenant.id, (tx) => tx.update(s.orders).set({ status: 'expired', providerCheckoutId: null }).where(eq(s.orders.id, order.id)));
		const getOrder = vi.spyOn(ctx.simulator, 'getOrder');
		expect((await remove(order.id)).statusCode).toBe(200);
		expect(getOrder).not.toHaveBeenCalled();
		expect(await orderById(order.id)).toBeNull();
	});

	it('does not read Mercado Pago when the database already refuses', async () => {
		const order = await directOrder();
		await expire(order.id);
		await ctx.db.withTenant(tenant.id, (tx) =>
			tx.insert(s.reconciliationItems).values({ organizationId: tenant.id, kind: 'payment_missing_in_system', severity: 'critical', fingerprint: `del:${order.id}`, orderId: order.id, expected: {}, observed: {} })
		);
		const getOrder = vi.spyOn(ctx.simulator, 'getOrder');
		expect((await remove(order.id)).statusCode).toBe(409);
		expect(getOrder).not.toHaveBeenCalled();
	});
});

describe('recent activity on the dashboard (S5)', () => {
	it('gives each order its id and the time of what happened to it: created, paid or expired', async () => {
		const target = await createTenant(ctx, 'order-manage-recent');
		const auth = await adminHeaders(ctx, target);
		ctx.clock.now = new Date('2026-11-26T17:00:00Z');
		const created = await placeOrder(ctx, target, cartBuyer('30.500.001', 'Ana', 'Uno'));
		ctx.clock.now = new Date('2026-11-26T17:10:00Z');
		const paid = await placeOrder(ctx, target, cartBuyer('30.500.002', 'Bea', 'Dos'));
		ctx.clock.now = new Date('2026-11-26T17:20:00Z');
		const payment = ctx.simulator.pay(paid.checkoutId, 'approved');
		expect((await ctx.app.inject(webhookRequest(target, payment.id))).statusCode).toBe(200);
		const expired = await orderRow(created.reference, target);
		// The worker marks it later; what the dashboard tells is when it expired.
		await ctx.db.withTenant(target.id, (tx) => tx.update(s.orders).set({ status: 'expired', updatedAt: new Date('2026-11-26T18:43:00Z') }).where(eq(s.orders.id, expired.id)));
		ctx.clock.now = new Date('2026-11-26T17:25:00Z');
		const pending = await placeOrder(ctx, target, cartBuyer('30.500.003', 'Cami', 'Tres'));
		// The database stamps the creation; the test clock moves the rest.
		await ctx.db.withTenant(target.id, (tx) => tx.update(s.orders).set({ createdAt: ctx.clock.now }).where(eq(s.orders.reference, pending.reference)));

		const response = await ctx.app.inject({ method: 'GET', url: '/admin/overview', headers: auth });
		expect(response.statusCode, response.body).toBe(200);
		const recent = response.json().recent as { id: string; reference: string; status: string; at: string }[];
		const paidRow = await orderRow(paid.reference, target);
		// Newest first by that time: expired at 18:00 (created 17:00, one hour to pay), created at 17:25, paid at 17:20.
		expect(recent.map(({ id, reference, status, at }) => ({ id, reference, status, at }))).toEqual([
			{ id: expired.id, reference: created.reference, status: 'expired', at: '2026-11-26T18:00:00.000Z' },
			{ id: (await orderRow(pending.reference, target)).id, reference: pending.reference, status: 'pending_payment', at: '2026-11-26T17:25:00.000Z' },
			{ id: paidRow.id, reference: paid.reference, status: 'paid', at: '2026-11-26T17:20:00.000Z' }
		]);
	});
});
